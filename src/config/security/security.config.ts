import { Application, Request } from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import hpp from "hpp";

/**
 * Strict positive-integer env parsing (P2-03): an explicitly set but
 * invalid value is a fatal misconfiguration, never a silent fallback.
 * Unset/blank keeps the documented default.
 */
export function parsePositiveIntEnv(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${name} "${raw}": expected a positive integer`)
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid ${name} "${raw}": expected a positive safe integer`)
  }
  return value
}

/**
 * NOTE (P2-03): both limiters use express-rate-limit's default in-process
 * MemoryStore. That is correct for a SINGLE application replica only —
 * counters are per-process and reset on restart. Multi-instance
 * deployment requires a shared store (e.g. Redis); do not scale replicas
 * behind this configuration expecting global limits.
 */

// NOTE (P2 XSS architecture): no global input sanitization middleware.
// User-controlled text is stored verbatim (never destructively mutated);
// XSS defence is boundary validation (Zod schemas + URL protocol
// allowlists), Helmet security headers/CSP, parameterized SQL, and
// output encoding by the React frontend (which never renders raw HTML).

const skipLocalDevelopmentRateLimit = (request: Request): boolean => {
  if (process.env.NODE_ENV === 'production') return false

  const address = request.ip ?? request.socket.remoteAddress ?? ''
  return address === '::1'
    || address === '127.0.0.1'
    || address === '::ffff:127.0.0.1'
}


/**
 * @description Applies all security middleware to the Express application
 * @param app Express application instance
 */
export const applySecurityMiddleware = (app: Application) : void =>{
  app.use(helmet())

  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: parsePositiveIntEnv('RATE_LIMIT_MAX', 100),
    skip: skipLocalDevelopmentRateLimit,
    message: {
      error: 'Too many requests, please try again later'
    },
    standardHeaders: true,
    legacyHeaders: false
  })

  // HTTP security headers
  app.use(limiter)

  // Brute force protection — 100 requests per 15 minutes per IP
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: parsePositiveIntEnv('AUTH_RATE_LIMIT_MAX', 10),
    skip: skipLocalDevelopmentRateLimit,
    message: { error: 'Too many auth attempts, please try again later' },
    standardHeaders: true,
    legacyHeaders: false
  })

  // Auth routes stricter limit — 10 requests per 15 minutes
  app.use('/api/auth', authLimiter)

  // HTTP parameter pollution
  app.use(hpp())
}
