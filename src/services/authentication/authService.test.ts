import assert from 'node:assert/strict'
import test from 'node:test'
import argon2 from 'argon2'
import { RowDataPacket } from 'mysql2'
import pool from '../../config/database/db'
import { loginService, registerService } from './authService'
import { generateToken, verifyToken, rotateRefreshToken, revokeRefreshTokenForUser } from '../token/tokenService'
import { loginSchema, registerSchema } from '../../validators/auth.validator'

test('registration, password verification, and refresh-token persistence use the tokens table', async (t) => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const email = `auth-test-${suffix}@example.test`
  let userUuid: string | undefined
  let userId: number | undefined

  t.after(async () => {
    if (userUuid) await pool.execute('DELETE FROM users WHERE uuid = ?', [userUuid])
    await pool.end()
  })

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
