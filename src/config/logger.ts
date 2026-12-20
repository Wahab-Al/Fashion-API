/**
 * Minimal structured logger (P2-05). Callers pass sanitized metadata
 * only — never request bodies, headers, cookies, or credentials.
 * Server-side diagnostics stay server-side; clients only ever receive
 * the central handler's generic messages.
 */
type LogMeta = Record<string, unknown>

export const logger = {
  info: (message: string, meta?: LogMeta): void => {
    console.log(message, meta ?? '')
  },
  error: (message: string, meta?: LogMeta): void => {
    console.error(message, meta ?? '')
  },
}
