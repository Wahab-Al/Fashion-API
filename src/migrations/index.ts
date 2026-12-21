import pool from '../config/database/db'
import { logger } from '../config/logger'
import { up as upUsers, down as downUsers } from './user/001_create_users_table'
import { up as upCategories, down as downCategories } from './category/002_create_categories_table'
import { up as upProducts, down as downProducts } from './product/003_create_products_table'
import { up as upOrders, down as downOrders } from './order/004_create_orders_table'
import { up as upOrderLines, down as downOrderLines } from './orderLine/005_create_order_lines_table'
import { up as upAddress, down as downAddress } from './Address/006_create_address_table'
import { up as upToken, down as downToken } from './token/007_create_token_table'
import { up as upCart, down as downCart } from './cart/008_create_carts_table'
import { up as upCartItem, down as downCartItem } from './cartItem/009_create_cartIems_table'
import { up as upPaymentIntent } from './order/010_add_payment_intent_to_orders'
import { up as upPaymentStatusEvents } from './order/011_add_payment_status_events'
import { up as upOrderIdempotencyKeys, down as downOrderIdempotencyKeys } from './order/012_create_order_idempotency_keys'
import { up as upIdempotencyResumeLease, down as downIdempotencyResumeLease } from './order/013_add_idempotency_resume_lease'
import { up as upPerformanceIndexes, down as downPerformanceIndexes } from './product/014_add_performance_indexes'
import { up as upProductImageReferencesToWebp } from './product/015_update_product_image_references_to_webp'

const MIGRATIONS: Array<{ name: string; up: () => Promise<void> }> = [
  { name: '001_create_users_table', up: upUsers },
  { name: '002_create_categories_table', up: upCategories },
  { name: '003_create_products_table', up: upProducts },
  { name: '004_create_orders_table', up: upOrders },
  { name: '010_add_payment_intent_to_orders', up: upPaymentIntent },
  { name: '011_add_payment_status_events', up: upPaymentStatusEvents },
  { name: '005_create_order_lines_table', up: upOrderLines },
  { name: '006_create_address_table', up: upAddress },
  { name: '007_create_token_table', up: upToken },
  { name: '008_create_carts_table', up: upCart },
  { name: '009_create_cart_items_table', up: upCartItem },
  { name: '012_create_order_idempotency_keys', up: upOrderIdempotencyKeys },
  { name: '013_add_idempotency_resume_lease', up: upIdempotencyResumeLease },
  { name: '014_add_performance_indexes', up: upPerformanceIndexes },
  { name: '015_update_product_image_references_to_webp', up: upProductImageReferencesToWebp },
]

const LEDGER_DDL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(255) PRIMARY KEY,
    executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB
`

/**
 * Applies pending migrations exactly once (P2-05).
 * - A MySQL advisory lock (GET_LOCK on a dedicated connection) serializes
 *   concurrent instance startups so migrations cannot race.
 * - schema_migrations records applied names; already-recorded migrations
 *   are skipped. Existing deployments have an empty ledger on first run:
 *   the (idempotent) ups re-execute harmlessly and are then recorded —
 *   no destructive or data-changing re-run occurs.
 */
export const runMigrations = async (): Promise<void> => {
  const connection = await pool.getConnection()
  try {
    const [lockRows] = await connection.execute('SELECT GET_LOCK(?, 30) AS locked', ['fashion_migrations']) as [Array<{ locked: unknown }>, unknown]
    if (Number(lockRows[0]?.locked) !== 1) {
      throw new Error('Could not acquire migration lock')
    }
    try {
      await connection.execute(LEDGER_DDL)
      const [recorded] = await connection.execute('SELECT name FROM schema_migrations') as [Array<{ name: string }>, unknown]
      const applied = new Set(recorded.map((row) => row.name))
      for (const migration of MIGRATIONS) {
        if (applied.has(migration.name)) continue
        await migration.up()
        await connection.execute('INSERT IGNORE INTO schema_migrations (name) VALUES (?)', [migration.name])
      }
      logger.info({ event: 'migrations_up_completed' }, 'All UP migrations completed successfully')
    } finally {
      await connection.execute('SELECT RELEASE_LOCK(?)', ['fashion_migrations']).catch(() => undefined)
    }
  } catch (error) {
    logger.error({ event: 'migrations_up_failed', err: error }, 'Migration UP failed')
    throw error
  } finally {
    connection.release()
  }
}

/**
 * Executes all 'DOWN' migrations to tear down the database schema.
 * Manual tool only — does not consult the ledger. Never run against a
 * production database by the application startup path.
 */
export const runDownMigrations = async (): Promise<void> => {
  try {
    await downPerformanceIndexes()
    await downIdempotencyResumeLease()
    await downOrderIdempotencyKeys()
    await downOrderLines()
    await downOrders()
    await downAddress()
    await downProducts()
    await downCategories()
    await downUsers()
    await downToken()
    await downCart()
    await downCartItem()
    logger.info({ event: 'migrations_down_completed' }, 'All DOWN migrations completed successfully')
  } catch (error) {
    logger.error({ event: 'migrations_down_failed', err: error }, 'Migration DOWN failed')
    throw error
  }
}
