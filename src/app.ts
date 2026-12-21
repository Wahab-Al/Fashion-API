import express from 'express'
import path from 'path'
import cookieParser from 'cookie-parser'
import router from './routes/authentication/authRoutes'
import cors from 'cors'
import userRouter from './routes/user/userRoutes'
import categoryRouter from './routes/category/categorieRoutes'
import addressRouter from './routes/address/addressRoutes'
import productRouter from './routes/product/productRoutes'
import orderRouter from './routes/order/orderRoutes'
import tokenRouter from './routes/token/tokenRoutes'
import cartRouter from './routes/cart/cartRoutes'
import { applySecurityMiddleware } from './config/security/security.config'
import { parseTrustProxyHops } from './config/security/proxy.config'
import pool from './config/database/db'
import { CorsOriginForbiddenError } from './errors/AppError'
import { notFoundHandler } from './middleware/error/notFoundHandler'
import { errorHandler } from './middleware/error/errorHandler'
import { httpLogger } from './middleware/httpLogger'

export type PaymentCallbackStatus = 'starting' | 'available' | 'unavailable'

const app = express()
// Trust proxy must be configured before any middleware that reads
// req.ip (rate limiting in applySecurityMiddleware below). Throws at
// startup when production configuration is missing/invalid (P2-03).
app.set('trust proxy', parseTrustProxyHops())
// Structured HTTP logging runs before all routes/security middleware so
// health checks, CORS rejections, rate-limit responses, auth failures,
// body-parser errors, and centralized errors all get a correlation ID and
// exactly one completion log. It does not alter request parsing or headers
// other than adding the X-Request-Id correlation response header.
app.use(httpLogger)
let paymentCallbackStatus: PaymentCallbackStatus = 'starting'

export const setPaymentCallbackStatus = (status: PaymentCallbackStatus): void => {
  paymentCallbackStatus = status
}

const configuredOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,https://fashion-storefront.netlify.app')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

app.get('/health', (_request, response) => {
  response.status(200).json({ status: 'ok', paymentCallbacks: paymentCallbackStatus })
})

/** Readiness (P2-05): distinct from liveness — requires a live DB round-trip. */
export const checkReadiness = async (
  executor: Pick<typeof pool, 'execute'> = pool,
): Promise<boolean> => {
  try {
    await executor.execute('SELECT 1')
    return true
  } catch {
    return false
  }
}

app.get('/ready', async (_request, response) => {
  const ready = await checkReadiness()
  response.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not ready' })
})

app.use(cors({
  origin: (origin, callback) => {
    const isLocalDevelopmentOrigin = process.env.NODE_ENV !== 'production'
      && /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin ?? '')

    if (!origin || configuredOrigins.includes(origin) || isLocalDevelopmentOrigin) {
      callback(null, true)
      return
    }

    callback(new CorsOriginForbiddenError('Origin is not allowed by CORS'))
  },
  credentials: true
}))

// Apply CORS before rate limiting so API errors still include CORS headers.
app.use(express.json())
applySecurityMiddleware(app)
app.use(cookieParser())

// Serve the catalog's product photos from the API repository.
app.use('/products', express.static(path.resolve(process.cwd(), 'public/products'), {
  setHeaders: (response) => response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
}))

app.use('/api/auth', router)
app.use('/api/users', userRouter)
app.use('/api/categories', categoryRouter)
app.use('/api/addresses', addressRouter)
app.use('/api/products', productRouter)
app.use('/api/orders', orderRouter)
app.use('/api/auth', tokenRouter)
app.use('/api/cart', cartRouter)

// Unmatched routes → JSON 404; everything thrown/rejected upstream
// (including CORS rejections and body-parser failures) → centralized handler.
app.use(notFoundHandler)
app.use(errorHandler)

export default app
