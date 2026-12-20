import { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload } from 'jsonwebtoken'
import { jwtConfig } from "../config/jwt/jwt.config";
import { ACCESS_TOKEN_COOKIE } from "../config/jwt/cookie.config";
import { UnauthorizedError } from "../errors/AppError";

interface TokenPayload extends JwtPayload {
  uuid: string
  role?: string
}

/**
 * Verifies an access token with an explicit algorithm allowlist and
 * issuer/audience. Backwards compatibility: tokens minted before
 * iss/aud were introduced carry neither claim and live at most 15
 * minutes, so signature+expiry verification without iss/aud is accepted
 * for those only (claims absent) during the rollout window. Tokens
 * presenting a wrong iss/aud are rejected. Remove the fallback once
 * all pre-iss/aud tokens have expired (one deploy cycle).
 */
export function verifyAccessToken(token: string): TokenPayload {
  try {
    return jwt.verify(token, jwtConfig.secret, {
      algorithms: ['HS256'],
      issuer: jwtConfig.issuer,
      audience: jwtConfig.audience,
    }) as TokenPayload
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) throw error
    try {
      const legacy = jwt.verify(token, jwtConfig.secret, { algorithms: ['HS256'] }) as TokenPayload
      if (legacy.iss === undefined && legacy.aud === undefined) return legacy
    } catch {
      // Fall through to the original verification error.
    }
    throw error
  }
}

//#region User Authentication Middleware
export const authMiddleware = async (request: Request, _response: Response, next: NextFunction) : Promise<void> =>{
  try {
    const token = request.cookies?.[ACCESS_TOKEN_COOKIE]
    if (!token) {
      next(new UnauthorizedError('Unauthorized: No token provided'))
      return
    }

    const decoded = verifyAccessToken(token)
    if (!decoded || !decoded.uuid) {
      next(new UnauthorizedError('Unauthorized: Invalid token payload'))
      return
    }

    request.user = {
      uuid: decoded.uuid,
      role: decoded.role
    }
    next()

  } catch (error: unknown) {
    if (error instanceof jwt.TokenExpiredError) {
      next(new UnauthorizedError('Unauthorized: Token has expired'))
      return
    }

    if (error instanceof jwt.JsonWebTokenError) {
      next(new UnauthorizedError('Unauthorized: Invalid token signature'))
      return
    }
    next(error)
  }
}

/**
 * Like authMiddleware, but never rejects: a present-and-valid access
 * cookie populates request.user, a missing/expired/invalid one simply
 * continues unauthenticated. Used by the logout endpoints so a session
 * can still be revoked after the access token has expired (Phase 1,
 * I-03) — those handlers authenticate via the refresh token instead.
 * This does not weaken any protected route: handlers must check
 * request.user / the refresh token themselves.
 */
export const optionalAuthMiddleware = (request: Request, _response: Response, next: NextFunction): void => {
  const token = request.cookies?.[ACCESS_TOKEN_COOKIE]
  if (!token) {
    next()
    return
  }
  try {
    const decoded = verifyAccessToken(token)
    if (decoded && decoded.uuid) {
      request.user = { uuid: decoded.uuid, role: decoded.role }
    }
  } catch {
    // Expired or invalid access token: continue unauthenticated.
  }
  next()
}
//#endregion