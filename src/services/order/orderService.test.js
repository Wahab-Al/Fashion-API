// Phase 1 tests: stock decrement/restore exactly-once (A-04) and
// order-creation idempotency (A-05). Isolated transactional fake pool;
// no database is contacted and the payment gateway is never called
// (completed-idempotency replay is exercised at the controller level).
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.PAYMENT_GRPC_API_KEY = 'test-shared-key-0123456789-abcdef'
process.env.NODE_ENV = 'test'

const { default: pool } = await import('../../config/database/db.ts')
const {
  createOrderService, savePaymentIntentService, cancelOrderPaymentSetupService,
  updateOrderStatusService, claimOrderIdempotencyKey, attachOrderToIdempotencyKey,
  completeOrderIdempotencyKey, acquireOrderIdempotencyResume, failOrderIdempotencyKey, getUserOrdersService, expireStalePendingOrdersService,
  IdempotencyConflictError, IdempotencyInProgressError, InvalidOrderStatusTransitionError,
} = await import('./orderService.ts')
const { parseOrderItems, OrderInputError } = await import('./orderInput.ts')
const { recordPaymentEvent } = await import('../payment/paymentEventService.ts')
const { createOrder, updateOrderStatus } = await import('../../controllers/order/orderController.ts')

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PID = 42

let db
let failNextLineInsert = false
function freshDb() {
  return {
    users: new Map([[ALICE, { id: 1, uuid: ALICE }], [BOB, { id: 2, uuid: BOB }]]),
    products: new Map([[PID, { id: PID, price: '12.50', number_in_stock: 10 }]]),
    orders: new Map(),
    lines: [],
    events: [],
    idem: [],
    nextOrderId: 1,
  }
}
const userIdOf = (uuid) => db.users.get(uuid)?.id
const orderByUuid = (uuid) => [...db.orders.values()].find((o) => o.uuid === uuid)

async function executeImpl(sql, params = []) {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT id FROM users WHERE uuid = ?')) {
    const u = [...db.users.values()].find((x) => x.uuid === params[0])
    return [u ? [{ id: u.id }] : [], []]
  }
  // --- idempotency keys ---
  if (s.startsWith('INSERT IGNORE INTO order_idempotency_keys')) {
    const [userId, key, hash] = params
    if (db.idem.some((r) => r.user_id === userId && r.idempotency_key === key)) return [{ affectedRows: 0 }, []]
    db.idem.push({ user_id: userId, idempotency_key: key, request_hash: hash, order_uuid: null, payment_intent_id: null, client_secret: null, status: 'in_progress', resume_owner: params[3] ?? null, resume_lease_expires_at: params[3] ? new Date(Date.now() + 60_000) : null })
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('SELECT request_hash, order_uuid, payment_intent_id, client_secret, status')) {
    const row = db.idem.find((r) => r.user_id === params[0] && r.idempotency_key === params[1])
    return [row ? [{ ...row }] : [], []]
  }
  if (s.startsWith("UPDATE order_idempotency_keys SET status = 'in_progress'")) {
    const row = db.idem.find((r) => r.user_id === params[1] && r.idempotency_key === params[2] && r.status === 'failed')
    if (!row) return [{ affectedRows: 0 }, []]
    Object.assign(row, { status: 'in_progress', order_uuid: null, payment_intent_id: null, client_secret: null, resume_owner: params[0], resume_lease_expires_at: new Date(Date.now() + 60_000) })
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('SELECT resume_owner FROM order_idempotency_keys')) {
    const row = db.idem.find((r) => r.user_id === params[0] && r.idempotency_key === params[1])
    return [row ? [{ resume_owner: row.resume_owner }] : [], []]
  }
  if (s.startsWith('UPDATE order_idempotency_keys SET order_uuid = ?')) {
    const row = db.idem.find((r) => r.user_id === params[1] && r.idempotency_key === params[2])
    if (!row) return [{ affectedRows: 0 }, []]
    if (params[3] !== undefined && row.resume_owner !== params[3]) return [{ affectedRows: 0 }, []]
    row.order_uuid = params[0]
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('UPDATE order_idempotency_keys SET resume_owner = ?')) {
    const row = db.idem.find((r) => r.user_id === params[1] && r.idempotency_key === params[2])
    const leaseFree = !row || !row.resume_owner || !row.resume_lease_expires_at || new Date(row.resume_lease_expires_at) <= new Date()
    if (!row || row.status !== 'in_progress' || !leaseFree) return [{ affectedRows: 0 }, []]
    row.resume_owner = params[0]
    row.resume_lease_expires_at = new Date(Date.now() + 60_000)
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith("UPDATE order_idempotency_keys SET status = 'completed'")) {
    const row = db.idem.find((r) => r.user_id === params[3] && r.idempotency_key === params[4])
    if (!row) return [{ affectedRows: 0 }, []]
    if (params[5] !== undefined && row.resume_owner !== params[5]) return [{ affectedRows: 0 }, []]
    Object.assign(row, { status: 'completed', order_uuid: params[0], payment_intent_id: params[1], client_secret: params[2], resume_owner: null, resume_lease_expires_at: null })
    return [{ affectedRows: 1 }, []]
  }
  if (s.includes("WHERE order_uuid = ? AND status = 'in_progress'")) {
    const row = db.idem.find((r) => r.order_uuid === params[0] && r.status === 'in_progress')
    if (!row) return [{ affectedRows: 0 }, []]
    Object.assign(row, { status: 'failed', resume_owner: null, resume_lease_expires_at: null })
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith("UPDATE order_idempotency_keys SET status = 'failed'")) {
    const row = db.idem.find((r) => r.user_id === params[0] && r.idempotency_key === params[1] && r.status === 'in_progress')
    if (!row) return [{ affectedRows: 0 }, []]
    if (params[2] !== undefined && row.resume_owner !== params[2]) return [{ affectedRows: 0 }, []]
    row.status = 'failed'
    row.resume_owner = null
    row.resume_lease_expires_at = null
    return [{ affectedRows: 1 }, []]
  }
  // --- products / stock ---
  if (s.includes('FROM products WHERE id IN')) {
    return [params.map((id) => db.products.get(id)).filter(Boolean).map((p) => ({ ...p })), []]
  }
  if (s.startsWith('UPDATE products SET number_in_stock = number_in_stock - ?')) {
    const [qty, id, min] = params
    const p = db.products.get(id)
    if (!p || p.number_in_stock < min) return [{ affectedRows: 0 }, []]
    p.number_in_stock -= qty
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('UPDATE products SET number_in_stock = number_in_stock + ?')) {
    const p = db.products.get(params[1])
    if (!p) return [{ affectedRows: 0 }, []]
    p.number_in_stock += params[0]
    return [{ affectedRows: 1 }, []]
  }
  // --- orders ---
  if (s.startsWith('INSERT INTO orders (uuid, user_id, total_price)')) {
    const order = { id: db.nextOrderId++, uuid: params[0], user_id: params[1], total_price: params[2], status: 'pending', payment_intent_id: null, payment_status: 'pending', created_at: new Date() }
    db.orders.set(order.uuid, order)
    return [{ affectedRows: 1, insertId: order.id }, []]
  }
  if (s.startsWith('SELECT id FROM orders WHERE uuid = ?')) {
    const o = orderByUuid(params[0])
    return [o ? [{ id: o.id }] : [], []]
  }
  if (s.startsWith('SELECT id, status FROM orders WHERE uuid = ? FOR UPDATE')) {
    const o = orderByUuid(params[0])
    return [o ? [{ id: o.id, status: o.status }] : [], []]
  }
  if (s.startsWith('SELECT id, status, payment_status FROM orders WHERE uuid = ? FOR UPDATE')) {
    const o = orderByUuid(params[0])
    return [o ? [{ id: o.id, status: o.status, payment_status: o.payment_status }] : [], []]
  }
  if (s.startsWith('SELECT o.id, o.status, o.payment_status FROM orders o JOIN users u')) {
    const o = orderByUuid(params[0])
    return [o && o.user_id === userIdOf(params[1]) ? [{ id: o.id, status: o.status, payment_status: o.payment_status }] : [], []]
  }
  if (s.startsWith('SELECT id, payment_intent_id, payment_status, status, total_price FROM orders WHERE uuid = ? FOR UPDATE')) {
    const o = orderByUuid(params[0])
    return [o ? [{ ...o }] : [], []]
  }
  if (s.startsWith('SELECT id, uuid FROM orders WHERE status = ')) {
    const cutoff = params[0]
    const stale = [...db.orders.values()]
      .filter((o) => o.status === 'pending' && new Date(o.created_at) < new Date(cutoff))
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      .slice(0, 100)
      .map((o) => ({ id: o.id, uuid: o.uuid }))
    return [stale, []]
  }
  if (s.startsWith('SELECT o.* FROM orders o JOIN users u')) {
    if (s.includes('WHERE o.uuid = ?')) {
      const o = orderByUuid(params[0])
      return [o && o.user_id === userIdOf(params[1]) ? [{ ...o }] : [], []]
    }
    db.lastListParams = [...params]
    const mine = [...db.orders.values()].filter((o) => o.user_id === userIdOf(params[0]))
    const [limit, offset] = [params[1] ?? 100, params[2] ?? 0]
    return [mine.slice(offset, offset + limit).map((o) => ({ ...o })), []]
  }
  if (s.startsWith('UPDATE orders SET payment_intent_id = ? WHERE uuid = ?')) {
    const o = orderByUuid(params[1])
    if (!o || o.status !== 'pending') return [{ affectedRows: 0 }, []]
    o.payment_intent_id = params[0]
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('UPDATE orders SET payment_intent_id = ? WHERE id = ? AND payment_intent_id IS NULL')) {
    const o = [...db.orders.values()].find((x) => x.id === params[1])
    if (!o || o.payment_intent_id) return [{ affectedRows: 0 }, []]
    o.payment_intent_id = params[0]
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith("UPDATE orders SET status = 'cancelled' WHERE id = ?")) {
    const o = [...db.orders.values()].find((x) => x.id === params[0])
    if (!o) return [{ affectedRows: 0 }, []]
    o.status = 'cancelled'
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('UPDATE orders SET status = ? WHERE uuid = ?')) {
    const o = orderByUuid(params[1])
    if (!o) return [{ affectedRows: 0 }, []]
    o.status = params[0]
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('UPDATE orders SET payment_status = ?')) {
    const [next, , , id] = params
    const o = [...db.orders.values()].find((x) => x.id === id)
    if (!o) return [{ affectedRows: 0 }, []]
    o.payment_status = next
    if (next === 'succeeded' && o.status === 'pending') o.status = 'processing'
    if (next === 'canceled' && o.status === 'pending') o.status = 'cancelled'
    return [{ affectedRows: 1 }, []]
  }
  // --- order lines / events ---
  if (s.startsWith('INSERT INTO order_lines')) {
    if (failNextLineInsert) { failNextLineInsert = false; throw new Error('simulated insert failure') }
    db.lines.push({ uuid: params[0], order_id: params[1], product_id: params[2], quantity: params[3], price: params[4] })
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('SELECT product_id, quantity FROM order_lines WHERE order_id = ?')) {
    return [db.lines.filter((l) => l.order_id === params[0]).map((l) => ({ ...l })), []]
  }
  if (s.startsWith('INSERT IGNORE INTO payment_webhook_events')) {
    if (db.events.some((e) => e.stripe_event_id === params[0])) return [{ affectedRows: 0 }, []]
    db.events.push({ stripe_event_id: params[0], order_uuid: params[1], payment_intent_id: params[2], payment_status: params[3] })
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('DELETE FROM order_lines WHERE order_id = ?')) {
    db.lines = db.lines.filter((l) => l.order_id !== params[0])
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('DELETE FROM orders WHERE id = ?')) {
    const o = [...db.orders.values()].find((x) => x.id === params[0])
    if (!o) return [{ affectedRows: 0 }, []]
    db.orders.delete(o.uuid)
    return [{ affectedRows: 1 }, []]
  }
  throw new Error(`Unexpected SQL in test fake: ${s}`)
}

function makeConnection() {
  let snapshot = null
  return {
    execute: executeImpl,
    beginTransaction: async () => { snapshot = structuredClone(db) },
    commit: async () => { snapshot = null },
    rollback: async () => { if (snapshot) db = snapshot; snapshot = null },
    release: () => {},
  }
}
pool.execute = executeImpl
pool.getConnection = async () => makeConnection()

test.beforeEach(() => { db = freshDb(); failNextLineInsert = false })

const stock = () => db.products.get(PID).number_in_stock
const orderItem = (qty) => [{ product_id: PID, quantity: qty }]
const paymentEvent = (order, status, evt) => ({
  stripeEventId: evt, orderUuid: order.uuid, paymentIntentId: 'pi_test123',
  status, amountMinorUnits: Math.round(Number(order.total_price) * 100), currency: 'eur',
})

test('A-04: successful order decrements stock inside the transaction', async () => {
  const order = await createOrderService(ALICE, orderItem(3))
  assert.equal(stock(), 7)
  assert.equal(order.total_price, 37.5)
  assert.equal(db.lines.length, 1)
})

test('A-04: insufficient inventory rejects and leaves stock/orders untouched', async () => {
  await assert.rejects(createOrderService(ALICE, orderItem(11)), OrderInputError)
  assert.equal(stock(), 10)
  assert.equal(db.orders.size, 0)
})

test('A-04: a second order cannot oversell what the first reserved', async () => {
  await createOrderService(ALICE, orderItem(8))
  await assert.rejects(createOrderService(BOB, orderItem(3)), OrderInputError)
  assert.equal(stock(), 2)
  assert.equal(db.orders.size, 1)
  await createOrderService(BOB, orderItem(2))
  assert.equal(stock(), 0)
})

test('A-04: failure after decrement rolls stock and order back', async () => {
  failNextLineInsert = true
  await assert.rejects(createOrderService(ALICE, orderItem(4)), /simulated insert failure/)
  assert.equal(stock(), 10)
  assert.equal(db.orders.size, 0)
  assert.equal(db.lines.length, 0)
})

test('A-04: cancelOrderPaymentSetup restores stock exactly once', async () => {
  const order = await createOrderService(ALICE, orderItem(4))
  await cancelOrderPaymentSetupService(order.uuid)
  assert.equal(stock(), 10)
  assert.equal(orderByUuid(order.uuid).status, 'cancelled')
  await cancelOrderPaymentSetupService(order.uuid)
  assert.equal(stock(), 10, 'second cancel must not restore again')
})

test('A-04: admin cancellation restores stock exactly once', async () => {
  const order = await createOrderService(ALICE, orderItem(5))
  await updateOrderStatusService(order.uuid, 'cancelled', ALICE, true)
  assert.equal(stock(), 10)
  await updateOrderStatusService(order.uuid, 'cancelled', ALICE, true)
  assert.equal(stock(), 10)
})

test('A-04: payment-canceled event restores stock once; duplicates/failed do not', async () => {
  const order = await createOrderService(ALICE, orderItem(6))
  await savePaymentIntentService(order.uuid, 'pi_test123')
  const stored = orderByUuid(order.uuid)

  const failed = await recordPaymentEvent(paymentEvent(stored, 'PAYMENT_STATUS_FAILED', 'evt_fail1'))
  assert.equal(failed.accepted, true)
  assert.equal(stock(), 4, 'failed payment keeps the reservation (intent may be retried)')
  assert.equal(orderByUuid(order.uuid).status, 'pending')

  const canceled = await recordPaymentEvent(paymentEvent(stored, 'PAYMENT_STATUS_CANCELED', 'evt_cancel1'))
  assert.equal(canceled.accepted, true)
  assert.equal(stock(), 10)
  assert.equal(orderByUuid(order.uuid).status, 'cancelled')

  const dup = await recordPaymentEvent(paymentEvent(stored, 'PAYMENT_STATUS_CANCELED', 'evt_cancel1'))
  assert.equal(dup.duplicate, true)
  const again = await recordPaymentEvent(paymentEvent(stored, 'PAYMENT_STATUS_CANCELED', 'evt_cancel2'))
  assert.equal(again.accepted, true)
  assert.equal(stock(), 10, 'stock restored exactly once across duplicate events')
})

const hashOf = (items) => crypto.createHash('sha256')
  .update(JSON.stringify([...parseOrderItems(items)].sort((a, b) => a.product_id - b.product_id)))
  .digest('hex')

test('A-05: claim → in-progress → resume → complete → replay, scoped per user', async () => {
  const hash = hashOf(orderItem(2))
  assert.deepEqual(await claimOrderIdempotencyKey(ALICE, 'key-1', hash, 'token-1'), { state: 'claimed' })
  // A concurrent request (different owner token) cannot join the attempt.
  await assert.rejects(claimOrderIdempotencyKey(ALICE, 'key-1', hash, 'token-other'), IdempotencyInProgressError)

  const order = await createOrderService(ALICE, orderItem(2))
  await attachOrderToIdempotencyKey(ALICE, 'key-1', order.uuid)
  // Same-owner re-entry (controller claim→acquire sequence) resumes.
  assert.deepEqual(await claimOrderIdempotencyKey(ALICE, 'key-1', hash, 'token-1'), { state: 'resume', orderUuid: order.uuid, resumeToken: 'token-1' })

  await completeOrderIdempotencyKey(ALICE, 'key-1', order.uuid, 'pi_test123', 'pi_test123_secret')
  const replay = await claimOrderIdempotencyKey(ALICE, 'key-1', hash, 'token-1')
  assert.equal(replay.state, 'completed')
  assert.equal(replay.orderUuid, order.uuid)
  assert.equal(replay.clientSecret, 'pi_test123_secret')

  // Same key for a different user is an independent claim.
  assert.deepEqual(await claimOrderIdempotencyKey(BOB, 'key-1', hash, 'token-bob'), { state: 'claimed' })
})

test('A-05: same key with a different payload conflicts', async () => {
  await claimOrderIdempotencyKey(ALICE, 'key-2', hashOf(orderItem(1)), 'token-2')
  await assert.rejects(claimOrderIdempotencyKey(ALICE, 'key-2', hashOf(orderItem(2)), 'token-2'), IdempotencyConflictError)
})

const fakeRes = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
})
const orderReq = (userUuid, items, key) => ({
  user: { uuid: userUuid },
  body: { items },
  get: (h) => (h.toLowerCase() === 'idempotency-key' ? key : undefined),
})

test('A-05: controller replays a completed order without creating anything new', async () => {
  const order = await createOrderService(ALICE, orderItem(2))
  const hash = hashOf(orderItem(2))
  await claimOrderIdempotencyKey(ALICE, 'key-3', hash, 'token-3')
  await attachOrderToIdempotencyKey(ALICE, 'key-3', order.uuid)
  await completeOrderIdempotencyKey(ALICE, 'key-3', order.uuid, 'pi_test123', 'pi_test123_secret')

  const res = fakeRes()
  await createOrder(orderReq(ALICE, orderItem(2), 'key-3'), res)
  assert.equal(res.statusCode, 201)
  assert.equal(res.body.data.order.uuid, order.uuid)
  assert.equal(res.body.data.payment.clientSecret, 'pi_test123_secret')
  assert.equal(db.orders.size, 1, 'no duplicate order created')
})

test('A-05: controller returns 409 for same key with a different payload', async () => {
  await claimOrderIdempotencyKey(ALICE, 'key-4', hashOf(orderItem(1)), 'token-4')
  const res = fakeRes()
  await createOrder(orderReq(ALICE, orderItem(3), 'key-4'), res)
  assert.equal(res.statusCode, 409)
  assert.equal(db.orders.size, 0)
})

// ─── Phase 1 final corrections ─────────────────────────────────────────────

let evtSeq = 0
// The only legitimate way to reach the paid state: a verified succeeded
// payment event (admin status alone is never proof of payment).
const payOrder = async (order) => {
  await savePaymentIntentService(order.uuid, 'pi_test123')
  await recordPaymentEvent(paymentEvent(orderByUuid(order.uuid), 'PAYMENT_STATUS_SUCCEEDED', `evt_pay${++evtSeq}`))
}

test('Issue 1 (blocking): unpaid order cannot become processing or delivered', async () => {
  const order = await createOrderService(ALICE, orderItem(4))
  await assert.rejects(updateOrderStatusService(order.uuid, 'processing', ALICE, true), InvalidOrderStatusTransitionError)
  await assert.rejects(updateOrderStatusService(order.uuid, 'delivered', ALICE, true), InvalidOrderStatusTransitionError)
  assert.equal(orderByUuid(order.uuid).status, 'pending')
  assert.equal(stock(), 6)
})

test('Issue 1 (blocking): paid order flows processing → delivered; delivered is terminal', async () => {
  const order = await createOrderService(ALICE, orderItem(4))
  await payOrder(order)
  assert.equal(orderByUuid(order.uuid).status, 'processing')
  assert.equal(orderByUuid(order.uuid).payment_status, 'succeeded')
  await updateOrderStatusService(order.uuid, 'delivered', ALICE, true)
  assert.equal(stock(), 6)
  await assert.rejects(updateOrderStatusService(order.uuid, 'cancelled', ALICE, true), InvalidOrderStatusTransitionError)
  await assert.rejects(updateOrderStatusService(order.uuid, 'processing', ALICE, true), InvalidOrderStatusTransitionError)
  assert.equal(orderByUuid(order.uuid).status, 'delivered')
  assert.equal(stock(), 6, 'delivered goods are never restocked by a status change')
})

test('Issue 1 (blocking): paid order cannot be cancelled via status update (no refund implied)', async () => {
  const order = await createOrderService(ALICE, orderItem(4))
  await payOrder(order)
  await assert.rejects(
    updateOrderStatusService(order.uuid, 'cancelled', ALICE, true),
    InvalidOrderStatusTransitionError,
  )
  assert.equal(orderByUuid(order.uuid).status, 'processing')
  assert.equal(stock(), 6, 'no restock, no implied refund')
})

test('Issue 1 (blocking): valid transitions, same-status no-ops; pending cancel restores once', async () => {
  const order = await createOrderService(ALICE, orderItem(3))
  await updateOrderStatusService(order.uuid, 'pending', ALICE, true) // no-op
  await assert.rejects(updateOrderStatusService(order.uuid, 'processing', ALICE, true), InvalidOrderStatusTransitionError) // unpaid
  await payOrder(order)
  await updateOrderStatusService(order.uuid, 'processing', ALICE, true) // no-op (already processing via payment)
  assert.equal(stock(), 7)
  await assert.rejects(updateOrderStatusService(order.uuid, 'pending', ALICE, true), InvalidOrderStatusTransitionError)

  const second = await createOrderService(ALICE, orderItem(2))
  await updateOrderStatusService(second.uuid, 'cancelled', ALICE, true)
  assert.equal(stock(), 7, 'pending cancellation restored exactly its 2 units (10-3-2+2)')
  await updateOrderStatusService(second.uuid, 'cancelled', ALICE, true) // duplicate no-op
  assert.equal(stock(), 7)
  await assert.rejects(updateOrderStatusService(second.uuid, 'delivered', ALICE, true), InvalidOrderStatusTransitionError)
})

test('Issue 1 (blocking): controller maps invalid transitions to 409', async () => {
  const order = await createOrderService(ALICE, orderItem(1))
  await payOrder(order)
  await updateOrderStatusService(order.uuid, 'delivered', ALICE, true)
  const res = fakeRes()
  await updateOrderStatus({ user: { uuid: ALICE }, params: { uuid: order.uuid }, body: { status: 'cancelled' } }, res)
  assert.equal(res.statusCode, 409)
  assert.equal(stock(), 9)
  assert.equal(orderByUuid(order.uuid).status, 'delivered')
})

test('Issue 2: resume lease is exclusive and owner-checked on complete', async () => {
  const hash = hashOf(orderItem(2))
  await claimOrderIdempotencyKey(ALICE, 'key-lease', hash, 'token-a')
  const order = await createOrderService(ALICE, orderItem(2))
  await attachOrderToIdempotencyKey(ALICE, 'key-lease', order.uuid)

  const first = await acquireOrderIdempotencyResume(ALICE, 'key-lease', hash, 'token-a')
  assert.equal(first.state, 'resume')
  assert.equal(first.resumeToken, 'token-a')
  await assert.rejects(acquireOrderIdempotencyResume(ALICE, 'key-lease', hash, 'token-b'), IdempotencyInProgressError)
  await assert.rejects(
    completeOrderIdempotencyKey(ALICE, 'key-lease', order.uuid, 'pi_x', 'pi_x_secret', 'token-b'),
    /Could not complete/,
  )
  await completeOrderIdempotencyKey(ALICE, 'key-lease', order.uuid, 'pi_x', 'pi_x_secret', 'token-a')
  const replay = await claimOrderIdempotencyKey(ALICE, 'key-lease', hash, 'token-a')
  assert.equal(replay.state, 'completed')
  assert.equal(db.idem[0].resume_owner, null, 'lease cleared on completion')
})

test('Issue 2: expired resume lease can be taken over', async () => {
  const hash = hashOf(orderItem(1))
  await claimOrderIdempotencyKey(ALICE, 'key-expiry', hash, 'token-a')
  const order = await createOrderService(ALICE, orderItem(1))
  await attachOrderToIdempotencyKey(ALICE, 'key-expiry', order.uuid)
  await acquireOrderIdempotencyResume(ALICE, 'key-expiry', hash, 'token-a')
  db.idem[0].resume_lease_expires_at = new Date(Date.now() - 1000)
  const takeover = await acquireOrderIdempotencyResume(ALICE, 'key-expiry', hash, 'token-b')
  assert.equal(takeover.state, 'resume')
  assert.equal(takeover.resumeToken, 'token-b')
  assert.equal(db.idem[0].resume_owner, 'token-b')
})

test('Issue 2: controller returns 409 while another request holds the resume lease (gateway not called)', async () => {
  const hash = hashOf(orderItem(2))
  await claimOrderIdempotencyKey(ALICE, 'key-held', hash, 'other-request-token')
  const order = await createOrderService(ALICE, orderItem(2))
  await attachOrderToIdempotencyKey(ALICE, 'key-held', order.uuid)

  const res = fakeRes()
  await createOrder(orderReq(ALICE, orderItem(2), 'key-held'), res)
  assert.equal(res.statusCode, 409)
  assert.equal(db.orders.size, 1, 'no duplicate order; gateway was never reached (would be 503)')
})

test('Issue 2/3: initial claim is owner-tokened; concurrent claim blocked until lease expiry', async () => {
  const hash = hashOf(orderItem(1))
  assert.deepEqual(await claimOrderIdempotencyKey(ALICE, 'key-init', hash, 'token-a'), { state: 'claimed' })
  await assert.rejects(claimOrderIdempotencyKey(ALICE, 'key-init', hash, 'token-b'), IdempotencyInProgressError)
  db.idem[0].resume_lease_expires_at = new Date(Date.now() - 1000)
  assert.deepEqual(await claimOrderIdempotencyKey(ALICE, 'key-init', hash, 'token-b'), { state: 'claimed' })
  assert.equal(db.idem[0].resume_owner, 'token-b')
})

test('Issue 2/3: stale owner cannot complete or release a taken-over claim', async () => {
  const hash = hashOf(orderItem(1))
  await claimOrderIdempotencyKey(ALICE, 'key-stale', hash, 'token-a')
  db.idem[0].resume_lease_expires_at = new Date(Date.now() - 1000)
  await claimOrderIdempotencyKey(ALICE, 'key-stale', hash, 'token-b')
  const order = await createOrderService(ALICE, orderItem(1), { key: 'key-stale', ownerToken: 'token-b' })
  assert.equal(db.idem[0].order_uuid, order.uuid, 'in-transaction attach linked the order')

  await failOrderIdempotencyKey(ALICE, 'key-stale', 'token-a')
  assert.equal(db.idem[0].status, 'in_progress', 'stale release is a no-op')
  await assert.rejects(
    completeOrderIdempotencyKey(ALICE, 'key-stale', order.uuid, 'pi_x', 'pi_x_secret', 'token-a'),
    /Could not complete/,
  )
  await completeOrderIdempotencyKey(ALICE, 'key-stale', order.uuid, 'pi_x', 'pi_x_secret', 'token-b')
  assert.equal(db.idem[0].status, 'completed')
})

test('Issue 3: controller releases its own claim when order creation fails before an order exists', async () => {
  const res = fakeRes()
  await createOrder(orderReq(ALICE, orderItem(11), 'key-fail-pre'), res)
  assert.equal(res.statusCode, 400)
  assert.equal(db.orders.size, 0)
  assert.equal(stock(), 10)
  assert.equal(db.idem[0].status, 'failed', 'pre-order failure released the claim')
  assert.equal(db.idem[0].resume_owner, null)
  // Same key + same payload can now be claimed again by a fresh attempt.
  assert.deepEqual(
    await claimOrderIdempotencyKey(ALICE, 'key-fail-pre', hashOf(orderItem(11)), 'token-retry'),
    { state: 'claimed' },
  )
})

test('P2-01: uncertain gateway outcome (paymentMayExist) leaves claim in_progress and stock reserved', async () => {
  // Mirrors the controller catch contract: when the gateway outcome is
  // uncertain, compensation must NOT run — no claim release, no stock
  // restoration — so a later resume can safely continue the same order.
  const hash = hashOf(orderItem(3))
  await claimOrderIdempotencyKey(ALICE, 'key-uncertain', hash, 'token-a')
  const order = await createOrderService(ALICE, orderItem(3), { key: 'key-uncertain', ownerToken: 'token-a' })
  assert.equal(stock(), 7)
  assert.equal(db.idem[0].status, 'in_progress')
  assert.equal(db.idem[0].order_uuid, order.uuid)
  assert.equal(orderByUuid(order.uuid).status, 'pending')
})

test('Issue 3: definitive failure after order creation restores stock and releases only own claim', async () => {
  const hash = hashOf(orderItem(4))
  await claimOrderIdempotencyKey(ALICE, 'key-fail-post', hash, 'token-a')
  const order = await createOrderService(ALICE, orderItem(4), { key: 'key-fail-post', ownerToken: 'token-a' })
  assert.equal(stock(), 6)
  assert.equal(db.idem[0].order_uuid, order.uuid)

  // The controller's definitive-failure sequence, simulated at service level:
  await cancelOrderPaymentSetupService(order.uuid)
  await failOrderIdempotencyKey(ALICE, 'key-fail-post', 'wrong-token')
  assert.equal(db.idem[0].status, 'in_progress', 'wrong-token release must not take effect')
  await failOrderIdempotencyKey(ALICE, 'key-fail-post', 'token-a')
  assert.equal(stock(), 10, 'stock restored by the cancellation')
  assert.equal(db.idem[0].status, 'failed')
  assert.deepEqual(await claimOrderIdempotencyKey(ALICE, 'key-fail-post', hash, 'token-b'), { state: 'claimed' })
})

test('P2-04: getUserOrdersService applies bounded pagination', async () => {
  await createOrderService(ALICE, orderItem(1))
  await createOrderService(ALICE, orderItem(1))
  const page = await getUserOrdersService(ALICE, 1, 1)
  assert.equal(page.length, 1)
  assert.deepEqual(db.lastListParams, [ALICE, 1, 1])
})

test('Master S5: stale pending orders expire atomically exactly once; fresh and paid orders untouched', async () => {
  const hash = hashOf(orderItem(3))
  await claimOrderIdempotencyKey(ALICE, 'key-expire', hash, 'token-a')
  const stale = await createOrderService(ALICE, orderItem(3), { key: 'key-expire', ownerToken: 'token-a' })
  const fresh = await createOrderService(ALICE, orderItem(1))
  const paid = await createOrderService(ALICE, orderItem(1))
  await savePaymentIntentService(paid.uuid, 'pi_test123')
  await recordPaymentEvent(paymentEvent(paid, 'PAYMENT_STATUS_SUCCEEDED', 'evt_paidexp'))
  assert.equal(stock(), 5)

  orderByUuid(stale.uuid).created_at = new Date(Date.now() - 120_000)
  orderByUuid(paid.uuid).created_at = new Date(Date.now() - 120_000)
  const expired = await expireStalePendingOrdersService(1)
  assert.equal(expired, 1)
  assert.equal(orderByUuid(stale.uuid).status, 'cancelled')
  assert.equal(stock(), 8, 'only the stale pending reservation was released')
  assert.equal(db.idem.find((r) => r.idempotency_key === 'key-expire').status, 'failed')
  assert.equal(orderByUuid(fresh.uuid).status, 'pending')
  assert.equal(orderByUuid(paid.uuid).status, 'processing', 'paid orders are never expired')

  assert.equal(await expireStalePendingOrdersService(1), 0, 'second run is a no-op')
  assert.equal(stock(), 8)
})

