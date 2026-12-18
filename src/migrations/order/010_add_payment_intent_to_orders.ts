import pool from '../../config/database/db'
export const up = async (): Promise<void> => {
  const [columns] = await pool.execute("SHOW COLUMNS FROM orders LIKE 'payment_intent_id'")
  if ((columns as unknown[]).length === 0) await pool.execute('ALTER TABLE orders ADD COLUMN payment_intent_id VARCHAR(255) NULL UNIQUE')
}
export const down = async (): Promise<void> => {
  const [columns] = await pool.execute("SHOW COLUMNS FROM orders LIKE 'payment_intent_id'")
  if ((columns as unknown[]).length > 0) await pool.execute('ALTER TABLE orders DROP COLUMN payment_intent_id')
}
