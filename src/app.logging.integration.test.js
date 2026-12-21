// Integration tests against the real Express application with mocked MySQL:
// logging middleware placement, request IDs, CORS/rate-limit/error contracts,
// sensitive-data protection, and payment callback logging.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.PAYMENT_GRPC_API_KEY = 'test-shared-key-0123456789-abcdef'
process.env.PAYMENT_GRPC_TLS = 'false'
process.env.NODE_ENV = 'test'
process.env.LOG_LEVEL = 'info'
process.env.CORS_ORIGINS = 'https://fashion-storefront.netlify.app'
process.env.TRUST_PROXY_HOPS = '1'
process.env.RATE_LIMIT_MAX = '2'
process.env.AUTH_RATE_LIMIT_MAX = '10'
process.env.SLOW_REQUEST_THRESHOLD_MS = '1000'

const [
  { default: app },
  { default: pool },
  { createPaymentStatusService },
  { createLogger },
] = await Promise.all([
  import('./app.ts'),
  import('./config/database/db.ts'),
  import('./services/payment/paymentStatusServer.ts'),
  import('./config/logger.ts'),
])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ALLOWED_ORIGIN = 'https://fashion-storefront.netlify.app'
const product = { uuid: 'product-test', name: 'Test shirt', price: '12.00' }

let server
let baseUrl
let originalQuery
let originalExecute

const defaultQueryMock = async (sql) => {
  if (String(sql).includes('FROM products')) return [[product], []]
  return [[], []]
}

const defaultExecuteMock = async (sql) => {
  if (/^\s*SELECT 1/i.test(String(sql))) return [[{ 1: 1 }], []]
  return [[], []]
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const parseRecords = (chunks) => chunks
  .join('')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line.startsWith('{'))
  .map((line) => JSON.parse(line))

const safeJsonParse = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Capture structured stdout logs emitted by the app's singleton logger.
 * Only Pino JSON records are captured; other stdout writes (for example the
 * Node test reporter protocol) pass through untouched. */
const loggedRequest = async (path, init = {}) => {
  const chunks = []
  const originalWrite = process.stdout.write
  process.stdout.write = function patchedWrite(chunk, encoding, callback) {
    const text = typeof chunk === 'string'
      ? chunk
      : Buffer.from(chunk).toString(typeof encoding === 'string' ? encoding : 'utf8')
    if (text.startsWith('{"level":')) {
      chunks.push(text)
      if (typeof encoding === 'function') encoding()
      else if (typeof callback === 'function') callback()
      return true
    }
    return originalWrite.call(this, chunk, encoding, callback)
  }

  try {
    const response = await fetch(`${baseUrl}${path}`, init)
    const rawBody = await response.text()
    await delay(25)
    const rawLogs = chunks.join('')
    return {
      status: response.status,
      headers: response.headers,
      body: rawBody ? safeJsonParse(rawBody) : undefined,
      rawBody,
      rawLogs,
      records: parseRecords(chunks),
    }
  } finally {
    process.stdout.write = originalWrite
  }
}

test.before(async () => {
  originalQuery = pool.query
  originalExecute = pool.execute
  pool.query = defaultQueryMock
  pool.execute = defaultExecuteMock

  server = await new Promise((resolve) => {
    const instance = app.listen(0, () => resolve(instance))
  })
  const address = server.address()
  baseUrl = `http://127.0.0.1:${address.port}`
})

test.after(async () => {
  pool.query = originalQuery
  pool.execute = originalExecute
  if (server) await new Promise((resolve) => server.close(resolve))
})

test('existing /health and /ready endpoints are preserved and logged', async () => {
  const health = await loggedRequest('/health')
  assert.equal(health.status, 200)
  assert.deepEqual(health.body, { status: 'ok', paymentCallbacks: 'starting' })
  assert.match(health.headers.get('x-request-id'), UUID_RE)

  const healthLog = health.records.find((record) => record.msg === 'request completed' && record.path === '/health')
  assert.ok(healthLog)
  assert.equal(healthLog.res.statusCode, 200)
  assert.equal(healthLog.requestId, health.headers.get('x-request-id'))
  assert.equal(healthLog.method, 'GET')

  const ready = await loggedRequest('/ready')
  assert.equal(ready.status, 200)
  assert.deepEqual(ready.body, { status: 'ready' })
  const readyLog = ready.records.find((record) => record.msg === 'request completed' && record.path === '/ready')
  assert.ok(readyLog)
  assert.equal(readyLog.res.statusCode, 200)
})

test('CORS behavior remains unchanged and CORS rejections are logged safely', async () => {
  const allowed = await loggedRequest('/api/products', {
    headers: { Origin: ALLOWED_ORIGIN },
  })
  assert.equal(allowed.status, 200)
  assert.deepEqual(allowed.body, { data: [product] })
  assert.equal(allowed.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN)
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true')
  const allowedLog = allowed.records.find((record) => record.msg === 'request completed' && record.path === '/api/products')
  assert.ok(allowedLog)
  assert.equal(allowedLog.res.statusCode, 200)
  assert.equal(allowedLog.level, 30)

  const localhost = await loggedRequest('/api/products', {
    headers: { Origin: 'http://localhost:5173' },
  })
  assert.equal(localhost.status, 200)
  assert.equal(localhost.headers.get('access-control-allow-origin'), 'http://localhost:5173')

  const forbidden = await loggedRequest('/api/products', {
    headers: {
      Origin: 'https://untrusted.example',
      'X-Request-Id': 'cors-request-1',
    },
  })
  assert.equal(forbidden.status, 403)
  assert.deepEqual(forbidden.body, { error: 'Origin is not allowed by CORS' })
  assert.ok(!forbidden.rawBody.includes('stack'))
  const completion = forbidden.records.find((record) => record.msg === 'request completed' && record.path === '/api/products')
  const errorRecord = forbidden.records.find((record) => record.event === 'http_client_error')
  assert.ok(completion)
  assert.ok(errorRecord)
  assert.equal(completion.level, 40)
  assert.equal(completion.res.statusCode, 403)
  assert.equal(errorRecord.requestId, 'cors-request-1')
  assert.equal(completion.requestId, 'cors-request-1')
  assert.equal(errorRecord.code, 'CORS_ORIGIN_FORBIDDEN')
})

test('existing rate limiting behavior and response remain unchanged', async () => {
  const headers = {
    Origin: ALLOWED_ORIGIN,
    'X-Forwarded-For': '203.0.113.55',
  }
  const first = await loggedRequest('/api/products', { headers })
  assert.equal(first.status, 200)
  assert.deepEqual(first.body, { data: [product] })
  assert.equal(first.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN)
  assert.equal(first.headers.get('ratelimit-limit'), '2')

  const second = await loggedRequest('/api/products', { headers })
  assert.equal(second.status, 200)
  assert.equal(second.headers.get('ratelimit-remaining'), '0')

  const limited = await loggedRequest('/api/products', { headers })
  assert.equal(limited.status, 429)
  assert.deepEqual(limited.body, { error: 'Too many requests, please try again later' })
  assert.equal(limited.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN)
  const limitedLog = limited.records.find((record) => record.msg === 'request completed' && record.path === '/api/products')
  assert.ok(limitedLog)
  assert.equal(limitedLog.res.statusCode, 429)
  assert.equal(limitedLog.level, 40)
  assert.equal(limitedLog.requestId, limited.headers.get('x-request-id'))
})

test('unmatched routes preserve the JSON 404 contract and log at warn', async () => {
  const response = await loggedRequest('/api/does-not-exist')
  assert.equal(response.status, 404)
  assert.deepEqual(response.body, { error: 'Not found' })
  const completion = response.records.find((record) => record.msg === 'request completed' && record.path === '/api/does-not-exist')
  assert.ok(completion)
  assert.equal(completion.level, 40)
  assert.equal(completion.res.statusCode, 404)
})

test('authentication failures are logged without credentials', async () => {
  const response = await loggedRequest('/api/orders?token=order-query-secret', {
    headers: {
      Authorization: 'Bearer order-auth-secret',
      Cookie: 'other=order-cookie-secret',
      'X-Payment-Api-Key': 'order-payment-secret',
    },
  })
  assert.equal(response.status, 401)
  assert.deepEqual(response.body, { error: 'Unauthorized: No token provided' })
  for (const secret of ['order-query-secret', 'order-auth-secret', 'order-cookie-secret', 'order-payment-secret']) {
    assert.ok(!response.rawLogs.includes(secret), `authentication log leaked: ${secret}`)
  }
  const authFailure = response.records.find((record) => record.event === 'authentication_failure')
  const completion = response.records.find((record) => record.msg === 'request completed' && record.path === '/api/orders')
  assert.ok(authFailure)
  assert.ok(completion)
  assert.equal(authFailure.code, 'UNAUTHORIZED')
  assert.equal(authFailure.statusCode, 401)
  assert.equal(authFailure.requestId, completion.requestId)
  assert.equal(authFailure.requestId, response.headers.get('x-request-id'))
})

test('unexpected server errors preserve contract and redact internal details from logs', async () => {
  const originalMock = pool.query
  pool.query = async () => {
    throw new Error('query failed password=db-password-secret email=db-user-secret@example.com')
  }
  try {
    const response = await loggedRequest('/api/products', {
      headers: { 'X-Request-Id': 'db-error-request-1' },
    })
    assert.equal(response.status, 500)
    assert.deepEqual(response.body, { error: 'Internal server error' })
    assert.ok(!response.rawBody.includes('db-password-secret'))
    assert.ok(!response.rawBody.includes('db-user-secret@example.com'))
    assert.ok(!response.rawBody.includes('stack'))

    for (const secret of ['db-password-secret', 'db-user-secret@example.com']) {
      assert.ok(!response.rawLogs.includes(secret), `error log leaked: ${secret}`)
    }
    const appErrors = response.records.filter((record) => record.event === 'http_server_error')
    const completions = response.records.filter((record) => record.msg === 'request errored')
    assert.equal(appErrors.length, 1)
    assert.equal(completions.length, 1)
    assert.equal(appErrors[0].requestId, 'db-error-request-1')
    assert.equal(completions[0].requestId, 'db-error-request-1')
    assert.equal(appErrors[0].code, 'INTERNAL_ERROR')
    assert.equal(appErrors[0].err.type, 'Error')
  } finally {
    pool.query = originalMock
  }
})

test('payment callback behavior is unchanged and logs never expose API keys or event secrets', async () => {
  const chunks = []
  const logger = createLogger({
    level: 'info',
    destination: {
      write(chunk) {
        chunks.push(String(chunk))
      },
    },
  })
  const validKey = 'valid-callback-key-0123456789-abcdef'
  const suppliedInvalidKey = 'supplied-invalid-secret-key'
  const service = createPaymentStatusService(
    async () => ({ accepted: true, duplicate: false }),
    validKey,
    logger,
  )
  const event = {
    stripeEventId: 'evt_secret_event_id',
    orderUuid: '123e4567-e89b-42d3-a456-426614174000',
    paymentIntentId: 'pi_secret_intent',
    status: 'PAYMENT_STATUS_SUCCEEDED',
    amountMinorUnits: 17000,
    currency: 'eur',
  }
  const invoke = (request, key) => new Promise((resolve) => {
    service.ReportPaymentEvent(
      { request, metadata: { get: () => (key === undefined ? [] : [key]) } },
      (error, response) => resolve({ error, response }),
    )
  })

  const rejected = await invoke(event, suppliedInvalidKey)
  assert.equal(rejected.error.code, 16) // gRPC UNAUTHENTICATED
  assert.equal(rejected.error.message, 'Invalid service credentials')
  assert.equal(rejected.response, undefined)

  const accepted = await invoke(event, validKey)
  assert.equal(accepted.error, null)
  assert.deepEqual(accepted.response, { accepted: true, duplicate: false })

  const raw = chunks.join('')
  for (const secret of [validKey, suppliedInvalidKey, event.stripeEventId, event.orderUuid, event.paymentIntentId]) {
    assert.ok(!raw.includes(secret), `payment callback log leaked: ${secret}`)
  }
  const records = parseRecords(chunks)
  assert.ok(records.some((record) => record.event === 'payment_callback_auth_failed'))
  assert.ok(records.some((record) => record.event === 'payment_callback_processed'))
})

test('payment callback logging failures cannot break callback responses', async () => {
  const throwingLogger = {
    info() { throw new Error('logger info failed') },
    warn() { throw new Error('logger warn failed') },
    error() { throw new Error('logger error failed') },
  }
  const service = createPaymentStatusService(
    async () => ({ accepted: true, duplicate: false }),
    'valid-callback-key-0123456789-abcdef',
    throwingLogger,
  )
  const invoke = (request, key) => new Promise((resolve) => {
    service.ReportPaymentEvent(
      { request, metadata: { get: () => [key] } },
      (error, response) => resolve({ error, response }),
    )
  })
  const rejected = await invoke({}, 'bad-key')
  assert.equal(rejected.error.code, 16)
  const accepted = await invoke({}, 'valid-callback-key-0123456789-abcdef')
  assert.equal(accepted.error, null)
  assert.deepEqual(accepted.response, { accepted: true, duplicate: false })
})
