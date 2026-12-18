import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import protoLoader from '@grpc/proto-loader'

process.env.PAYMENT_GRPC_API_KEY = 'test-shared-key-0123456789-abcdef'
process.env.PAYMENT_GRPC_TLS = 'false'
process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.NODE_ENV = 'test'

const grpc = await import('@grpc/grpc-js')

test('Fashion-API client speaks the Gateway CreatePaymentIntent protobuf contract', async (t) => {
  const definition = protoLoader.loadSync(path.resolve('proto/payment.proto'), { keepCase: false, longs: Number, enums: String, defaults: true })
  const root = grpc.loadPackageDefinition(definition)
  const server = new grpc.Server()
  server.addService(root.fashion.payment.v1.PaymentGateway.service, {
    createPaymentIntent(call, callback) {
      assert.equal(call.metadata.get('x-payment-api-key')[0], process.env.PAYMENT_GRPC_API_KEY)
      assert.equal(call.request.amountMinorUnits, 17000)
      callback(null, { paymentIntentId: 'pi_interop', clientSecret: 'pi_interop_secret' })
    },
  })
  const port = await new Promise((resolve, reject) => server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, value) => error ? reject(error) : resolve(value)))
  process.env.PAYMENT_GRPC_ADDRESS = `127.0.0.1:${port}`
  const clientModule = await import('./paymentGatewayClient.ts')
  t.after(() => { clientModule.closePaymentGatewayClient(); server.forceShutdown() })
  const result = await clientModule.createPaymentIntent({
    orderUuid: '123e4567-e89b-42d3-a456-426614174000', amountMinorUnits: 17000, currency: 'eur',
  })
  assert.deepEqual(result, { paymentIntentId: 'pi_interop', clientSecret: 'pi_interop_secret' })
})

test('retries one transient gRPC failure with the identical idempotent order request', async () => {
  const { invokeCreatePaymentIntent } = await import('./paymentGatewayClient.ts')
  let attempts = 0
  const request = { orderUuid: '123e4567-e89b-42d3-a456-426614174000', amountMinorUnits: 17000, currency: 'eur' }
  const result = await invokeCreatePaymentIntent({
    createPaymentIntent(received, metadata, options, callback) {
      attempts += 1
      assert.deepEqual(received, request)
      assert.equal(metadata.get('x-payment-api-key')[0], process.env.PAYMENT_GRPC_API_KEY)
      assert.ok(options.deadline instanceof Date)
      if (attempts === 1) callback({ code: grpc.status.UNAVAILABLE })
      else callback(null, { paymentIntentId: 'pi_retry', clientSecret: 'pi_retry_secret' })
    },
  }, request, process.env.PAYMENT_GRPC_API_KEY)
  assert.equal(attempts, 2)
  assert.equal(result.paymentIntentId, 'pi_retry')
})
