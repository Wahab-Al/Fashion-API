import pool from "../../config/database/db";
import crypto from 'crypto';
import { v7 as uuidv7 } from 'uuid'
import { IToken, TokenType } from "../../interfaces/IToken";
import { ExecuteValues, ResultSetHeader, RowDataPacket } from "mysql2";
import { REFRESH_TOKEN_EXPIRY_DAYS } from "../../config/jwt/cookie.config";

/** Raised when an already-rotated (revoked) refresh token is presented again. */
export class RefreshTokenReuseError extends Error {
  constructor() {
    super('Refresh token reuse detected')
    this.name = 'RefreshTokenReuseError'
  }
}


const REFRESH_TOKEN_BYTES = 64
/**
 * Hash a raw token using SHA-256
 * @param rawToken the plain text token string to be hashed
 * @returns 64-character hex-encoded SHA-256 hash string
 */
const hashToken = (rawToken: string) : string => {
  return crypto.createHash('sha256').update(rawToken).digest('hex')
}


/**
 * Generate a cryptographically secure random raw token
 * @returns cryptographically strong, hex-encoded random string
 */
const generateRawToken = () : string => {
  return crypto.randomBytes(REFRESH_TOKEN_BYTES).toString('hex')
}



/**
 * returns the expiration date based on the token type
 * @param type expected type of the token ('refresh', 'reset', or 'verify')
 * @returns Date object representing the token's expiration timestamp
 * @throws { Error } If an unknown token type is encountered at runtime
 */
const getExpiryDate = (type: TokenType) : Date => {
  const now = new Date()
  switch (type) {
    case 'refresh':
      // Single source of truth shared with the refresh-cookie maxAge
      // (REFRESH_TOKEN_MAX_AGE_MS in cookie.config.ts).
      now.setDate(now.getDate() + REFRESH_TOKEN_EXPIRY_DAYS)
      break
    case 'reset':
      now.setMinutes(now.getMinutes() + Number(process.env.RESET_TOKEN_EXPIRY_MINUTES || 20))
      break
    case 'verify':
      now.setHours(now.getHours() + Number(process.env.VERIFY_TOKEN_EXPIRY_HOURS || 24))
      break
    default: 
      throw new Error(`Unhandled token type`)
  }
  return now
}


/**
 * Generates new secure token and stores its hash in the database, then returns the raw value.
 * @param userId ID of the target user
 * @param type expected type of the token ('refresh', 'reset', or 'verify')
 * @param device_info Optional client device metadata
 * @returns The raw plain-text token to be sent to the client
 */
type TokenInsertExecutor = { execute: (sql: string, params: ExecuteValues[]) => Promise<unknown> }

/** Inserts a token record through the given executor (pool or a transaction connection). */
const insertTokenRecord = async (executor: TokenInsertExecutor, userId: number, type: TokenType, device_info?: string)
: Promise<string> => {
  const rawToken = generateRawToken()
  const tokenHash = hashToken(rawToken)
  const uuid = uuidv7()
  const expiresAt = getExpiryDate(type)

  await executor.execute(
    `INSERT INTO tokens (uuid, user_id, type, token_hash, device_info, expires_at)
      VALUES(?, ?, ?, ?, ?, ?) 
    `, [uuid, userId, type, tokenHash, device_info ?? null, expiresAt]
  )
  return rawToken
}

export const generateToken = async (userId: number, type: TokenType, device_info?: string)
: Promise<string> => insertTokenRecord(pool, userId, type, device_info)


/**
 * Verifies a raw token by its hash and type, ensuring it is active and not expired
 * @param rawToken plain-text token received from the client
 * @param type expected type of the token ('refresh', 'reset', or 'verify')
 * @returns complete token record from the database if valid
 * @throws { Error } If the token is invalid, revoked, or expired
 */
export const verifyToken = async (rawToken: string, type: TokenType)
: Promise<IToken> => {
  const tokenHash = hashToken(rawToken)
  const [rows] = await pool.execute<RowDataPacket[]>(
    `
    SELECT * FROM tokens WHERE token_hash = ? AND type = ? AND revoked_at IS NULL
    `, [tokenHash, type]
  )
  if(rows.length === 0){
    throw new Error('Invalid or revoked token')
  }

  const token = rows[0] as IToken
  if(new Date(token.expires_at) < new Date()) {
    throw new Error('Token has expired')
  }
  return token
}



/**
 * Revokes a single token by its UUID, used for single-device logout
 * @param tokenUuid unique identifier (UUIDv7) of the token to revoke
 */
export const revokeToken = async (tokenUuid: string)
: Promise<void> => {
  await pool.execute<ResultSetHeader>(
    'UPDATE tokens SET revoked_at = NOW() WHERE uuid = ?',
    [tokenUuid]
  )
}



/**
 * Revokes all active tokens, used for global logout or password reset
 * @param userId ID of the target user
 * @param type expected type of the token ('refresh', 'reset', or 'verify')
 */
export const revokeAllUserTokens = async (userId: number, type: TokenType)
: Promise<void> => {
  await pool.execute<ResultSetHeader>(
    `UPDATE tokens SET revoked_at = NOW() 
      WHERE user_id = ? AND type = ? AND revoked_at IS NULL`,
    [userId, type]
  )
}

/** Revoke the presented refresh token only when it belongs to the authenticated user. */
export const revokeRefreshTokenForUser = async (rawToken: string, userUuid: string): Promise<void> => {
  const tokenHash = hashToken(rawToken)
  const [result] = await pool.execute<ResultSetHeader>(
    `UPDATE tokens t
      JOIN users u ON u.id = t.user_id
      SET t.revoked_at = NOW()
      WHERE u.uuid = ? AND t.token_hash = ? AND t.type = 'refresh'
        AND t.revoked_at IS NULL AND t.expires_at > NOW()`,
    [userUuid, tokenHash]
  )

  if (result.affectedRows !== 1) {
    throw new Error('Refresh token is invalid, expired, or does not belong to this user')
  }
}

/** Revoke all active refresh tokens for the authenticated user. */
export const revokeAllUserRefreshTokens = async (userUuid: string): Promise<void> => {
  await pool.execute<ResultSetHeader>(
    `UPDATE tokens t
      JOIN users u ON u.id = t.user_id
      SET t.revoked_at = NOW()
      WHERE u.uuid = ? AND t.type = 'refresh' AND t.revoked_at IS NULL`,
    [userUuid]
  )
}



/**
 * Finds the owner of a currently-valid refresh token, or null when the
 * token is unknown, revoked, or expired. Used to authenticate logout
 * after the access token has expired (I-03): possession of the HttpOnly
 * refresh cookie is the credential, the row lookup proves ownership.
 */
export const findRefreshTokenUser = async (rawToken: string)
: Promise<{ userId: number; userUuid: string } | null> => {
  const tokenHash = hashToken(rawToken)
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT t.user_id AS userId, u.uuid AS userUuid
     FROM tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.type = 'refresh'
       AND t.revoked_at IS NULL AND t.expires_at > NOW()`,
    [tokenHash]
  )
  if (rows.length === 0) return null
  return { userId: rows[0].userId as number, userUuid: rows[0].userUuid as string }
}

/**
 * Rotates a refresh token end-to-end in ONE transaction on ONE connection
 * (blocking corrections, Issue 4).
 *
 * The old token's row is selected FOR UPDATE, serializing concurrent
 * rotations of the same token: the loser waits for the winner's commit,
 * then reads the revoked row and takes the reuse path. Revocation of the
 * old token, insertion of its replacement, and — on replay — revocation
 * of the user's whole refresh-token family all commit or roll back
 * together, so a replacement minted by one request can never escape a
 * concurrent replay-revocation: the replay transaction can only lock the
 * old row after the rotation commits (lock held to commit), and its
 * family UPDATE then includes the just-inserted replacement.
 *
 * @param oldRawToken current plain-text refresh token from the client
 * @param deviceInfo Optional updated client device metadata
 * @returns object containing the new raw token and the associated user ID
 * @throws { RefreshTokenReuseError } If an already-rotated token is replayed
 * @throws { Error } If the token is unknown or expired
 */
export const rotateRefreshToken = async (oldRawToken: string, deviceInfo?: string)
: Promise<{ newRawToken: string; userId: number }> => {
  const tokenHash = hashToken(oldRawToken)
  const connection = await pool.getConnection()
  let settled = false
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<RowDataPacket[]>(
      'SELECT uuid, user_id, expires_at, revoked_at FROM tokens WHERE token_hash = ? AND type = ? FOR UPDATE',
      [tokenHash, 'refresh']
    )
    const token = rows[0]
    if (!token) {
      await connection.rollback()
      settled = true
      throw new Error('Invalid or revoked token')
    }
    const userId = token.user_id as number

    if (token.revoked_at != null) {
      // Reuse of an already-rotated token: treat as compromise and revoke
      // the family inside this same transaction, then commit the revoke.
      await connection.execute<ResultSetHeader>(
        `UPDATE tokens SET revoked_at = NOW()
         WHERE user_id = ? AND type = 'refresh' AND revoked_at IS NULL`,
        [userId]
      )
      await connection.commit()
      settled = true
      throw new RefreshTokenReuseError()
    }

    if (new Date(token.expires_at) < new Date()) {
      await connection.rollback()
      settled = true
      throw new Error('Token has expired')
    }

    await connection.execute<ResultSetHeader>(
      'UPDATE tokens SET revoked_at = NOW() WHERE uuid = ?', [token.uuid]
    )
    const newRawToken = await insertTokenRecord(connection, userId, 'refresh', deviceInfo)
    await connection.commit()
    settled = true
    return { newRawToken, userId }
  } catch (error) {
    if (!settled) {
      try { await connection.rollback() } catch { /* preserve original error */ }
    }
    throw error
  } finally {
    connection.release()
  }
}
