import pool from '../../config/database/db'
import { ResultSetHeader, RowDataPacket } from 'mysql2'

const statusMap: Record<string, 'pending' | 'succeeded' | 'failed' | 'canceled'> = {
  PAYMENT_STATUS_PENDING: 'pending',
  PAYMENT_STATUS_SUCCEEDED: 'succeeded',
  PAYMENT_STATUS_FAILED: 'failed',
  PAYMENT_STATUS_CANCELED: 'canceled',
}

export class PaymentEventInputError extends Error {}
export class PaymentEventOrderMismatchError extends Error {}

export const recordPaymentEvent = async (event: {
  stripeEventId: string; orderUuid: string; paymentIntentId: string; status: string; amountMinorUnits: number; currency: string
}): Promise<{ accepted: boolean; duplicate: boolean }> => {
  const status = statusMap[event.status]
  if (!status || !/^evt_[A-Za-z0-9]+$/.test(event.stripeEventId)
    || !/^pi_[A-Za-z0-9]+$/.test(event.paymentIntentId)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.orderUuid)
    || !Number.isSafeInteger(event.amountMinorUnits) || event.amountMinorUnits < 1
    || event.currency?.toLowerCase() !== 'eur') throw new PaymentEventInputError('Invalid payment event')

  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<RowDataPacket[]>(
      'SELECT id, payment_intent_id, payment_status, status, total_price FROM orders WHERE uuid = ? FOR UPDATE', [event.orderUuid],
    )
    const order = rows[0]
    if (!order || Math.round(Number(order.total_price) * 100) !== event.amountMinorUnits) {
      throw new PaymentEventOrderMismatchError('Payment event does not match an order')
    }
    if (order.payment_intent_id && order.payment_intent_id !== event.paymentIntentId) {
      throw new PaymentEventOrderMismatchError('Payment event does not match the stored payment intent')
    }
    if (!order.payment_intent_id && order.status !== 'pending') {
      throw new PaymentEventOrderMismatchError('Payment event cannot be linked to a non-pending order')
    }
    if (!order.payment_intent_id) {
      await connection.execute<ResultSetHeader>(
        'UPDATE orders SET payment_intent_id = ? WHERE id = ? AND payment_intent_id IS NULL', [event.paymentIntentId, order.id],
      )
    }

    const [insert] = await connection.execute<ResultSetHeader>(
      'INSERT IGNORE INTO payment_webhook_events (stripe_event_id, order_uuid, payment_intent_id, payment_status) VALUES (?, ?, ?, ?)',
      [event.stripeEventId, event.orderUuid, event.paymentIntentId, status],
    )
    if (insert.affectedRows === 0) {
      await connection.commit()
      return { accepted: true, duplicate: true }
    }

    const current = order.payment_status as string
    // Succeeded/canceled are terminal. Failed may transition to pending/succeeded if Stripe retries the same intent.
    const next = current === 'succeeded' || current === 'canceled' ? current : status
    await connection.execute<ResultSetHeader>(
      `UPDATE orders SET payment_status = ?,
        status = CASE
          WHEN ? = 'succeeded' AND status = 'pending' THEN 'processing'
          WHEN ? = 'canceled' AND status = 'pending' THEN 'cancelled'
          ELSE status
        END
       WHERE id = ?`, [next, next, next, order.id],
    )
    await connection.commit()
    return { accepted: true, duplicate: false }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}
