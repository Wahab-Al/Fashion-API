import type { Application } from 'express'
import type { Server as HttpServer } from 'node:http'
import type * as grpc from '@grpc/grpc-js'
import pc from 'picocolors'
import type { PaymentCallbackStatus } from './app'

interface StartupOptions {
  app: Application
  port: number
  testConnection: () => Promise<void>
  runMigrations: () => Promise<void>
  startPaymentStatusServer: () => Promise<grpc.Server>
  closePaymentGatewayClient: () => void
  setPaymentCallbackStatus: (status: PaymentCallbackStatus) => void
  logger?: Pick<Console, 'log' | 'error'>
}

export interface RunningServers {
  httpServer: HttpServer
  paymentStatusServer?: grpc.Server
  paymentCallbackAvailable: boolean
  shutdown: () => void
}

export const startApiServers = async (options: StartupOptions): Promise<RunningServers> => {
  const {
    app,
    port,
    testConnection,
    runMigrations,
    startPaymentStatusServer,
    closePaymentGatewayClient,
    setPaymentCallbackStatus,
    logger = console,
  } = options

  // Database availability and schema initialization remain hard startup requirements.
  await testConnection()
  await runMigrations()

  const httpServer = await new Promise<HttpServer>((resolve, reject) => {
    const server = app.listen(port, () => resolve(server))
    server.once('error', reject)
  })

  let paymentStatusServer: grpc.Server | undefined
  setPaymentCallbackStatus('starting')
  try {
    paymentStatusServer = await startPaymentStatusServer()
    setPaymentCallbackStatus('available')
  } catch (error) {
    setPaymentCallbackStatus('unavailable')
    const detail = error instanceof Error ? error.message : 'unknown initialization error'
    logger.error(`Payment status gRPC callback initialization failed; HTTP API remains available. Payment callbacks are unavailable: ${detail}`)
  }

  logger.log(pc.greenBright(`====== HTTP API on ${port}; payment callback gRPC ${paymentStatusServer ? 'ready' : 'unavailable'} ======`))

  let stopping = false
  const shutdown = (): void => {
    if (stopping) return
    stopping = true
    const timeout = setTimeout(() => {
      paymentStatusServer?.forceShutdown()
      httpServer.closeAllConnections?.()
    }, 10000)
    timeout.unref()

    const closeHttpServer = (): void => {
      httpServer.close(() => {
        clearTimeout(timeout)
        closePaymentGatewayClient()
      })
    }

    if (paymentStatusServer) paymentStatusServer.tryShutdown(closeHttpServer)
    else closeHttpServer()
  }

  return { httpServer, paymentStatusServer, paymentCallbackAvailable: Boolean(paymentStatusServer), shutdown }
}
