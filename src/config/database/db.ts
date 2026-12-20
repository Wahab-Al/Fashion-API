import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
import { logger } from '../logger'


dotenv.config()

const requiredDatabaseSettings = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'] as const
const missingDatabaseSettings = requiredDatabaseSettings.filter(
  (setting) => !process.env[setting]?.trim()
)

if (missingDatabaseSettings.length > 0) {
  throw new Error(
    `Missing MySQL configuration: ${missingDatabaseSettings.join(', ')}. ` +
    'Create a local .env file based on .env.example.'
  )
}

/** Strict positive-int env parsing for pool sizing (set-but-invalid is fatal). */
function parsePoolInt(name: string, fallback: number, env: NodeJS.ProcessEnv): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid ${name} "${raw}": expected a positive integer`)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid ${name} "${raw}": expected a positive safe integer`)
  }
  return value
}

/**
 * Pool sizing (P2-04): bounded connections with a FINITE wait queue
 * (DB_QUEUE_LIMIT, default 100 — previously 0 = unbounded). When the
 * queue is full mysql2 rejects acquire attempts, which surface as a
 * generic 500 via the central handler instead of unbounded latency.
 */
export function buildPoolConfig(env: NodeJS.ProcessEnv = process.env) {
  const rawPort = env.DB_PORT?.trim()
  let port = 3306
  if (rawPort) {
    if (!/^\d+$/.test(rawPort)) throw new Error('Invalid DB_PORT: expected an integer between 1 and 65535')
    port = Number(rawPort)
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid DB_PORT: expected an integer between 1 and 65535')
    }
  }
  return {
    host: env.DB_HOST!,
    port,
    database: env.DB_NAME!,
    user: env.DB_USER!,
    password: env.DB_PASSWORD!,
    waitForConnections: true,
    connectionLimit: parsePoolInt('DB_CONNECTION_LIMIT', 10, env),
    queueLimit: parsePoolInt('DB_QUEUE_LIMIT', 100, env),
  }
}

const pool = mysql.createPool(buildPoolConfig())


export const testConnection = async() : Promise<void> => {
  try {
    const connection = await pool.getConnection()
    logger.info('Database connected successfully..')
    connection.release()
  }catch(error){
    const err = error as { code?: unknown; message?: unknown }
    logger.error('Database connection failed', { code: String(err?.code ?? 'unknown'), message: String(err?.message ?? 'unknown error') })
    process.exit(1)
  }
}

export default pool
