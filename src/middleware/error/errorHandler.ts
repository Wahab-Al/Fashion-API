import { NextFunction, Request, Response } from 'express'
import { ZodError } from 'zod'
import { AppError, ValidationDetail } from '../../errors/AppError'
import { CartItemNotFoundError } from '../../services/cart/cartService'
import { OrderInputError } from '../../services/order/orderInput'
import {
  IdempotencyConflictError, IdempotencyInProgressError, InvalidOrderStatusTransitionError,
} from '../../services/order/orderService'
import { PaymentGatewayError } from '../../services/payment/paymentGatewayClient'
import { RefreshTokenReuseError } from '../../services/token/tokenService'
import { sanitizeRequestPath } from '../../config/logger'
import { getRequestLogger } from '../httpLogger'

export interface ResolvedHttpError {
  status: number
  code: string
  message: string
  details?: ValidationDetail[]
}

/**
 * Maps any thrown value to a safe HTTP response. Only AppError and the
 * explicitly listed domain errors may contribute their message; arbitrary
 * errors are never trusted for status or text (no raw SQL/driver/stack
 * leakage). PaymentEvent* errors are intentionally absent here — they
 * belong to the gRPC callback path, which maps them itself.
 */
export function resolveHttpError(error: unknown): ResolvedHttpError {
  if (error instanceof AppError) {
    // Non-operational AppErrors carry internal detail: never surface their
    // message or validation details, whatever status they were built with.
    if (!error.operational) {
      return { status: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' }
    }
    return { status: error.statusCode, code: error.code, message: error.publicMessage, details: error.details }
  }

  const candidate = error as { type?: unknown; code?: unknown; name?: unknown; issues?: unknown } | null

  // Body-parser failures from express.json()
  if (candidate?.type === 'entity.parse.failed' || (error instanceof SyntaxError && 'body' in (error as object))) {
    return { status: 400, code: 'INVALID_JSON', message: 'Invalid JSON body' }
  }
  if (candidate?.type === 'entity.too.large') {
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' }
  }

  // Zod validation (defensive name/issues check alongside instanceof)
  if (error instanceof ZodError || (candidate?.name === 'ZodError' && Array.isArray(candidate.issues))) {
    const issues = (error as ZodError).issues
    return {
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Validation failed',
      details: issues.map((e) => ({ field: e.path.join('.'), message: e.message })),
    }
  }

  // Domain errors with trusted, safe messages
  if (error instanceof CartItemNotFoundError) {
    return { status: 404, code: 'CART_ITEM_NOT_FOUND', message: 'Cart item not found' }
  }
  if (error instanceof OrderInputError) {
    return { status: 400, code: 'ORDER_INPUT_INVALID', message: error.message }
  }
  if (error instanceof IdempotencyConflictError) {
    return { status: 409, code: 'IDEMPOTENCY_CONFLICT', message: error.message }
  }
  if (error instanceof IdempotencyInProgressError) {
    return { status: 409, code: 'IDEMPOTENCY_IN_PROGRESS', message: error.message }
  }
  if (error instanceof InvalidOrderStatusTransitionError) {
    return { status: 409, code: 'INVALID_ORDER_STATUS_TRANSITION', message: error.message }
  }

  // Domain errors whose internal messages are genericized for clients
  if (error instanceof PaymentGatewayError) {
    return { status: 503, code: 'PAYMENT_PROVIDER_UNAVAILABLE', message: 'Payment service unavailable' }
  }
  if (error instanceof RefreshTokenReuseError) {
    return { status: 401, code: 'SESSION_INVALID', message: 'Invalid session' }
  }

  // JWT verification failures reaching the handler directly
  if (candidate?.name === 'TokenExpiredError' || candidate?.name === 'JsonWebTokenError' || candidate?.name === 'NotBeforeError') {
    return { status: 401, code: 'UNAUTHORIZED', message: 'Unauthorized' }
  }

  // Foreign-key restriction (e.g. deleting a referenced product/category)
  if (candidate?.code === 'ER_ROW_IS_REFERENCED_2' || (candidate as { errno?: unknown } | null)?.errno === 1451) {
    return { status: 409, code: 'RESOURCE_IN_USE', message: 'Resource is in use' }
  }

  // Known-safe database conflict backstop (e.g. duplicate unique keys)
  if (candidate?.code === 'ER_DUP_ENTRY') {
    return { status: 409, code: 'DUPLICATE_RESOURCE', message: 'Duplicate resource' }
  }

  return { status: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' }
}

/**
 * Centralized Express error handler (register LAST).
 * Preserves the legacy JSON shape `{ error }` (+`details` when present).
 * Each handled exception is logged exactly once: unexpected server errors at
 * error level (with internal diagnostics in server logs only), expected
 * operational client errors at warn level. Request bodies, headers, cookies,
 * credentials, and response bodies are never logged here.
 */
export const errorHandler = (error: unknown, request: Request, response: Response, next: NextFunction): void => {
  if (response.headersSent) {
    next(error)
    return
  }

  const resolved = resolveHttpError(error)

  try {
    const log = getRequestLogger(request)
    const method = typeof request?.method === 'string' ? request.method.toUpperCase() : undefined
    const path = sanitizeRequestPath(request ?? {})
    const baseContext = {
      ...(method !== undefined ? { method } : {}),
      path,
      statusCode: resolved.status,
      code: resolved.code,
    }

    if (resolved.status >= 500) {
      log.error(
        {
          event: 'http_server_error',
          ...baseContext,
          err: error,
        },
        'Request failed with an unexpected server error',
      )
    } else {
      log.warn(
        {
          event: resolved.status === 401 ? 'authentication_failure' : 'http_client_error',
          ...baseContext,
          message: resolved.message,
        },
        'Request completed with a client error',
      )
    }
  } catch {
    // Logging failures must never prevent the error response from being sent.
  }

  response.status(resolved.status).json({
    error: resolved.message,
    ...(resolved.details ? { details: resolved.details } : {}),
  })
}
