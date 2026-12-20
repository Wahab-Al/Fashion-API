import { NextFunction, Request, Response } from "express";
import { rotateRefreshToken, revokeAllUserTokens, generateToken, revokeRefreshTokenForUser, RefreshTokenReuseError } from "../../services/token/tokenService";
import { UnauthorizedError } from "../../errors/AppError";
import jwt, { SignOptions} from "jsonwebtoken";
import { jwtConfig } from "../../config/jwt/jwt.config";
import pool from "../../config/database/db";
import { RowDataPacket } from "mysql2";
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE, ACCESS_TOKEN_MAX_AGE_MS, REFRESH_TOKEN_MAX_AGE_MS, getCookieOptions } from "../../config/jwt/cookie.config";



// POST /auth/referesh
export const refreshTokens = async (request: Request, response: Response, next: NextFunction)
: Promise<void> => {
  try {
    const oldRefreshToken = request.cookies?.[REFRESH_TOKEN_COOKIE]
    if(!oldRefreshToken) {
      response.status(401).json({ error: 'No refresh token provided'})
      return
    }

    const deviceInfo = request.headers['user-agent'] ?? undefined
    const  { newRawToken, userId } = await rotateRefreshToken(oldRefreshToken, deviceInfo)

    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT uuid, role FROM users WHERE id = ?', [userId]
    )

    const users = rows as any[]
    if (users.length === 0) {
      response.status(401).json({ error: 'User not found' })
      return
    }

    const { uuid, role } = users[0]
    const newAccessToken = jwt.sign(
      { uuid, role },
      jwtConfig.secret,
      { expiresIn: jwtConfig.expiresIn as SignOptions['expiresIn'], issuer: jwtConfig.issuer, audience: jwtConfig.audience }
    )

    response.cookie(ACCESS_TOKEN_COOKIE, newAccessToken, getCookieOptions(ACCESS_TOKEN_MAX_AGE_MS))
    response.cookie(REFRESH_TOKEN_COOKIE, newRawToken, getCookieOptions(REFRESH_TOKEN_MAX_AGE_MS, '/api/auth'))

    response.status(200).json({ message: 'Tokens refreshed successfully'})
  } catch (error: unknown) {
    // Preserve the refresh endpoint's 401 semantics: reuse is genericized
    // centrally; known invalid/expired token errors keep their safe text.
    if (error instanceof RefreshTokenReuseError) {
      next(error)
      return
    }
    if (error instanceof Error && (error.message === 'Invalid or revoked token' || error.message === 'Token has expired')) {
      next(new UnauthorizedError(error.message))
      return
    }
    next(error)
  }
}




// POST /auth/revoke
export const revokeRefreshToken = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    const refreshToken = request.cookies?.[REFRESH_TOKEN_COOKIE]

    if (!refreshToken) {
      response.status(400).json({ error: 'No refresh token provided' })
      return
    }
    const userUuid = request.user?.uuid
    if (!userUuid) {
      response.status(401).json({ error: 'Unauthorized: Missing user context' })
      return
    }
    await revokeRefreshTokenForUser(refreshToken, userUuid)

    response.clearCookie(ACCESS_TOKEN_COOKIE, getCookieOptions(0))
    response.clearCookie(REFRESH_TOKEN_COOKIE, getCookieOptions(0, '/api/auth'))

    response.status(200).json({ message: 'Token revoked successfully' })
  } catch(error: unknown) {
    next(error)
  }
}




// POST/auth/revoke-all
export const revokeAllTokens = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    const userUuid = request.user?.uuid;
    if (!userUuid) {
      response.status(401).json({ error: 'Unauthorized: Missing user context' });
      return;
    }
    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT id FROM users WHERE uuid = ?', [userUuid]
    )
    const users = rows as { id: number }[]
    if (users.length === 0) {
      response.status(401).json({ error: 'User not found' })
      return
    }

    await revokeAllUserTokens(users[0].id, 'refresh')

    response.clearCookie(ACCESS_TOKEN_COOKIE, getCookieOptions(0))
    response.clearCookie(REFRESH_TOKEN_COOKIE, getCookieOptions(0, '/api/auth'))

    response.status(200).json({ message: 'All tokens revoked successfully' })
  } catch(error: unknown) {
    next(error)
  }
}
