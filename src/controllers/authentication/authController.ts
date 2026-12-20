import { NextFunction, Request, Response } from "express";
import { ConflictError } from "../../errors/AppError";
import { registerService, loginService } from "../../services/authentication/authService";
import jwt, { SignOptions } from 'jsonwebtoken'
import pool from '../../config/database/db'
import { RowDataPacket } from 'mysql2'
import { jwtConfig } from "../../config/jwt/jwt.config";
import { generateToken, revokeAllUserRefreshTokens, revokeRefreshTokenForUser, findRefreshTokenUser } from "../../services/token/tokenService";
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE, ACCESS_TOKEN_MAX_AGE_MS, REFRESH_TOKEN_MAX_AGE_MS, getCookieOptions } from "../../config/jwt/cookie.config";



// register controller:
export const register = async (request: Request, response: Response, next: NextFunction) : Promise<void> =>{
  try {
    const { name, surname, email, password } = request.body
    if(!name || !surname || !email || !password ){
      response.status(400).json({ error: 'All fields are required'})
      return
    }

    const result = await registerService({ name, surname, email, password })
    const userUuid = result.user.uuid
    if (!userUuid) {
      response.status(500).json({ error: 'User UUID missing after registration' })
      return
    }

    const accessToken = jwt.sign(
      { uuid: result.user.uuid, role: result.user.role },
      jwtConfig.secret,
      { expiresIn: jwtConfig.expiresIn as SignOptions['expiresIn'], issuer: jwtConfig.issuer, audience: jwtConfig.audience }
    )

    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT id FROM users WHERE uuid = ?',
      [userUuid]
    )

    const userId = (rows as { id: number }[])[0]?.id
    if (!userId) {
      response.status(404).json({ error: 'User registration verified but ID not found' })
      return
    }

    const userAgent = request.headers['user-agent'] || 'unknown'
    const refreshToken = await generateToken(userId, 'refresh', userAgent)
    response.cookie(ACCESS_TOKEN_COOKIE, accessToken, getCookieOptions(ACCESS_TOKEN_MAX_AGE_MS))
    response.cookie(REFRESH_TOKEN_COOKIE, refreshToken, getCookieOptions(REFRESH_TOKEN_MAX_AGE_MS, '/api/auth'))


    response.status(201).json({ message: 'User registered successfully', data: result})
  } catch (error: unknown) {
    // Uniqueness race at INSERT time (service pre-check covers the common
    // path with a typed ConflictError): map the DB code to the same safe
    // 409 without exposing SQL details. Everything else is delegated.
    const databaseError = error as { code?: string; errno?: number }
    if (databaseError?.code === 'ER_DUP_ENTRY' || databaseError?.errno === 1062) {
      next(new ConflictError('Email already registered'))
      return
    }
    next(error)
  }
}



// login controller:
export const login = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    const { email, password } = request.body
    if (!email || !password) {
      response.status(400).json({ error: 'Email and password are required' })
      return
    }

    const result = await loginService(email, password)

    const userUuid = result.user?.uuid
    if (!userUuid) {
      response.status(401).json({ error: 'Invalid user context' })
      return
    }

    const accessToken = jwt.sign(
      { uuid: userUuid, role: result.user.role },
      jwtConfig.secret,
      { expiresIn: jwtConfig.expiresIn as SignOptions['expiresIn'], issuer: jwtConfig.issuer, audience: jwtConfig.audience }
    )

    const [rows] = await pool.execute<RowDataPacket[]>(
      'SELECT id FROM users WHERE uuid = ?',
      [userUuid]
    )
    
    const userId = (rows as { id: number }[])[0]?.id
    if (!userId) {
      response.status(404).json({ error: 'User verified but missing DB identifier' })
      return
    }

    const userAgent = request.headers['user-agent'] || 'unknown'
    const refreshToken = await generateToken(userId, 'refresh', userAgent)

    response.cookie(ACCESS_TOKEN_COOKIE, accessToken, getCookieOptions(ACCESS_TOKEN_MAX_AGE_MS))
    response.cookie(REFRESH_TOKEN_COOKIE, refreshToken, getCookieOptions(REFRESH_TOKEN_MAX_AGE_MS, '/api/auth'))

    response.status(200).json({ message: 'Login successful', data: { user: result.user } })

  } catch (error: unknown) {
    next(error)
  }
}



// logout controller
// Phase 1 (I-03): works after the access token has expired. The route uses
// optionalAuthMiddleware, so request.user may be absent; the presented
// refresh token is then authenticated against the DB (findRefreshTokenUser)
// and revoked. Possession of the HttpOnly refresh cookie is the credential.
export const logout = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    const refreshToken = request.cookies?.[REFRESH_TOKEN_COOKIE];

    if (!refreshToken) {
      response.status(401).json({ error: 'Unauthorized: Missing session tokens' });
      return;
    }

    const owner = await findRefreshTokenUser(refreshToken);
    if (!owner) {
      response.status(401).json({ error: 'Unauthorized: Invalid or expired session' });
      return;
    }

    await revokeRefreshTokenForUser(refreshToken, owner.userUuid);

    response.clearCookie(ACCESS_TOKEN_COOKIE, getCookieOptions(0));
    response.clearCookie(REFRESH_TOKEN_COOKIE, getCookieOptions(0, '/api/auth'));

    response.status(200).json({ message: 'Logged out successfully from this device' });
  } catch (error: unknown) {
    next(error);
  }
};



//logoutAll controller
// Phase 1 (I-03): identity comes from a still-valid access token when
// present, otherwise from the presented refresh token's owner.
export const logoutAll = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    let userUuid = request.user?.uuid;

    if (!userUuid) {
      const refreshToken = request.cookies?.[REFRESH_TOKEN_COOKIE];
      const owner = refreshToken ? await findRefreshTokenUser(refreshToken) : null;
      userUuid = owner?.userUuid;
    }

    if (!userUuid) {
      response.status(401).json({ error: 'Unauthorized operational state' });
      return;
    }

    await revokeAllUserRefreshTokens(userUuid);

    response.clearCookie(ACCESS_TOKEN_COOKIE, getCookieOptions(0));
    response.clearCookie(REFRESH_TOKEN_COOKIE, getCookieOptions(0, '/api/auth'));

    response.status(200).json({ message: 'Logged out successfully from all devices' });
  } catch (error: unknown) {
    next(error);
  }
};
