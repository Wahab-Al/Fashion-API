import assert from 'node:assert/strict'
import test from 'node:test'
import argon2 from 'argon2'
import type { RowDataPacket } from 'mysql2'

// This is the live MySQL integration test. It always targets the dedicated
// isolated test database with dedicated credentials, never the .env database.
const TEST_DATABASE = 'fashion_api_test'
const TEST_DATABASE_USER = 'fashion_api_test'
const configuredDatabase = process.env.TEST_DB_NAME ?? TEST_DATABASE
if (configuredDatabase !== TEST_DATABASE) {
  throw new Error(
    `Refusing to run integration tests: TEST_DB_NAME must be "${TEST_DATABASE}", got "${configuredDatabase}"`
  )
}
const configuredUser = process.env.TEST_DB_USER ?? TEST_DATABASE_USER
if (configuredUser !== TEST_DATABASE_USER) {
  throw new Error(
    `Refusing to run integration tests: TEST_DB_USER must be "${TEST_DATABASE_USER}", got "${configuredUser}"`
  )
}

process.env.DB_HOST = process.env.TEST_DB_HOST ?? '127.0.0.1'
process.env.DB_PORT = process.env.TEST_DB_PORT ?? '3307'
process.env.DB_NAME = TEST_DATABASE
process.env.DB_USER = TEST_DATABASE_USER
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD ?? 'fashion_api_test_password'
process.env.NODE_ENV = process.env.NODE_ENV ?? 'test'

const { default: pool } = await import('../../config/database/db')
const { loginService, registerService } = await import('./authService')
const { generateToken, verifyToken, rotateRefreshToken, revokeRefreshTokenForUser } = await import('../token/tokenService')
const { loginSchema, registerSchema } = await import('../../validators/auth.validator')
const { runMigrations } = await import('../../migrations')

test('registration, password verification, and refresh-token persistence use the tokens table', async (t) => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const email = `auth-test-${suffix}@example.test`
  let userUuid: string | undefined
  let userId: number | undefined

  t.after(async () => {
    if (userUuid) await pool.execute('DELETE FROM users WHERE uuid = ?', [userUuid])
    await pool.end()
  })

  const [identityRows] = await pool.query<RowDataPacket[]>(
    'SELECT DATABASE() AS active_database, CURRENT_USER() AS active_user'
  )
  const identity = identityRows[0] as { active_database?: string; active_user?: string } | undefined
  assert.equal(
    identity?.active_database,
    TEST_DATABASE,
    `Refusing to run migrations against database "${identity?.active_database}"`
  )
  assert.match(
    identity?.active_user ?? '',
    new RegExp(`^${TEST_DATABASE_USER}@`),
    `Refusing to run integration tests as database user "${identity?.active_user}"`
  )

  await runMigrations()

  const registration = { name: 'Test', surname: 'Account', email, password: 'Test-Password-123!' }
  assert.equal(registerSchema.safeParse(registration).success, true)
  assert.equal(registerSchema.safeParse({ ...registration, password: 'short' }).success, false)
  assert.equal(loginSchema.safeParse({ email, password: '' }).success, false)

  const created = await registerService(registration)
  userUuid = created.user.uuid
  assert.ok(userUuid)

  const [userRows] = await pool.execute<RowDataPacket[]>(
    'SELECT id, password FROM users WHERE uuid = ?', [userUuid]
  )
  const storedUser = userRows[0] as { id: number; password: string } | undefined
  userId = storedUser?.id
  assert.ok(userId)
  assert.notEqual(storedUser?.password, registration.password)
  assert.equal(await argon2.verify(storedUser!.password, registration.password), true)

  await assert.rejects(registerService(registration), /Email already registered/)
  await assert.rejects(loginService(email, 'incorrect-password'), /Invalid email or password/)
  assert.equal((await loginService(email, registration.password)).user.uuid, userUuid)

  const refreshToken = await generateToken(userId!, 'refresh', 'auth integration test')
  const persisted = await verifyToken(refreshToken, 'refresh')
  assert.equal(persisted.user_id, userId)
  assert.notEqual(persisted.token_hash, refreshToken)
  assert.match(persisted.token_hash, /^[a-f0-9]{64}$/)

  const rotated = await rotateRefreshToken(refreshToken, 'auth integration test')
  await assert.rejects(verifyToken(refreshToken, 'refresh'), /Invalid or revoked token/)
  assert.equal((await verifyToken(rotated.newRawToken, 'refresh')).user_id, userId)
  await revokeRefreshTokenForUser(rotated.newRawToken, userUuid)
  await assert.rejects(verifyToken(rotated.newRawToken, 'refresh'), /Invalid or revoked token/)
})
