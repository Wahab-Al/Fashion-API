// P2-02 category validation tests: schemas + controller contracts with a
// mocked pool. No database is contacted.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'

const { default: pool } = await import('../../config/database/db.ts')
const { createCategorySchema, updateCategorySchema } = await import('../../validators/category.validator.ts')
const { createCategory, updateCategory, getAllCategories } = await import('./categorieController.ts')

const UUID = '11111111-1111-4111-8111-111111111111'
let inserted
let lastUpdate

pool.execute = async (sql, params = []) => {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT * FROM categories')) {
    inserted = [...params]
    return [[{ uuid: 'c1', name: 'Shoes' }], []]
  }
  if (s.startsWith('INSERT INTO categories')) {
    inserted = [...params]
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('SELECT uuid FROM categories WHERE uuid = ?')) {
    return [params[0] === UUID ? [{ uuid: UUID }] : [], []]
  }
  if (s.startsWith('UPDATE categories SET')) {
    lastUpdate = [...params]
    return [{ affectedRows: 1 }, []]
  }
  throw new Error(`Unexpected SQL in test fake: ${s}`)
}

test.beforeEach(() => { inserted = undefined; lastUpdate = undefined })

const fields = (schema, body) => {
  const r = schema.safeParse(body)
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'))
}

test('P2-02: createCategorySchema enforces name 1-100 and img_url max 255/null', () => {
  assert.deepEqual(fields(createCategorySchema, { name: 'Shoes' }), [])
  assert.deepEqual(fields(createCategorySchema, { name: 'Shoes', img_url: null }), [])
  assert.equal(fields(createCategorySchema, { name: '' }).includes('name'), true)
  assert.equal(fields(createCategorySchema, { name: '   ' }).includes('name'), true)
  assert.equal(fields(createCategorySchema, { name: 'x'.repeat(101) }).includes('name'), true)
  assert.equal(fields(createCategorySchema, { name: 42 }).includes('name'), true)
  assert.equal(fields(createCategorySchema, {}).includes('name'), true)
  assert.equal(fields(createCategorySchema, { name: 'Shoes', img_url: 'y'.repeat(256) }).includes('img_url'), true)
  assert.equal(fields(createCategorySchema, { name: 'Shoes', img_url: 42 }).includes('img_url'), true)
})

test('P2-02: updateCategorySchema is partial with the same limits', () => {
  assert.deepEqual(fields(updateCategorySchema, {}), [])
  assert.deepEqual(fields(updateCategorySchema, { img_url: null }), [])
  assert.equal(fields(updateCategorySchema, { name: 'x'.repeat(101) }).includes('name'), true)
  assert.equal(fields(updateCategorySchema, { img_url: 'y'.repeat(256) }).includes('img_url'), true)
})

const fakeRes = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
})
const nextMustNotBeCalled = (err) => { if (err) throw err }

test('P2-02: createCategory preserves the 201 contract', async () => {
  const res = fakeRes()
  await createCategory({ body: { name: 'Shoes', img_url: null } }, res, nextMustNotBeCalled)
  assert.equal(res.statusCode, 201)
  assert.equal(res.body.message, 'Category created successfully')
  assert.equal(inserted[1], 'Shoes')
  assert.equal(inserted[2], null)
})

test('P2-02: updateCategory preserves the 200 contract', async () => {
  const res = fakeRes()
  await updateCategory({ params: { uuid: UUID }, body: { name: 'Footwear' } }, res, nextMustNotBeCalled)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.message, 'Category updated successfully')
  assert.equal(lastUpdate[0], 'Footwear')
})
test('P2-04: getAllCategories applies bounded pagination', async () => {
  const res = fakeRes()
  await getAllCategories({ query: { limit: '5', offset: '2' } }, res, nextMustNotBeCalled)
  assert.equal(res.statusCode, 200)
  assert.deepEqual(inserted, [5, 2])

  const bad = fakeRes()
  let forwarded
  await getAllCategories({ query: { limit: '9999' } }, bad, (err) => { forwarded = err })
  assert.ok(forwarded)
  assert.equal(forwarded.name, 'ValidationError')
})

test('P2 XSS: category img_url allows only http(s)/relative paths', () => {
  assert.deepEqual(fields(createCategorySchema, { name: 'Shoes', img_url: 'https://cdn.example.com/c.jpg' }), [])
  assert.deepEqual(fields(createCategorySchema, { name: 'Shoes', img_url: '/img/c.jpg' }), [])
  assert.equal(fields(createCategorySchema, { name: 'Shoes', img_url: 'javascript:alert(1)' }).includes('img_url'), true)
  assert.equal(fields(updateCategorySchema, { img_url: '//evil.example.com/c.jpg' }).includes('img_url'), true)
})

