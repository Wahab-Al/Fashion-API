// HTTP logging middleware tests: request IDs, completion logs, levels,
// response time, slow requests, sanitization, error integration, and
// logging-failure availability.
import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'

// Test-only environment setup (never uses local .env or production credentials).
// errorHandler transitively imports services that initialize the MySQL pool,
// so these must be set before the dynamic imports below.
process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'
process.env.LOG_LEVEL = 'silent'

const { createLogger } = await import('../config/logger.ts')
const {
  createHttpLogger,
  isValidRequestId,
  resolveRequestId,
  REQUEST_ID_RESPONSE_HEADER,
} = await import('./httpLogger.ts')
const { errorHandler } = await import('./error/errorHandler.ts')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const createMemoryLogger = () => {
  const chunks = []
  const logger = createLogger({
    level: 'info',
    destination: {
      write(chunk) {
        chunks.push(String(chunk))
      },
    },
  })
  return {
    logger,
    raw: () => chunks.join(''),
    records: () => chunks.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line)),
  }
}

const startApp = async (app) => {
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, () => resolve(instance))
  })
  const address = server.address()
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

const waitForLogFlush = () => new Promise((resolve) => setTimeout(resolve, 20))

const buildTestApp = (logger, slowRequestThresholdMs = 1000) => {
  const app = express()
  app.use(createHttpLogger({ logger, slowRequestThresholdMs }))
  app.use(express.json())

  app.get('/ok', (_request, response) => {
    response.status(200).json({ ok: true })
  })
  app.post('/created', (_request, response) => {
    response.status(201).json({ created: true })
  })
  app.get('/bad', (_request, response) => {
    response.status(400).json({ error: 'Bad request' })
  })
  app.get('/server-error', (_request, response) => {
    response.status(500).json({ error: 'Internal server error' })
  })
  app.get('/slow', (_request, response) => {
    setTimeout(() => response.status(200).json({ slow: true }), 30)
  })
  app.get('/items/:id', (request, response) => {
    response.status(200).json({ id: request.params.id })
  })
  app.get('/handler', (request, response) => {
    request.log.info({ event: 'handler_event', password: 'handler-password-secret' }, 'handler ran')
    response.status(200).json({ requestId: request.id })
  })
  app.get('/redact-app', (request, response) => {
    request.log.info(
      {
        event: 'redact_app_event',
        user: { email: 'app-user-secret@example.com' },
        refreshToken: 'app-refresh-secret',
        authorization: 'Bearer app-auth-secret',
      },
      'application log',
    )
    response.status(200).json({ ok: true })
  })
  app.get('/throw', (_request, _response, next) => {
    next(new Error('unexpected failure password=throw-password-secret'))
  })
  app.use(errorHandler)
  return app
}

test('request ID validation accepts safe IDs and rejects unsafe input', () => {
  assert.equal(isValidRequestId('req-123'), true)
  assert.equal(isValidRequestId('A1.b_c:d'), true)
  assert.equal(isValidRequestId(''), false)
  assert.equal(isValidRequestId('-starts-with-dash'), false)
  assert.equal(isValidRequestId('has spaces'), false)
  assert.equal(isValidRequestId('line\nbreak'), false)
  assert.equal(isValidRequestId('x'.repeat(129)), false)
  assert.equal(isValidRequestId(123), false)

  assert.deepEqual(resolveRequestId('valid-id-1'), { id: 'valid-id-1', generated: false })
  assert.deepEqual(resolveRequestId(['array-id-1']), { id: 'array-id-1', generated: false })
  const generated = resolveRequestId('bad id<script>')
  assert.equal(generated.generated, true)
  assert.match(generated.id, UUID_RE)
})

test('successful GET request logs one completion record with request context', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const response = await fetch(`${baseUrl}/ok`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  await waitForLogFlush()

  const records = memory.records()
  const completions = records.filter((record) => record.msg === 'request completed')
  assert.equal(completions.length, 1)
  const [completion] = completions
  assert.equal(completion.level, 30)
  assert.equal(completion.method, 'GET')
  assert.equal(completion.path, '/ok')
  assert.equal(completion.req.method, 'GET')
  assert.equal(completion.req.path, '/ok')
  assert.equal(completion.res.statusCode, 200)
  assert.equal(typeof completion.responseTime, 'number')
  assert.ok(completion.responseTime >= 0)
  assert.equal(completion.slow, false)
  assert.equal(typeof completion.requestId, 'string')
  assert.equal(response.headers.get('x-request-id'), completion.requestId)
})

test('successful POST request logs without exposing request body', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const response = await fetch(`${baseUrl}/created`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'body-user-secret@example.com',
      password: 'body-password-secret',
      cardNumber: '4111111111111111',
      token: 'body-token-secret',
    }),
  })
  assert.equal(response.status, 201)
  await waitForLogFlush()

  const raw = memory.raw()
  for (const secret of ['body-user-secret@example.com', 'body-password-secret', '4111111111111111', 'body-token-secret']) {
    assert.ok(!raw.includes(secret), `request body leaked: ${secret}`)
  }
  const [completion] = memory.records().filter((record) => record.msg === 'request completed')
  assert.equal(completion.level, 30)
  assert.equal(completion.req.method, 'POST')
  assert.equal(completion.req.path, '/created')
  assert.equal(completion.res.statusCode, 201)
})

test('HTTP 4xx responses log at warn and 5xx responses log at error', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const bad = await fetch(`${baseUrl}/bad`)
  assert.equal(bad.status, 400)
  await waitForLogFlush()
  const badCompletion = memory.records().find((record) => record.msg === 'request completed')
  assert.equal(badCompletion.level, 40)
  assert.equal(badCompletion.res.statusCode, 400)

  const failed = await fetch(`${baseUrl}/server-error`)
  assert.equal(failed.status, 500)
  await waitForLogFlush()
  const errorCompletion = memory.records().find((record) => record.msg === 'request errored')
  assert.equal(errorCompletion.level, 50)
  assert.equal(errorCompletion.res.statusCode, 500)
  assert.equal(errorCompletion.err, undefined)
})

test('valid incoming request ID is reused and correlated across request lifecycle', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const response = await fetch(`${baseUrl}/handler`, {
    headers: { 'X-Request-Id': 'client-request-123' },
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-request-id'), 'client-request-123')
  assert.deepEqual(await response.json(), { requestId: 'client-request-123' })
  await waitForLogFlush()

  const records = memory.records()
  const handlerRecord = records.find((record) => record.msg === 'handler ran')
  const completion = records.find((record) => record.msg === 'request completed')
  assert.ok(handlerRecord)
  assert.ok(completion)
  assert.equal(handlerRecord.requestId, 'client-request-123')
  assert.equal(completion.requestId, 'client-request-123')
  assert.equal(completion.req.id, 'client-request-123')
  assert.equal(handlerRecord.password, '[Redacted]')
  assert.ok(!memory.raw().includes('handler-password-secret'))
})

test('missing or invalid incoming request ID generates a safe UUID', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const generatedResponse = await fetch(`${baseUrl}/ok`)
  assert.equal(generatedResponse.status, 200)
  const generatedId = generatedResponse.headers.get(REQUEST_ID_RESPONSE_HEADER)
  assert.match(generatedId, UUID_RE)
  await waitForLogFlush()
  const generatedLog = memory.records().find((record) => record.msg === 'request completed')
  assert.equal(generatedLog.requestId, generatedId)

  const invalidValue = `bad request id ${'x'.repeat(180)}`
  const invalidResponse = await fetch(`${baseUrl}/ok`, {
    headers: { 'X-Request-Id': invalidValue },
  })
  assert.equal(invalidResponse.status, 200)
  const invalidResponseId = invalidResponse.headers.get(REQUEST_ID_RESPONSE_HEADER)
  assert.match(invalidResponseId, UUID_RE)
  await waitForLogFlush()
  const invalidLog = memory.records().filter((record) => record.msg === 'request completed').pop()
  assert.equal(invalidLog.requestId, invalidResponseId)
  assert.notEqual(invalidLog.requestId, invalidValue)
  assert.ok(!memory.raw().includes(invalidValue))
})

test('slow requests are flagged and logged at warn without duplicate completion logs', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger, 5))
  t.after(close)

  const response = await fetch(`${baseUrl}/slow`)
  assert.equal(response.status, 200)
  await waitForLogFlush()

  const completions = memory.records().filter((record) => record.msg === 'request completed')
  assert.equal(completions.length, 1)
  const [completion] = completions
  assert.equal(completion.level, 40)
  assert.equal(completion.slow, true)
  assert.equal(completion.slowThresholdMs, 5)
  assert.ok(completion.responseTime >= 25)
})

test('HTTP logs never expose authorization headers, cookies, payment keys, or query secrets', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const response = await fetch(
    `${baseUrl}/ok?token=query-token-secret&email=query-user-secret@example.com&password=query-password-secret`,
    {
      headers: {
        Authorization: 'Bearer header-auth-secret',
        Cookie: 'access_token=cookie-access-secret; refresh_token=cookie-refresh-secret',
        'x-payment-api-key': 'payment-api-key-secret',
      },
    },
  )
  assert.equal(response.status, 200)
  await waitForLogFlush()

  const raw = memory.raw()
  for (const secret of [
    'query-token-secret',
    'query-user-secret@example.com',
    'query-password-secret',
    'header-auth-secret',
    'cookie-access-secret',
    'cookie-refresh-secret',
    'payment-api-key-secret',
  ]) {
    assert.ok(!raw.includes(secret), `HTTP log leaked: ${secret}`)
  }
  const [completion] = memory.records().filter((record) => record.msg === 'request completed')
  assert.equal(completion.req.path, '/ok')
  assert.equal(completion.path, '/ok')
  assert.ok(!raw.includes('authorization'))
  assert.ok(!raw.includes('set-cookie'))
})

test('application logger child redacts manual sensitive objects', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const response = await fetch(`${baseUrl}/redact-app`)
  assert.equal(response.status, 200)
  await waitForLogFlush()

  const raw = memory.raw()
  for (const secret of ['app-user-secret@example.com', 'app-refresh-secret', 'app-auth-secret']) {
    assert.ok(!raw.includes(secret), `application log leaked: ${secret}`)
  }
  const appRecord = memory.records().find((record) => record.msg === 'application log')
  assert.ok(appRecord)
  assert.equal(appRecord.refreshToken, '[Redacted]')
  assert.equal(appRecord.authorization, '[Redacted]')
})

test('unexpected errors keep response contract, log once, and correlate via request ID', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const response = await fetch(`${baseUrl}/throw`, {
    headers: { 'X-Request-Id': 'error-request-1' },
  })
  assert.equal(response.status, 500)
  const body = await response.json()
  assert.deepEqual(body, { error: 'Internal server error' })
  assert.ok(!JSON.stringify(body).includes('throw-password-secret'))
  assert.ok(!JSON.stringify(body).includes('at '))
  await waitForLogFlush()

  const records = memory.records()
  const appErrors = records.filter((record) => record.event === 'http_server_error')
  const completions = records.filter((record) => record.msg === 'request errored')
  assert.equal(appErrors.length, 1)
  assert.equal(completions.length, 1)
  assert.equal(appErrors[0].requestId, 'error-request-1')
  assert.equal(completions[0].requestId, 'error-request-1')
  assert.equal(appErrors[0].statusCode, 500)
  assert.equal(appErrors[0].code, 'INTERNAL_ERROR')
  assert.equal(appErrors[0].err.type, 'Error')
  assert.equal(appErrors[0].path, '/throw')
  assert.ok(!memory.raw().includes('throw-password-secret'))
})

test('invalid JSON body errors keep the error contract and do not leak the body', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const postResponse = await fetch(`${baseUrl}/created`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"password":"invalid-json-password-secret",',
  })
  assert.equal(postResponse.status, 400)
  assert.deepEqual(await postResponse.json(), { error: 'Invalid JSON body' })
  await waitForLogFlush()

  assert.ok(!memory.raw().includes('invalid-json-password-secret'))
  const records = memory.records()
  const clientError = records.find((record) => record.event === 'http_client_error' && record.path === '/created')
  assert.ok(clientError)
  assert.equal(clientError.statusCode, 400)
  assert.equal(clientError.code, 'INVALID_JSON')
})

test('logging failures cannot break HTTP availability or response contracts', async (t) => {
  const failingLogger = createLogger({
    level: 'info',
    destination: {
      write() {
        throw new Error('simulated logger outage')
      },
    },
  })
  assert.doesNotThrow(() => failingLogger.info('still safe'))
  const { baseUrl, close } = await startApp(buildTestApp(failingLogger))
  t.after(close)

  const response = await fetch(`${baseUrl}/ok`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  assert.match(response.headers.get('x-request-id'), UUID_RE)
})

test('matched route pattern is logged and token-like path segments are redacted', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.path-token-signature'
  const [routeResponse, tokenResponse] = await Promise.all([
    fetch(`${baseUrl}/items/item-1?email=route-query-secret@example.com`),
    fetch(`${baseUrl}/items/${token}`),
  ])
  assert.equal(routeResponse.status, 200)
  assert.equal(tokenResponse.status, 200)
  await waitForLogFlush()

  const records = memory.records().filter((record) => record.msg === 'request completed')
  const routeLog = records.find((record) => record.path === '/items/item-1')
  assert.ok(routeLog)
  assert.equal(routeLog.route, '/items/:id')
  assert.equal(routeLog.req.path, '/items/item-1')

  const tokenLog = records.find((record) => record.route === '/items/:id' && record.path !== '/items/item-1')
  assert.ok(tokenLog)
  assert.equal(tokenLog.req.path, '/items/:redacted')
  assert.ok(!memory.raw().includes(token))
  assert.ok(!memory.raw().includes('route-query-secret@example.com'))
})

test('client-aborted requests log once at warn as request aborted', async (t) => {
  const memory = createMemoryLogger()
  const app = express()
  app.use(createHttpLogger({ logger: memory.logger }))
  app.get('/hang', (request, response) => {
    const timer = setTimeout(() => {
      if (!response.writableEnded) response.status(200).json({ late: true })
    }, 80)
    response.on('close', () => clearTimeout(timer))
  })
  const { baseUrl, close } = await startApp(app)
  t.after(close)

  const controller = new AbortController()
  const pending = fetch(`${baseUrl}/hang`, { signal: controller.signal })
  setTimeout(() => controller.abort(), 10)
  await assert.rejects(pending)
  await waitForLogFlush()

  const abortedRecords = memory.records().filter((record) => record.msg === 'request aborted')
  assert.equal(abortedRecords.length, 1)
  assert.equal(abortedRecords[0].level, 40)
  assert.equal(abortedRecords[0].path, '/hang')
})

test('each request produces exactly one completion log', async (t) => {
  const memory = createMemoryLogger()
  const { baseUrl, close } = await startApp(buildTestApp(memory.logger))
  t.after(close)

  await fetch(`${baseUrl}/ok`)
  await fetch(`${baseUrl}/ok`)
  await fetch(`${baseUrl}/bad`)
  await waitForLogFlush()

  const records = memory.records()
  assert.equal(records.filter((record) => record.msg === 'request completed').length, 3)
  assert.equal(records.filter((record) => record.msg === 'request errored').length, 0)
  assert.equal(records.filter((record) => record.path === '/ok' && record.msg === 'request completed').length, 2)
})
