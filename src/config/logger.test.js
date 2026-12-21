// Structured logging foundation tests: configuration, levels, JSON output,
// redaction (paths + manual objects), error serialization, and failure safety.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.NODE_ENV = 'test'
process.env.LOG_LEVEL = 'silent'

const {
  createLogger,
  createChildLogger,
  logger,
  sanitizeLogString,
  serializeError,
  REDACTED_VALUE,
  REDACTION_PATHS,
} = await import('./logger.ts')
const {
  parseLogLevel,
  parseSlowRequestThresholdMs,
  validateEnvironment,
  LOG_LEVELS,
} = await import('./env.ts')

const createMemoryDestination = () => {
  const chunks = []
  return {
    chunks,
    destination: {
      write(chunk) {
        chunks.push(String(chunk))
      },
    },
    raw() {
      return chunks.join('')
    },
    records() {
      return chunks
        .join('')
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line))
    },
  }
}

test('LOG_LEVEL validation accepts valid levels and rejects invalid ones clearly', () => {
  for (const level of LOG_LEVELS) {
    assert.equal(parseLogLevel({ LOG_LEVEL: level }), level)
  }
  assert.equal(parseLogLevel({ LOG_LEVEL: '  INFO  ' }), 'info')
  assert.equal(parseLogLevel({ LOG_LEVEL: 'Debug' }), 'debug')

  assert.throws(
    () => parseLogLevel({ LOG_LEVEL: 'super-secret-invalid-value' }),
    (error) => {
      assert.match(error.message, /Invalid LOG_LEVEL/)
      assert.match(error.message, /fatal/)
      assert.ok(!error.message.includes('super-secret-invalid-value'))
      return true
    },
  )
})

test('default log levels are production=info, development=debug, test=silent', () => {
  assert.equal(parseLogLevel({ NODE_ENV: 'production' }), 'info')
  assert.equal(parseLogLevel({ NODE_ENV: 'development' }), 'debug')
  assert.equal(parseLogLevel({ NODE_ENV: 'test' }), 'silent')
  assert.equal(parseLogLevel({}), 'debug')
  assert.equal(parseLogLevel({ NODE_ENV: 'production', LOG_LEVEL: '   ' }), 'info')
})

test('slow request threshold env parsing validates positive integers', () => {
  assert.equal(parseSlowRequestThresholdMs({}), 1000)
  assert.equal(parseSlowRequestThresholdMs({ SLOW_REQUEST_THRESHOLD_MS: '250' }), 250)
  for (const bad of ['0', '-5', '1.5', 'abc']) {
    assert.throws(
      () => parseSlowRequestThresholdMs({ SLOW_REQUEST_THRESHOLD_MS: bad }),
      /Invalid SLOW_REQUEST_THRESHOLD_MS/,
      bad,
    )
  }
})

test('validateEnvironment validates LOG_LEVEL and slow-request threshold', () => {
  const base = { DB_PASSWORD: 'test-value' }
  const validated = validateEnvironment({
    ...base,
    PORT: '4321',
    LOG_LEVEL: 'warn',
    SLOW_REQUEST_THRESHOLD_MS: '500',
  })
  assert.equal(validated.port, 4321)
  assert.equal(validated.logLevel, 'warn')
  assert.equal(validated.slowRequestThresholdMs, 500)

  assert.throws(() => validateEnvironment({ ...base, LOG_LEVEL: 'verbose' }), /Invalid LOG_LEVEL/)
  assert.throws(
    () => validateEnvironment({ ...base, SLOW_REQUEST_THRESHOLD_MS: '0' }),
    /Invalid SLOW_REQUEST_THRESHOLD_MS/,
  )
})

test('logger filters by configured level and emits correct numeric levels', () => {
  const memory = createMemoryDestination()
  const log = createLogger({ level: 'warn', destination: memory.destination })

  log.trace('trace hidden')
  log.debug('debug hidden')
  log.info('info hidden')
  log.warn({ event: 'test_warn' }, 'warn emitted')
  log.error({ event: 'test_error' }, 'error emitted')
  log.fatal({ event: 'test_fatal' }, 'fatal emitted')

  const records = memory.records()
  assert.deepEqual(records.map((record) => record.level), [40, 50, 60])
  assert.deepEqual(records.map((record) => record.msg), ['warn emitted', 'error emitted', 'fatal emitted'])
  assert.equal(records[0].event, 'test_warn')
  assert.ok(!memory.raw().includes('info hidden'))
})

test('production logger defaults to info and emits structured JSON with ISO timestamps', () => {
  const memory = createMemoryDestination()
  const log = createLogger({ env: { NODE_ENV: 'production' }, destination: memory.destination })
  assert.equal(log.level, 'info')

  log.info({ event: 'started', port: 5000 }, 'server started')
  const raw = memory.raw()
  assert.ok(raw.trim().startsWith('{'))
  assert.ok(raw.trim().endsWith('}'))
  assert.ok(!/\u001b\[/.test(raw), 'production logs must not contain ANSI pretty formatting')

  const [record] = memory.records()
  assert.equal(record.level, 30)
  assert.equal(record.msg, 'server started')
  assert.equal(record.event, 'started')
  assert.equal(record.port, 5000)
  assert.equal(typeof record.time, 'string')
  assert.ok(!Number.isNaN(Date.parse(record.time)), 'timestamp must be valid ISO time')
})

test('development defaults to debug and test defaults to silent', () => {
  const devMemory = createMemoryDestination()
  const devLogger = createLogger({ env: { NODE_ENV: 'development' }, destination: devMemory.destination })
  assert.equal(devLogger.level, 'debug')
  devLogger.debug('debug visible')
  assert.equal(devMemory.records()[0].level, 20)

  const testMemory = createMemoryDestination()
  const testLogger = createLogger({ env: { NODE_ENV: 'test' }, destination: testMemory.destination })
  assert.equal(testLogger.level, 'silent')
  testLogger.fatal('silent logger emits nothing')
  assert.equal(testMemory.chunks.length, 0)
})

test('singleton logger is exported with child logger support', () => {
  assert.equal(typeof logger.info, 'function')
  assert.equal(typeof logger.error, 'function')
  assert.equal(typeof logger.child, 'function')
  assert.equal(logger.level, 'silent')
})

test('Pino native redaction paths cover required sensitive fields and headers', () => {
  for (const field of [
    'password',
    'currentPassword',
    'newPassword',
    'accessToken',
    'refreshToken',
    'token',
    'authorization',
    'Authorization',
    'cookie',
    'cardNumber',
    'cvv',
    'cvc',
    'paymentToken',
    'paymentMethod',
    'x-payment-api-key',
    'JWT_SECRET',
    'DB_PASSWORD',
    'privateKey',
    'sessionSecret',
    'email',
    'phone',
    'address',
  ]) {
    assert.ok(
      REDACTION_PATHS.includes(field) || REDACTION_PATHS.includes(`["${field}"]`),
      `missing top-level redaction path: ${field}`,
    )
    assert.ok(
      REDACTION_PATHS.includes(`*.${field}`) || REDACTION_PATHS.includes(`*["${field}"]`),
      `missing nested redaction path: ${field}`,
    )
  }
  assert.ok(REDACTION_PATHS.includes('headers.cookie'))
  assert.ok(REDACTION_PATHS.includes('headers["set-cookie"]'))
  assert.ok(REDACTION_PATHS.includes('headers["x-payment-api-key"]'))
  assert.ok(REDACTION_PATHS.includes('*.*.headers.authorization'))
})

test('createLogger rejects invalid LOG_LEVEL clearly without echoing the value', () => {
  assert.throws(
    () => createLogger({ level: 'not-a-level-secret' }),
    (error) => {
      assert.match(error.message, /Invalid LOG_LEVEL/)
      assert.ok(!error.message.includes('not-a-level-secret'))
      return true
    },
  )
})

test('child bindings containing req/res/err use safe serializers', () => {
  const memory = createMemoryDestination()
  const log = createLogger({ level: 'info', destination: memory.destination })
  const rawRequest = {
    id: 'binding-request-1',
    method: 'GET',
    url: '/api/secret?token=query-binding-secret',
    originalUrl: '/api/secret?token=query-binding-secret',
    headers: {
      authorization: 'Bearer binding-auth-secret',
      cookie: 'session=binding-cookie-secret',
      'x-payment-api-key': 'binding-payment-secret',
    },
    body: { password: 'binding-body-secret' },
  }
  const rawResponse = {
    statusCode: 201,
    headers: { 'set-cookie': 'sid=response-cookie-secret' },
  }

  log.child({ req: rawRequest, res: rawResponse }).info({ event: 'bound' }, 'bound request')

  const raw = memory.raw()
  for (const secret of [
    'query-binding-secret',
    'binding-auth-secret',
    'binding-cookie-secret',
    'binding-payment-secret',
    'binding-body-secret',
    'response-cookie-secret',
  ]) {
    assert.ok(!raw.includes(secret), `child binding leaked: ${secret}`)
  }
  const [record] = memory.records()
  assert.deepEqual(record.req, { id: 'binding-request-1', method: 'GET', path: '/api/secret' })
  assert.deepEqual(record.res, { statusCode: 201 })
})

test('sensitive fields are redacted at top level, nested objects, arrays, and deep paths', () => {
  const memory = createMemoryDestination()
  const log = createLogger({ level: 'info', destination: memory.destination })
  const payload = {
    password: 'top-password-secret',
    currentPassword: 'current-password-secret',
    newPassword: 'new-password-secret',
    accessToken: 'access-token-secret',
    refreshToken: 'refresh-token-secret',
    token: 'token-secret-value',
    authorization: 'Bearer auth-secret-value',
    Authorization: 'Bearer auth-uppercase-secret',
    cookie: 'sid=cookie-secret-value',
    'set-cookie': 'sid=set-cookie-secret-value',
    cardNumber: '4111111111111111',
    cvv: '917',
    cvc: '318',
    paymentToken: 'payment-token-secret',
    paymentMethod: 'payment-method-secret',
    'x-payment-api-key': 'payment-api-key-secret',
    JWT_SECRET: 'jwt-secret-value',
    apiKey: 'application-api-key-secret',
    DB_PASSWORD: 'database-password-secret',
    privateKey: '-----BEGIN PRIVATE KEY-----\nprivate-key-material\n-----END PRIVATE KEY-----',
    sessionSecret: 'session-secret-value',
    email: 'customer-secret@example.com',
    phone: '+15551234567',
    address: '123 Private Street',
    user: {
      password: 'nested-password-secret',
      cards: [
        { cardNumber: '5555555555554444', cvv: '789' },
        { cardNumber: '4000000000000002', cvc: '246' },
      ],
    },
    deep: { level1: { level2: { level3: { refreshToken: 'deep-refresh-secret' } } } },
    headers: {
      authorization: 'Bearer headers-auth-secret',
      cookie: 'session=headers-cookie-secret',
      'set-cookie': 'session=headers-set-cookie-secret',
      'x-payment-api-key': 'headers-payment-key-secret',
    },
  }
  const originalSnapshot = JSON.stringify(payload)

  log.info(payload, 'application event')

  const raw = memory.raw()
  const secrets = [
    'top-password-secret', 'current-password-secret', 'new-password-secret',
    'access-token-secret', 'refresh-token-secret', 'token-secret-value',
    'auth-secret-value', 'auth-uppercase-secret', 'cookie-secret-value',
    'set-cookie-secret-value', '4111111111111111', '917', '318',
    'payment-token-secret', 'payment-method-secret', 'payment-api-key-secret',
    'jwt-secret-value', 'application-api-key-secret', 'database-password-secret',
    'private-key-material', 'session-secret-value', 'customer-secret@example.com',
    '+15551234567', '123 Private Street', 'nested-password-secret',
    '5555555555554444', '789', '4000000000000002', '246',
    'deep-refresh-secret', 'headers-auth-secret', 'headers-cookie-secret',
    'headers-set-cookie-secret', 'headers-payment-key-secret',
  ]
  for (const secret of secrets) {
    assert.ok(!raw.includes(secret), `leaked secret: ${secret}`)
  }
  assert.ok(raw.includes(REDACTED_VALUE))
  assert.equal(JSON.stringify(payload), originalSnapshot, 'logging must not mutate caller data')

  const [record] = memory.records()
  assert.equal(record.password, REDACTED_VALUE)
  assert.equal(record.user.password, REDACTED_VALUE)
  assert.equal(record.user.cards[0].cardNumber, REDACTED_VALUE)
  assert.equal(record.deep.level1.level2.level3.refreshToken, REDACTED_VALUE)
  assert.equal(record.headers['x-payment-api-key'], REDACTED_VALUE)
})

test('manual free-form strings are scrubbed of credentials, tokens, emails, and query secrets', () => {
  const memory = createMemoryDestination()
  const log = createLogger({ level: 'info', destination: memory.destination })
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signatureValue'
  const message = [
    'password=hunter2',
    'token=plain-token-value',
    'Authorization: Bearer bearer-secret-value',
    `jwt=${jwt}`,
    'contact user@example.com',
    'GET /reset?token=query-secret-value&email=query@example.com',
    'mysql://dbuser:dbpass@db.internal/app',
  ].join(' | ')

  log.info(message)
  const raw = memory.raw()
  for (const secret of [
    'hunter2', 'plain-token-value', 'bearer-secret-value', 'signatureValue',
    'user@example.com', 'query-secret-value', 'query@example.com', 'dbpass',
  ]) {
    assert.ok(!raw.includes(secret), `leaked string secret: ${secret}`)
  }

  const direct = sanitizeLogString('cookie: session=abc123; theme=dark')
  assert.ok(!direct.includes('abc123'))
  assert.ok(!sanitizeLogString('-----BEGIN RSA PRIVATE KEY-----\nsecret\n-----END RSA PRIVATE KEY-----').includes('secret'))
})

test('child loggers sanitize contextual bindings and manual nested objects', () => {
  const memory = createMemoryDestination()
  const log = createLogger({ level: 'info', destination: memory.destination })
  const child = createChildLogger(
    {
      requestId: 'req-child-1',
      password: 'child-password-secret',
      user: { email: 'child-email-secret@example.com', accessToken: 'child-token-secret' },
    },
    log,
  )
  child.info({ nested: { refreshToken: 'nested-child-token-secret' } }, 'handler event')

  const raw = memory.raw()
  assert.ok(!raw.includes('child-password-secret'))
  assert.ok(!raw.includes('child-email-secret@example.com'))
  assert.ok(!raw.includes('child-token-secret'))
  assert.ok(!raw.includes('nested-child-token-secret'))

  const [record] = memory.records()
  assert.equal(record.requestId, 'req-child-1')
  assert.equal(record.password, REDACTED_VALUE)
})

test('error objects serialize diagnostics without sensitive properties or secrets', () => {
  const memory = createMemoryDestination()
  const log = createLogger({ level: 'info', destination: memory.destination })
  const error = Object.assign(
    new Error('query failed password=error-password-secret email=error@example.com'),
    {
      code: 'ER_TEST',
      errno: 1045,
      password: 'error-property-secret',
      authorization: 'Bearer error-property-auth-secret',
    },
  )

  log.error({ err: error }, 'operation failed')
  log.error(error, 'direct error')
  log.error({ context: { err: new Error('inner failure token=inner-token-secret') } }, 'nested error')

  const raw = memory.raw()
  for (const secret of [
    'error-password-secret',
    'error@example.com',
    'error-property-secret',
    'error-property-auth-secret',
    'inner-token-secret',
  ]) {
    assert.ok(!raw.includes(secret), `leaked error secret: ${secret}`)
  }

  const records = memory.records()
  assert.equal(records.length, 3)
  const serialized = records[0].err
  assert.equal(serialized.type, 'Error')
  assert.ok(serialized.message.includes(REDACTED_VALUE))
  assert.equal(typeof serialized.stack, 'string')
  assert.equal(serialized.code, 'ER_TEST')
  assert.equal(serialized.errno, 1045)
  assert.ok(!('password' in serialized))
  assert.ok(!('authorization' in serialized))

  assert.equal(records[1].err.type, 'Error')
  assert.equal(typeof records[1].err.message, 'string')
  assert.equal(records[2].context.err.type, 'Error')

  const plain = serializeError(error)
  assert.equal(plain.type, 'Error')
  assert.ok(!JSON.stringify(plain).includes('error-password-secret'))
  assert.deepEqual(serializeError('plain password=string-secret'), {
    type: 'Error',
    message: `plain password=${REDACTED_VALUE}`,
  })
})

test('logging destination failures never throw into the application', () => {
  const failingDestination = {
    write() {
      throw new Error('simulated logging failure')
    },
  }
  const log = createLogger({ level: 'trace', destination: failingDestination })
  assert.doesNotThrow(() => log.info('hello'))
  assert.doesNotThrow(() => log.warn({ password: 'secret' }, 'warning'))
  assert.doesNotThrow(() => log.error(new Error('boom')))

  const failingLogger = createLogger({ level: 'info', destination: failingDestination })
  const child = failingLogger.child({ requestId: 'rid' })
  assert.doesNotThrow(() => child.error({ event: 'payment_failed' }, 'failed'))
})
