import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.PAYMENT_GRPC_API_KEY = 'test-shared-key-0123456789-abcdef'
process.env.NODE_ENV = 'test'
process.env.CORS_ORIGINS = 'https://fashion-storefront.netlify.app'

const [{ startApiServers }, appModule, databaseModule] = await Promise.all([
  import('./serverStartup.ts'),
  import('./app.ts'),
  import('./config/database/db.ts'),
])
const { default: app, setPaymentCallbackStatus } = appModule
const pool = databaseModule.default

test('HTTP and product APIs start when payment callback TLS initialization fails', async (t) => {
  const calls = []
  const errors = []
  const product = { uuid: 'product-test', name: 'Test shirt', price: '12.00' }
  const originalExecute = pool.execute
  const originalQuery = pool.query

  pool.query = async (sql, ...parameters) => {
    if (sql.startsWith('SELECT * FROM products')) {
      return [[product], []]
    }

    return originalQuery.call(pool, sql, ...parameters)
  }

  const servers = await startApiServers({
    app,
    port: 0,
    testConnection: async () => { calls.push('database') },
    runMigrations: async () => { calls.push('migrations') },
    startPaymentStatusServer: async () => {
      calls.push('callback')
      throw new Error('error:04800066:PEM routines::bad end line')
    },
    closePaymentGatewayClient: () => {},
    setPaymentCallbackStatus,
    logger: { log: () => {}, error: (message) => errors.push(message) },
  })

    t.after(() => {
    servers.shutdown()
    pool.query = originalQuery
  })

  assert.deepEqual(calls, ['database', 'migrations', 'callback'])
  assert.equal(servers.paymentCallbackAvailable, false)
  assert.match(errors[0], /HTTP API remains available.*Payment callbacks are unavailable/)

  const address = servers.httpServer.address()
  assert.ok(address && typeof address === 'object')
  const healthResponse = await fetch(`http://127.0.0.1:${address.port}/health`)
  assert.equal(healthResponse.status, 200)
  assert.deepEqual(await healthResponse.json(), { status: 'ok', paymentCallbacks: 'unavailable' })

  const productsResponse = await fetch(`http://127.0.0.1:${address.port}/api/products`)
  assert.equal(productsResponse.status, 200)
  assert.deepEqual(await productsResponse.json(), { data: [product] })

  const netlifyResponse = await fetch(`http://127.0.0.1:${address.port}/api/products`, {
    headers: { Origin: 'https://fashion-storefront.netlify.app' },
  })
  assert.equal(netlifyResponse.status, 200)
  assert.equal(netlifyResponse.headers.get('access-control-allow-origin'), 'https://fashion-storefront.netlify.app')
  assert.equal(netlifyResponse.headers.get('access-control-allow-credentials'), 'true')

  const localhostResponse = await fetch(`http://127.0.0.1:${address.port}/api/products`, {
    headers: { Origin: 'http://localhost:5173' },
  })
  assert.equal(localhostResponse.status, 200)
  assert.equal(localhostResponse.headers.get('access-control-allow-origin'), 'http://localhost:5173')

  const unauthorizedResponse = await fetch(`http://127.0.0.1:${address.port}/api/products`, {
    headers: { Origin: 'https://untrusted.example' },
  })
  assert.equal(unauthorizedResponse.status, 403)
  assert.deepEqual(await unauthorizedResponse.json(), { error: 'Origin is not allowed by CORS' })
})
