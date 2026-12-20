/**
 * Reverse-proxy trust configuration (P2-03).
 *
 * Express `trust proxy` is set from TRUST_PROXY_HOPS as an exact hop
 * count — never `true` (which would let any client spoof X-Forwarded-For
 * and bypass IP-based rate limiting; express-rate-limit rejects it too).
 * The correct value must be verified against the deployed topology
 * (number of trusted proxy hops between client and app); it is not
 * assumed here. Development defaults to 0 (no proxy trusted); production
 * requires an explicit positive integer and fails startup otherwise.
 */
export function parseTrustProxyHops(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.TRUST_PROXY_HOPS?.trim()
  const isProduction = env.NODE_ENV === 'production'

  if (!raw) {
    if (isProduction) {
      throw new Error(
        'TRUST_PROXY_HOPS is required in production: set it to the verified number of trusted proxy hops (positive integer)',
      )
    }
    return 0
  }

  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid TRUST_PROXY_HOPS "${raw}": expected a non-negative integer hop count`)
  }
  const hops = Number(raw)
  if (!Number.isSafeInteger(hops)) {
    throw new Error(`Invalid TRUST_PROXY_HOPS "${raw}": value is not a safe integer`)
  }
  if (isProduction && hops < 1) {
    throw new Error('TRUST_PROXY_HOPS must be a positive integer in production')
  }
  return hops
}
