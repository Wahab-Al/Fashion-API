import dotenv from 'dotenv'

dotenv.config({ quiet: true })

if(!process.env.JWT_SECRET) {
  throw new Error("CRITICAL ERROR: JWT_SECRET is not defined in .env file")
}

// Access-token lifetime is 15 minutes and MUST match ACCESS_TOKEN_MAX_AGE_MS
// in cookie.config.ts (previously '7d' while the cookie expired after
// 15 minutes, leaving copied tokens valid far longer than intended).
export const jwtConfig = {
  secret: process.env.JWT_SECRET as string,
  expiresIn: '15m',
  // Issuer/audience for new tokens. Verification accepts legacy tokens
  // without these claims only during the short backwards-compat window
  // (access tokens live at most 15 minutes; see authMiddleware).
  issuer: 'fashion-api',
  audience: 'fashion-storefront',
}