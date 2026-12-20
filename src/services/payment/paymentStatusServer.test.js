import test from 'node:test'
import assert from 'node:assert/strict'

process.env.PAYMENT_GRPC_API_KEY = 'test-shared-key-0123456789-abcdef'
process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.NODE_ENV = 'test'
const { createPaymentStatusService } = await import('./paymentStatusServer.ts')
const { PaymentEventInputError, PaymentEventOrderMismatchError } = await import('./paymentEventService.ts')
const grpc = await import('@grpc/grpc-js')
import protoLoader from '@grpc/proto-loader'
import path from 'node:path'

const event = { stripeEventId: 'evt_123', orderUuid: '123e4567-e89b-42d3-a456-426614174000', paymentIntentId: 'pi_123', status: 'PAYMENT_STATUS_SUCCEEDED', amountMinorUnits: 17000, currency: 'eur' }
const call = (request, key) => ({ request, metadata: { get: () => key === undefined ? [] : [key] } })
const invoke = (service, request, key) => new Promise((resolve) => service.ReportPaymentEvent(call(request, key), (error, response) => resolve({ error, response })))

test('callback rejects absent and invalid shared credentials', async () => {
  let called = false
  const service = createPaymentStatusService(async () => { called = true; return { accepted: true, duplicate: false } }, 'test-shared-key-0123456789-abcdef')
  assert.equal((await invoke(service, event, undefined)).error.code, grpc.status.UNAUTHENTICATED)
  assert.equal((await invoke(service, event, 'wrong')).error.code, grpc.status.UNAUTHENTICATED)
  assert.equal(called, false)
})

test('callback returns a gRPC failure when the payment event was not recorded', async () => {
  const service = createPaymentStatusService(async () => { throw new Error('database write failed') }, 'test-shared-key-0123456789-abcdef')
  const result = await invoke(service, event, 'test-shared-key-0123456789-abcdef')
  assert.equal(result.error.code, grpc.status.INTERNAL)
  assert.equal(result.response, undefined)
})

test('maps accepted, malformed and unassociated verified events', async () => {
  const accepted = createPaymentStatusService(async () => ({ accepted: true, duplicate: true }), 'test-shared-key-0123456789-abcdef')
  assert.deepEqual((await invoke(accepted, event, 'test-shared-key-0123456789-abcdef')).response, { accepted: true, duplicate: true })
  const invalid = createPaymentStatusService(async () => { throw new PaymentEventInputError() }, 'test-shared-key-0123456789-abcdef')
  assert.equal((await invoke(invalid, event, 'test-shared-key-0123456789-abcdef')).error.code, grpc.status.INVALID_ARGUMENT)
  const mismatch = createPaymentStatusService(async () => { throw new PaymentEventOrderMismatchError() }, 'test-shared-key-0123456789-abcdef')
  assert.equal((await invoke(mismatch, event, 'test-shared-key-0123456789-abcdef')).error.code, grpc.status.PERMISSION_DENIED)
})

test('Gateway callback protobuf client interoperates with the API gRPC service', async (t) => {
  const definition = protoLoader.loadSync(path.resolve('proto/payment.proto'), { keepCase: false, longs: Number, enums: String, defaults: true })
  const root = grpc.loadPackageDefinition(definition)
  const server = new grpc.Server()
  server.addService(root.fashion.payment.v1.PaymentStatusCallback.service,
    createPaymentStatusService(async () => ({ accepted: true, duplicate: false }), process.env.PAYMENT_GRPC_API_KEY),
  )
  const port = await new Promise((resolve, reject) => server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, value) => error ? reject(error) : resolve(value)))
  const client = new root.fashion.payment.v1.PaymentStatusCallback(`127.0.0.1:${port}`, grpc.credentials.createInsecure())
  t.after(() => { client.close(); server.forceShutdown() })
  const metadata = new grpc.Metadata(); metadata.set('x-payment-api-key', process.env.PAYMENT_GRPC_API_KEY)
  const result = await new Promise((resolve, reject) => client.reportPaymentEvent(event, metadata, (error, value) => error ? reject(error) : resolve(value)))
  assert.equal(result.accepted, true)
})

test('callback hardening helpers: separate key, bind address, client-cert flag', async () => {
  const { resolveCallbackApiKey, resolveCallbackBindAddress, parseRequireClientCert } =
    await import('./paymentStatusServer.ts')
  const K1 = 'a'.repeat(40)
  const K2 = 'b'.repeat(40)
  // Direction-separated key wins; shared key is the fallback.
  assert.equal(resolveCallbackApiKey({ PAYMENT_GRPC_API_KEY: K1, PAYMENT_CALLBACK_API_KEY: K2 }), K2)
  assert.equal(resolveCallbackApiKey({ PAYMENT_GRPC_API_KEY: K1 }), K1)
  assert.equal(resolveCallbackApiKey({}), undefined)
  // Bind defaults preserve private-network reachability; explicit values validated.
  assert.equal(resolveCallbackBindAddress({}), '0.0.0.0')
  assert.equal(resolveCallbackBindAddress({ PAYMENT_STATUS_GRPC_BIND_ADDRESS: '127.0.0.1' }), '127.0.0.1')
  assert.throws(() => resolveCallbackBindAddress({ PAYMENT_STATUS_GRPC_BIND_ADDRESS: 'bad addr' }), /BID|BIND|Bind|bind/)
  assert.equal(parseRequireClientCert({ PAYMENT_STATUS_GRPC_REQUIRE_CLIENT_CERT: 'true' }), true)
  assert.equal(parseRequireClientCert({ PAYMENT_STATUS_GRPC_REQUIRE_CLIENT_CERT: 'false' }), false)
  assert.equal(parseRequireClientCert({}), false)
})
