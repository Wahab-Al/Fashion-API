// P2-05 config tests: PORT/env validation, pool sizing, readiness probe.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.PAYMENT_GRPC_API_KEY = 'test-shared-key-0123456789-abcdef'
process.env.NODE_ENV = 'test'
delete process.env.TRUST_PROXY_HOPS

const { parsePort, validateEnvironment } = await import('./env.ts')
const { buildPoolConfig } = await import('./database/db.ts')
const { checkReadiness } = await import('../app.ts')

const baseDbEnv = {
  DB_HOST: 'db', DB_NAME: 'fashion', DB_USER: 'app', DB_PASSWORD: 'pw',
}

test('parsePort defaults to 5000 and validates range strictly', () => {
  assert.equal(parsePort({}), 5000)
  assert.equal(parsePort({ PORT: '8080' }), 8080)
  for (const bad of ['abc', '0', '65536', '80.5', '-1']) {
    assert.throws(() => parsePort({ PORT: bad }), /Invalid PORT/, bad)
  }
})

test('validateEnvironment requires DB_PASSWORD (by name only)', () => {
  assert.equal(validateEnvironment({ ...baseDbEnv, PORT: '5001' }).port, 5001)
  assert.throws(() => validateEnvironment({ DB_HOST: 'db' }), /DB_PASSWORD/)
  assert.throws(() => validateEnvironment({ ...baseDbEnv, DB_PASSWORD: '  ' }), /DB_PASSWORD/)
})

test('buildPoolConfig defaults to finite queue and validates sizing env', () => {
  const cfg = buildPoolConfig({ ...baseDbEnv })
  assert.equal(cfg.connectionLimit, 10)
  assert.equal(cfg.queueLimit, 100)
  assert.equal(cfg.port, 3306)
  assert.equal(cfg.waitForConnections, true)

  const custom = buildPoolConfig({ ...baseDbEnv, DB_CONNECTION_LIMIT: '4', DB_QUEUE_LIMIT: '25', DB_PORT: '3307' })
  assert.equal(custom.connectionLimit, 4)
  assert.equal(custom.queueLimit, 25)
  assert.equal(custom.port, 3307)

  assert.throws(() => buildPoolConfig({ ...baseDbEnv, DB_CONNECTION_LIMIT: '0' }), /DB_CONNECTION_LIMIT/)
  assert.throws(() => buildPoolConfig({ ...baseDbEnv, DB_QUEUE_LIMIT: '0' }), /DB_QUEUE_LIMIT/)
  assert.throws(() => buildPoolConfig({ ...baseDbEnv, DB_QUEUE_LIMIT: 'abc' }), /DB_QUEUE_LIMIT/)
  assert.throws(() => buildPoolConfig({ ...baseDbEnv, DB_PORT: '99999' }), /DB_PORT/)
})

test('checkReadiness reflects a live SELECT 1 round-trip', async () => {
  assert.equal(await checkReadiness({ execute: async () => [[{ 1: 1 }], []] }), true)
  assert.equal(await checkReadiness({ execute: async () => { throw new Error('ECONNREFUSED secret-detail') } }), false)
})
