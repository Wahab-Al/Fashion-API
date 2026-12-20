import { Request, Response, NextFunction } from 'express'
import { ZodType } from 'zod'
import { ValidationError } from '../../errors/AppError'

// Same UUID shape the cart controller has always enforced.
const UUID_PARAM_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Rejects malformed UUID path parameters with a consistent 400 (via the central handler). */
export const validateUuidParam = (param = 'uuid') =>
  (request: Request, _response: Response, next: NextFunction): void => {
    const value = request.params?.[param]
    if (typeof value !== 'string' || !UUID_PARAM_REGEX.test(value)) {
      next(new ValidationError([{ field: param, message: 'Invalid UUID format' }]))
      return
    }
    next()
  }

export const validate = (schema: ZodType) =>
  (request: Request, _response: Response, next: NextFunction): void => {
    const result = schema.safeParse(request.body)
    if (!result.success) {
      next(new ValidationError(
        result.error.issues.map(e => ({
          field: e.path.join('.'),
          message: e.message
        }))
      ))
      return
    }
    request.body = result.data
    next()
  }
