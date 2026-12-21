import fs from 'node:fs'
import path from 'node:path'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import crypto from 'node:crypto'
import type { Logger } from 'pino'
import { logger } from '../../config/logger'
import { recordPaymentEvent, PaymentEventInputError, PaymentEventOrderMismatchError } from './paymentEventService'

/**
 * Callback-server hardening knobs (master remediation).
 * - Key: PAYMENT_CALLBACK_API_KEY may differ from the outbound
 *   PAYMENT_GRPC_API_KEY (direction separation); falls back to the
 *   shared key for backwards compatibility.
 * - Bind: PAYMENT_STATUS_GRPC_BIND_ADDRESS (default 0.0.0.0 for private-
 *   network reachability between services — this listener must never be
 *   exposed on a public ingress; restrict to 127.0.0.1/private ranges in
 *   the deployment topology).
 * - mTLS: PAYMENT_STATUS_GRPC_REQUIRE_CLIENT_CERT=true additionally
 *   requires a CA (PAYMENT_STATUS_GRPC_CA_CERT_PATH/_PEM) and presents
 *   verified client certificates from the gateway.
 */
export const resolveCallbackApiKey = (env: NodeJS.ProcessEnv = process.env): string | undefined =>
  env.PAYMENT_CALLBACK_API_KEY?.trim() || env.PAYMENT_GRPC_API_KEY?.trim() || undefined

export const resolveCallbackBindAddress = (env: NodeJS.ProcessEnv = process.env): string => {
  const bind = env.PAYMENT_STATUS_GRPC_BIND_ADDRESS?.trim()
  if (bind !== undefined && (!bind || /\s/.test(bind))) {
    throw new Error('PAYMENT_STATUS_GRPC_BIND_ADDRESS is invalid')
  }
  return bind ?? '0.0.0.0'
}

export const parseRequireClientCert = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.PAYMENT_STATUS_GRPC_REQUIRE_CLIENT_CERT === 'true'

const apiKey = resolveCallbackApiKey()
const tls = process.env.PAYMENT_STATUS_GRPC_TLS === 'true'
const requireClientCert = parseRequireClientCert()
const bindAddress = resolveCallbackBindAddress()
const port = Number(process.env.PAYMENT_STATUS_GRPC_PORT || 50052)
if (!apiKey) throw new Error('PAYMENT_GRPC_API_KEY (or PAYMENT_CALLBACK_API_KEY) is required for payment status callbacks')
if (Buffer.byteLength(apiKey, 'utf8') < 32) throw new Error('Payment callback API key must be at least 32 bytes')
if (process.env.NODE_ENV === 'production' && !tls) throw new Error('PAYMENT_STATUS_GRPC_TLS=true is required in production')
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PAYMENT_STATUS_GRPC_PORT is invalid')

const secureEqual = (value: unknown, key: string): boolean => {
  const expected = Buffer.from(key)
  const actual = Buffer.from(typeof value === 'string' ? value : '')
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
}

export const createPaymentStatusService = (
  recordEvent = recordPaymentEvent,
  expectedApiKey = apiKey!,
  log: Pick<Logger, 'info' | 'warn' | 'error'> = logger,
) => {
  const logSafely = (
    level: 'info' | 'warn' | 'error',
    payload: Record<string, unknown>,
    message: string,
  ): void => {
    try {
      log[level](payload, message)
    } catch {
      // Logging failures must never affect payment callbacks.
    }
  }

  return {
    async ReportPaymentEvent(call: grpc.ServerUnaryCall<any, any>, callback: grpc.sendUnaryData<any>) {
      const supplied = call.metadata.get('x-payment-api-key')[0]
      if (!secureEqual(supplied, expectedApiKey)) {
        // Never log the supplied credential or shared key.
        logSafely(
          'warn',
          { event: 'payment_callback_auth_failed', code: 'UNAUTHENTICATED' },
          'Payment callback rejected: invalid service credentials',
        )
        callback({ code: grpc.status.UNAUTHENTICATED, message: 'Invalid service credentials' }); return
      }
      try {
        const result = await recordEvent(call.request)
        logSafely(
          'info',
          {
            event: 'payment_callback_processed',
            accepted: Boolean(result?.accepted),
            duplicate: Boolean(result?.duplicate),
          },
          'Payment callback processed',
        )
        callback(null, result)
      } catch (error) {
        if (error instanceof PaymentEventInputError) {
          logSafely(
            'warn',
            { event: 'payment_callback_invalid', code: 'INVALID_ARGUMENT' },
            'Payment callback rejected: invalid payment event',
          )
          callback({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid payment event' })
        } else if (error instanceof PaymentEventOrderMismatchError) {
          logSafely(
            'warn',
            { event: 'payment_callback_order_mismatch', code: 'PERMISSION_DENIED' },
            'Payment callback rejected: event is not associated with the order',
          )
          callback({ code: grpc.status.PERMISSION_DENIED, message: 'Payment event is not associated with the order' })
        } else {
          logSafely(
            'error',
            { event: 'payment_callback_failed', code: 'INTERNAL', err: error },
            'Payment event could not be recorded',
          )
          callback({ code: grpc.status.INTERNAL, message: 'Payment event could not be recorded' })
        }
      }
    },
  }
}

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
    let rootCerts: Buffer | null = null
    if (requireClientCert) {
      const caPem = process.env.PAYMENT_STATUS_GRPC_CA_CERT_PEM
      const caPath = process.env.PAYMENT_STATUS_GRPC_CA_CERT_PATH
      if (!caPem && !caPath) throw new Error('PAYMENT_STATUS_GRPC_CA_CERT_PEM or _PATH is required when client certificates are required')
      rootCerts = readPem(caPem, caPath)
    }
    credentials = grpc.ServerCredentials.createSsl(rootCerts, [{ cert_chain: readPem(certPem, certPath), private_key: readPem(keyPem, keyPath) }], requireClientCert)
  } else {
    if (requireClientCert) throw new Error('PAYMENT_STATUS_GRPC_REQUIRE_CLIENT_CERT requires TLS')
    credentials = grpc.ServerCredentials.createInsecure()
  }
  await new Promise<void>((resolve, reject) => server.bindAsync(`${bindAddress}:${port}`, credentials, (error) => {
    if (error) reject(error)
    else resolve()
  }))
  return server
}
