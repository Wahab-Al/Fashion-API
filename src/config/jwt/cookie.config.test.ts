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

test('SameSite is configurable; none requires Secure production cookies', () => {
  const previousSameSite = process.env.COOKIE_SAME_SITE
  const previousNodeEnv = process.env.NODE_ENV
  try {
    process.env.COOKIE_SAME_SITE = 'none'
    process.env.NODE_ENV = 'production'
    const crossSite = getCookieOptions(1000)
    assert.equal(crossSite.sameSite, 'none')
    assert.equal(crossSite.secure, true)

    process.env.NODE_ENV = 'development'
    assert.throws(() => getCookieOptions(1000), /requires Secure/)

    process.env.COOKIE_SAME_SITE = 'strict'
    assert.equal(getCookieOptions(1000).sameSite, 'strict')

    delete process.env.COOKIE_SAME_SITE
    assert.equal(getCookieOptions(1000).sameSite, 'lax', 'default remains lax')
  } finally {
    if (previousSameSite === undefined) delete process.env.COOKIE_SAME_SITE
    else process.env.COOKIE_SAME_SITE = previousSameSite
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previousNodeEnv
  }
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
