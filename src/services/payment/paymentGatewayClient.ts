import fs from 'node:fs'
import path from 'node:path'
import * as grpc from '@grpc/grpc-js'
import protoLoader from '@grpc/proto-loader'

interface PaymentIntentRequest {
  orderUuid: string
  amountMinorUnits: number
  currency: string
}
interface PaymentIntentResponse {
  paymentIntentId: string
  clientSecret: string
}
interface PaymentGatewayClient extends grpc.Client {
  createPaymentIntent(
    request: PaymentIntentRequest,
    metadata: grpc.Metadata,
    options: { deadline: Date },
    callback: (error: grpc.ServiceError | null, response?: PaymentIntentResponse) => void,
  ): grpc.ClientUnaryCall
}
interface PaymentGatewayConstructor {
  new (address: string, credentials: grpc.ChannelCredentials): PaymentGatewayClient
}

export class PaymentGatewayError extends Error {
  constructor(message = 'Payment gateway could not create the payment intent') {
    super(message)
    this.name = 'PaymentGatewayError'
  }
}

let client: PaymentGatewayClient | undefined
const getClient = (): PaymentGatewayClient => {
  if (client) return client
  const apiKey = process.env.PAYMENT_GRPC_API_KEY?.trim()
  if (!apiKey) throw new PaymentGatewayError('Payment gateway is not configured: PAYMENT_GRPC_API_KEY is missing')

  const tls = process.env.PAYMENT_GRPC_TLS === 'true'
  if (process.env.NODE_ENV === 'production' && !tls) {
    throw new PaymentGatewayError('Payment gateway is not configured for production TLS')
  }
  const definition = protoLoader.loadSync(path.resolve(process.cwd(), 'proto/payment.proto'), {
    keepCase: false,
    longs: Number,
    enums: String,
    defaults: true,
    oneofs: true,
  })
  const root = grpc.loadPackageDefinition(definition) as unknown as {
    fashion: { payment: { v1: { PaymentGateway: PaymentGatewayConstructor } } }
  }
  const credentials = tls
    ? grpc.credentials.createSsl(
        process.env.PAYMENT_GRPC_CA_CERT_PATH
          ? fs.readFileSync(process.env.PAYMENT_GRPC_CA_CERT_PATH)
          : undefined,
      )
    : grpc.credentials.createInsecure()
  const address = process.env.PAYMENT_GRPC_ADDRESS?.trim() || '127.0.0.1:50051'
  client = new root.fashion.payment.v1.PaymentGateway(address, credentials)
  return client
}

export const createPaymentIntent = (
  request: PaymentIntentRequest,
): Promise<PaymentIntentResponse> => {
  let paymentClient: PaymentGatewayClient
  let apiKey: string
  try {
    paymentClient = getClient()
    apiKey = process.env.PAYMENT_GRPC_API_KEY!.trim()
  } catch (error) {
    return Promise.reject(error)
  }
  const metadata = new grpc.Metadata()
  metadata.set('x-payment-api-key', apiKey)
  return new Promise((resolve, reject) => {
    paymentClient.createPaymentIntent(
      request,
      metadata,
      { deadline: new Date(Date.now() + 10_000) },
      (error, response) => {
        if (error || !response?.clientSecret || !response.paymentIntentId) {
          reject(new PaymentGatewayError())
          return
        }
        resolve(response)
      },
    )
  })
}

export const closePaymentGatewayClient = (): void => client?.close()