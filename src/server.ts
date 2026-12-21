import app, { setPaymentCallbackStatus } from './app'
import { testConnection } from './config/database/db'
import { runMigrations } from './migrations/index'
import { closePaymentGatewayClient } from './services/payment/paymentGatewayClient'
import { startApiServers } from './serverStartup'
import { validateEnvironment } from './config/env'
import { logger } from './config/logger'

const start = async (): Promise<void> => {
  const { port: PORT } = validateEnvironment()
  const servers = await startApiServers({
    app,
    port: PORT,
    testConnection,
    runMigrations,
    // Load callback TLS configuration inside the optional-start boundary. Module
    // initialization errors (including malformed PEM) must not prevent HTTP startup.
    startPaymentStatusServer: async () => {
      const { startPaymentStatusServer } = await import('./services/payment/paymentStatusServer')
      return startPaymentStatusServer()
    },
    closePaymentGatewayClient,
    setPaymentCallbackStatus,
  })

  process.once('SIGTERM', servers.shutdown)
  process.once('SIGINT', servers.shutdown)
}

start().catch((error: unknown) => {
  logger.fatal({ event: 'application_startup_failed', err: error }, 'Fashion-API startup failed')
  process.exitCode = 1
})

export default app
