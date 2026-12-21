// Migration ledger + advisory-lock tests (mocked pool, no database).
// Verifies: pending migrations run once and are recorded; recorded ones
// are skipped on later boots; lock failure aborts before any migration.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.PAYMENT_GRPC_API_KEY = 'test-shared-key-0123456789-abcdef'
process.env.NODE_ENV = 'test'

const { default: pool } = await import('../config/database/db.ts')
const { runMigrations } = await import('./index.ts')

let recorded
let executedSql
let lockResult

const executeImpl = async (sql, params = []) => {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT GET_LOCK')) return [[{ locked: lockResult }], []]
  if (s.startsWith('SELECT RELEASE_LOCK')) return [[{ released: 1 }], []]
  if (s.startsWith('SELECT name FROM schema_migrations')) {
    return [[...recorded].map((name) => ({ name })), []]
  }
  if (s.startsWith('INSERT IGNORE INTO schema_migrations')) {
    recorded.add(params[0])
    return [{ affectedRows: 1 }, []]
  }
  executedSql.push(s)
  // SHOW COLUMNS / SHOW INDEX probes report "missing" so additive
  // migrations exercise their ALTER paths against the fake.
  return [[], []]
}

pool.execute = executeImpl
pool.getConnection = async () => ({
  execute: executeImpl,
  release: () => {},
})

test.beforeEach(() => {
  recorded = new Set()
  executedSql = []
  lockResult = 1
})

const MIGRATION_COUNT = 15

test('fresh database: all migrations run once and are recorded in the ledger', async () => {
  await runMigrations()
  assert.equal(recorded.size, MIGRATION_COUNT)
  assert.equal(executedSql.filter((s) => s.includes('CREATE TABLE IF NOT EXISTS users')).length, 1)
})

test('second boot skips recorded migrations entirely', async () => {
  await runMigrations()
  const afterFirst = executedSql.length
  await runMigrations()
  const secondRunSql = executedSql.slice(afterFirst)
  assert.ok(!secondRunSql.some((s) => s.includes('CREATE TABLE IF NOT EXISTS users')))
  assert.equal(recorded.size, MIGRATION_COUNT)
})

test('pre-seeded ledger (existing deployment) skips already-applied migrations', async () => {
  // Simulate a DB that already has the full schema: every known name recorded.
  for (const name of [
    '001_create_users_table', '002_create_categories_table', '003_create_products_table',
    '004_create_orders_table', '005_create_order_lines_table', '006_create_address_table',
    '007_create_token_table', '008_create_carts_table', '009_create_cart_items_table',
    '010_add_payment_intent_to_orders', '011_add_payment_status_events',
    '012_create_order_idempotency_keys', '013_add_idempotency_resume_lease',
    '014_add_performance_indexes', '015_update_product_image_references_to_webp',
  ]) recorded.add(name)
  await runMigrations()
  assert.ok(!executedSql.some((s) => s.includes('CREATE TABLE IF NOT EXISTS users')))
})

test('failure to acquire the migration lock aborts before running anything', async () => {
  lockResult = 0
  await assert.rejects(runMigrations(), /migration lock/)
  assert.equal(executedSql.length, 0)
  assert.equal(recorded.size, 0)
})
