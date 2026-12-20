import { z } from 'zod'

/**
 * URL field policy (P2 XSS architecture): image/URL fields accept only
 * absolute http(s) URLs or relative paths. Protocol-relative URLs,
 * whitespace/control-character smuggling, and all other schemes
 * (javascript:, data:, ftp:, ...) are rejected. Applied via Zod at the
 * validation boundary — stored values are never rewritten.
 */
export function isAllowedUrlOrRelativePath(value: string): boolean {
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return false
  const normalized = value.replace(/\\/g, '/')
  if (normalized.startsWith('//')) return false
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)
  if (scheme) {
    const protocol = scheme[1].toLowerCase()
    return protocol === 'http' || protocol === 'https'
  }
  return true
}

export const urlOrRelativePath = (maxLength: number) =>
  z.string().max(maxLength).refine(isAllowedUrlOrRelativePath, {
    message: 'URL must use http(s) or be a relative path',
  })
