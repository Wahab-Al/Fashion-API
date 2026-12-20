// Regression tests for C-03 (cart item ownership).
// Isolated: pool.execute is replaced with an in-memory fake implementing the
// carts/cart_items/users relationships from migrations 001/008/009.
// No database is contacted. The fake only mutates a row when the SQL's
// ownership join matches the requesting user, mirroring the real queries.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DB_HOST = '127.0.0.1'
process.env.DB_NAME = 'fashion_test'
process.env.DB_USER = 'fashion_test'
process.env.DB_PASSWORD = 'not-a-real-password'
process.env.JWT_SECRET = 'test-jwt-secret-not-for-production'
process.env.NODE_ENV = 'test'

const { default: pool } = await import('../../config/database/db.ts')
const { updateCartItem, removeItemFromCart, addItemToCart } = await import('./cartController.ts')
const { updateCartItemService, removeItemFromCartService, CartItemNotFoundError } =
  await import('../../services/cart/cartService.ts')

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ITEM_A = '11111111-1111-4111-8111-111111111111'
const ITEM_B = '22222222-2222-4222-8222-222222222222'
const PRODUCT = '33333333-3333-4333-8333-333333333333'
const NONEXISTENT = '99999999-9999-4999-8999-999999999999'

let db
function freshDb() {
  return {
    users: new Map([
      [ALICE, { id: 1, uuid: ALICE }],
      [BOB, { id: 2, uuid: BOB }],
    ]),
    carts: new Map([
      [10, { id: 10, uuid: 'c10', user_id: 1, status: 'active' }],
      [20, { id: 20, uuid: 'c20', user_id: 2, status: 'active' }],
    ]),
    items: new Map([
      [ITEM_A, { uuid: ITEM_A, cart_id: 10, product_id: 99, quantity: 2 }],
      [ITEM_B, { uuid: ITEM_B, cart_id: 20, product_id: 99, quantity: 5 }],
    ]),
  }
}
const ownerUuidOf = (item) => {
  const cart = db.carts.get(item.cart_id)
  return [...db.users.keys()].find((k) => db.users.get(k).id === cart.user_id)
}
const ownedItem = (itemUuid, userUuid) => {
  const item = db.items.get(itemUuid)
  return item && ownerUuidOf(item) === userUuid ? item : null
}

let executeCalls = 0

pool.execute = async (sql, params = []) => {
  executeCalls += 1
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s.startsWith('SELECT id FROM users WHERE uuid = ?')) {
    const u = db.users.get(params[0])
    return [u ? [{ id: u.id }] : [], []]
  }
  if (s.startsWith('SELECT * FROM carts WHERE user_id = ?')) {
    const cart = [...db.carts.values()].find((c) => c.user_id === params[0] && c.status === 'active')
    return [cart ? [{ ...cart }] : [], []]
  }
  if (/^INSERT INTO carts/.test(s)) return [{ affectedRows: 1 }, []]
  if (s.startsWith('SELECT id FROM products WHERE uuid = ?')) {
    return [params[0] === PRODUCT ? [{ id: 99 }] : [], []]
  }
  if (s.startsWith('SELECT id, quantity FROM cart_items WHERE cart_id = ?')) {
    const item = [...db.items.values()].find((i) => i.cart_id === params[0] && i.product_id === params[1])
    return [item ? [{ id: 1, quantity: item.quantity }] : [], []]
  }
  if (s.startsWith('UPDATE cart_items SET quantity = ? WHERE cart_id = ?')) {
    const item = [...db.items.values()].find((i) => i.cart_id === params[1] && i.product_id === params[2])
    if (!item) return [{ affectedRows: 0 }, []]
    item.quantity = params[0]
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('INSERT INTO cart_items')) {
    db.items.set(params[0], { uuid: params[0], cart_id: params[1], product_id: params[2], quantity: params[3] })
    return [{ affectedRows: 1 }, []]
  }
  // Ownership-scoped statements added for C-03 (JOIN carts + users).
  if (s.startsWith('UPDATE cart_items ci JOIN')) {
    const [quantity, itemUuid, userUuid] = params
    const item = ownedItem(itemUuid, userUuid)
    if (!item) return [{ affectedRows: 0 }, []]
    item.quantity = quantity
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('DELETE ci FROM cart_items ci')) {
    const [itemUuid, userUuid] = params
    if (!ownedItem(itemUuid, userUuid)) return [{ affectedRows: 0 }, []]
    db.items.delete(itemUuid)
    return [{ affectedRows: 1 }, []]
  }
  if (s.startsWith('SELECT id FROM cart_items WHERE cart_id = ?')) {
    const item = [...db.items.values()].find((i) => i.cart_id === params[0])
    return [item ? [{ id: 1 }] : [], []]
  }
  if (s.startsWith('DELETE FROM cart_items WHERE cart_id = ?')) {
    for (const [k, v] of db.items) if (v.cart_id === params[0]) db.items.delete(k)
    return [{ affectedRows: 1 }, []]
  }
  throw new Error(`Unexpected SQL in test fake: ${s}`)
}

test.beforeEach(() => { db = freshDb(); executeCalls = 0 })

const fakeRes = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this },
  json(body) { this.body = body; return this },
})
const req = (userUuid, { params = {}, body = {} } = {}) => ({ user: { uuid: userUuid }, params, body })

test('C-03: user can update their own cart item quantity', async () => {
  const res = fakeRes()
  await updateCartItem(req(ALICE, { params: { uuid: ITEM_A }, body: { quantity: 3 } }), res)
  assert.equal(res.statusCode, 200)
  assert.equal(db.items.get(ITEM_A).quantity, 3)
})

test('C-03: user cannot update another user\'s cart item (and cannot tell it exists)', async () => {
  const foreign = fakeRes()
  await updateCartItem(req(ALICE, { params: { uuid: ITEM_B }, body: { quantity: 9 } }), foreign)
  const missing = fakeRes()
  await updateCartItem(req(ALICE, { params: { uuid: NONEXISTENT }, body: { quantity: 9 } }), missing)
  assert.equal(foreign.statusCode, 404)
  assert.deepEqual(foreign.body, missing.body, 'foreign and nonexistent must be indistinguishable')
  assert.deepEqual(foreign.statusCode, missing.statusCode)
  assert.equal(db.items.get(ITEM_B).quantity, 5, 'victim item unchanged')
})

test('C-03: quantity 0 removes own item (preserved behaviour)', async () => {
  const res = fakeRes()
  await updateCartItem(req(ALICE, { params: { uuid: ITEM_A }, body: { quantity: 0 } }), res)
  assert.equal(res.statusCode, 200)
  assert.ok(!db.items.has(ITEM_A))
})

test('C-03: invalid quantities are rejected with 400, never reach the service, and never delete', async () => {
  // Regression: Number(null) === Number('') === Number(false) === 0, and 0
  // legitimately means "delete" — so these must be rejected by type/shape
  // validation in the controller before any service/SQL call happens.
  const invalid = [
    null, undefined, '', '   ', false, true, [], [2], {}, { value: 2 },
    -1, '-1', 1.5, '1.5', 'abc', '1e3', '0x10', NaN, Infinity, -Infinity,
    2147483648, '2147483648', 9007199254740993,
  ]
  for (const quantity of invalid) {
    const res = fakeRes()
    await updateCartItem(req(ALICE, { params: { uuid: ITEM_A }, body: { quantity } }), res)
    assert.equal(res.statusCode, 400, `quantity=${JSON.stringify(quantity)}`)
    assert.ok(db.items.has(ITEM_A), `item must survive quantity=${JSON.stringify(quantity)}`)
    assert.equal(db.items.get(ITEM_A).quantity, 2)
  }
  assert.equal(executeCalls, 0, 'cart service/SQL must never be invoked for invalid quantities')
})

test('C-03: numeric string quantities still work (existing API contract)', async () => {
  const res = fakeRes()
  await updateCartItem(req(ALICE, { params: { uuid: ITEM_A }, body: { quantity: '4' } }), res)
  assert.equal(res.statusCode, 200)
  assert.equal(db.items.get(ITEM_A).quantity, 4)
})

test('C-03: MySQL INT boundary — 2147483647 accepted, 2147483648 rejected', async () => {
  const ok = fakeRes()
  await updateCartItem(req(ALICE, { params: { uuid: ITEM_A }, body: { quantity: 2147483647 } }), ok)
  assert.equal(ok.statusCode, 200)
  assert.equal(db.items.get(ITEM_A).quantity, 2147483647)

  executeCalls = 0
  const over = fakeRes()
  await updateCartItem(req(ALICE, { params: { uuid: ITEM_A }, body: { quantity: 2147483648 } }), over)
  assert.equal(over.statusCode, 400)
  assert.equal(db.items.get(ITEM_A).quantity, 2147483647)
  assert.equal(executeCalls, 0)
})

test('C-03: same-quantity update succeeds under mysql2 FOUND_ROWS default', async () => {
  // Installed mysql2 (locked/installed 3.22.4) includes FOUND_ROWS in its
  // default connection flags (see dedicated test below), and
  // src/config/database/db.ts sets no flags override. MySQL therefore
  // reports *matched* rows for UPDATE: setting quantity to its current
  // value still yields affectedRows === 1, so the service does not mistake
  // it for "not found". The fake mirrors this by returning 1 for any
  // matched own item, changed value or not.
  const res = fakeRes()
  await updateCartItem(req(ALICE, { params: { uuid: ITEM_A }, body: { quantity: 2 } }), res)
  assert.equal(res.statusCode, 200)
  assert.equal(db.items.get(ITEM_A).quantity, 2)
})

test('mysql2 3.22.4 default flags include FOUND_ROWS', async () => {
  // Direct relative file import: mysql2's package "exports" map does not
  // expose this subpath as a bare specifier.
  const { default: ConnectionConfig } = await import('../../../node_modules/mysql2/lib/connection_config.js')
  assert.ok(
    ConnectionConfig.getDefaultFlags({}).includes('FOUND_ROWS'),
    'expected FOUND_ROWS in mysql2 default flags',
  )
})

test('C-03: user can remove their own cart item', async () => {
  const res = fakeRes()
  await removeItemFromCart(req(ALICE, { params: { uuid: ITEM_A } }), res)
  assert.equal(res.statusCode, 200)
  assert.ok(!db.items.has(ITEM_A))
})

test('C-03: user cannot remove another user\'s cart item (no existence leak)', async () => {
  const foreign = fakeRes()
  await removeItemFromCart(req(ALICE, { params: { uuid: ITEM_B } }), foreign)
  const missing = fakeRes()
  await removeItemFromCart(req(ALICE, { params: { uuid: NONEXISTENT } }), missing)
  assert.equal(foreign.statusCode, 404)
  assert.deepEqual(foreign.body, missing.body)
  assert.deepEqual(foreign.statusCode, missing.statusCode)
  assert.ok(db.items.has(ITEM_B), 'victim item still present')
})

test('C-03: service layer rejects foreign items directly', async () => {
  await assert.rejects(updateCartItemService(BOB, ITEM_A, 7), CartItemNotFoundError)
  await assert.rejects(removeItemFromCartService(BOB, ITEM_A), CartItemNotFoundError)
  assert.equal(db.items.get(ITEM_A).quantity, 2)
})

test('C-03: adding an item uses the migrated cart_items/products tables', async () => {
  const res = fakeRes()
  await addItemToCart(req(ALICE, { body: { product_uuid: PRODUCT, quantity: 1 } }), res)
  assert.equal(res.statusCode, 201)
  const added = [...db.items.values()].find((i) => i.product_id === 99 && i.cart_id === 10 && i.quantity === 3)
  assert.ok(added, 'existing alice item quantity incremented via cart_items')
})
