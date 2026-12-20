/**
 * Application error taxonomy (P2-01).
 *
 * AppError is the only error type whose message may be sent to clients:
 * it carries an HTTP status, a stable machine-readable `code`, and a safe
 * public message. `operational` distinguishes expected domain failures
 * (4xx, safe to surface) from unexpected internal errors. Unknown errors
 * reaching the central handler are NEVER trusted for status/message —
 * they become a generic 500.
 */

export interface ValidationDetail {
  field: string
  message: string
}

export interface AppErrorOptions {
  details?: ValidationDetail[]
  operational?: boolean
}

export class AppError extends Error {
  readonly statusCode: number
  readonly code: string
  readonly publicMessage: string
  readonly details?: ValidationDetail[]
  readonly operational: boolean

  constructor(statusCode: number, code: string, publicMessage: string, options: AppErrorOptions = {}) {
    super(publicMessage)
    // Programming-error guard: an AppError must always represent a real
    // HTTP error status. Anything else is a bug at the construction site.
    if (!Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599) {
      throw new Error(`Invalid HTTP status code for AppError: ${statusCode}`)
    }
    this.name = new.target.name
    this.statusCode = statusCode
    this.code = code
    this.publicMessage = publicMessage
    this.details = options.details
    this.operational = options.operational ?? statusCode < 500
  }

  /** Wire/log representation. `code` is stable for clients that opt in via logs/tests; HTTP bodies keep the legacy {error, details} shape. */
  toJSON(): { error: string; code: string; details?: ValidationDetail[] } {
    return {
      error: this.publicMessage,
      code: this.code,
      ...(this.details ? { details: this.details } : {}),
    }
  }
}

export class NotFoundError extends AppError {
  constructor(publicMessage = 'Resource not found') {
    super(404, 'NOT_FOUND', publicMessage)
  }
}

export class ValidationError extends AppError {
  constructor(details: ValidationDetail[], publicMessage = 'Validation failed') {
    super(400, 'VALIDATION_FAILED', publicMessage, { details })
  }
}

export class ConflictError extends AppError {
  constructor(publicMessage = 'Conflict') {
    super(409, 'CONFLICT', publicMessage)
  }
}

export class UnauthorizedError extends AppError {
  constructor(publicMessage = 'Unauthorized') {
    super(401, 'UNAUTHORIZED', publicMessage)
  }
}

export class CorsOriginForbiddenError extends AppError {
  constructor(publicMessage = 'Origin is not allowed by CORS') {
    super(403, 'CORS_ORIGIN_FORBIDDEN', publicMessage)
  }
}
