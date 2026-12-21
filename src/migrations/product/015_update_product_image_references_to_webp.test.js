// Product image WebP data migration tests (mocked pool, real public/products
// filesystem): verifies legacy extension rewriting, verified-file checks,
// JSON sub_img_url handling, preservation of unrelated fields, and idempotency.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'
process.env.LOG_LEVEL = 'silent'

const { default: pool } = await import('../../config/database/db.ts')
const {
  up,
  resolveWebpProductImagePath,
  rewriteSubImageUrls,
  migrateProductImageReferences,
} = await import('./015_update_product_image_references_to_webp.ts')

const productsDir = path.resolve(process.cwd(), 'public', 'products')
const originalExecute = pool.execute

const initialRows = () => [
  {
    id: 1,
    uuid: 'uuid-1',
    category_id: 1,
    name: 'Vintage Denim Jacket',
    price: '85.00',
    description: 'keep me',
    img_url: '/products/menJeans.jpg',
    sub_img_url: JSON.stringify([
      '/products/style1.png',
      '/products/dress.webp',
      'https://cdn.example.com/remote.jpg',
      '/products/not-there.jpg',
      '/other/foo.jpg',
      '/products/../products/menShoes.jpg',
    ]),
  },
  {
    id: 2,
    uuid: 'uuid-2',
    category_id: 2,
    name: 'Floral Summer Mini',
    price: '65.00',
    description: 'also keep me',
    img_url: '/products/dress1.jpeg',
    sub_img_url: JSON.stringify(['/products/missing-sub.png']),
  },
  {
    id: 3,
    uuid: 'uuid-3',
    category_id: 1,
    name: 'Already WebP',
    price: '10.00',
    description: 'unchanged',
    img_url: '/products/woman-coats1.webp',
    sub_img_url: JSON.stringify(['/products/woman-coats2.webp']),
  },
  {
    id: 4,
    uuid: 'uuid-4',
    category_id: 1,
    name: 'Null Images',
    price: '20.00',
    description: 'unchanged',
    img_url: null,
    sub_img_url: null,
  },
  {
    id: 5,
    uuid: 'uuid-5',
    category_id: 3,
    name: 'Malformed Sub Images',
    price: '30.00',
    description: 'unchanged',
    img_url: '/products/no-such-file.png',
    sub_img_url: 'not-json',
  },
]

let rows
let updates

const installFakePool = () => {
  pool.execute = async (sql, params = []) => {
    const s = sql.replace(/\s+/g, ' ').trim()
    if (s === 'SELECT id, uuid, img_url, sub_img_url FROM products ORDER BY id') {
      return [rows.map((row) => ({ ...row })), []]
    }
    if (s === 'UPDATE products SET img_url = ?, sub_img_url = ? WHERE id = ?') {
      const row = rows.find((item) => item.id === params[2])
      row.img_url = params[0]
      row.sub_img_url = params[1]
      updates.push({ id: row.id, img_url: params[0], sub_img_url: params[1] })
      return [{ affectedRows: 1 }, []]
    }
    if (s === 'UPDATE products SET img_url = ? WHERE id = ?') {
      const row = rows.find((item) => item.id === params[1])
      row.img_url = params[0]
      updates.push({ id: row.id, img_url: params[0] })
      return [{ affectedRows: 1 }, []]
    }
    if (s === 'UPDATE products SET sub_img_url = ? WHERE id = ?') {
      const row = rows.find((item) => item.id === params[1])
      row.sub_img_url = params[0]
      updates.push({ id: row.id, sub_img_url: params[0] })
      return [{ affectedRows: 1 }, []]
    }
    throw new Error(`Unexpected SQL in test fake: ${s}`)
  }
}

test.beforeEach(() => {
  rows = initialRows()
  updates = []
  installFakePool()
})

test.after(() => {
  pool.execute = originalExecute
})

test('resolveWebpProductImagePath only rewrites verified local /products/ legacy paths', () => {
  assert.equal(resolveWebpProductImagePath('/products/menJeans.jpg', productsDir), '/products/menJeans.webp')
  assert.equal(resolveWebpProductImagePath('/products/dress.png', productsDir), '/products/dress.webp')
  assert.equal(resolveWebpProductImagePath('/products/style1.JPEG', productsDir), '/products/style1.webp')
  assert.equal(resolveWebpProductImagePath('/products/does-not-exist.jpg', productsDir), null)
  assert.equal(resolveWebpProductImagePath('/products/menJeans.webp', productsDir), null)
  assert.equal(resolveWebpProductImagePath('https://cdn.example.com/menJeans.jpg', productsDir), null)
  assert.equal(resolveWebpProductImagePath('/other/menJeans.jpg', productsDir), null)
  assert.equal(resolveWebpProductImagePath('/products/../products/menJeans.jpg', productsDir), null)
  assert.equal(resolveWebpProductImagePath('/products/menJeans.jpg?size=1', productsDir), null)
  assert.equal(resolveWebpProductImagePath(null, productsDir), null)
})

test('rewriteSubImageUrls rewrites JSON arrays and ignores malformed or unchanged values', () => {
  assert.equal(
    rewriteSubImageUrls(JSON.stringify(['/products/style1.png', '/products/dress.webp']), productsDir),
    JSON.stringify(['/products/style1.webp', '/products/dress.webp']),
  )
  assert.equal(rewriteSubImageUrls(JSON.stringify(['/products/missing.jpg']), productsDir), null)
  assert.equal(rewriteSubImageUrls(JSON.stringify(['/products/dress.webp']), productsDir), null)
  assert.equal(rewriteSubImageUrls('not-json', productsDir), null)
  assert.equal(rewriteSubImageUrls(JSON.stringify({ path: '/products/style1.jpg' }), productsDir), null)
  assert.equal(rewriteSubImageUrls(null, productsDir), null)
})

test('migration updates only verified legacy image references and preserves other fields', async () => {
  const report = await migrateProductImageReferences({ execute: pool.execute }, productsDir)

  assert.equal(report.scanned, 5)
  assert.equal(report.updated, 2)
  assert.deepEqual(report.records.map((record) => record.id), [1, 2])
  assert.deepEqual(updates.map((update) => update.id), [1, 2])

  assert.deepEqual(rows.find((row) => row.id === 1).img_url, '/products/menJeans.webp')
  assert.deepEqual(
    JSON.parse(rows.find((row) => row.id === 1).sub_img_url),
    [
      '/products/style1.webp',
      '/products/dress.webp',
      'https://cdn.example.com/remote.jpg',
      '/products/not-there.jpg',
      '/other/foo.jpg',
      '/products/../products/menShoes.jpg',
    ],
  )
  assert.equal(rows.find((row) => row.id === 2).img_url, '/products/dress1.webp')
  assert.equal(rows.find((row) => row.id === 2).sub_img_url, JSON.stringify(['/products/missing-sub.png']))
  assert.equal(rows.find((row) => row.id === 5).img_url, '/products/no-such-file.png')

  const original = initialRows()
  for (const row of rows) {
    const before = original.find((item) => item.id === row.id)
    assert.equal(row.uuid, before.uuid)
    assert.equal(row.category_id, before.category_id)
    assert.equal(row.name, before.name)
    assert.equal(row.price, before.price)
    assert.equal(row.description, before.description)
  }
})

test('migration up is idempotent and makes no updates on a second run', async () => {
  await up()
  const afterFirstRun = rows.map((row) => ({ ...row }))
  assert.equal(updates.length, 2)

  updates = []
  await up()

  assert.equal(updates.length, 0)
  assert.deepEqual(rows, afterFirstRun)
  assert.equal(rows.find((row) => row.id === 1).img_url, '/products/menJeans.webp')
  assert.equal(rows.find((row) => row.id === 2).img_url, '/products/dress1.webp')
  assert.equal(rows.find((row) => row.id === 5).img_url, '/products/no-such-file.png')
})
