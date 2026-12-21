import type { Application } from 'express'
import type { Server as HttpServer } from 'node:http'
import type * as grpc from '@grpc/grpc-js'
import type { Logger } from 'pino'
import type { PaymentCallbackStatus } from './app'
import { logger as defaultLogger } from './config/logger'

type StructuredStartupLogger = Pick<Logger, 'info' | 'warn' | 'error'>
type LegacyStartupLogger = Pick<Console, 'log' | 'error'>

interface StartupOptions {
  app: Application
  port: number
  testConnection: () => Promise<void>
  runMigrations: () => Promise<void>
  startPaymentStatusServer: () => Promise<grpc.Server>
  closePaymentGatewayClient: () => void
  setPaymentCallbackStatus: (status: PaymentCallbackStatus) => void
  logger?: StructuredStartupLogger | LegacyStartupLogger
}

export interface RunningServers {
  httpServer: HttpServer
  paymentStatusServer?: grpc.Server
  paymentCallbackAvailable: boolean
  shutdown: () => void
}

const isStructuredLogger = (logger: StructuredStartupLogger | LegacyStartupLogger): logger is StructuredStartupLogger =>
  typeof (logger as StructuredStartupLogger).info === 'function'
  && typeof (logger as StructuredStartupLogger).warn === 'function'

export const startApiServers = async (options: StartupOptions): Promise<RunningServers> => {
  const {
    app,
    port,
    testConnection,
    runMigrations,
    startPaymentStatusServer,
    closePaymentGatewayClient,
    setPaymentCallbackStatus,
    logger = defaultLogger,
  } = options
  const structured = isStructuredLogger(logger)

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
    if (structured) {
      logger.error(
        {
          event: 'payment_callback_startup_failed',
          httpAvailable: true,
          paymentCallbacksAvailable: false,
          err: error,
        },
        'Payment status gRPC callback initialization failed; HTTP API remains available. Payment callbacks are unavailable',
      )
    } else {
      logger.error(`Payment status gRPC callback initialization failed; HTTP API remains available. Payment callbacks are unavailable: ${detail}`)
    }
  }

  const paymentCallbackAvailable = Boolean(paymentStatusServer)
  if (structured) {
    logger.info(
      { event: 'http_server_started', port, paymentCallbackAvailable },
      'HTTP API started',
    )
  } else {
    logger.log(`====== HTTP API on ${port}; payment callback gRPC ${paymentStatusServer ? 'ready' : 'unavailable'} ======`)
  }

  let stopping = false
  const shutdown = (): void => {
    if (stopping) return
    stopping = true
    if (structured) {
      logger.info({ event: 'server_shutdown_started', paymentCallbackAvailable }, 'Server shutdown started')
    } else {
      logger.log('Server shutdown started')
    }
    const timeout = setTimeout(() => {
      if (structured) {
        logger.warn({ event: 'server_shutdown_forced', paymentCallbackAvailable }, 'Server shutdown timed out; forcing close')
      } else {
        logger.log('Server shutdown timed out; forcing close')
      }
      paymentStatusServer?.forceShutdown()
      httpServer.closeAllConnections?.()
    }, 10000)
    timeout.unref()

    const closeHttpServer = (): void => {
      httpServer.close(() => {
        clearTimeout(timeout)
        closePaymentGatewayClient()
        if (structured) {
          logger.info({ event: 'server_shutdown_complete', paymentCallbackAvailable }, 'Server shutdown complete')
        } else {
          logger.log('Server shutdown complete')
        }
      })
    }

    if (paymentStatusServer) paymentStatusServer.tryShutdown(closeHttpServer)
    else closeHttpServer()
  }

  return { httpServer, paymentStatusServer, paymentCallbackAvailable, shutdown }
}
