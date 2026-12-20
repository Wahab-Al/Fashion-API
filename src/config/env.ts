/**
 * Startup environment validation (P2-05). Centralizes the fail-fast
 * checks that previously lived inline (PORT parsing in server.ts,
 * DB_PASSWORD unchecked in db.ts). Values are never printed — errors
 * name the offending variable only. Called once from server.ts start();
 * long-lived modules keep their import-time checks (JWT secret,
 * TRUST_PROXY_HOPS, rate limits) which run before this.
 */
export interface ValidatedEnvironment {
  port: number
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
  return { port: parsePort(env) }
}
