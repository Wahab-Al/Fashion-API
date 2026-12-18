import pool from '../../config/database/db'
import { IOrder } from '../../interfaces/IOrder'
import { RowDataPacket, ResultSetHeader } from 'mysql2'
import { v7 as uuidv7 } from 'uuid'
import { parseOrderItems, OrderInputError } from './orderInput'




// Get all Orders
export const getUserOrdersService = async (userUuid: string): Promise<IOrder[]> => {
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT o.* FROM orders o 
    JOIN users u ON o.user_id = u.id 
    WHERE u.uuid = ?`, 
    [userUuid]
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
export const createOrderService = async (userUuid: string, input: unknown)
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
    await connection.execute<ResultSetHeader>(
      'INSERT INTO orders (uuid, user_id, total_price) VALUES (?, ?, ?)',
      [orderUuid, userId, amount_minor_units / 100],
    )
    const [orderRows] = await connection.execute<RowDataPacket[]>('SELECT id FROM orders WHERE uuid = ?', [orderUuid])
    const orderId = orderRows[0]?.id
    if (!orderId) throw new Error('Order insertion verification failed')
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



export const cancelOrderPaymentSetupService = async (orderUuid: string): Promise<void> => {
  await pool.execute<ResultSetHeader>(
    "UPDATE orders SET status = 'cancelled' WHERE uuid = ? AND status = 'pending'",
    [orderUuid],
  )
}


// Update Order infos
export const updateOrderStatusService = async (uuid: string, status: string, userUuid: string, admin = false): Promise<void> => {
  const [orderRows] = await pool.execute<RowDataPacket[]>(admin
    ? 'SELECT id FROM orders WHERE uuid = ?'
    : `SELECT o.id FROM orders o JOIN users u ON o.user_id = u.id WHERE o.uuid = ? AND u.uuid = ?`,
    admin ? [uuid] : [uuid, userUuid],
  )

  if (orderRows.length === 0) {
    throw new Error('Unauthorized or Order not found')
  }

  const [result] = await pool.execute<ResultSetHeader>(
    'UPDATE orders SET status = ? WHERE uuid = ?', 
    [status, uuid]
  )

  if (result.affectedRows === 0) {
    throw new Error('Status update failed')
  }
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
