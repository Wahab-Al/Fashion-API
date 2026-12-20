// P2-03 tests: TRUST_PROXY_HOPS parsing (dev default 0, production
// required positive), client-IP resolution per hop count, and strict
// rate-limit env validation. No database or external network involved.
import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'

const { parseTrustProxyHops } = await import('./proxy.config.ts')
const { parsePositiveIntEnv, applySecurityMiddleware } = await import('./security.config.ts')

test('development defaults to 0 hops and accepts explicit values', () => {
  assert.equal(parseTrustProxyHops({ NODE_ENV: 'development' }), 0)
  assert.equal(parseTrustProxyHops({ NODE_ENV: 'development', TRUST_PROXY_HOPS: '0' }), 0)
  assert.equal(parseTrustProxyHops({ NODE_ENV: 'development', TRUST_PROXY_HOPS: '2' }), 2)
  assert.equal(parseTrustProxyHops({ NODE_ENV: 'test', TRUST_PROXY_HOPS: ' 1 ' }), 1)
})

test('production requires an explicit positive integer', () => {
  assert.equal(parseTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '1' }), 1)
  assert.throws(() => parseTrustProxyHops({ NODE_ENV: 'production' }), /TRUST_PROXY_HOPS is required/)
  assert.throws(() => parseTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '  ' }), /required/)
  assert.throws(() => parseTrustProxyHops({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '0' }), /positive integer/)
})

test('invalid hop values are rejected in every environment', () => {
  for (const bad of ['abc', '-1', '1.5', '1e3', '99999999999999999999']) {
    assert.throws(
      () => parseTrustProxyHops({ NODE_ENV: 'development', TRUST_PROXY_HOPS: bad }),
      /Invalid TRUST_PROXY_HOPS/,
      bad,
    )
  }
})

async function resolveRequestIp(hops, forwardedFor) {
  const app = express()
  app.set('trust proxy', parseTrustProxyHops({ NODE_ENV: 'development', TRUST_PROXY_HOPS: String(hops) }))
  app.get('/', (req, res) => res.json({ ip: req.ip }))
  const server = app.listen(0)
  try {
    const { port } = server.address()
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      headers: forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {},
    })
    const body = await res.json()
    return body.ip
  } finally {
    server.close()
  }
}

test('client IP resolution follows the configured hop count', async () => {
  const chain = '203.0.113.10, 10.0.0.5'
  // 0 hops trusted: the proxy address itself, XFF ignored.
  assert.match(await resolveRequestIp(0, chain), /127\.0\.0\.1$/)
  // 1 hop trusted: rightmost XFF entry is the client.
  assert.equal(await resolveRequestIp(1, chain), '10.0.0.5')
  // 2 hops trusted: leftmost entry is the client.
  assert.equal(await resolveRequestIp(2, chain), '203.0.113.10')
})

test('spoofed leftmost XFF entries are ignored at 1 hop', async () => {
  assert.equal(await resolveRequestIp(1, '1.2.3.4, 203.0.113.10'), '203.0.113.10')
})

test('rate-limit env parsing defaults and rejects invalid values', () => {
  assert.equal(parsePositiveIntEnv('RATE_LIMIT_MAX', 100, {}), 100)
  assert.equal(parsePositiveIntEnv('RATE_LIMIT_MAX', 100, { RATE_LIMIT_MAX: '250' }), 250)
  assert.equal(parsePositiveIntEnv('AUTH_RATE_LIMIT_MAX', 10, { AUTH_RATE_LIMIT_MAX: ' 5 ' }), 5)
  for (const bad of ['0', '-1', '1.5', 'abc', '99999999999999999999']) {
    assert.throws(
      () => parsePositiveIntEnv('RATE_LIMIT_MAX', 100, { RATE_LIMIT_MAX: bad }),
      /Invalid RATE_LIMIT_MAX/,
      bad,
    )
  }
})

test('no global sanitization: user text and query pass through unmutated; Helmet still applies', async () => {
  const app = express()
  app.set('trust proxy', 0)
  app.use(express.json())
  applySecurityMiddleware(app)
  app.post('/echo', (req, res) => res.json({ body: req.body, query: req.query }))
  const server = app.listen(0)
  try {
    const { port } = server.address()
    const payload = { name: '<script>alert(1)</script>', tag: '<b>hi</b> & "quotes"' }
    const res = await fetch(`http://127.0.0.1:${port}/echo?q=<b>x</b>`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    assert.equal(res.status, 200)
    assert.ok(res.headers.get('content-security-policy'), 'Helmet CSP header still present')
    const echoed = await res.json()
    assert.deepEqual(echoed.body, payload, 'body text must be preserved verbatim (no destructive sanitization)')
    assert.equal(echoed.query.q, '<b>x</b>', 'query text preserved verbatim')
  } finally {
    server.close()
  }
})

test('applySecurityMiddleware fails fast on invalid rate-limit configuration', () => {
  const previous = process.env.RATE_LIMIT_MAX
  process.env.RATE_LIMIT_MAX = 'not-a-number'
  try {
    assert.throws(() => applySecurityMiddleware({ use: () => {} }), /Invalid RATE_LIMIT_MAX/)
  } finally {
    if (previous === undefined) delete process.env.RATE_LIMIT_MAX
    else process.env.RATE_LIMIT_MAX = previous
  }
})
