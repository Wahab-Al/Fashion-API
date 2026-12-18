import pool from '../../config/database/db'

export const up = async (): Promise<void> => {
  const [columns] = await pool.execute("SHOW COLUMNS FROM orders LIKE 'payment_status'")
  if ((columns as unknown[]).length === 0) {
    await pool.execute("ALTER TABLE orders ADD COLUMN payment_status ENUM('pending','succeeded','failed','canceled') NOT NULL DEFAULT 'pending'")
  }
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS payment_webhook_events (
      stripe_event_id VARCHAR(255) PRIMARY KEY,
      order_uuid VARCHAR(36) NOT NULL,
      payment_intent_id VARCHAR(255) NOT NULL,
      payment_status ENUM('pending','succeeded','failed','canceled') NOT NULL,
      received_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_payment_webhook_order (order_uuid)
    ) ENGINE=InnoDB
  `)
}

export const down = async (): Promise<void> => {
  await pool.execute('DROP TABLE IF EXISTS payment_webhook_events')
  const [columns] = await pool.execute("SHOW COLUMNS FROM orders LIKE 'payment_status'")
  if ((columns as unknown[]).length > 0) await pool.execute('ALTER TABLE orders DROP COLUMN payment_status')
}
