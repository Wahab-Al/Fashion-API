import fs from 'node:fs'
import path from 'node:path'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import crypto from 'node:crypto'
import { recordPaymentEvent, PaymentEventInputError, PaymentEventOrderMismatchError } from './paymentEventService'

const apiKey = process.env.PAYMENT_GRPC_API_KEY?.trim()
const tls = process.env.PAYMENT_STATUS_GRPC_TLS === 'true'
const port = Number(process.env.PAYMENT_STATUS_GRPC_PORT || 50052)
if (!apiKey) throw new Error('PAYMENT_GRPC_API_KEY is required for payment status callbacks')
if (Buffer.byteLength(apiKey, 'utf8') < 32) throw new Error('PAYMENT_GRPC_API_KEY must be at least 32 bytes')
if (process.env.NODE_ENV === 'production' && !tls) throw new Error('PAYMENT_STATUS_GRPC_TLS=true is required in production')
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PAYMENT_STATUS_GRPC_PORT is invalid')

const secureEqual = (value: unknown, key: string): boolean => {
  const expected = Buffer.from(key)
  const actual = Buffer.from(typeof value === 'string' ? value : '')
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
}

export const createPaymentStatusService = (recordEvent = recordPaymentEvent, expectedApiKey = apiKey!) => ({
  async ReportPaymentEvent(call: grpc.ServerUnaryCall<any, any>, callback: grpc.sendUnaryData<any>) {
    const supplied = call.metadata.get('x-payment-api-key')[0]
    if (!secureEqual(supplied, expectedApiKey)) { callback({ code: grpc.status.UNAUTHENTICATED, message: 'Invalid service credentials' }); return }
    try {
      const result = await recordEvent(call.request)
      callback(null, result)
    } catch (error) {
      if (error instanceof PaymentEventInputError) callback({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid payment event' })
      else if (error instanceof PaymentEventOrderMismatchError) callback({ code: grpc.status.PERMISSION_DENIED, message: 'Payment event is not associated with the order' })
      else callback({ code: grpc.status.INTERNAL, message: 'Payment event could not be recorded' })
    }
  },
})

const protoPath = path.resolve(process.cwd(), 'proto/payment.proto')
const definition = protoLoader.loadSync(protoPath, { keepCase: false, longs: Number, enums: String, defaults: true })
const loaded = grpc.loadPackageDefinition(definition) as unknown as {
  fashion: { payment: { v1: { PaymentStatusCallback: { service: grpc.ServiceDefinition } } } }
}
const callbackService = loaded.fashion.payment.v1.PaymentStatusCallback.service

export const startPaymentStatusServer = async (): Promise<grpc.Server> => {
  const server = new grpc.Server()
  server.addService(callbackService, createPaymentStatusService())
  let credentials: grpc.ServerCredentials
  if (tls) {
    const certPath = process.env.PAYMENT_STATUS_GRPC_TLS_CERT_PATH
    const keyPath = process.env.PAYMENT_STATUS_GRPC_TLS_KEY_PATH
    const certPem = process.env.PAYMENT_STATUS_GRPC_TLS_CERT_PEM
    const keyPem = process.env.PAYMENT_STATUS_GRPC_TLS_KEY_PEM
    if (!(certPath && keyPath) && !(certPem && keyPem)) throw new Error('Payment status gRPC TLS certificate/key PEM or paths are required')
    const readPem = (pem: string | undefined, filePath: string | undefined): Buffer => pem
      ? Buffer.from(pem.replace(/\\n/g, '\n'))
      : fs.readFileSync(filePath!)
    credentials = grpc.ServerCredentials.createSsl(null, [{ cert_chain: readPem(certPem, certPath), private_key: readPem(keyPem, keyPath) }], false)
  } else {
    credentials = grpc.ServerCredentials.createInsecure()
  }
  await new Promise<void>((resolve, reject) => server.bindAsync(`0.0.0.0:${port}`, credentials, (error) => {
    if (error) reject(error)
    else resolve()
  }))
  return server
}
