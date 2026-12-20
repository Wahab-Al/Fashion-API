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

export type PaymentCallbackStatus = 'starting' | 'available' | 'unavailable'

class CorsOriginForbiddenError extends Error {
  readonly status = 403
}

const app = express()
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

// CORS rejects disallowed browser origins through Express error middleware.
// Return a clear 403 while leaving unrelated errors to Express's normal handler.
app.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
  if (error instanceof CorsOriginForbiddenError) {
    response.status(error.status).json({ error: 'Origin is not allowed by CORS' })
    return
  }
  next(error)
})

export default app
