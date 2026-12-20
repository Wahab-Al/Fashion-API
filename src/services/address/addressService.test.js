// Phase 1 (A-01): address SQL must use the migrated table name `address`
// (migration 006), not `addresses`. Isolated fake-pool tests; no DB contact.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'

const { default: pool } = await import('../../config/database/db.ts')
const {
  getUserAddressesService, createAddressService, updateAddressService, deleteAddressService,
} = await import('./addressService.ts')

const USER_UUID = '11111111-1111-4111-8111-111111111111'
let rows
let capturedSql

pool.execute = async (sql, params = []) => {
  capturedSql.push(sql.replace(/\s+/g, ' ').trim())
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT id FROM users WHERE uuid = ?')) {
    return [params[0] === USER_UUID ? [{ id: 1 }] : [], []]
  }
  if (s.startsWith('SELECT a.* FROM address a')) {
    return [rows.filter((r) => r.user_id === 1).map((r) => ({ ...r })), []]
  }
  if (s.startsWith('INSERT INTO address (')) {
    const [uuid, userId, zip, city, street, state] = params
    rows.push({ uuid, user_id: userId, zip_code: zip, city, street, state })
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('UPDATE address SET')) {
    const [zip, city, street, state, uuid] = params
    const row = rows.find((r) => r.uuid === uuid)
    if (!row) return [{ affectedRows: 0 }, []]
    if (zip != null) row.zip_code = zip
    if (city != null) row.city = city
    if (street != null) row.street = street
    if (state != null) row.state = state
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('SELECT id FROM address WHERE uuid = ?')) {
    const row = rows.find((r) => r.uuid === params[0])
    return [row ? [{ id: 1 }] : [], []]
  }
  if (s.startsWith('DELETE FROM address WHERE uuid = ?')) {
    const before = rows.length
    rows = rows.filter((r) => r.uuid !== params[0])
    return [{ affectedRows: before - rows.length }, []]
  }
  throw new Error(`Unexpected SQL in test fake: ${s}`)
}

test.beforeEach(() => { rows = []; capturedSql = [] })

const sample = { zip_code: '29303', city: 'Bergen', street: 'Main 1', state: 'Lower Saxony' }

test('A-01: create/list/update/delete all operate on the migrated `address` table', async () => {
  const created = await createAddressService(USER_UUID, sample)
  assert.ok(created.uuid)
  assert.equal(rows.length, 1)

  const list = await getUserAddressesService(USER_UUID)
  assert.equal(list.length, 1)
  assert.equal(list[0].city, 'Bergen')

  await updateAddressService(created.uuid, { city: 'Celle' })
  assert.equal(rows[0].city, 'Celle')
  assert.equal(rows[0].street, 'Main 1', 'COALESCE leaves unspecified fields alone')

  await deleteAddressService(created.uuid)
  assert.equal(rows.length, 0)

  for (const sql of capturedSql) {
    assert.ok(!/(INTO|UPDATE|FROM)\s+addresses\b/.test(sql), `plural table name must not appear: ${sql}`)
  }
})

test('A-01: unknown user / missing address errors are preserved', async () => {
  await assert.rejects(createAddressService('99999999-9999-4999-8999-999999999999', sample), /not found/)
  await assert.rejects(updateAddressService('missing-uuid', { city: 'X' }), /address not found/)
  await assert.rejects(deleteAddressService('missing-uuid'), /not found/)
})
