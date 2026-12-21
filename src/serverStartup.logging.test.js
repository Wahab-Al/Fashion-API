// Structured startup/shutdown event tests for the server lifecycle.
import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'

process.env.NODE_ENV = 'test'
process.env.LOG_LEVEL = 'silent'

const { startApiServers } = await import('./serverStartup.ts')
const { createLogger } = await import('./config/logger.ts')

const createMemoryLogger = () => {
  const chunks = []
  const logger = createLogger({
    level: 'info',
    destination: {
      write(chunk) {
        chunks.push(String(chunk))
      },
    },
  })
  return {
    logger,
    raw: () => chunks.join(''),
    records: () => chunks.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line)),
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const waitForEvent = async (memory, event, attempts = 40) => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const record = memory.records().find((entry) => entry.event === event)
    if (record) return record
    await delay(10)
  }
  assert.fail(`Timed out waiting for log event: ${event}`)
}

test('structured startup and graceful shutdown events are emitted once', async (t) => {
  const memory = createMemoryLogger()
  const app = express()
  app.get('/health', (_request, response) => response.status(200).json({ status: 'ok' }))
  let gatewayClientClosed = 0

  const servers = await startApiServers({
    app,
    port: 0,
    testConnection: async () => {},
    runMigrations: async () => {},
    startPaymentStatusServer: async () => ({
      tryShutdown(callback) { callback() },
      forceShutdown() {},
    }),
    closePaymentGatewayClient: () => { gatewayClientClosed += 1 },
    setPaymentCallbackStatus: () => {},
    logger: memory.logger,
  })
  t.after(() => {
    if (servers.httpServer.listening) servers.httpServer.close()
  })

  const started = await waitForEvent(memory, 'http_server_started')
  assert.equal(started.paymentCallbackAvailable, true)
  assert.equal(started.port, 0)
  assert.equal(started.msg, 'HTTP API started')

  assert.equal(servers.paymentCallbackAvailable, true)
  servers.shutdown()
  servers.shutdown()

  const shutdownStarted = await waitForEvent(memory, 'server_shutdown_started')
  const shutdownComplete = await waitForEvent(memory, 'server_shutdown_complete')
  assert.equal(shutdownStarted.paymentCallbackAvailable, true)
  assert.equal(shutdownComplete.paymentCallbackAvailable, true)
  assert.equal(gatewayClientClosed, 1)

  const shutdownStartedLogs = memory.records().filter((entry) => entry.event === 'server_shutdown_started')
  assert.equal(shutdownStartedLogs.length, 1)
})

test('payment callback startup failure is logged structurally without secrets', async (t) => {
  const memory = createMemoryLogger()
  const app = express()
  const statuses = []

  const servers = await startApiServers({
    app,
    port: 0,
    testConnection: async () => {},
    runMigrations: async () => {},
    startPaymentStatusServer: async () => {
      throw new Error('callback TLS failed password=startup-password-secret email=startup@example.com')
    },
    closePaymentGatewayClient: () => {},
    setPaymentCallbackStatus: (status) => statuses.push(status),
    logger: memory.logger,
  })
  t.after(() => {
    if (servers.httpServer.listening) servers.httpServer.close()
  })

  const failure = await waitForEvent(memory, 'payment_callback_startup_failed')
  assert.equal(failure.httpAvailable, true)
  assert.equal(failure.paymentCallbacksAvailable, false)
  assert.equal(failure.err.type, 'Error')
  assert.match(failure.msg, /HTTP API remains available.*Payment callbacks are unavailable/)
  assert.ok(!memory.raw().includes('startup-password-secret'))
  assert.ok(!memory.raw().includes('startup@example.com'))

  const started = await waitForEvent(memory, 'http_server_started')
  assert.equal(started.paymentCallbackAvailable, false)
  assert.deepEqual(statuses, ['starting', 'unavailable'])

  servers.shutdown()
  await waitForEvent(memory, 'server_shutdown_complete')
})
