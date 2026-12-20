import { Request, Response } from 'express'

/** JSON 404 for unmatched routes (register after all API routes). */
export const notFoundHandler = (_request: Request, response: Response): void => {
  response.status(404).json({ error: 'Not found' })
}
