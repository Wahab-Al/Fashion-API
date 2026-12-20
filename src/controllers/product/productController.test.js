// P2-02A product validation tests: Zod schemas via the validate
// middleware, plus controller/service behavior with a mocked pool.
// No database is contacted.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'

const { default: pool } = await import('../../config/database/db.ts')
const { createProductSchema, updateProductSchema } = await import('../../validators/product.validator.ts')
const { validate } = await import('../../middleware/validate/validateMiddleware.ts')
const { createProduct, updateProduct, getAllProducts } = await import('./productController.ts')
const { errorHandler } = await import('../../middleware/error/errorHandler.ts')

const validBody = {
  name: 'Nice Shirt',
  price: 0,
  old_price: null,
  description: 'A nice shirt',
  number_in_stock: 0,
  slug: 'nice-shirt',
  category_id: 7,
  rating: 4.5,
  img_url: null,
  sub_img_url: null,
}

let insertedParams
let updatedParams
pool.execute = async (sql, params = []) => {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT id FROM categories WHERE id = ?')) {
    return [params[0] === 7 ? [{ id: 7 }] : [], []]
  }
  if (s.startsWith('SELECT * FROM products')) {
    insertedParams = [...params]
    return [[{ id: 1, name: 'Shirt' }], []]
  }
  if (s.startsWith('INSERT INTO products')) {
    insertedParams = [...params]
    return [{ affectedRows: 1, insertId: 9 }, []]
  }
  if (s.startsWith('UPDATE products SET')) {
    updatedParams = [...params]
    return [{ affectedRows: 1 }, []]
  }
  throw new Error(`Unexpected SQL in test fake: ${s}`)
}

test.beforeEach(() => { insertedParams = undefined; updatedParams = undefined })

const issuesFor = (schema, body) => {
  const r = schema.safeParse(body)
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'))
}

test('create schema accepts zero price/stock and nullable optionals', () => {
  const r = createProductSchema.safeParse(validBody)
  assert.equal(r.success, true, JSON.stringify(r.error?.issues))
  assert.equal(r.data.price, 0)
  assert.equal(r.data.number_in_stock, 0)
})

test('create schema rejects invalid money, stock, rating and slug values by field', () => {
  const invalidCases = [
    [{ price: -1 }, 'price'],
    [{ price: 1.005 }, 'price'],
    [{ price: '12.99' }, 'price'],
    [{ price: 100000000 }, 'price'],
    [{ price: Infinity }, 'price'],
    [{ old_price: -5 }, 'old_price'],
    [{ old_price: 1.999 }, 'old_price'],
    [{ number_in_stock: -1 }, 'number_in_stock'],
    [{ number_in_stock: 1.5 }, 'number_in_stock'],
    [{ number_in_stock: 2147483648 }, 'number_in_stock'],
    [{ category_id: 0 }, 'category_id'],
    [{ category_id: -3 }, 'category_id'],
    [{ category_id: 1.5 }, 'category_id'],
    [{ category_id: '7' }, 'category_id'],
    [{ rating: 5.01 }, 'rating'],
    [{ rating: -0.1 }, 'rating'],
    [{ rating: 4.555 }, 'rating'],
    [{ slug: 'Bad Slug' }, 'slug'],
    [{ slug: 'UPPER' }, 'slug'],
    [{ slug: '-leading-dash' }, 'slug'],
    [{ slug: 'trailing-' }, 'slug'],
    [{ slug: 'double--dash' }, 'slug'],
    [{ slug: '' }, 'slug'],
    [{ name: '' }, 'name'],
    [{ name: '   ' }, 'name'],
    [{ name: 'x'.repeat(101) }, 'name'],
    [{ description: '' }, 'description'],
    [{ description: 'y'.repeat(256) }, 'description'],
    [{ img_url: 'z'.repeat(501) }, 'img_url'],
    [{ sub_img_url: 42 }, 'sub_img_url'],
  ]
  for (const [patch, field] of invalidCases) {
    const issues = issuesFor(createProductSchema, { ...validBody, ...patch })
    assert.ok(issues.includes(field), `${field}=${JSON.stringify(patch[field])} should fail (issues: ${issues})`)
  }
  // Missing required fields fail too.
  for (const field of ['name', 'price', 'description', 'number_in_stock', 'slug', 'category_id']) {
    const body = { ...validBody }
    delete body[field]
    assert.ok(issuesFor(createProductSchema, body).includes(field), `missing ${field}`)
  }
})

test('update schema is partial, has no category_id, and preserves zero values', () => {
  assert.equal(updateProductSchema.safeParse({}).success, true)
  const zero = updateProductSchema.safeParse({ price: 0, number_in_stock: 0 })
  assert.equal(zero.success, true)
  const withCategory = updateProductSchema.safeParse({ category_id: 7, price: 1 })
  assert.equal(withCategory.success, true)
  assert.equal(withCategory.data.category_id, undefined, 'category_id is stripped (POST-only)')
  assert.ok(issuesFor(updateProductSchema, { slug: 'Bad Slug' }).includes('slug'))
  assert.ok(issuesFor(updateProductSchema, { price: -1 }).includes('price'))
})

test('validate middleware forwards ValidationError details and strips unknown fields', () => {
  const badReq = { body: { ...validBody, price: -1 } }
  let forwarded
  validate(createProductSchema)(badReq, {}, (err) => { forwarded = err })
  assert.ok(forwarded)
  assert.equal(forwarded.name, 'ValidationError')
  assert.ok(forwarded.details.some((d) => d.field === 'price'))

  const goodReq = { body: { ...validBody, id: 999, uuid: 'injected', role: 'admin' } }
  let nextArg = 'not-called'
  validate(createProductSchema)(goodReq, {}, (err) => { nextArg = err })
  assert.equal(nextArg, undefined)
  assert.equal(goodReq.body.id, undefined)
  assert.equal(goodReq.body.uuid, undefined)
  assert.equal(goodReq.body.role, undefined)
  assert.equal(goodReq.body.price, 0)
})

const fakeRes = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
})

async function callController(handler, request) {
  const res = fakeRes()
  let forwarded
  await handler(request, res, (err) => { forwarded = err })
  if (forwarded) errorHandler(forwarded, request, res, () => {})
  return res
}

test('createProduct accepts price=0/stock=0 and preserves the 201 contract', async () => {
  const res = await callController(createProduct, { body: { ...validBody } })
  assert.equal(res.statusCode, 201)
  assert.equal(res.body.message, 'Product created successfully')
  assert.ok(res.body.data.uuid)
  // INSERT params: [uuid, category_id, name, price, old_price, description, number_in_stock, ...]
  assert.equal(insertedParams[3], 0, 'price 0 reaches the INSERT')
  assert.equal(insertedParams[6], 0, 'number_in_stock 0 reaches the INSERT')
})

test('createProduct with a missing category returns safe 400 validation details', async () => {
  const res = await callController(createProduct, { body: { ...validBody, category_id: 999 } })
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.error, 'Validation failed')
  assert.deepEqual(res.body.details, [{ field: 'category_id', message: 'Category not found' }])
  assert.equal(insertedParams, undefined, 'no INSERT attempted')
})

test('updateProduct preserves the 200 contract and passes zero values through', async () => {
  const res = await callController(updateProduct, {
    params: { uuid: '11111111-1111-4111-8111-111111111111' },
    body: { price: 0, number_in_stock: 0 },
  })
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.message, 'Product updated successfully')
  // UPDATE params: [name, price, old_price, description, number_in_stock, img_url, sub_img_url, rating, uuid]
  assert.equal(updatedParams[1], 0)
  assert.equal(updatedParams[4], 0)
})
test('P2-04: getAllProducts applies bounded pagination and rejects bad values', async () => {
  const ok = await callController(getAllProducts, { query: { limit: '2', offset: '1' } })
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(insertedParams, [2, 1], 'LIMIT/OFFSET params reach SQL as integers')

  const defaulted = await callController(getAllProducts, { query: {} })
  assert.equal(defaulted.statusCode, 200)
  assert.deepEqual(insertedParams, [100, 0])

  for (const query of [{ limit: '0' }, { limit: '501' }, { limit: 'abc' }, { offset: '-1' }, { offset: '1.5' }]) {
    const res = await callController(getAllProducts, { query })
    assert.equal(res.statusCode, 400, JSON.stringify(query))
    assert.equal(res.body.error, 'Validation failed')
  }
})

test('P2 XSS: URL fields allow only http(s) or relative paths', () => {
  for (const url of ['./products/x.jpg', '/products/x.jpg', 'products/x.jpg', 'http://cdn.example.com/x.png', 'https://cdn.example.com/x.png?a=1']) {
    const r = createProductSchema.safeParse({ ...validBody, img_url: url, sub_img_url: url })
    assert.equal(r.success, true, url)
  }
  for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/svg+xml,<svg onload=alert(1)>', '//evil.example.com/x.png', 'ftp://example.com/x.png', 'java\tscript:alert(1)', 'https://exa mple.com/x.png']) {
    const r = createProductSchema.safeParse({ ...validBody, img_url: url })
    assert.equal(r.success, false, url)
    assert.ok(r.error.issues.some((i) => i.path.join('.') === 'img_url'), url)
  }
})

test('P2 XSS: markup-like product text is stored literally, never mutated', async () => {
  const literal = '<script>alert(1)</script> & "quotes"'
  const res = await callController(createProduct, { body: { ...validBody, name: literal } })
  assert.equal(res.statusCode, 201)
  assert.equal(insertedParams[2], literal, 'name reaches INSERT verbatim (escaping is the frontend\'s output layer)')
})

