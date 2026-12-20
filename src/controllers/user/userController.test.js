// Regression tests for C-01 (privilege escalation) and C-02 (profile IDOR).
// Isolated: pool.execute is replaced with an in-memory fake after import
// (same pattern as src/serverStartup.test.js). No database is contacted.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'

const { default: pool } = await import('../../config/database/db.ts')
const { getUserByUuid, updateUser, updateMyProfile, getAllUsers } = await import('./userController.ts')
const { updateUserService } = await import('../../services/user/userService.ts')
const { adminMiddleware } = await import('../../middleware/admin/adminMiddleware.ts')
const { updateUserSchema } = await import('../../validators/user.validator.ts')
const { validate } = await import('../../middleware/validate/validateMiddleware.ts')

const CUSTOMER = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const ADMIN = '33333333-3333-4333-8333-333333333333'
const MISSING = '99999999-9999-4999-8999-999999999999'

function freshUsers() {
  return new Map([
    [CUSTOMER, { uuid: CUSTOMER, name: 'Ann', surname: 'A', email: 'ann@example.test', role: 'customer', created_at: new Date(), updated_at: new Date() }],
    [OTHER, { uuid: OTHER, name: 'Bob', surname: 'B', email: 'bob@example.test', role: 'customer', created_at: new Date(), updated_at: new Date() }],
    [ADMIN, { uuid: ADMIN, name: 'Ada', surname: 'Admin', email: 'ada@example.test', role: 'admin', created_at: new Date(), updated_at: new Date() }],
  ])
}

let users
let updateCalls

pool.execute = async (sql, params = []) => {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT role FROM users WHERE uuid = ?')) {
    const u = users.get(params[0])
    return [u ? [{ role: u.role }] : [], []]
  }
  if (s.startsWith('SELECT uuid FROM users WHERE uuid = ?')) {
    const u = users.get(params[0])
    return [u ? [{ uuid: u.uuid }] : [], []]
  }
  if (s.startsWith('SELECT uuid, name, surname, email, role')) {
    // Bounded list query (P2-04) carries LIMIT/OFFSET params.
    if (s.includes('LIMIT ? OFFSET ?')) {
      updateCalls.push({ sql: s, params: [...params] })
      return [[...users.values()].map((u) => ({ ...u })), []]
    }
    if (!params[0]) return [[...users.values()].map((u) => ({ ...u })), []]
    const u = users.get(params[0])
    return [u ? [{ ...u }] : [], []]
  }
  if (s.startsWith('UPDATE users SET')) {
    updateCalls.push({ sql: s, params: [...params] })
    const [name, surname, email, uuid] = params
    const u = users.get(uuid)
    if (!u) return [{ affectedRows: 0 }, []]
    if (name != null) u.name = name
    if (surname != null) u.surname = surname
    if (email != null) u.email = email
    return [{ affectedRows: 1 }, []]
  }
  throw new Error(`Unexpected SQL in test fake: ${s}`)
}

test.beforeEach(() => {
  users = freshUsers()
  updateCalls = []
})

const fakeRes = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
})
const req = (userUuid, { params = {}, body = {}, role } = {}) => ({
  user: userUuid ? { uuid: userUuid, role } : undefined,
  params,
  body,
})

test('C-01: customer cannot promote themselves via PATCH /users/:uuid', async () => {
  const res = fakeRes()
  await updateUser(req(CUSTOMER, { params: { uuid: CUSTOMER }, body: { role: 'admin', name: 'Hacked' } }), res)
  assert.equal(res.statusCode, 403)
  assert.equal(updateCalls.length, 0, 'no UPDATE must reach the database')
  assert.equal(users.get(CUSTOMER).role, 'customer')
})

test('C-01: customer cannot promote themselves via PATCH /users/me', async () => {
  const res = fakeRes()
  await updateMyProfile(req(CUSTOMER, { body: { role: 'admin' } }), res)
  assert.equal(res.statusCode, 403)
  assert.equal(users.get(CUSTOMER).role, 'customer')
})

test('C-01: service layer never writes role even if called directly', async () => {
  await updateUserService(CUSTOMER, { name: 'Zed', role: 'admin' })
  assert.equal(updateCalls.length, 1)
  assert.ok(!updateCalls[0].sql.includes('role'), `UPDATE must not mention role: ${updateCalls[0].sql}`)
  assert.ok(!updateCalls[0].params.includes('admin'), 'role value must not reach SQL params')
  assert.equal(users.get(CUSTOMER).role, 'customer')
  assert.equal(users.get(CUSTOMER).name, 'Zed', 'legitimate profile update still works')
})

test('C-01: legitimate profile update via PATCH /users/:uuid still works', async () => {
  const res = fakeRes()
  await updateUser(req(CUSTOMER, { params: { uuid: CUSTOMER }, body: { name: 'Zed', surname: 'Zee' } }), res)
  assert.equal(res.statusCode, 200)
  assert.equal(users.get(CUSTOMER).name, 'Zed')
})

test('C-02: user can read their own profile', async () => {
  const res = fakeRes()
  await getUserByUuid(req(CUSTOMER, { params: { uuid: CUSTOMER } }), res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.data.email, 'ann@example.test')
})

test('C-02: customer cannot read another user profile (no existence leak)', async () => {
  const res = fakeRes()
  await getUserByUuid(req(CUSTOMER, { params: { uuid: OTHER } }), res)
  assert.equal(res.statusCode, 404)
  assert.deepEqual(res.body, { error: 'User not found' })
})

test('C-02: DB-verified administrator can read another user profile', async () => {
  const res = fakeRes()
  await getUserByUuid(req(ADMIN, { params: { uuid: OTHER } }), res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.data.email, 'bob@example.test')
})

test('C-02: forged JWT role claim alone grants nothing', async () => {
  const res = fakeRes()
  // Customer in the DB, but presenting role:'admin' in the JWT claim.
  await getUserByUuid(req(CUSTOMER, { params: { uuid: OTHER }, role: 'admin' }), res)
  assert.equal(res.statusCode, 404)
})

test('C-02: missing and malformed UUIDs get the identical 404', async () => {
  const missingAsAdmin = fakeRes()
  await getUserByUuid(req(ADMIN, { params: { uuid: MISSING } }), missingAsAdmin)
  const missingAsCustomer = fakeRes()
  await getUserByUuid(req(CUSTOMER, { params: { uuid: MISSING } }), missingAsCustomer)
  const malformed = fakeRes()
  await getUserByUuid(req(CUSTOMER, { params: { uuid: 'not-a-uuid' } }), malformed)
  for (const res of [missingAsAdmin, missingAsCustomer, malformed]) {
    assert.equal(res.statusCode, 404)
    assert.deepEqual(res.body, { error: 'User not found' })
  }
})

test('A-02: getAllUsers responds {data} through the handler response parameter', async () => {
  const res = fakeRes()
  await getAllUsers(req(ADMIN), res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.data.length, 3)
  assert.ok(res.body.data.every((u) => !('password' in u)))
})

test('A-02: adminMiddleware rejects customers and admits DB-verified admins', async () => {
  const asCustomer = fakeRes()
  let nextCalled = false
  await adminMiddleware(req(CUSTOMER), asCustomer, () => { nextCalled = true })
  assert.equal(asCustomer.statusCode, 403)
  assert.equal(nextCalled, false)

  const asAdmin = fakeRes()
  let adminNext = false
  await adminMiddleware(req(ADMIN), asAdmin, () => { adminNext = true })
  assert.equal(adminNext, true)
  assert.equal(asAdmin.statusCode, null)

  const anonymous = fakeRes()
  let anonNext = false
  await adminMiddleware(req(undefined), anonymous, () => { anonNext = true })
  assert.equal(anonymous.statusCode, 401)
  assert.equal(anonNext, false)
})

test('P2-02: updateUserSchema validates types, email format and DB lengths', () => {
  const fields = (body) => {
    const r = updateUserSchema.safeParse(body)
    return r.success ? [] : r.error.issues.map((i) => i.path.join('.'))
  }
  assert.deepEqual(fields({}), [])
  assert.deepEqual(fields({ name: 'Ann', surname: 'Lee', email: 'ann@example.test' }), [])
  assert.equal(fields({ name: 'A' }).includes('name'), true)
  assert.equal(fields({ name: 'x'.repeat(101) }).includes('name'), true)
  assert.equal(fields({ name: 42 }).includes('name'), true)
  assert.equal(fields({ surname: 'y'.repeat(101) }).includes('surname'), true)
  assert.equal(fields({ email: 'not-an-email' }).includes('email'), true)
  assert.equal(fields({ email: `${'a'.repeat(145)}@example.test` }).includes('email'), true)
  // role/password are not schema fields: stripped by validation (see below).
  const stripped = updateUserSchema.safeParse({ name: 'Ann', role: 'admin', password: 'hunter2!' })
  assert.equal(stripped.success, true)
  assert.equal(stripped.data.role, undefined)
  assert.equal(stripped.data.password, undefined)
})

test('P2-02: validate middleware strips role/password before the controller sees the body', () => {
  const request = { body: { name: 'Ann', role: 'admin', password: 'hunter2!' } }
  let nextArg = 'not-called'
  validate(updateUserSchema)(request, {}, (err) => { nextArg = err })
  assert.equal(nextArg, undefined)
  assert.equal(request.body.role, undefined)
  assert.equal(request.body.password, undefined)
})

test('P2-02: password updates are explicitly rejected on both self-service paths', async () => {
  const mine = fakeRes()
  await updateMyProfile(req(CUSTOMER, { body: { password: 'new-secret-1' } }), mine, () => {})
  assert.equal(mine.statusCode, 403)
  assert.match(mine.body.error, /password/i)
  assert.equal(updateCalls.length, 0)

  const byId = fakeRes()
  await updateUser(req(CUSTOMER, { params: { uuid: CUSTOMER }, body: { password: 'new-secret-1' } }), byId, () => {})
  assert.equal(byId.statusCode, 403)
  assert.equal(updateCalls.length, 0)
})
test('P2-04: getAllUsers applies bounded pagination', async () => {
  const res = fakeRes()
  await getAllUsers({ user: { uuid: ADMIN }, query: { limit: '2', offset: '1' } }, res, () => {})
  assert.equal(res.statusCode, 200)
  const listCall = updateCalls.find((c) => c.sql.includes('LIMIT ? OFFSET ?'))
  assert.deepEqual(listCall.params, [2, 1])
})
