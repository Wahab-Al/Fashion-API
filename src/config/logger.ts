/**
 * Centralized structured logging foundation (Pino).
 *
 * Security model:
 * - Pino's native redaction paths cover the standard sensitive field names at
 *   multiple object depths.
 * - A centralized deep sanitizer (via Pino hooks/formatters) additionally
 *   protects manually constructed application log objects, child bindings,
 *   strings, and arbitrary nested keys without relying on any middleware.
 * - Request/response/error serializers explicitly choose safe fields; raw
 *   headers, bodies, cookies, query strings, and request objects are never
 *   emitted by the HTTP logger.
 * - The default destination swallows write failures so logging cannot take
 *   down the HTTP application.
 */
import dotenv from 'dotenv'
import pino, { type DestinationStream, type Logger } from 'pino'
import { parseLogLevel } from './env'

dotenv.config({ quiet: true })

export const REDACTED_VALUE = '[Redacted]'

/** Field names covered by Pino's supported redact paths. */
export const SENSITIVE_REDACTION_FIELDS = [
  'password',
  'currentPassword',
  'newPassword',
  'oldPassword',
  'passwordHash',
  'accessToken',
  'refreshToken',
  'idToken',
  'sessionToken',
  'token',
  'authorization',
  'Authorization',
  'proxy-authorization',
  'cookie',
  'Cookie',
  'set-cookie',
  'setCookie',
  'cardNumber',
  'card_number',
  'cvv',
  'cvc',
  'paymentToken',
  'paymentMethod',
  'x-payment-api-key',
  'x-api-key',
  'apiKey',
  'api_key',
  'API_KEY',
  'accessKey',
  'access_key',
  'signingKey',
  'encryptionKey',
  'JWT_SECRET',
  'jwtSecret',
  'DB_PASSWORD',
  'dbPassword',
  'databasePassword',
  'DB_USER',
  'dbUser',
  'databaseUser',
  'privateKey',
  'private_key',
  'sessionSecret',
  'session_secret',
  'sessionId',
  'clientSecret',
  'webhookSecret',
  'secret',
  'credentials',
  'email',
  'userEmail',
  'phone',
  'phoneNumber',
  'mobile',
  'address',
  'street',
  'streetAddress',
  'postalCode',
  'zipCode',
  'zip',
  'firstName',
  'lastName',
  'surname',
] as const

const REDACTION_HEADER_FIELDS = [
  'authorization',
  'cookie',
  'set-cookie',
  'x-payment-api-key',
  'x-api-key',
  'proxy-authorization',
] as const

function formatPathSegment(segment: string): string {
  // Pino's redaction wildcard is an unquoted `*` path segment.
  return segment === '*' || /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment)
    ? segment
    : `["${segment.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`
}

function joinPath(segments: string[]): string {
  return segments.reduce((path, segment, index) => {
    const formatted = formatPathSegment(segment)
    if (index === 0) return formatted
    return formatted.startsWith('[') ? `${path}${formatted}` : `${path}.${formatted}`
  }, '')
}

function buildRedactionPaths(): string[] {
  const paths = new Set<string>()
  for (const field of SENSITIVE_REDACTION_FIELDS) {
    // Top-level and wildcard paths up to 4 object levels deep. The deep
    // sanitizer covers anything more exotic; these paths are compiled once
    // by Pino's redactor and protect child bindings too.
    for (let depth = 0; depth <= 3; depth += 1) {
      paths.add(joinPath([...Array.from({ length: depth }, () => '*'), field]))
    }
  }

  const headerPrefixes = ['headers', '*.headers', '*.*.headers', '*.*.*.headers']
  for (const field of REDACTION_HEADER_FIELDS) {
    for (const prefix of headerPrefixes) {
      const fieldPath = formatPathSegment(field)
      paths.add(fieldPath.startsWith('[') ? `${prefix}${fieldPath}` : `${prefix}.${fieldPath}`)
    }
  }

  return [...paths]
}

export const REDACTION_PATHS: readonly string[] = buildRedactionPaths()

const SENSITIVE_KEY_MARKERS = [
  'password',
  'passwd',
  'secret',
  'token',
  'authorization',
  'cookie',
  'apikey',
  'accesskey',
  'signingkey',
  'encryptionkey',
  'privatekey',
  'credential',
  'dbuser',
  'databaseuser',
  'cardnumber',
  'cardholder',
  'cvv',
  'cvc',
  'paymentmethod',
  'sessionid',
  'email',
  'phone',
  'mobile',
  'address',
  'street',
  'postalcode',
  'zipcode',
  'zip',
  'firstname',
  'lastname',
  'surname',
  'iban',
] as const

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!normalized) return false
  return SENSITIVE_KEY_MARKERS.some((marker) => normalized.includes(marker))
}

const SECRET_KEY_VALUE_PATTERN =
  '(?:password|passwd|pwd|currentPassword|newPassword|secret|token|accessToken|refreshToken|authorization|cookie|set-cookie|api[_-]?key|x-payment-api-key|cardNumber|card_number|cvv|cvc|clientSecret|privateKey|sessionId)'

const KEY_VALUE_SECRET_RE = new RegExp(`(${SECRET_KEY_VALUE_PATTERN}\\s*[:=]\\s*)([^\\s,;&"']+)`, 'gi')
const AUTHORIZATION_VALUE_RE = /(authorization\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?[^\s,;]+/gi
const COOKIE_VALUE_RE = /((?:set-)?cookie\s*[:=]\s*)[^\n]+/gi
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b/g
const PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
const URI_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
const SENSITIVE_QUERY_RE =
  /([?&](?:password|passwd|pwd|token|access_token|refresh_token|id_token|api_key|apikey|key|secret|email|phone|card|cvv|cvc|authorization|cookie|client_secret)=)[^&#\s]*/gi

/** Scrub credential patterns that may be embedded in free-form strings. */
export function sanitizeLogString(value: string): string {
  if (typeof value !== 'string' || value.length === 0) return value
  return value
    .replace(PRIVATE_KEY_RE, REDACTED_VALUE)
    .replace(URI_CREDENTIALS_RE, `$1${REDACTED_VALUE}@`)
    .replace(AUTHORIZATION_VALUE_RE, `$1${REDACTED_VALUE}`)
    .replace(COOKIE_VALUE_RE, `$1${REDACTED_VALUE}`)
    .replace(KEY_VALUE_SECRET_RE, `$1${REDACTED_VALUE}`)
    .replace(BEARER_TOKEN_RE, `Bearer ${REDACTED_VALUE}`)
    .replace(JWT_RE, REDACTED_VALUE)
    .replace(SENSITIVE_QUERY_RE, `$1${REDACTED_VALUE}`)
    .replace(EMAIL_RE, REDACTED_VALUE)
}

const MAX_SANITIZE_DEPTH = 8
const MAX_ARRAY_ITEMS = 100
const OMITTED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SERIALIZER_KEYS = new Set(['req', 'res', 'err'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Safely serialize an error with allow-listed diagnostic fields only. */
export function serializeError(error: unknown, depth = 0): Record<string, unknown> {
  if (error instanceof Error) {
    const result: Record<string, unknown> = {
      type: error.name || 'Error',
      message: sanitizeLogString(error.message ?? ''),
    }
    if (typeof error.stack === 'string' && error.stack.length > 0) {
      result.stack = sanitizeLogString(error.stack)
    }
    const record = error as unknown as Record<string, unknown>
    for (const key of ['code', 'errno', 'statusCode', 'status'] as const) {
      const value = record[key]
      if (typeof value === 'string') result[key] = sanitizeLogString(value)
      else if (typeof value === 'number' && Number.isFinite(value)) result[key] = value
    }
    if (depth < 2 && 'cause' in error && error.cause !== undefined && error.cause !== error) {
      result.cause = serializeError(error.cause, depth + 1)
    }
    return result
  }
  if (typeof error === 'string') {
    return { type: 'Error', message: sanitizeLogString(error) }
  }
  if (isPlainObject(error)) {
    return sanitizeNestedObject(error, 0, new WeakSet<object>()) as Record<string, unknown>
  }
  return { type: 'NonError', message: '[Unserializable error]' }
}

function sanitizeNestedValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value
  const valueType = typeof value
  if (valueType === 'string') return sanitizeLogString(value as string)
  if (valueType === 'number' || valueType === 'boolean') return value
  if (valueType === 'bigint') return (value as bigint).toString()
  if (valueType === 'function' || valueType === 'symbol') return `[${valueType}]`
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
  if (value instanceof Error) return serializeError(value)
  if (Buffer.isBuffer(value)) return `[Buffer length=${value.length}]`
  if (depth >= MAX_SANITIZE_DEPTH) return '[MaxDepth]'
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]'
    if (Array.isArray(value)) {
      seen.add(value)
      const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeNestedValue(item, depth + 1, seen))
      if (value.length > MAX_ARRAY_ITEMS) items.push('[Truncated]')
      seen.delete(value)
      return items
    }
    if (isPlainObject(value)) {
      return sanitizeNestedObject(value, depth, seen)
    }
  }
  return '[Object]'
}

function sanitizeNestedObject(
  value: Record<string, unknown>,
  depth: number,
  seen: WeakSet<object>,
): Record<string, unknown> {
  seen.add(value)
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (OMITTED_KEYS.has(key)) continue
    let property: unknown
    try {
      property = value[key]
    } catch {
      property = '[Unreadable]'
    }
    if (property === undefined) continue
    const sanitized = isSensitiveKey(key) ? REDACTED_VALUE : sanitizeNestedValue(property, depth + 1, seen)
    Object.defineProperty(result, key, {
      value: sanitized,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  seen.delete(value)
  return result
}

/**
 * Sanitize a top-level log object/bindings while preserving serializer-bound
 * request/response/error values so their controlled serializers can run.
 */
function sanitizeTopLevelObject(value: Record<string, unknown>): Record<string, unknown> {
  const seen = new WeakSet<object>([value])
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (OMITTED_KEYS.has(key)) continue
    let property: unknown
    try {
      property = value[key]
    } catch {
      property = '[Unreadable]'
    }
    if (property === undefined) continue
    let sanitized: unknown
    if (isSensitiveKey(key)) sanitized = REDACTED_VALUE
    else if (SERIALIZER_KEYS.has(key)) sanitized = property
    else sanitized = sanitizeNestedValue(property, 1, seen)
    Object.defineProperty(result, key, {
      value: sanitized,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return result
}

function sanitizeLogArg(arg: unknown): unknown {
  if (typeof arg === 'string') return sanitizeLogString(arg)
  if (arg instanceof Error) return arg
  if (arg === null || typeof arg !== 'object') return arg
  if (isPlainObject(arg)) return sanitizeTopLevelObject(arg)
  if (Array.isArray(arg)) return sanitizeNestedValue(arg, 0, new WeakSet<object>())
  return sanitizeNestedValue(arg, 0, new WeakSet<object>())
}

/** Explicit safe request serializer. Never includes headers, cookies, query, or body. */
export function serializeRequest(request: unknown): Record<string, unknown> {
  const req = request as {
    id?: unknown
    method?: unknown
    originalUrl?: unknown
    url?: unknown
    route?: { path?: unknown }
    baseUrl?: unknown
  } | null
  const id = typeof req?.id === 'string' || typeof req?.id === 'number' ? String(req.id) : undefined
  const method = typeof req?.method === 'string' ? req.method.toUpperCase() : undefined
  const path = sanitizeRequestPath(req ?? {})
  const route = getRoutePath(req ?? {})
  return {
    ...(id !== undefined ? { id } : {}),
    ...(method !== undefined ? { method } : {}),
    path,
    ...(route !== undefined ? { route } : {}),
  }
}

/** Explicit safe response serializer. Never includes response headers (e.g. Set-Cookie). */
export function serializeResponse(response: unknown): Record<string, unknown> {
  const res = response as { statusCode?: unknown } | null
  return typeof res?.statusCode === 'number' ? { statusCode: res.statusCode } : {}
}

function isSensitivePathSegment(segment: string): boolean {
  if (!segment) return false
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(segment)) return true
  if (/^[A-Za-z0-9_-]{40,}$/.test(segment)) return true
  if (EMAIL_RE.test(segment)) {
    EMAIL_RE.lastIndex = 0
    return true
  }
  EMAIL_RE.lastIndex = 0
  return false
}

/** Strip query/fragment, control characters, and token-like path segments. */
export function sanitizePath(pathname: string): string {
  const cleaned = pathname.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 512)
  const sanitized = cleaned
    .split('/')
    .map((segment) => (isSensitivePathSegment(segment) ? ':redacted' : segment))
    .join('/')
  return sanitized || '/'
}

export function sanitizeRequestPath(request: { originalUrl?: unknown; url?: unknown }): string {
  const raw = typeof request.originalUrl === 'string'
    ? request.originalUrl
    : typeof request.url === 'string'
      ? request.url
      : '/'
  const pathname = raw.split(/[?#]/, 1)[0] || '/'
  return sanitizePath(pathname)
}

export function getRoutePath(request: { route?: { path?: unknown }; baseUrl?: unknown }): string | undefined {
  const routePath = request.route?.path
  if (typeof routePath !== 'string') return undefined
  const baseUrl = typeof request.baseUrl === 'string' ? request.baseUrl : ''
  return sanitizePath(`${baseUrl}${routePath}`)
}

/** Wraps a destination so write failures never propagate to the application. */
const guardedDestinations = new WeakSet<object>()

export function createSafeDestination(
  target: Pick<NodeJS.WriteStream, 'write'> & { on?: (event: string, listener: () => void) => unknown } = process.stdout,
): DestinationStream {
  if (typeof target.on === 'function' && !guardedDestinations.has(target as object)) {
    guardedDestinations.add(target as object)
    target.on('error', () => {
      // Logging failures must never crash the HTTP process.
    })
  }
  return {
    write(chunk: string): void {
      try {
        target.write(chunk)
      } catch {
        // Swallow destination failures (e.g. broken pipe) to preserve availability.
      }
    },
  } as DestinationStream
}

export interface CreateLoggerOptions {
  level?: string
  destination?: DestinationStream
  env?: NodeJS.ProcessEnv
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const level = options.level !== undefined
    ? parseLogLevel({ LOG_LEVEL: options.level })
    : parseLogLevel(options.env ?? process.env)
  const destination = options.destination
    ? ({
        write(chunk: string): void {
          try {
            options.destination!.write(chunk)
          } catch {
            // Logging failures must never crash the HTTP process.
          }
        },
      } as DestinationStream)
    : createSafeDestination()

  return pino(
    {
      level,
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: {
        paths: [...REDACTION_PATHS],
        censor: REDACTED_VALUE,
      },
      serializers: {
        err: (error: unknown) => {
          try {
            return serializeError(error)
          } catch {
            return { type: 'Error', message: '[Unserializable error]' }
          }
        },
        req: (request: unknown) => {
          try {
            return serializeRequest(request)
          } catch {
            return { path: '/' }
          }
        },
        res: (response: unknown) => {
          try {
            return serializeResponse(response)
          } catch {
            return {}
          }
        },
      },
      formatters: {
        bindings(bindings: Record<string, unknown>): Record<string, unknown> {
          return sanitizeTopLevelObject(bindings)
        },
      },
      hooks: {
        logMethod(args, method) {
          try {
            const sanitizedArgs = args.map((arg) => sanitizeLogArg(arg))
            method.apply(this, sanitizedArgs as Parameters<typeof method>)
          } catch {
            try {
              method.apply(this, [REDACTED_VALUE] as Parameters<typeof method>)
            } catch {
              // Logging failures must never crash the HTTP process.
            }
          }
        },
      },
    },
    destination,
  )
}

/** Singleton application logger (structured JSON on stdout). */
export const logger: Logger = createLogger()

/** Create a contextual child logger whose bindings are also sanitized. */
export function createChildLogger(
  bindings: Record<string, unknown>,
  parent: Logger = logger,
): Logger {
  return parent.child(sanitizeTopLevelObject(bindings))
}
