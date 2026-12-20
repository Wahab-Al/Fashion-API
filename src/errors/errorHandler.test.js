// P2-01 centralized error handling tests. Pure unit tests against the
// handler + domain error classes — no database or network is contacted.
import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.PAYMENT_GRPC_API_KEY = 'test-shared-key-0123456789-abcdef'
process.env.NODE_ENV = 'test'

const {
  AppError, ConflictError, CorsOriginForbiddenError, ValidationError,
} = await import('./AppError.ts')
const { errorHandler, resolveHttpError } = await import('../middleware/error/errorHandler.ts')
const { notFoundHandler } = await import('../middleware/error/notFoundHandler.ts')
const { CartItemNotFoundError } = await import('../services/cart/cartService.ts')
const { OrderInputError } = await import('../services/order/orderInput.ts')
const {
  IdempotencyConflictError, IdempotencyInProgressError, InvalidOrderStatusTransitionError,
} = await import('../services/order/orderService.ts')
const { PaymentGatewayError } = await import('../services/payment/paymentGatewayClient.ts')
const { RefreshTokenReuseError } = await import('../services/token/tokenService.ts')

const fakeRes = () => ({
  statusCode: null,
  body: null,
  headersSent: false,
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
})

function runHandler(error, res = fakeRes()) {
  const forwarded = []
  const originalError = console.error
  console.error = () => {} // silence expected 5xx server-side logging
  try {
    errorHandler(error, {}, res, (err) => forwarded.push(err))
  } finally {
    console.error = originalError
  }
  return { res, forwarded }
}

test('AppError serialization carries status, code, safe message and details', () => {
  const err = new ValidationError([{ field: 'email', message: 'Invalid email' }])
  assert.equal(err.statusCode, 400)
  assert.equal(err.code, 'VALIDATION_FAILED')
  assert.equal(err.operational, true)
  assert.deepEqual(err.toJSON(), {
    error: 'Validation failed',
    code: 'VALIDATION_FAILED',
    details: [{ field: 'email', message: 'Invalid email' }],
  })
  assert.equal(new AppError(500, 'INTERNAL', 'Internal server error').operational, false)
})

test('unknown errors return a generic 500 without leaking message or stack', () => {
  const secret = 'SELECT * FROM users WHERE password = super-secret-value'
  const { res } = runHandler(new Error(secret))
  assert.equal(res.statusCode, 500)
  assert.deepEqual(res.body, { error: 'Internal server error' })
  const serialised = JSON.stringify(res.body)
  assert.ok(!serialised.includes('super-secret-value'))
  assert.ok(!serialised.includes('SELECT'))
  assert.ok(!serialised.includes('at Object'))
})

test('arbitrary status/statusCode properties on unknown errors are not trusted', () => {
  const err = Object.assign(new Error('boom with secret internals'), { status: 418, statusCode: 200 })
  const { res } = runHandler(err)
  assert.equal(res.statusCode, 500)
})

test('CORS origin rejection returns 403 with the legacy body', () => {
  const { res } = runHandler(new CorsOriginForbiddenError())
  assert.equal(res.statusCode, 403)
  assert.deepEqual(res.body, { error: 'Origin is not allowed by CORS' })
})

test('invalid JSON body returns safe 400; oversized body returns 413', () => {
  const parseErr = Object.assign(new Error('Unexpected token } in JSON'), { type: 'entity.parse.failed', status: 400 })
  const bad = runHandler(parseErr).res
  assert.equal(bad.statusCode, 400)
  assert.deepEqual(bad.body, { error: 'Invalid JSON body' })

  const largeErr = Object.assign(new Error('request entity too large'), { type: 'entity.too.large', status: 413 })
  const large = runHandler(largeErr).res
  assert.equal(large.statusCode, 413)
  assert.deepEqual(large.body, { error: 'Request body too large' })
})

test('Zod failures return 400 with safe field-level details only', () => {
  const schema = z.object({ email: z.email(), password: z.string().min(8) })
  const parsed = schema.safeParse({ email: 'not-an-email', password: 's3cr3t' })
  assert.equal(parsed.success, false)
  const { res } = runHandler(parsed.error)
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.error, 'Validation failed')
  assert.ok(Array.isArray(res.body.details) && res.body.details.length >= 2)
  assert.ok(res.body.details.every((d) => typeof d.field === 'string' && typeof d.message === 'string'))
  assert.ok(!JSON.stringify(res.body).includes('s3cr3t'))
})

test('known domain errors retain correct status codes', () => {
  const cases = [
    [new CartItemNotFoundError(), 404, 'Cart item not found'],
    [new OrderInputError('Insufficient product stock'), 400, 'Insufficient product stock'],
    [new IdempotencyConflictError(), 409, 'Idempotency key already used with a different payload'],
    [new IdempotencyInProgressError(), 409, 'Order creation already in progress for this idempotency key'],
    [new InvalidOrderStatusTransitionError('delivered', 'cancelled'), 409, "Cannot transition order from 'delivered' to 'cancelled'"],
    [new ConflictError('Email already registered'), 409, 'Email already registered'],
  ]
  for (const [err, status, message] of cases) {
    const { res } = runHandler(err)
    assert.equal(res.statusCode, status, `${err.name}`)
    assert.deepEqual(res.body, { error: message }, `${err.name}`)
  }
})

test('PaymentGatewayError is genericized to 503 and hides internal detail', () => {
  const { res } = runHandler(new PaymentGatewayError('gateway exploded with secret token', true))
  assert.equal(res.statusCode, 503)
  assert.deepEqual(res.body, { error: 'Payment service unavailable' })
})

test('RefreshTokenReuseError maps to a generic 401 session message', () => {
  const { res } = runHandler(new RefreshTokenReuseError())
  assert.equal(res.statusCode, 401)
  assert.deepEqual(res.body, { error: 'Invalid session' })
})

test('DB duplicate-entry and JWT failures map safely', () => {
  const dup = Object.assign(new Error("Duplicate entry 'a@b.c' for key 'users.email'"), { code: 'ER_DUP_ENTRY' })
  const dupRes = runHandler(dup).res
  assert.equal(dupRes.statusCode, 409)
  assert.deepEqual(dupRes.body, { error: 'Duplicate resource' })

  const jwtRes = runHandler(Object.assign(new Error('jwt expired at secret'), { name: 'TokenExpiredError' })).res
  assert.equal(jwtRes.statusCode, 401)
  assert.deepEqual(jwtRes.body, { error: 'Unauthorized' })
})

test('headersSent errors are forwarded to Express without writing a response', () => {
  const res = fakeRes()
  res.headersSent = true
  const err = new Error('late failure')
  const { forwarded } = runHandler(err, res)
  assert.equal(forwarded.length, 1)
  assert.equal(forwarded[0], err)
  assert.equal(res.statusCode, null)
  assert.equal(res.body, null)
})

test('notFoundHandler returns JSON 404', () => {
  const res = fakeRes()
  notFoundHandler({}, res)
  assert.equal(res.statusCode, 404)
  assert.deepEqual(res.body, { error: 'Not found' })
})

test('non-operational AppError (500) is sanitized to a generic 500', () => {
  const err = new AppError(500, 'DB_SECRET', 'connection failed password=hunter2 host=db.internal', {
    operational: false,
    details: [{ field: 'internal', message: 'sensitive detail' }],
  })
  const { res } = runHandler(err)
  assert.equal(res.statusCode, 500)
  assert.deepEqual(res.body, { error: 'Internal server error' })
  assert.ok(!JSON.stringify(res.body).includes('hunter2'))
  assert.ok(!('details' in res.body))
})

test('non-operational AppError (503) is also sanitized to 500', () => {
  const { res } = runHandler(new AppError(503, 'PROVIDER_SECRET', 'provider exploded with credentials', { operational: false }))
  assert.equal(res.statusCode, 500)
  assert.deepEqual(res.body, { error: 'Internal server error' })
})

test('operational ConflictError and ValidationError still surface safely', () => {
  const conflict = runHandler(new ConflictError('Seat already taken')).res
  assert.equal(conflict.statusCode, 409)
  assert.deepEqual(conflict.body, { error: 'Seat already taken' })

  const validation = runHandler(new ValidationError([{ field: 'email', message: 'Invalid email' }])).res
  assert.equal(validation.statusCode, 400)
  assert.deepEqual(validation.body, {
    error: 'Validation failed',
    details: [{ field: 'email', message: 'Invalid email' }],
  })
})

test('AppError rejects invalid HTTP status codes at construction', () => {
  for (const status of [200, 399, 600, NaN, 400.5, -1]) {
    assert.throws(
      () => new AppError(status, 'X_TEST', 'message'),
      /Invalid HTTP status code/,
      `status=${status}`,
    )
  }
  assert.doesNotThrow(() => new AppError(400, 'X_TEST', 'message'))
  assert.doesNotThrow(() => new AppError(599, 'X_TEST', 'message'))
})

test('FK-restricted delete (ER_ROW_IS_REFERENCED_2/1451) maps to safe 409 without SQL leakage', () => {
  const byCode = Object.assign(new Error("Cannot delete or update a parent row: secret constraint 'fk_products_category'"), { code: 'ER_ROW_IS_REFERENCED_2' })
  const r1 = runHandler(byCode).res
  assert.equal(r1.statusCode, 409)
  assert.deepEqual(r1.body, { error: 'Resource is in use' })
  assert.ok(!JSON.stringify(r1.body).includes('secret'))

  const byErrno = Object.assign(new Error('Cannot delete or update a parent row'), { errno: 1451 })
  const r2 = runHandler(byErrno).res
  assert.equal(r2.statusCode, 409)
  assert.deepEqual(r2.body, { error: 'Resource is in use' })
})

test('validateUuidParam passes valid UUIDs and returns consistent 400 for malformed ones', async () => {
  const { validateUuidParam } = await import('../middleware/validate/validateMiddleware.ts')
  const run = (params) => {
    let forwarded
    validateUuidParam()({ params }, {}, (err) => { forwarded = err })
    return forwarded
  }
  assert.equal(run({ uuid: '11111111-1111-4111-8111-111111111111' }), undefined)
  for (const bad of ['not-a-uuid', '', '12345', undefined, 42]) {
    const err = run({ uuid: bad })
    assert.ok(err, `uuid=${String(bad)}`)
    const { res } = runHandler(err)
    assert.equal(res.statusCode, 400, `uuid=${String(bad)}`)
    assert.equal(res.body.error, 'Validation failed')
    assert.deepEqual(res.body.details, [{ field: 'uuid', message: 'Invalid UUID format' }])
  }
})

test('resolveHttpError never trusts unknown error status fields', () => {
  assert.deepEqual(
    resolveHttpError(Object.assign(new Error('x'), { status: 200 })),
    { status: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' },
  )
})
