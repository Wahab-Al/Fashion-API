import pool from "../../config/database/db";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import { ICart } from "../../interfaces/ICart";
import { v7 as uuidv7 } from 'uuid'
import { IProduct } from "../../interfaces/IProduct";
import { ICartItemRow, ICartItemWithProduct, ICartWithItems } from "../../interfaces/cart.interface";

/**
 * Thrown when a cart item does not exist in the requesting user's active
 * cart. The same error is used for "item belongs to someone else" so API
 * responses never disclose whether another user's cart item exists (C-03).
 */
export class CartItemNotFoundError extends Error {
  constructor() {
    super('Cart item not found')
    this.name = 'CartItemNotFoundError'
  }
}


/**
 * Retrieves the user's active cart. If the user doesn't have an active cart, it creates a new one.
 * @param userUuid public UUID of the user
 * @returns {Promise<ICart>} A promise that resolves to the user's active cart object
 * @throws {Error} If the user does not exist in the database
 */
export const getOrCreateUserCartService = async (userUuid: string) : Promise<ICart> => {
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT id FROM users WHERE uuid = ? LIMIT 1`, [userUuid]
  )

  if(rows.length === 0) {
    throw new Error(`User not found`)
  }
  const userId = rows[0].id

  const [cartRows] = await pool.execute<RowDataPacket[]>(
    `SELECT * FROM carts WHERE user_id = ? AND status = 'active' LIMIT 1`,
    [userId]
  )

  if(cartRows.length > 0){
    return cartRows[0] as ICart
  }

  const cartUuid = uuidv7()

  await pool.execute<RowDataPacket[]>(
    `INSERT INTO carts (uuid, user_id, status)
    VALUES (?, ?, 'active') 
    ON DUPLICATE KEY UPDATE id=id`, 
    [cartUuid, userId])
  
    const [finalCartRows] = await pool.execute<RowDataPacket[]>(
    `SELECT * FROM carts WHERE user_id = ? AND status = 'active' LIMIT 1`,
    [userId]
  )
  return finalCartRows[0] as ICart
} 


/**
 * retrieves the user's current shopping cart and lists all the items inside it, along with the full details of each product.
 * @param userUuid unique public UUID of the user owning the cart
 * @returns {Promise<ICartWithItems>} A promise that resolves to the full cart object embedded with an array of structured items
 * @throws { Error } If the user cannot be found or cart creation fails
 */
export const getCartWithItemsService = async (userUuid: string) : Promise<ICartWithItems> => {
  const cart = await getOrCreateUserCartService(userUuid)

  const [rows] = await pool.execute<ICartItemRow[]>(
    `SELECT 
        ci.id as item_id, ci.uuid as item_uuid, ci.cart_id, ci.product_id, ci.quantity, ci.added_at,
        JSON_OBJECT(
          'id', p.id, 'uuid', p.uuid, 'name', p.name, 'price', p.price, 
          'old_price', p.old_price, 'rating', p.rating, 'sub_img_url', p.sub_img_url, 
          'slug', p.slug, 'category_id', p.category_id, 'description', p.description, 
          'number_in_stock', p.number_in_stock, 'img_url', p.img_url, 
          'created_at', p.created_at, 'updated_at', p.updated_at
        ) as product
    FROM cart_items ci
    JOIN products p ON ci.product_id = p.id
    WHERE ci.cart_id = ?`, [cart.id]
  )
  const items: ICartItemWithProduct[] = rows.map(row => {
    const productData = typeof row.product === 'string' ? JSON.parse(row.product) : row.product
    return {
      id: row.item_id,
      uuid: row.item_uuid,
      cart_id: row.cart_id,
      product_id: row.product_id,
      quantity: Number(row.quantity),
      added_at: row.added_at,
      product: productData as IProduct
    };
  })
  return { ...cart, items }
}

/**
 * Adds an item to the user's active cart. Updates quantity if the product already exists.
 * @param userUuid unique UUID of the user
 * @param productUuid public UUID of the product
 * @param quantity quantity of product to add
 * @returns {Promise<void>} Resolves when the operation is successful
 * @throws {Error} If the cart item with the provided UUID does not exist
 */
export const addItemToCartService = async (userUuid: string, productUuid: string, quantity: number) : Promise<void>=> {
  const cart = await getOrCreateUserCartService(userUuid)

  const [productRows] = await pool.execute<RowDataPacket[]>(
    `SELECT id FROM products WHERE uuid = ? LIMIT 1`, [productUuid]
  )
  if(!productRows.length) {
    throw new Error('Product not found')
  }

  const internalProductId = productRows[0].id
  const [existingItem] = await pool.execute<RowDataPacket[]>(
    `SELECT id, quantity FROM cart_items WHERE cart_id = ? AND product_id = ? LIMIT 1`, [cart.id, internalProductId]
  )
  if(existingItem.length > 0){
    const newQuantity = existingItem[0].quantity + quantity

    await pool.execute(
      `UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND product_id = ?`, [newQuantity, cart.id, internalProductId]
    )
    return
  }

  const itemUuid = uuidv7()
  await pool.execute(
    `INSERT INTO cart_items (uuid, cart_id, product_id, quantity) VALUES (?, ?, ?, ?)`,
    [itemUuid, cart.id, internalProductId, quantity]
  )
}

/**
 * Updates the quantity of a cart item owned by the given user, or deletes
 * it if quantity drops to zero.
 * SECURITY (C-03): ownership is enforced in SQL — the statement only
 * matches a cart_item whose cart belongs to `userUuid` (active cart).
 * A foreign or nonexistent item affects 0 rows and raises the same
 * CartItemNotFoundError, so callers cannot probe other users' carts.
 * Table/column names follow migrations 008 (carts) and 009 (cart_items).
 * @param userUuid authenticated user's UUID (from the JWT, never the body)
 * @param itemUuid unique UUID of the cart item
 * @param quantity new quantity value
 */
export const updateCartItemService = async (userUuid: string, itemUuid: string, quantity: number) : Promise<void> => {
  if(quantity <= 0){
    const [result] = await pool.execute<ResultSetHeader>(
      `DELETE ci FROM cart_items ci
       JOIN carts c ON ci.cart_id = c.id
       JOIN users u ON c.user_id = u.id
       WHERE ci.uuid = ? AND u.uuid = ? AND c.status = 'active'`,
      [itemUuid, userUuid]
    )
    if (result.affectedRows !== 1) throw new CartItemNotFoundError()
    return
  }
  const [result] = await pool.execute<ResultSetHeader>(
    `UPDATE cart_items ci
     JOIN carts c ON ci.cart_id = c.id
     JOIN users u ON c.user_id = u.id
     SET ci.quantity = ?
     WHERE ci.uuid = ? AND u.uuid = ? AND c.status = 'active'`,
    [quantity, itemUuid, userUuid]
  )
  if (result.affectedRows !== 1) throw new CartItemNotFoundError()
}


/**
 * Removes a cart item owned by the given user.
 * SECURITY (C-03): same ownership scoping as updateCartItemService — the
 * DELETE only matches items in the requesting user's active cart, and a
 * foreign/nonexistent item raises the identical CartItemNotFoundError.
 * @param userUuid authenticated user's UUID (from the JWT, never the body)
 * @param itemUuid unique UUID of the cart item to remove
 * @throws CartItemNotFoundError if the item is not in the user's cart
 */
export const removeItemFromCartService = async (userUuid: string, itemUuid: string) : Promise<void> => {
  const [result] = await pool.execute<ResultSetHeader>(
    `DELETE ci FROM cart_items ci
     JOIN carts c ON ci.cart_id = c.id
     JOIN users u ON c.user_id = u.id
     WHERE ci.uuid = ? AND u.uuid = ? AND c.status = 'active'`,
    [itemUuid, userUuid]
  )

  if (result.affectedRows !== 1) {
    throw new CartItemNotFoundError()
  }
}


/**
 * Clears all items from the user's active cart.
 * @param userUuid unique UUID of the user
 */
export const clearCartService = async (userUuid: string) : Promise<void> => {
  const cart = await getOrCreateUserCartService(userUuid)
  const [itemsCheck] = await pool.execute<RowDataPacket[]>(
    'SELECT id FROM cart_items WHERE cart_id = ? LIMIT 1',
    [cart.id]
  );

  // Cart is already empty
  if(!itemsCheck.length) {
    return
  }
  await pool.execute(`DELETE FROM cart_items WHERE cart_id = ?`, [cart.id])
}