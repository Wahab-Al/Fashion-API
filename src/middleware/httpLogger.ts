/**
 * HTTP request logging middleware (pino-http).
 *
 * - Reuses incoming X-Request-Id only when it passes strict validation;
 *   otherwise generates a UUID.
 * - Exposes the request ID via req.id, req.log child bindings, and the
 *   X-Request-Id response header.
 * - Logs one completion record per request with method, sanitized path/route,
 *   status code, response time, and level (4xx warn, 5xx error, slow warn).
 * - Never logs request/response bodies, raw headers, cookies, or query values.
 */
import crypto from 'node:crypto'
import type { Request } from 'express'
import pinoHttp, { startTime, type HttpLogger } from 'pino-http'
import type { Logger } from 'pino'
import {
  logger as defaultLogger,
  getRoutePath,
  sanitizeRequestPath,
  serializeError,
  serializeRequest,
  serializeResponse,
} from '../config/logger'
import { parseSlowRequestThresholdMs } from '../config/env'

export const REQUEST_ID_HEADER = 'x-request-id'
export const REQUEST_ID_RESPONSE_HEADER = 'X-Request-Id'
export const MAX_REQUEST_ID_LENGTH = 128
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/

export function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_REQUEST_ID_LENGTH
    && REQUEST_ID_PATTERN.test(value)
}

export function resolveRequestId(headerValue: unknown): { id: string; generated: boolean } {
  const candidate = Array.isArray(headerValue) ? headerValue[0] : headerValue
  if (isValidRequestId(candidate)) return { id: candidate, generated: false }
  return { id: crypto.randomUUID(), generated: true }
}

export function getRequestId(request: Partial<Request> | { id?: unknown } | undefined): string | undefined {
  if (!request) return undefined
  const id = (request as { id?: unknown }).id
  if (typeof id === 'string' && id.length > 0) return id
  if (typeof id === 'number' && Number.isFinite(id)) return String(id)
  return undefined
}

/** Returns the request-scoped child logger (with requestId binding) or a safe fallback. */
export function getRequestLogger(request: Partial<Request> | { id?: unknown; log?: Logger } | undefined): Logger {
  const candidate = request as { id?: unknown; log?: Logger } | undefined
  const requestLogger = candidate?.log
  if (
    requestLogger
    && typeof requestLogger.info === 'function'
    && typeof requestLogger.error === 'function'
    && typeof requestLogger.warn === 'function'
  ) {
    return requestLogger
  }
  const requestId = getRequestId(candidate)
  return requestId ? defaultLogger.child({ requestId }) : defaultLogger
}

function getElapsedMs(response: unknown): number {
  const started = (response as Record<symbol, unknown> | null)?.[startTime]
  return typeof started === 'number' ? Math.max(0, Date.now() - started) : 0
}

export interface HttpLoggerOptions {
  logger?: Logger
  slowRequestThresholdMs?: number
}

export function createHttpLogger(options: HttpLoggerOptions = {}): HttpLogger {
  const log = options.logger ?? defaultLogger
  const slowRequestThresholdMs = options.slowRequestThresholdMs ?? parseSlowRequestThresholdMs()

  const buildCompletionObject = (request: unknown, value: unknown): Record<string, unknown> => {
    const req = request as { method?: unknown } | null
    const valueRecord = (value ?? {}) as { res?: unknown; responseTime?: unknown }
    const responseTime = typeof valueRecord.responseTime === 'number' ? valueRecord.responseTime : undefined
    const method = typeof req?.method === 'string' ? req.method.toUpperCase() : undefined
    const path = sanitizeRequestPath((req ?? {}) as { originalUrl?: unknown; url?: unknown })
    const route = getRoutePath((req ?? {}) as { route?: { path?: unknown }; baseUrl?: unknown })
    return {
      // pino-http supplies only res/responseTime for success and adds a
      // synthetic Error for status >= 500. The centralized error handler logs
      // actual exceptions once, so completion records intentionally exclude
      // err and include only safe request/response metadata.
      ...(valueRecord.res !== undefined ? { res: valueRecord.res } : {}),
      ...(responseTime !== undefined ? { responseTime } : {}),
      ...(method !== undefined ? { method } : {}),
      path,
      ...(route !== undefined ? { route } : {}),
      slow: responseTime !== undefined && responseTime >= slowRequestThresholdMs,
      slowThresholdMs: slowRequestThresholdMs,
    }
  }

  return pinoHttp({
    logger: log,
    quietReqLogger: true,
    // Our serializers already explicitly choose safe fields and handle raw
    // Express/Error objects; disabling pino-http's wrapper avoids handing them
    // pino-std-serializers output that can still contain raw headers.
    wrapSerializers: false,
    customAttributeKeys: {
      reqId: 'requestId',
      req: 'req',
      res: 'res',
      err: 'err',
      responseTime: 'responseTime',
    },
    genReqId: (request, response) => {
      const { id } = resolveRequestId(request.headers?.[REQUEST_ID_HEADER])
      try {
        response.setHeader(REQUEST_ID_RESPONSE_HEADER, id)
      } catch {
        // Header failures must not affect request handling.
      }
      return id
    },
    customLogLevel: (request, response, error) => {
      const statusCode = typeof response.statusCode === 'number' ? response.statusCode : 500
      if (error || statusCode >= 500) return 'error'
      if (statusCode >= 400) return 'warn'
      const aborted = (request as { readableAborted?: boolean; aborted?: boolean }).readableAborted === true
        || (request as { aborted?: boolean }).aborted === true
        || response.writableEnded === false
      if (aborted) return 'warn'
      if (getElapsedMs(response) >= slowRequestThresholdMs) return 'warn'
      return 'info'
    },
    customSuccessObject: (request, _response, value) => buildCompletionObject(request, value),
    customErrorObject: (request, _response, _error, value) => buildCompletionObject(request, value),
    // Keep pino-http's default messages: normal responses log
    // "request completed" and client-aborted responses log "request aborted".
    customErrorMessage: () => 'request errored',
    serializers: {
      req: (request) => {
        try {
          return serializeRequest(request)
        } catch {
          return { path: '/' }
        }
      },
      res: (response) => {
        try {
          return serializeResponse(response)
        } catch {
          return {}
        }
      },
      err: (error) => {
        try {
          return serializeError(error)
        } catch {
          return { type: 'Error', message: '[Unserializable error]' }
        }
      },
    },
  })
}

export const httpLogger = createHttpLogger()
