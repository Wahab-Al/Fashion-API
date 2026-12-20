import { ValidationError } from '../errors/AppError'

export const DEFAULT_PAGE_LIMIT = 100
export const MAX_PAGE_LIMIT = 500

export interface PaginationParams {
  limit: number
  offset: number
}

function parseNonNegativeIntField(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    throw new ValidationError([{ field, message: `${field} must be a non-negative integer` }])
  }
  const parsed = Number(value.trim())
  if (!Number.isSafeInteger(parsed)) {
    throw new ValidationError([{ field, message: `${field} must be a safe integer` }])
  }
  return parsed
}

/**
 * Bounded pagination for list endpoints (P2-04): limit defaults to 100
 * and is capped (rejected above 500); offset defaults to 0. Malformed
 * values are a 400 ValidationError via the central handler.
 */
export function parsePaginationParams(query: Record<string, unknown> | undefined): PaginationParams {
  const limit = parseNonNegativeIntField(query?.limit, 'limit') ?? DEFAULT_PAGE_LIMIT
  const offset = parseNonNegativeIntField(query?.offset, 'offset') ?? 0
  if (limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new ValidationError([{ field: 'limit', message: `limit must be between 1 and ${MAX_PAGE_LIMIT}` }])
  }
  return { limit, offset }
}
