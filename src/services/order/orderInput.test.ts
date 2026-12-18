import assert from 'node:assert/strict'
import test from 'node:test'
import { OrderInputError, parseOrderItems } from './orderInput'

test('normalizes valid ids and ignores untrusted client prices', () => {
  assert.deepEqual(parseOrderItems([{ product_id: '12', quantity: '2', price: 0.01 }]), [
    { product_id: 12, quantity: 2 },
  ])
})
test('rejects empty/oversized lists and invalid quantities, ids, or duplicates', () => {
  assert.throws(() => parseOrderItems([]), OrderInputError)
  assert.throws(() => parseOrderItems(Array.from({ length: 101 }, (_, i) => ({ product_id: i + 1, quantity: 1 }))), OrderInputError)
  for (const items of [
    [{ product_id: 1, quantity: 0 }],
    [{ product_id: -1, quantity: 1 }],
    [{ product_id: 1, quantity: 1.5 }],
    [{ product_id: 1, quantity: 1 }, { product_id: 1, quantity: 2 }],
  ]) assert.throws(() => parseOrderItems(items), OrderInputError)
})
