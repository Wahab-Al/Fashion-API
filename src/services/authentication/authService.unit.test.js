// Isolated authService tests (mocked pool): explicit Argon2id parameters,
// legacy-hash compatibility, and timing-equalized unknown-email login.
import test from 'node:test'
import assert from 'node:assert/strict'
import argon2 from 'argon2'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'

const { default: pool } = await import('../../config/database/db.ts')
const { registerService, loginService, ARGON2_OPTIONS } = await import('./authService.ts')
const { UnauthorizedError } = await import('../../errors/AppError.ts')

const EMAIL = 'ann@example.test'
const PASSWORD = 'correct-password-123'
let storedHash
let insertedHash

pool.execute = async (sql, params = []) => {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT id FROM users WHERE email = ?')) return [[], []]
  if (s.startsWith('INSERT INTO users')) {
    insertedHash = params[4]
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('SELECT * FROM users WHERE email = ?')) {
    if (params[0] !== EMAIL) return [[], []]
    return [[{
      id: 1, uuid: '11111111-1111-4111-8111-111111111111', name: 'Ann', surname: 'A',
      email: EMAIL, password: storedHash, role: 'customer',
    }], []]
  }
  throw new Error(`Unexpected SQL in test fake: ${s}`)
}

test.beforeEach(() => { insertedHash = undefined })

test('registration hashes with explicit Argon2id parameters', async () => {
  assert.equal(ARGON2_OPTIONS.type, argon2.argon2id)
  assert.deepEqual(
    { m: ARGON2_OPTIONS.memoryCost, t: ARGON2_OPTIONS.timeCost, p: ARGON2_OPTIONS.parallelism },
    { m: 19456, t: 2, p: 1 },
  )
  await registerService({ name: 'Ann', surname: 'A', email: EMAIL, password: PASSWORD })
  assert.match(insertedHash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/
  )
  assert.equal(await argon2.verify(insertedHash, PASSWORD), true)
})

test('login verifies hashes created with previous (default) parameters', async () => {
  storedHash = await argon2.hash(PASSWORD) // legacy defaults, no explicit options
  const result = await loginService(EMAIL, PASSWORD)
  assert.equal(result.user.email, EMAIL)
})

test('unknown email and wrong password both fail with the same generic 401 error', async () => {
  storedHash = await argon2.hash(PASSWORD, ARGON2_OPTIONS)
  await assert.rejects(loginService('ghost@example.test', PASSWORD), (err) => {
    assert.ok(err instanceof UnauthorizedError)
    assert.equal(err.statusCode, 401)
    assert.equal(err.publicMessage, 'Invalid email or password')
    return true
  })
  await assert.rejects(loginService(EMAIL, 'wrong-password'), (err) => {
    assert.ok(err instanceof UnauthorizedError)
    assert.equal(err.publicMessage, 'Invalid email or password')
    return true
  })
})
