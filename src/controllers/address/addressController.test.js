// P2-02 address validation tests: schemas mirror DB lengths with all
// fields optional/nullable (no new required-field rules). Mocked pool.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'

const { default: pool } = await import('../../config/database/db.ts')
const { createAddressSchema, updateAddressSchema } = await import('../../validators/address.validator.ts')
const { createAddress } = await import('./addressController.ts')

const USER_UUID = '11111111-1111-4111-8111-111111111111'
let inserted

pool.execute = async (sql, params = []) => {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT id FROM users WHERE uuid = ?')) {
    return [params[0] === USER_UUID ? [{ id: 1 }] : [], []]
  }
  if (s.startsWith('INSERT INTO address (')) {
    inserted = [...params]
    return [{ affectedRows: 1 }, []]
  }
  throw new Error(`Unexpected SQL in test fake: ${s}`)
}

test.beforeEach(() => { inserted = undefined })

const fields = (schema, body) => {
  const r = schema.safeParse(body)
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'))
}

test('P2-02: address schemas keep every field optional/nullable', () => {
  assert.deepEqual(fields(createAddressSchema, {}), [])
  assert.deepEqual(fields(createAddressSchema, { zip_code: null, city: null, street: null, state: null }), [])
  assert.deepEqual(fields(createAddressSchema, {
    zip_code: '29303', city: 'Bergen', street: 'Main 1', state: 'Lower Saxony',
  }), [])
  assert.deepEqual(fields(updateAddressSchema, {}), [])
  assert.deepEqual(fields(updateAddressSchema, { city: 'Celle' }), [])
})

test('P2-02: address schemas enforce types and DB lengths', () => {
  assert.equal(fields(createAddressSchema, { zip_code: 'z'.repeat(21) }).includes('zip_code'), true)
  assert.equal(fields(createAddressSchema, { city: 'c'.repeat(101) }).includes('city'), true)
  assert.equal(fields(createAddressSchema, { street: 's'.repeat(151) }).includes('street'), true)
  assert.equal(fields(createAddressSchema, { state: 's'.repeat(101) }).includes('state'), true)
  assert.equal(fields(createAddressSchema, { zip_code: 29303 }).includes('zip_code'), true)
  assert.equal(fields(createAddressSchema, { city: { name: 'x' } }).includes('city'), true)
  assert.equal(fields(updateAddressSchema, { street: 42 }).includes('street'), true)
})

const fakeRes = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
})

test('P2-02: createAddress preserves the 201 contract with validated fields', async () => {
  const res = fakeRes()
  await createAddress(
    { user: { uuid: USER_UUID }, body: { zip_code: '29303', city: 'Bergen', street: 'Main 1', state: 'LS' } },
    res,
    (err) => { if (err) throw err },
  )
  assert.equal(res.statusCode, 201)
  assert.equal(res.body.message, 'Address created successfully')
  // INSERT params: [uuid, user_id, zip_code, city, street, state]
  assert.deepEqual(inserted.slice(2), ['29303', 'Bergen', 'Main 1', 'LS'])
})
