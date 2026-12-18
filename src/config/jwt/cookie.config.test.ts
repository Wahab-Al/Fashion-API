import assert from 'node:assert/strict'
import test from 'node:test'
import { getCookieOptions } from './cookie.config'

test('authentication cookies are scoped to all API routes and remain HttpOnly', () => {
  const options = getCookieOptions(15 * 60 * 1000)

  assert.equal(options.path, '/')
  assert.equal(options.httpOnly, true)
  assert.equal(options.sameSite, 'lax')
  assert.equal(options.maxAge, 15 * 60 * 1000)
  assert.equal(getCookieOptions(7 * 24 * 60 * 60 * 1000, '/api/auth').path, '/api/auth')
})

test('authentication cookies require HTTPS in production', () => {
  const previousNodeEnv = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'

  try {
    assert.equal(getCookieOptions(1000).secure, true)
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
  }
})
