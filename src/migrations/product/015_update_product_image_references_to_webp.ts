import fs from 'node:fs'
import path from 'node:path'
import pool from '../../config/database/db'

const LOCAL_PRODUCTS_PREFIX = '/products/'
const LEGACY_IMAGE_EXTENSION = /\.(?:jpe?g|png)$/i

type ProductImageRow = {
  id: number
  uuid: string
  img_url: string | null
  sub_img_url: string | null
}

export type ProductImageMigrationReport = {
  scanned: number
  updated: number
  records: Array<{
    id: number
    uuid: string
    img_url: string | null
    sub_img_url: string | null
  }>
}

const defaultProductsDir = () => path.resolve(process.cwd(), 'public', 'products')

/**
 * Maps a local legacy product image path (/products/*.jpg|.jpeg|.png) to its
 * matching .webp path only when that target file exists under productsDir.
 * External URLs, non-product paths, already-WebP paths, and paths without a
 * verified WebP asset are left untouched.
 */
export const resolveWebpProductImagePath = (
  value: unknown,
  productsDir: string,
): string | null => {
  if (typeof value !== 'string') return null
  if (!value.startsWith(LOCAL_PRODUCTS_PREFIX)) return null
  if (/[\\?#]/.test(value)) return null
  if (value.split('/').some((segment) => segment === '.' || segment === '..')) return null
  if (!LEGACY_IMAGE_EXTENSION.test(value)) return null

  const candidate = value.replace(LEGACY_IMAGE_EXTENSION, '.webp')
  const root = path.resolve(productsDir)
  const target = path.resolve(root, candidate.slice(LOCAL_PRODUCTS_PREFIX.length))
  if (!target.startsWith(`${root}${path.sep}`)) return null

  try {
    return fs.statSync(target).isFile() ? candidate : null
  } catch {
    return null
  }
}

/**
 * Rewrites legacy image paths inside the JSON array stored in sub_img_url.
 * Returns null when nothing changed (or the value is not a JSON array), so
 * callers keep the original text untouched.
 */
export const rewriteSubImageUrls = (
  raw: unknown,
  productsDir: string,
): string | null => {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    if (!raw.trim()) return null
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
  }

  if (!Array.isArray(parsed)) return null

  let changed = false
  const next = parsed.map((item) => {
    const replacement = resolveWebpProductImagePath(item, productsDir)
    if (replacement === null) return item
    changed = true
    return replacement
  })

  return changed ? JSON.stringify(next) : null
}

export const migrateProductImageReferences = async (
  executor: Pick<typeof pool, 'execute'> = pool,
  productsDir: string = defaultProductsDir(),
): Promise<ProductImageMigrationReport> => {
  const [rows] = await executor.execute(
    'SELECT id, uuid, img_url, sub_img_url FROM products ORDER BY id',
  ) as [ProductImageRow[], unknown]

  const report: ProductImageMigrationReport = { scanned: rows.length, updated: 0, records: [] }

  for (const row of rows) {
    const nextImgUrl = resolveWebpProductImagePath(row.img_url, productsDir) ?? row.img_url
    const nextSubImgUrl = rewriteSubImageUrls(row.sub_img_url, productsDir) ?? row.sub_img_url

    const imgChanged = nextImgUrl !== row.img_url
    const subChanged = nextSubImgUrl !== row.sub_img_url
    if (!imgChanged && !subChanged) continue

    if (imgChanged && subChanged) {
      await executor.execute(
        'UPDATE products SET img_url = ?, sub_img_url = ? WHERE id = ?',
        [nextImgUrl, nextSubImgUrl, row.id],
      )
    } else if (imgChanged) {
      await executor.execute(
        'UPDATE products SET img_url = ? WHERE id = ?',
        [nextImgUrl, row.id],
      )
    } else {
      await executor.execute(
        'UPDATE products SET sub_img_url = ? WHERE id = ?',
        [nextSubImgUrl, row.id],
      )
    }

    report.updated += 1
    report.records.push({
      id: row.id,
      uuid: row.uuid,
      img_url: nextImgUrl,
      sub_img_url: nextSubImgUrl,
    })
  }

  return report
}

export const up = async (): Promise<void> => {
  await migrateProductImageReferences()
}
