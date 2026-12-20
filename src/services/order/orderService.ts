import pool from '../../config/database/db'
import { IOrder } from '../../interfaces/IOrder'
import { RowDataPacket, ResultSetHeader } from 'mysql2'
import { v7 as uuidv7 } from 'uuid'
import { parseOrderItems, OrderInputError } from './orderInput'




// Get all Orders
export const getUserOrdersService = async (userUuid: string, limit = 100, offset = 0): Promise<IOrder[]> => {
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT o.* FROM orders o
    JOIN users u ON o.user_id = u.id
    WHERE u.uuid = ?
    LIMIT ? OFFSET ?`,
    [userUuid, limit, offset]
  )
  return rows as IOrder[]
}



// Get Order by uuid
export const getOrderByUuidService = async (uuid: string, userUuid: string): Promise<IOrder> => {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT o.* FROM orders o JOIN users u ON o.user_id = u.id WHERE o.uuid = ? AND u.uuid = ?', [uuid, userUuid],
  )

  if (rows.length === 0) {
    throw new Error('Order not found')
  }
  return rows[0] as IOrder
}



// Create order using database prices and stock, never browser-supplied prices.
// When `idempotency` is given, the order is linked to the caller's
// idempotency claim INSIDE the same transaction (owner-token guarded), so
// a crash cannot leave a committed order that the claim row does not know.
export const createOrderService = async (userUuid: string, input: unknown, idempotency?: { key: string; ownerToken: string })
: Promise<Omit<IOrder, 'id' | 'user_id'> & { user_uuid: string; amount_minor_units: number }> => {
  const items = parseOrderItems(input)
  const [userRows] = await pool.execute<RowDataPacket[]>('SELECT id FROM users WHERE uuid = ?', [userUuid])
  const userId = userRows[0]?.id
  if (!userId) throw new OrderInputError('User not found')
  const connection = await pool.getConnection()
  const orderUuid = uuidv7()
  try {
    await connection.beginTransaction()
    const marks = items.map(() => '?').join(', ')
    const [rows] = await connection.execute<RowDataPacket[]>(
      'SELECT id, price, number_in_stock FROM products WHERE id IN (' + marks + ') FOR UPDATE',
      items.map(item => item.product_id),
    )
    const products = new Map(rows.map(row => [Number(row.id), row]))
    if (products.size !== items.length) throw new OrderInputError('One or more products do not exist')
    const priced = items.map(item => {
      const row = products.get(item.product_id)
      const price = Number(row?.price)
      if (!Number.isFinite(price) || price < 0) throw new OrderInputError('Product price is invalid')
      if (Number(row?.number_in_stock) < item.quantity) throw new OrderInputError('Insufficient product stock')
      return { ...item, priceMinorUnits: Math.round(price * 100) }
    })
    const amount_minor_units = priced.reduce((sum, item) => sum + item.priceMinorUnits * item.quantity, 0)
    if (!Number.isSafeInteger(amount_minor_units) || amount_minor_units <= 0 || amount_minor_units > 99999999) {
      throw new OrderInputError('Order total is outside the supported payment range')
    }
    // Phase 1 (A-04): reserve stock inside this transaction. The product
    // rows are already locked FOR UPDATE above; the conditional
    // `number_in_stock >= ?` additionally guarantees stock can never go
    // negative. Any later failure rolls the decrements back with the rest.
    for (const item of priced) {
      const [decremented] = await connection.execute<ResultSetHeader>(
        'UPDATE products SET number_in_stock = number_in_stock - ? WHERE id = ? AND number_in_stock >= ?',
        [item.quantity, item.product_id, item.quantity],
      )
      if (decremented.affectedRows !== 1) throw new OrderInputError('Insufficient product stock')
    }
    await connection.execute<ResultSetHeader>(
      'INSERT INTO orders (uuid, user_id, total_price) VALUES (?, ?, ?)',
      [orderUuid, userId, amount_minor_units / 100],
    )
    const [orderRows] = await connection.execute<RowDataPacket[]>('SELECT id FROM orders WHERE uuid = ?', [orderUuid])
    const orderId = orderRows[0]?.id
    if (!orderId) throw new Error('Order insertion verification failed')
    if (idempotency) {
      const [attached] = await connection.execute<ResultSetHeader>(
        'UPDATE order_idempotency_keys SET order_uuid = ? WHERE user_id = ? AND idempotency_key = ? AND resume_owner = ?',
        [orderUuid, userId, idempotency.key, idempotency.ownerToken],
      )
      if (attached.affectedRows !== 1) throw new Error('Could not link order to idempotency key')
    }
    for (const item of priced) {
      await connection.execute<ResultSetHeader>(
        'INSERT INTO order_lines (uuid, order_id, product_id, quantity, price) VALUES (?, ?, ?, ?, ?)',
        [uuidv7(), orderId, item.product_id, item.quantity, item.priceMinorUnits / 100],
      )
    }
    await connection.commit()
    return {
      uuid: orderUuid, user_uuid: userUuid, total_price: amount_minor_units / 100,
      amount_minor_units, status: 'pending',
    } as Omit<IOrder, 'id' | 'user_id'> & { user_uuid: string; amount_minor_units: number }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}


export const savePaymentIntentService = async (orderUuid: string, paymentIntentId: string): Promise<void> => {
  const [result] = await pool.execute<ResultSetHeader>(
    "UPDATE orders SET payment_intent_id = ? WHERE uuid = ? AND status = 'pending'",
    [paymentIntentId, orderUuid],
  )
  if (result.affectedRows !== 1) throw new Error('Could not link payment intent to order')
}



type DbConnection = Awaited<ReturnType<typeof pool.getConnection>>

/**
 * Returns an order's reserved stock to inventory. Callers MUST invoke this
 * exactly once per cancelled order, inside the same transaction that
 * transitions the order away from 'pending' (row locked FOR UPDATE), which
 * is what makes restoration idempotent: a second cancellation finds the
 * order no longer pending and restores nothing.
 */
export const restoreOrderStock = async (connection: DbConnection, orderId: number): Promise<void> => {
  const [lines] = await connection.execute<RowDataPacket[]>(
    'SELECT product_id, quantity FROM order_lines WHERE order_id = ?', [orderId],
  )
  for (const line of lines) {
    await connection.execute<ResultSetHeader>(
      'UPDATE products SET number_in_stock = number_in_stock + ? WHERE id = ?',
      [Number(line.quantity), Number(line.product_id)],
    )
  }
}

export const cancelOrderPaymentSetupService = async (orderUuid: string): Promise<void> => {
  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<RowDataPacket[]>(
      'SELECT id, status FROM orders WHERE uuid = ? FOR UPDATE', [orderUuid],
    )
    const order = rows[0]
    // Preserve previous silent no-op for missing/non-pending orders.
    if (!order || order.status !== 'pending') {
      await connection.rollback()
      return
    }
    await connection.execute<ResultSetHeader>(
      "UPDATE orders SET status = 'cancelled' WHERE id = ?", [order.id],
    )
    await restoreOrderStock(connection, Number(order.id))
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}


export class InvalidOrderStatusTransitionError extends Error {
  constructor(from: string, to: string) {
    super(`Cannot transition order from '${from}' to '${to}'`)
    this.name = 'InvalidOrderStatusTransitionError'
  }
}

/**
 * Valid fulfilment transitions (Phase 1 final corrections + blocking
 * corrections, Issues 1). Same-status requests are idempotent no-ops.
 * 'delivered' and 'cancelled' are otherwise terminal. Payment-aware
 * rules are enforced in updateOrderStatusService on top of this matrix:
 *  - pending -> processing only when payment_status = 'succeeded'
 *    (only a verified payment event may establish the paid state;
 *    an admin-supplied status is never proof of payment);
 *  - pending -> delivered is never allowed (must pass through processing);
 *  - delivery (processing -> delivered) only when paid;
 *  - cancelling a PAID order (payment_status = 'succeeded') is rejected:
 *    until a refund/return workflow exists, a status change must not
 *    pretend the financial obligation is resolved.
 */
const VALID_ORDER_STATUS_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ['pending', 'processing', 'cancelled'],
  processing: ['processing', 'delivered', 'cancelled'],
  delivered: ['delivered'],
  cancelled: ['cancelled'],
}

// Update Order infos
// Phase 1: runs in a transaction with the order row locked.
// Phase 1 final: stock is restored ONLY on pending -> cancelled. That
// transition, claimed under the row lock in the same transaction as the
// restoration, is the atomic release of the reservation created at order
// creation — duplicate admin requests then see status 'cancelled' (or a
// same-status no-op) and cannot restore twice. Cancelling a 'processing'
// (paid) order changes status only: it does NOT restock and implies no
// refund — paid-order refunds/returns need a dedicated workflow that does
// not exist yet. A 'delivered' order can never be cancelled/restocked here.
// Blocking corrections: both status AND payment_status are selected under
// the lock and enforced — pending->processing and any delivery require
// payment_status='succeeded' (established only by a verified payment
// event in paymentEventService, never by caller-supplied status), and a
// paid order cannot be cancelled at all until a refund workflow exists.
export const updateOrderStatusService = async (uuid: string, status: string, userUuid: string, admin = false): Promise<void> => {
  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()
    const [orderRows] = await connection.execute<RowDataPacket[]>(admin
      ? 'SELECT id, status, payment_status FROM orders WHERE uuid = ? FOR UPDATE'
      : `SELECT o.id, o.status, o.payment_status FROM orders o JOIN users u ON o.user_id = u.id WHERE o.uuid = ? AND u.uuid = ? FOR UPDATE`,
      admin ? [uuid] : [uuid, userUuid],
    )

    const order = orderRows[0]
    if (!order) {
      throw new Error('Unauthorized or Order not found')
    }

    const allowedTargets = VALID_ORDER_STATUS_TRANSITIONS[order.status]
    if (!allowedTargets || !allowedTargets.includes(status)) {
      throw new InvalidOrderStatusTransitionError(String(order.status), status)
    }

    const isPaid = order.payment_status === 'succeeded'
    if (status === 'processing' && order.status === 'pending' && !isPaid) {
      throw new InvalidOrderStatusTransitionError(`${order.status} (unpaid)`, status)
    }
    if (status === 'delivered' && order.status === 'processing' && !isPaid) {
      throw new InvalidOrderStatusTransitionError(`${order.status} (unpaid)`, status)
    }
    if (status === 'cancelled' && order.status !== 'cancelled' && isPaid) {
      throw new InvalidOrderStatusTransitionError(`${order.status} (paid)`, status)
    }

    const [result] = await connection.execute<ResultSetHeader>(
      'UPDATE orders SET status = ? WHERE uuid = ?',
      [status, uuid]
    )

    if (result.affectedRows === 0) {
      throw new Error('Status update failed')
    }

    if (status === 'cancelled' && order.status === 'pending') {
      await restoreOrderStock(connection, Number(order.id))
    }

    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}



const parsePendingOrderTtlMinutes = (value: unknown): number => {
  if (value === undefined || value === '') return 30
  const parsed = typeof value === 'number' ? value : (/^\d+$/.test(String(value).trim()) ? Number(String(value).trim()) : NaN)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error('Invalid pending order TTL: expected a positive integer number of minutes')
  }
  return parsed
}

/**
 * Expires stale pending orders atomically (master remediation §5).
 * For each pending order older than the TTL: transitions it to
 * 'cancelled' and restores its reserved stock exactly once (rows are
 * locked FOR UPDATE; already-cancelled/paid orders are untouched), and
 * fails any still-in-progress idempotency claim attached to it.
 * Deliberately NOT scheduled here: no in-process scheduler is wired
 * (it would race across instances). An external trigger (cron/CLI/
 * admin job on a single instance) must call this periodically.
 * ORDER_PENDING_TTL_MINUTES env (default 30) or explicit ttlMinutes.
 */
export const expireStalePendingOrdersService = async (ttlMinutes?: number): Promise<number> => {
  const ttl = ttlMinutes === undefined
    ? parsePendingOrderTtlMinutes(process.env.ORDER_PENDING_TTL_MINUTES)
    : parsePendingOrderTtlMinutes(ttlMinutes)
  const cutoff = new Date(Date.now() - ttl * 60_000)
  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<RowDataPacket[]>(
      `SELECT id, uuid FROM orders
       WHERE status = 'pending' AND created_at < ?
       ORDER BY created_at LIMIT 100 FOR UPDATE`,
      [cutoff],
    )
    for (const row of rows) {
      await connection.execute<ResultSetHeader>(
        "UPDATE orders SET status = 'cancelled' WHERE id = ?", [row.id],
      )
      await restoreOrderStock(connection, Number(row.id))
      await connection.execute<ResultSetHeader>(
        `UPDATE order_idempotency_keys
         SET status = 'failed', resume_owner = NULL, resume_lease_expires_at = NULL
         WHERE order_uuid = ? AND status = 'in_progress'`,
        [row.uuid],
      )
    }
    await connection.commit()
    return rows.length
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/**
 * Phase 1 (A-05) order-creation idempotency, backed by the
 * order_idempotency_keys table (migration 012) with a DB-level
 * UNIQUE(user_id, idempotency_key) constraint. Keys are always scoped to
 * the authenticated user; the fingerprint is a SHA-256 of the canonical
 * (sorted-by-product) parsed items, never of client-supplied prices.
 */
export class IdempotencyConflictError extends Error {
  constructor(message = 'Idempotency key already used with a different payload') {
    super(message)
    this.name = 'IdempotencyConflictError'
  }
}

export class IdempotencyInProgressError extends Error {
  constructor() {
    super('Order creation already in progress for this idempotency key')
    this.name = 'IdempotencyInProgressError'
  }
}

export type OrderIdempotencyClaim =
  | { state: 'claimed' }
  | { state: 'completed'; orderUuid: string; paymentIntentId: string; clientSecret: string }
  | { state: 'resume'; orderUuid: string; resumeToken?: string }

const resolveUserId = async (userUuid: string): Promise<number> => {
  const [rows] = await pool.execute<RowDataPacket[]>('SELECT id FROM users WHERE uuid = ?', [userUuid])
  const userId = rows[0]?.id
  if (!userId) throw new OrderInputError('User not found')
  return Number(userId)
}

/**
 * Bounded attempt lease (blocking corrections, Issue 2): ownership is
 * acquired BEFORE any order/gateway work and expires after 60s. 60s is
 * deliberately longer than the maximum bounded execution that follows —
 * DB order creation plus the gateway client's 2 × 10s deadlines
 * (paymentGatewayClient) — so a live owner is never overtaken mid-flight,
 * while a crashed owner's claim becomes takeable instead of stuck.
 * No renewal exists because execution is deadline-bounded by design.
 */
const tryAcquireIdempotencyLease = async (userId: number, idempotencyKey: string, ownerToken: string): Promise<boolean> => {
  // Same-owner re-entry (claim takeover followed by acquire in the same
  // request) is idempotent: the token already owns the lease.
  const [current] = await pool.execute<RowDataPacket[]>(
    'SELECT resume_owner FROM order_idempotency_keys WHERE user_id = ? AND idempotency_key = ?',
    [userId, idempotencyKey],
  )
  if (current[0]?.resume_owner === ownerToken) return true
  const [result] = await pool.execute<ResultSetHeader>(
    `UPDATE order_idempotency_keys
     SET resume_owner = ?, resume_lease_expires_at = DATE_ADD(NOW(), INTERVAL 60 SECOND)
     WHERE user_id = ? AND idempotency_key = ? AND status = 'in_progress'
       AND (resume_owner IS NULL OR resume_lease_expires_at IS NULL OR resume_lease_expires_at <= NOW())`,
    [ownerToken, userId, idempotencyKey],
  )
  return result.affectedRows === 1
}

/**
 * Claims (or joins) an idempotency key under the caller's owner token.
 * The initial attempt owns the claim from the INSERT; concurrent requests
 * only ever observe it as in-progress until the lease expires, after
 * which a takeover yields 'claimed' (no order yet) or 'resume' (order
 * exists) — always under the NEW owner's token, so a stale worker can
 * neither complete nor release the claim (owner-guarded UPDATEs below).
 */
export const claimOrderIdempotencyKey = async (
  userUuid: string, idempotencyKey: string, requestHash: string, ownerToken: string,
): Promise<OrderIdempotencyClaim> => {
  const userId = await resolveUserId(userUuid)
  const [inserted] = await pool.execute<ResultSetHeader>(
    `INSERT IGNORE INTO order_idempotency_keys (user_id, idempotency_key, request_hash, resume_owner, resume_lease_expires_at)
     VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 60 SECOND))`,
    [userId, idempotencyKey, requestHash, ownerToken],
  )
  if (inserted.affectedRows === 1) return { state: 'claimed' }

  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT request_hash, order_uuid, payment_intent_id, client_secret, status
     FROM order_idempotency_keys WHERE user_id = ? AND idempotency_key = ?`,
    [userId, idempotencyKey],
  )
  const row = rows[0]
  if (!row) throw new IdempotencyInProgressError()
  if (row.request_hash !== requestHash) throw new IdempotencyConflictError()

  if (row.status === 'completed') {
    return {
      state: 'completed',
      orderUuid: row.order_uuid as string,
      paymentIntentId: row.payment_intent_id as string,
      clientSecret: row.client_secret as string,
    }
  }

  if (row.status === 'failed') {
    // Previous attempt definitively failed before/at payment-intent
    // creation (and its stock was restored): reclaim the key for a retry.
    const [reclaimed] = await pool.execute<ResultSetHeader>(
      `UPDATE order_idempotency_keys
       SET status = 'in_progress', order_uuid = NULL, payment_intent_id = NULL, client_secret = NULL,
           resume_owner = ?, resume_lease_expires_at = DATE_ADD(NOW(), INTERVAL 60 SECOND)
       WHERE user_id = ? AND idempotency_key = ? AND status = 'failed'`,
      [ownerToken, userId, idempotencyKey],
    )
    if (reclaimed.affectedRows !== 1) throw new IdempotencyInProgressError()
    return { state: 'claimed' }
  }

  // in_progress: take over only once the previous owner's lease expired.
  if (await tryAcquireIdempotencyLease(userId, idempotencyKey, ownerToken)) {
    return row.order_uuid
      ? { state: 'resume', orderUuid: row.order_uuid as string, resumeToken: ownerToken }
      : { state: 'claimed' }
  }
  throw new IdempotencyInProgressError()
}

/**
 * Exclusively acquire the right to resume an interrupted attempt
 * (Phase 1 final, Issue 2). The API-side gateway client sends only the
 * shared API key as metadata and the proto request carries no idempotency
 * key, so gateway-side deduplication by order UUID cannot be assumed —
 * concurrent resumes must therefore be coordinated here: a single
 * conditional UPDATE claims a time-boxed lease (resume_owner +
 * resume_lease_expires_at, migration 013); every other concurrent resume
 * fails with IdempotencyInProgressError and never calls the gateway.
 * An expired lease may be taken over, which is how a crashed resumer's
 * attempt becomes resumable again.
 */
export const acquireOrderIdempotencyResume = async (
  userUuid: string, idempotencyKey: string, requestHash: string, resumeToken: string,
): Promise<OrderIdempotencyClaim> => {
  const userId = await resolveUserId(userUuid)
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT request_hash, order_uuid, payment_intent_id, client_secret, status
     FROM order_idempotency_keys WHERE user_id = ? AND idempotency_key = ?`,
    [userId, idempotencyKey],
  )
  const row = rows[0]
  if (!row) throw new IdempotencyInProgressError()
  if (row.request_hash !== requestHash) throw new IdempotencyConflictError()
  if (row.status === 'completed') {
    return {
      state: 'completed',
      orderUuid: row.order_uuid as string,
      paymentIntentId: row.payment_intent_id as string,
      clientSecret: row.client_secret as string,
    }
  }
  if (row.status !== 'in_progress' || !row.order_uuid) throw new IdempotencyInProgressError()

  if (!(await tryAcquireIdempotencyLease(userId, idempotencyKey, resumeToken))) {
    throw new IdempotencyInProgressError()
  }
  return { state: 'resume', orderUuid: row.order_uuid as string, resumeToken }
}

export const attachOrderToIdempotencyKey = async (
  userUuid: string, idempotencyKey: string, orderUuid: string,
): Promise<void> => {
  const userId = await resolveUserId(userUuid)
  const [result] = await pool.execute<ResultSetHeader>(
    'UPDATE order_idempotency_keys SET order_uuid = ? WHERE user_id = ? AND idempotency_key = ?',
    [orderUuid, userId, idempotencyKey],
  )
  if (result.affectedRows !== 1) throw new Error('Could not link order to idempotency key')
}

export const completeOrderIdempotencyKey = async (
  userUuid: string, idempotencyKey: string, orderUuid: string, paymentIntentId: string, clientSecret: string,
  resumeToken?: string,
): Promise<void> => {
  const userId = await resolveUserId(userUuid)
  // When resuming, only the lease holder may complete the claim.
  const [result] = resumeToken
    ? await pool.execute<ResultSetHeader>(
      `UPDATE order_idempotency_keys
       SET status = 'completed', order_uuid = ?, payment_intent_id = ?, client_secret = ?,
           resume_owner = NULL, resume_lease_expires_at = NULL
       WHERE user_id = ? AND idempotency_key = ? AND resume_owner = ?`,
      [orderUuid, paymentIntentId, clientSecret, userId, idempotencyKey, resumeToken],
    )
    : await pool.execute<ResultSetHeader>(
      `UPDATE order_idempotency_keys
       SET status = 'completed', order_uuid = ?, payment_intent_id = ?, client_secret = ?
       WHERE user_id = ? AND idempotency_key = ?`,
      [orderUuid, paymentIntentId, clientSecret, userId, idempotencyKey],
    )
  if (result.affectedRows !== 1) throw new Error('Could not complete idempotency key')
}

/** Marks a claim failed after definitive payment-intent failure (stock already restored). */
export const failOrderIdempotencyKey = async (
  userUuid: string, idempotencyKey: string, resumeToken?: string,
): Promise<void> => {
  const userId = await resolveUserId(userUuid)
  if (resumeToken) {
    await pool.execute<ResultSetHeader>(
      `UPDATE order_idempotency_keys
       SET status = 'failed', resume_owner = NULL, resume_lease_expires_at = NULL
       WHERE user_id = ? AND idempotency_key = ? AND status = 'in_progress' AND resume_owner = ?`,
      [userId, idempotencyKey, resumeToken],
    )
    return
  }
  await pool.execute<ResultSetHeader>(
    `UPDATE order_idempotency_keys SET status = 'failed'
     WHERE user_id = ? AND idempotency_key = ? AND status = 'in_progress'`,
    [userId, idempotencyKey],
  )
}


// Delete Order
export const deleteOrderService = async (uuid: string): Promise<void> => {
  const [rows] = await pool.execute<RowDataPacket[]>('SELECT id FROM orders WHERE uuid = ?', [uuid])
  const orderId = rows[0]?.id

  if (!orderId) {
    throw new Error('Order not found')
  }

  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()

    await connection.execute<ResultSetHeader>('DELETE FROM order_lines WHERE order_id = ?', [orderId])

    const [orderResult] = await connection.execute<ResultSetHeader>('DELETE FROM orders WHERE id = ?', [orderId])

    if (orderResult.affectedRows === 0) {
      throw new Error('Failed to delete order record')
    }

    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}
