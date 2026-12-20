import pool from '../../config/database/db'

// Phase 1/P2-04 additive indexes, based on actual query patterns:
// - products.slug: getProductBySlugService WHERE slug = ? (slug stays
//   non-unique by design — this is a plain lookup index).
// - tokens.token_hash: verify/rotate/revoke lookups by hash.
// - tokens(user_id, type, revoked_at): family revocation scans.
// Existing FK auto-indexes and UNIQUE constraints are untouched.
const INDEXES: Array<{ table: string; name: string; columns: string }> = [
  { table: 'products', name: 'idx_products_slug', columns: 'slug' },
  { table: 'tokens', name: 'idx_tokens_token_hash', columns: 'token_hash' },
  { table: 'tokens', name: 'idx_tokens_user_type_revoked', columns: 'user_id, type, revoked_at' },
]

const hasIndex = async (table: string, name: string): Promise<boolean> => {
  const [rows] = await pool.execute('SHOW INDEX FROM ' + table + ' WHERE Key_name = ?', [name]) as [unknown[], unknown]
  return (rows as unknown[]).length > 0
}

export const up = async (): Promise<void> => {
  for (const index of INDEXES) {
    if (!(await hasIndex(index.table, index.name))) {
      await pool.execute(`ALTER TABLE ${index.table} ADD INDEX ${index.name} (${index.columns})`)
    }
  }
}

export const down = async (): Promise<void> => {
  for (const index of [...INDEXES].reverse()) {
    if (await hasIndex(index.table, index.name)) {
      await pool.execute(`ALTER TABLE ${index.table} DROP INDEX ${index.name}`)
    }
  }
}
