/**
 * Startup environment validation (P2-05). Centralizes the fail-fast
 * checks that previously lived inline (PORT parsing in server.ts,
 * DB_PASSWORD unchecked in db.ts). Values are never printed — errors
 * name the offending variable only. Called once from server.ts start();
 * long-lived modules keep their import-time checks (JWT secret,
 * TRUST_PROXY_HOPS, rate limits) which run before this.
 */
export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

export const DEFAULT_DEVELOPMENT_LOG_LEVEL: LogLevel = 'debug'
export const DEFAULT_PRODUCTION_LOG_LEVEL: LogLevel = 'info'
export const DEFAULT_TEST_LOG_LEVEL: LogLevel = 'silent'
export const DEFAULT_SLOW_REQUEST_THRESHOLD_MS = 1000

export interface ValidatedEnvironment {
  port: number
  logLevel: LogLevel
  slowRequestThresholdMs: number
}

export function resolveDefaultLogLevel(env: NodeJS.ProcessEnv = process.env): LogLevel {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase()
  if (nodeEnv === 'production') return DEFAULT_PRODUCTION_LOG_LEVEL
  if (nodeEnv === 'test') return DEFAULT_TEST_LOG_LEVEL
  return DEFAULT_DEVELOPMENT_LOG_LEVEL
}

/**
 * LOG_LEVEL is optional. Unset/blank uses the environment default:
 * production=info, development=debug, test=silent. An explicitly set
 * invalid value is a fatal misconfiguration and is never echoed in the
 * error message (the value could contain accidentally pasted secrets).
 */
export function parseLogLevel(env: NodeJS.ProcessEnv = process.env): LogLevel {
  const raw = env.LOG_LEVEL?.trim()
  if (!raw) return resolveDefaultLogLevel(env)
  const normalized = raw.toLowerCase()
  if ((LOG_LEVELS as readonly string[]).includes(normalized)) return normalized as LogLevel
  throw new Error(`Invalid LOG_LEVEL: expected one of ${LOG_LEVELS.join(', ')}`)
}

export function parseSlowRequestThresholdMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.SLOW_REQUEST_THRESHOLD_MS?.trim()
  if (!raw) return DEFAULT_SLOW_REQUEST_THRESHOLD_MS
  if (!/^\d+$/.test(raw)) {
    throw new Error('Invalid SLOW_REQUEST_THRESHOLD_MS: expected a positive integer')
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('Invalid SLOW_REQUEST_THRESHOLD_MS: expected a positive integer')
  }
  return value
}

export function parsePort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PORT?.trim()
  if (!raw) return 5000
  if (!/^\d+$/.test(raw)) {
    throw new Error('Invalid PORT: expected an integer between 1 and 65535')
  }
  const port = Number(raw)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid PORT: expected an integer between 1 and 65535')
  }
  return port
}

export function validateEnvironment(env: NodeJS.ProcessEnv = process.env): ValidatedEnvironment {
  if (!env.DB_PASSWORD?.trim()) {
    // db.ts also requires this at import; kept here so startup validation
    // is explicit and complete in one place.
    throw new Error('Missing required environment variable: DB_PASSWORD')
  }
  return {
    port: parsePort(env),
    logLevel: parseLogLevel(env),
    slowRequestThresholdMs: parseSlowRequestThresholdMs(env),
  }
}
