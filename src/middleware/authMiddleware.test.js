// JWT verification tests: algorithm pinning, iss/aud, and the legacy
// backwards-compat window. No database involved.
import test from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-for-alg-tests-0123456789'
process.env.NODE_ENV = 'test'

const { authMiddleware, verifyAccessToken } = await import('./authMiddleware.ts')
const { errorHandler } = await import('./error/errorHandler.ts')

const SECRET = process.env.JWT_SECRET
const UUID = '11111111-1111-4111-8111-111111111111'
const sign = (payload, options = {}) => jwt.sign(payload, SECRET, { expiresIn: '15m', ...options })

const fakeRes = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
})

async function runMiddleware(token) {
  const request = { cookies: token ? { access_token: token } : {} }
  const res = fakeRes()
  let forwarded
  await authMiddleware(request, res, (err) => { forwarded = err })
  if (forwarded) errorHandler(forwarded, request, res, () => {})
  return { request, res, forwarded }
}

test('accepts tokens with the correct issuer/audience and HS256', async () => {
  const token = sign({ uuid: UUID, role: 'customer' }, { issuer: 'fashion-api', audience: 'fashion-storefront', algorithm: 'HS256' })
  const { request, forwarded } = await runMiddleware(token)
  assert.equal(forwarded, undefined)
  assert.equal(request.user.uuid, UUID)
})

test('accepts legacy tokens without iss/aud during the compat window', async () => {
  const token = sign({ uuid: UUID, role: 'customer' }, { algorithm: 'HS256' })
  const { request, forwarded } = await runMiddleware(token)
  assert.equal(forwarded, undefined)
  assert.equal(request.user.uuid, UUID)
})

test('rejects tokens with a wrong issuer or audience', async () => {
  const wrongIssuer = sign({ uuid: UUID }, { issuer: 'evil-api', audience: 'fashion-storefront', algorithm: 'HS256' })
  const r1 = await runMiddleware(wrongIssuer)
  assert.equal(r1.res.statusCode, 401)

  const wrongAudience = sign({ uuid: UUID }, { issuer: 'fashion-api', audience: 'someone-else', algorithm: 'HS256' })
  const r2 = await runMiddleware(wrongAudience)
  assert.equal(r2.res.statusCode, 401)
})

test('rejects non-HS256 algorithms', async () => {
  const token = sign({ uuid: UUID }, { algorithm: 'HS512', issuer: 'fashion-api', audience: 'fashion-storefront' })
  const { res } = await runMiddleware(token)
  assert.equal(res.statusCode, 401)
})

test('expired and missing tokens keep their safe 401 messages', async () => {
  const expired = jwt.sign({ uuid: UUID, exp: Math.floor(Date.now() / 1000) - 10 }, SECRET, { algorithm: 'HS256' })
  const r1 = await runMiddleware(expired)
  assert.equal(r1.res.statusCode, 401)
  assert.equal(r1.res.body.error, 'Unauthorized: Token has expired')

  const r2 = await runMiddleware(undefined)
  assert.equal(r2.res.statusCode, 401)
  assert.equal(r2.res.body.error, 'Unauthorized: No token provided')
})

test('verifyAccessToken throws on garbage input', () => {
  assert.throws(() => verifyAccessToken('not-a-jwt'))
})
