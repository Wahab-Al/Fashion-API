import pool from '../../config/database/db'

// Phase 1 final corrections (Issue 2): additive migration adding an
// exclusive-resume lease to order_idempotency_keys. Separate from 012 so
// databases that already applied 012 (startup runs migrations) gain the
// columns; no existing columns/data are touched.
export const up = async (): Promise<void> => {
  const [ownerColumns] = await pool.execute("SHOW COLUMNS FROM order_idempotency_keys LIKE 'resume_owner'")
  if ((ownerColumns as unknown[]).length === 0) {
    await pool.execute('ALTER TABLE order_idempotency_keys ADD COLUMN resume_owner VARCHAR(64) NULL')
  }
  const [leaseColumns] = await pool.execute("SHOW COLUMNS FROM order_idempotency_keys LIKE 'resume_lease_expires_at'")
  if ((leaseColumns as unknown[]).length === 0) {
    await pool.execute('ALTER TABLE order_idempotency_keys ADD COLUMN resume_lease_expires_at TIMESTAMP NULL')
  }
}

export const down = async (): Promise<void> => {
  const [leaseColumns] = await pool.execute("SHOW COLUMNS FROM order_idempotency_keys LIKE 'resume_lease_expires_at'")
  if ((leaseColumns as unknown[]).length > 0) {
    await pool.execute('ALTER TABLE order_idempotency_keys DROP COLUMN resume_lease_expires_at')
  }
  const [ownerColumns] = await pool.execute("SHOW COLUMNS FROM order_idempotency_keys LIKE 'resume_owner'")
  if ((ownerColumns as unknown[]).length > 0) {
    await pool.execute('ALTER TABLE order_idempotency_keys DROP COLUMN resume_owner')
  }
}
