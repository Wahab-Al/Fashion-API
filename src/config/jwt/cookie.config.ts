export const ACCESS_TOKEN_COOKIE ='access_token'
export const REFRESH_TOKEN_COOKIE ='refresh_token'

/**
 * Single source of truth for session lifetimes (Phase 1, S-01).
 * The JWT `exp` (jwt.config `expiresIn: '15m'`) and the access-cookie
 * `maxAge` below MUST agree: 15 minutes. The refresh-token DB expiry
 * (tokenService, driven by REFRESH_TOKEN_EXPIRY_DAYS) and the refresh
 * cookie `maxAge` below MUST agree: REFRESH_TOKEN_EXPIRY_DAYS days.
 */
export const ACCESS_TOKEN_MAX_AGE_MS = 15 * 60 * 1000

const parsedRefreshTokenExpiryDays = Number(process.env.REFRESH_TOKEN_EXPIRY_DAYS)
export const REFRESH_TOKEN_EXPIRY_DAYS =
  Number.isInteger(parsedRefreshTokenExpiryDays) && parsedRefreshTokenExpiryDays > 0
    ? parsedRefreshTokenExpiryDays
    : 5
export const REFRESH_TOKEN_MAX_AGE_MS = REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000


/**
 * SameSite is `lax` by default. COOKIE_SAME_SITE may explicitly set
 * `strict` or `none` for deployments whose frontend/backend are
 * cross-site (lax cookies are not sent on cross-site fetch/XHR);
 * `none` requires Secure cookies and fails loudly without them.
 * The cookie Domain is deliberately unset (host-only cookies).
 */
export const getCookieOptions = (maxAgeMs: number, path = '/') => {
  const secure = process.env.NODE_ENV === 'production'
  const configured = process.env.COOKIE_SAME_SITE?.trim().toLowerCase()
  const sameSite = configured === 'strict' ? 'strict' as const : configured === 'none' ? 'none' as const : 'lax' as const
  if (sameSite === 'none' && !secure) {
    throw new Error('COOKIE_SAME_SITE=none requires Secure cookies (production HTTPS)')
  }
  return {
    httpOnly: true,
    secure,
    sameSite,
    // The access cookie must reach protected endpoints such as /api/orders.
    // Callers can keep narrower cookies (for example the refresh token) scoped.
    path,
    maxAge: maxAgeMs
  }
}
