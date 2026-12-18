export const ACCESS_TOKEN_COOKIE ='access_token'
export const REFRESH_TOKEN_COOKIE ='refresh_token'


export const getCookieOptions = (maxAgeMs: number, path = '/') => {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    // The access cookie must reach protected endpoints such as /api/orders.
    // Callers can keep narrower cookies (for example the refresh token) scoped.
    path,
    maxAge: maxAgeMs
  }
}
