dotenv.config()
import express from 'express'
import path from 'path'
import cookieParser from 'cookie-parser'
import dotenv from 'dotenv'
import { testConnection }  from './config/database/db'
import { runMigrations } from './migrations/index'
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
import pc  from 'picocolors'




const app = express()
const PORT : number = process.env.PORT ? Number(process.env.PORT) : 5000

const configuredOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

app.use(cors({
  origin: (origin, callback) => {
    const isLocalDevelopmentOrigin = process.env.NODE_ENV !== 'production'
      && /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin ?? '')

    if (!origin || configuredOrigins.includes(origin) || isLocalDevelopmentOrigin) {
      callback(null, true)
      return
    }

    callback(new Error('Origin is not allowed by CORS'))
  },
  credentials: true
}))

// Apply CORS before rate limiting so API errors still include CORS headers.
app.use(express.json())

// Security and request sanitization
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


testConnection()
runMigrations()



app.listen(PORT, ()=>{
    console.log(pc.greenBright(`====== Server running on port ${PORT} ======`))
})


export default app
