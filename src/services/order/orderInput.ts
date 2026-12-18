export interface CreateOrderItem { product_id: number; quantity: number }
export class OrderInputError extends Error {
  constructor(message: string) { super(message); this.name = 'OrderInputError' }
}
export const parseOrderItems = (input: unknown): CreateOrderItem[] => {
  if (!Array.isArray(input) || input.length === 0 || input.length > 100) {
    throw new OrderInputError('Order must contain between 1 and 100 products')
  }
  const seen = new Set<number>()
  return input.map((item): CreateOrderItem => {
    if (!item || typeof item !== 'object') throw new OrderInputError('Invalid order item')
    const row = item as Record<string, unknown>
    const product_id = Number(row.product_id)
    const quantity = Number(row.quantity)
    if (!Number.isSafeInteger(product_id) || product_id <= 0) throw new OrderInputError('Invalid product_id')
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 99) throw new OrderInputError('Invalid quantity')
    if (seen.has(product_id)) throw new OrderInputError('Duplicate products are not allowed')
    seen.add(product_id)
    return { product_id, quantity }
  })
}
