import pool from '../../config/database/db'

// Phase 1 (A-05): additive migration — new table only, no changes to
// existing tables. Backs safe order-creation idempotency: at most one row
// per (user, Idempotency-Key), enforced by the UNIQUE key below.
export const up = async (): Promise<void> => {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS order_idempotency_keys (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      idempotency_key VARCHAR(255) NOT NULL,
      request_hash CHAR(64) NOT NULL,
      order_uuid VARCHAR(36) NULL,
      payment_intent_id VARCHAR(255) NULL,
      client_secret VARCHAR(255) NULL,
      status ENUM('in_progress', 'completed', 'failed') NOT NULL DEFAULT 'in_progress',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_order_idempotency_user_key (user_id, idempotency_key),
      UNIQUE KEY uq_order_idempotency_order (order_uuid),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `)
}

export const down = async (): Promise<void> => {
  await pool.execute('DROP TABLE IF EXISTS order_idempotency_keys')
}
