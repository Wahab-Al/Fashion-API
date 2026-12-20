// Phase 1 tests: session lifetimes, atomic refresh rotation + reuse
// detection (S-01/S-02), logout after access-token expiry (I-03).
// Isolated: pool.execute is replaced with an in-memory fake; no DB contact.
import test from 'node:test'
import assert from 'node:assert/strict'
import argon2 from 'argon2'
import jwt from 'jsonwebtoken'
import crypto from 'node:crypto'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'
process.env.REFRESH_TOKEN_EXPIRY_DAYS = '5'

const { default: pool } = await import('../../config/database/db.ts')
const { jwtConfig } = await import('../../config/jwt/jwt.config.ts')
const {
  ACCESS_TOKEN_MAX_AGE_MS, REFRESH_TOKEN_MAX_AGE_MS, REFRESH_TOKEN_EXPIRY_DAYS,
} = await import('../../config/jwt/cookie.config.ts')
const {
  generateToken, verifyToken, rotateRefreshToken, RefreshTokenReuseError,
} = await import('./tokenService.ts')
const { login, logout, logoutAll } = await import('../../controllers/authentication/authController.ts')

const USER_UUID = '11111111-1111-4111-8111-111111111111'
const USER_ID = 7
const passwordHash = await argon2.hash('correct-password')

let users
let tokens
function freshState() {
  users = new Map([[USER_UUID, {
    id: USER_ID, uuid: USER_UUID, name: 'Ann', surname: 'A',
    email: 'ann@example.test', password: passwordHash, role: 'customer',
  }]])
  tokens = []
}
// Mirror of tokenService hashing, only to locate rows in the fake.
const sha256 = (raw) => crypto.createHash('sha256').update(raw).digest('hex')

let failNextTokenInsert = false

const executeImpl = async (sql, params = []) => {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT * FROM users WHERE email = ?')) {
    const u = [...users.values()].find((x) => x.email === params[0])
    return [u ? [{ ...u }] : [], []]
  }
  if (s.startsWith('SELECT id FROM users WHERE uuid = ?')) {
    const u = users.get(params[0])
    return [u ? [{ id: u.id }] : [], []]
  }
  if (s.startsWith('SELECT uuid, role FROM users WHERE id = ?')) {
    const u = [...users.values()].find((x) => x.id === params[0])
    return [u ? [{ uuid: u.uuid, role: u.role }] : [], []]
  }
  if (s.startsWith('INSERT INTO tokens')) {
    if (failNextTokenInsert) { failNextTokenInsert = false; throw new Error('simulated token insert failure') }
    tokens.push({
      uuid: params[0], user_id: params[1], type: params[2], token_hash: params[3],
      device_info: params[4], expires_at: params[5], revoked_at: null,
    })
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('SELECT uuid, user_id, expires_at, revoked_at FROM tokens WHERE token_hash = ?')) {
    const t = tokens.find((x) => x.token_hash === params[0] && x.type === params[1])
    return [t ? [{ ...t }] : [], []]
  }
  if (s.startsWith("UPDATE tokens SET revoked_at = NOW() WHERE user_id = ? AND type = 'refresh' AND revoked_at IS NULL")) {
    let n = 0
    for (const t of tokens) {
      if (t.user_id === params[0] && t.type === 'refresh' && !t.revoked_at) { t.revoked_at = new Date(); n += 1 }
    }
    return [{ affectedRows: n }, []]
  }
  if (s.startsWith('SELECT * FROM tokens WHERE token_hash = ?')) {
    const t = tokens.find((x) => x.token_hash === params[0] && x.type === params[1] && !x.revoked_at)
    return [t ? [{ ...t }] : [], []]
  }
  if (/^SELECT user_id FROM tokens WHERE token_hash = \? AND type = \?$/.test(s)) {
    const t = tokens.find((x) => x.token_hash === params[0] && x.type === params[1])
    return [t ? [{ user_id: t.user_id }] : [], []]
  }
  if (s.startsWith("UPDATE tokens SET revoked_at = NOW() WHERE token_hash = ? AND type = 'refresh' AND revoked_at IS NULL AND expires_at > NOW()")) {
    const t = tokens.find((x) => x.token_hash === params[0] && x.type === 'refresh' && !x.revoked_at && new Date(x.expires_at) > new Date())
    if (!t) return [{ affectedRows: 0 }, []]
    t.revoked_at = new Date()
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('SELECT revoked_at, expires_at FROM tokens WHERE token_hash = ?')) {
    const t = tokens.find((x) => x.token_hash === params[0] && x.type === params[1])
    return [t ? [{ revoked_at: t.revoked_at, expires_at: t.expires_at }] : [], []]
  }
  if (s.startsWith('UPDATE tokens SET revoked_at = NOW() WHERE uuid = ?')) {
    const t = tokens.find((x) => x.uuid === params[0])
    if (!t) return [{ affectedRows: 0 }, []]
    t.revoked_at = new Date()
    return [{ affectedRows: 1 }, []]
  }
  if (/^UPDATE tokens SET revoked_at = NOW\(\) WHERE user_id = \? AND type = \? AND revoked_at IS NULL/.test(s)) {
    let n = 0
    for (const t of tokens) {
      if (t.user_id === params[0] && t.type === params[1] && !t.revoked_at) { t.revoked_at = new Date(); n += 1 }
    }
    return [{ affectedRows: n }, []]
  }
  if (s.startsWith('SELECT t.user_id AS userId, u.uuid AS userUuid')) {
    const t = tokens.find((x) => x.token_hash === params[0] && x.type === 'refresh' && !x.revoked_at && new Date(x.expires_at) > new Date())
    if (!t) return [[], []]
    const u = [...users.values()].find((x) => x.id === t.user_id)
    return [u ? [{ userId: t.user_id, userUuid: u.uuid }] : [], []]
  }
  if (s.includes('JOIN users u') && s.includes('t.token_hash = ?')) {
    // revokeRefreshTokenForUser: params [userUuid, hash]
    const owner = users.get(params[0])
    const t = tokens.find((x) => x.token_hash === params[1] && x.type === 'refresh' && !x.revoked_at && new Date(x.expires_at) > new Date())
    if (!owner || !t || t.user_id !== owner.id) return [{ affectedRows: 0 }, []]
    t.revoked_at = new Date()
    return [{ affectedRows: 1 }, []]
  }
  if (s.includes('JOIN users u') && s.includes("t.type = 'refresh'")) {
    // revokeAllUserRefreshTokens: params [userUuid]
    const owner = users.get(params[0])
    if (!owner) return [{ affectedRows: 0 }, []]
    let n = 0
    for (const t of tokens) {
      if (t.user_id === owner.id && t.type === 'refresh' && !t.revoked_at) { t.revoked_at = new Date(); n += 1 }
    }
    return [{ affectedRows: n }, []]
  }
  throw new Error(`Unexpected SQL in test fake: ${s}`)
}

function makeConnection() {
  let snapshot = null
  return {
    execute: executeImpl,
    beginTransaction: async () => { snapshot = structuredClone(tokens) },
    commit: async () => { snapshot = null },
    rollback: async () => { if (snapshot) tokens = snapshot; snapshot = null },
    release: () => {},
  }
}
pool.execute = executeImpl
pool.getConnection = async () => makeConnection()

test.beforeEach(() => { freshState(); failNextTokenInsert = false })

const fakeRes = () => ({
  statusCode: null,
  body: null,
  cookies: [],
  clearedCookies: [],
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
  cookie(name, value, options) { this.cookies.push({ name, value, options }); return this },
  clearCookie(name, options) { this.clearedCookies.push({ name, options }); return this },
})
const req = ({ user, cookies = {}, body = {}, headers = { 'user-agent': 'test' } } = {}) =>
  ({ user, cookies, body, headers })

test('S-01: JWT expiry, access cookie and refresh lifetimes agree', async () => {
  assert.equal(jwtConfig.expiresIn, '15m')
  assert.equal(ACCESS_TOKEN_MAX_AGE_MS, 15 * 60 * 1000)
  assert.equal(REFRESH_TOKEN_EXPIRY_DAYS, 5)
  assert.equal(REFRESH_TOKEN_MAX_AGE_MS, 5 * 24 * 60 * 60 * 1000)

  const res = fakeRes()
  const before = Date.now()
  await login(req({ body: { email: 'ann@example.test', password: 'correct-password' } }), res)
  assert.equal(res.statusCode, 200)

  const access = res.cookies.find((c) => c.name === 'access_token')
  const refresh = res.cookies.find((c) => c.name === 'refresh_token')
  assert.ok(access && refresh)
  assert.equal(access.options.maxAge, ACCESS_TOKEN_MAX_AGE_MS)
  assert.equal(refresh.options.maxAge, REFRESH_TOKEN_MAX_AGE_MS)
  assert.equal(access.options.httpOnly, true)

  const decoded = jwt.verify(access.value, process.env.JWT_SECRET)
  assert.equal(decoded.exp - decoded.iat, 900, 'JWT exp must be 15 minutes')

  assert.equal(tokens.length, 1)
  const dbExpiry = new Date(tokens[0].expires_at).getTime()
  assert.ok(dbExpiry > before + 4 * 24 * 3600 * 1000 && dbExpiry < before + 6 * 24 * 3600 * 1000,
    'DB refresh expiry ≈ cookie maxAge (5 days)')
})

test('S-02: rotation succeeds once and revokes the old token', async () => {
  const { raw } = { raw: await generateToken(USER_ID, 'refresh', 'ua') }
  const { newRawToken, userId } = await rotateRefreshToken(raw, 'ua2')
  assert.equal(userId, USER_ID)
  assert.notEqual(newRawToken, raw)
  await assert.rejects(verifyToken(raw, 'refresh'), /Invalid or revoked/)
  assert.equal((await verifyToken(newRawToken, 'refresh')).user_id, USER_ID)
})

test('S-02: concurrent loser reusing the same token triggers reuse detection', async () => {
  const raw = await generateToken(USER_ID, 'refresh', 'ua')
  const secondSession = await generateToken(USER_ID, 'refresh', 'ua-other-device')
  const first = await rotateRefreshToken(raw, 'ua')
  // Race-loser outcome: the same raw token presented again after rotation.
  await assert.rejects(rotateRefreshToken(raw, 'ua'), RefreshTokenReuseError)
  // Family revocation: replacement token and the other session are dead.
  await assert.rejects(verifyToken(first.newRawToken, 'refresh'), /Invalid or revoked/)
  const secondHash = sha256(secondSession)
  assert.ok(tokens.find((t) => t.token_hash === secondHash).revoked_at)
})

test('S-02: expired (never revoked) token is invalid without family revocation', async () => {
  const raw = await generateToken(USER_ID, 'refresh', 'ua')
  const other = await generateToken(USER_ID, 'refresh', 'ua2')
  tokens.find((t) => t.token_hash === sha256(raw)).expires_at = new Date(Date.now() - 1000)
  await assert.rejects(rotateRefreshToken(raw, 'ua'), /Token has expired/)
  assert.equal((await verifyToken(other, 'refresh')).user_id, USER_ID, 'other session untouched')
})

test('S-02: unknown token is invalid', async () => {
  await assert.rejects(rotateRefreshToken('deadbeef'.repeat(16), 'ua'), /Invalid or revoked/)
})

test('I-03: logout revokes the refresh session after access-token expiry', async () => {
  const raw = await generateToken(USER_ID, 'refresh', 'ua')
  const res = fakeRes()
  // No request.user: access cookie expired/absent (route uses optional auth).
  await logout(req({ cookies: { refresh_token: raw } }), res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.message, 'Logged out successfully from this device')
  assert.equal(res.clearedCookies.length, 2)
  await assert.rejects(verifyToken(raw, 'refresh'), /Invalid or revoked/)
})

test('I-03: logout with a valid access user still works; no tokens → 401', async () => {
  const raw = await generateToken(USER_ID, 'refresh', 'ua')
  const ok = fakeRes()
  await logout(req({ user: { uuid: USER_UUID }, cookies: { refresh_token: raw } }), ok)
  assert.equal(ok.statusCode, 200)

  const none = fakeRes()
  await logout(req({}), none)
  assert.equal(none.statusCode, 401)
  assert.equal(none.body.error, 'Unauthorized: Missing session tokens')
})

test('I-03: logoutAll works from the refresh token alone', async () => {
  await generateToken(USER_ID, 'refresh', 'ua1')
  const raw2 = await generateToken(USER_ID, 'refresh', 'ua2')
  const res = fakeRes()
  await logoutAll(req({ cookies: { refresh_token: raw2 } }), res)
  assert.equal(res.statusCode, 200)
  assert.ok(tokens.every((t) => t.revoked_at))
})

test('Issue 4: failed replacement insert rolls back the whole rotation', async () => {
  const raw = await generateToken(USER_ID, 'refresh', 'ua')
  const countBefore = tokens.length
  failNextTokenInsert = true
  await assert.rejects(rotateRefreshToken(raw, 'ua'), /simulated token insert failure/)
  assert.equal(tokens.length, countBefore, 'no replacement row may survive the rollback')
  assert.equal((await verifyToken(raw, 'refresh')).user_id, USER_ID, 'old token still valid after rollback')
})

test('Issue 4: no replacement token survives a completed replay-revocation', async () => {
  const raw = await generateToken(USER_ID, 'refresh', 'ua')
  const { newRawToken } = await rotateRefreshToken(raw, 'ua')
  assert.equal((await verifyToken(newRawToken, 'refresh')).user_id, USER_ID)
  // Replaying the rotated-out token revokes the whole family transactionally.
  await assert.rejects(rotateRefreshToken(raw, 'ua'), RefreshTokenReuseError)
  await assert.rejects(verifyToken(newRawToken, 'refresh'), /Invalid or revoked/)
  assert.ok(tokens.every((t) => t.revoked_at))
})
