import { Request, Response } from "express";
import { getCartWithItemsService, addItemToCartService, updateCartItemService,
  removeItemFromCartService, clearCartService, CartItemNotFoundError } from "../../services/cart/cartService";

// Standard regex to validate standard UUIDv4 format
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// cart_items.quantity is a signed MySQL INT (migration 009_create_cartIems_table).
const MAX_QUANTITY = 2147483647

/**
 * Strictly parse a client-supplied quantity.
 *
 * `Number(...)` must not be used directly: Number(null), Number('') and
 * Number(false) are all 0, and 0 means "delete this item" in the service —
 * so a malformed payload could silently delete a cart item. Only real
 * numbers and non-empty decimal integer strings are accepted; everything
 * else (null, undefined, booleans, arrays, objects, blank strings,
 * negatives, decimals, non-finite or unsafe integers, values above the
 * MySQL INT maximum) returns null and is rejected before the service runs.
 * Returns the parsed integer, or null when invalid. Note 0 is a valid
 * return value — callers must check `=== null`, not truthiness.
 */
function parseQuantity(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 && value <= MAX_QUANTITY ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^[0-9]+$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) && parsed <= MAX_QUANTITY ? parsed : null
  }
  return null
}

/**
 * Fetches the active cart and all its items for the authenticated user.
 * @param request - Express request object containing user authentication data.
 * @param response - Express response object to send back the cart details.
 */
export const getCart = async (request: Request, response: Response) : Promise<void> =>{
  try {
    const userUuid = request.user?.uuid
    if(!userUuid || !UUID_REGEX.test(userUuid)){
      response.status(400).json({ error: `Invalid or missing user identity`})
      return
    }
    const result = await getCartWithItemsService(userUuid)
    response.status(200).json({ data: result })
  } catch (error: any) {
    response.status(500).json({ error: 'Internal server error' });
  }
}



/**
 * Adds a new product to the cart or increases its quantity.
 * @param request - Express request containing product payload and quantity.
 * @param response - Express response object indicating operation outcome.
 */
export const addItemToCart = async (request: Request, response: Response) : Promise<void> => {
  try {
    const userUuid = request.user?.uuid
    const { product_uuid, quantity } = request.body

    if (!userUuid || !UUID_REGEX.test(userUuid)) {
      response.status(400).json({ error: 'Invalid or missing user identity.' });
      return;
    }
    if (!product_uuid || !UUID_REGEX.test(product_uuid)) {
      response.status(400).json({ error: 'Invalid or missing product UUID.' });
      return;
    }

    const parsedQuantity = parseQuantity(quantity);
    if (parsedQuantity === null || parsedQuantity < 1) {
      response.status(400).json({ error: 'Quantity must be a positive whole integer.' });
      return;
    }

    await addItemToCartService(userUuid, product_uuid, parsedQuantity);
    response.status(201).json({ message: 'Item added to cart successfully' });
  } catch (error: any) {
    if (error.message === 'Insufficient stock') {
      response.status(409).json({ error: error.message });
      return;
    }
    response.status(500).json({ error: 'Internal server error' });
  }
}



/**
 * Updates the quantity of an existing item inside the cart.
 * @param request - Express request containing item UUID parameter and new quantity.
 * @param response - Express response object confirming the change.
 */
export const updateCartItem = async (request: Request, response: Response): Promise<void> => {
  try {
    // SECURITY (C-03): identity comes from the verified JWT (authMiddleware),
    // never from client-supplied params/body. The service additionally
    // scopes the SQL to this user's active cart.
    const userUuid = request.user?.uuid
    const uuid = String(request.params.uuid)
    const quantity = request.body.quantity

    if (!userUuid || !UUID_REGEX.test(userUuid)) {
      response.status(400).json({ error: 'Invalid or missing user identity.' });
      return;
    }
    if (!uuid || !UUID_REGEX.test(uuid)) {
      response.status(400).json({ error: 'Invalid or missing cart item UUID.' });
      return;
    }

    const parsedQuantity = parseQuantity(quantity);
    if (parsedQuantity === null) {
      response.status(400).json({ error: 'Quantity must be a valid non-negative integer.' });
      return;
    }

    await updateCartItemService(userUuid, uuid, parsedQuantity);
    response.status(200).json({ message: 'Cart item updated successfully' });
  } catch (error: any) {
    // Foreign and nonexistent items are indistinguishable (no existence leak).
    if (error instanceof CartItemNotFoundError) {
      response.status(404).json({ error: 'Cart item not found' });
      return;
    }
    response.status(500).json({ error: 'Internal server error' });
  }
}



/**
 * Removes a single specific product record out of the user's cart.
 * @param request - Express request targeting the item UUID to delete.
 * @param response - Express response confirming the deletion.
 */
export const removeItemFromCart = async (request: Request, response: Response): Promise<void> => {
  try {
    // SECURITY (C-03): identity from the verified JWT only; service scopes
    // the DELETE to this user's active cart and reports foreign/missing
    // items identically.
    const userUuid = request.user?.uuid
    const uuid = String(request.params.uuid)

    if (!userUuid || !UUID_REGEX.test(userUuid)) {
      response.status(400).json({ error: 'Invalid or missing user identity.' });
      return;
    }
    if (!uuid || !UUID_REGEX.test(uuid)) {
      response.status(400).json({ error: 'Invalid or missing cart item UUID.' });
      return;
    }

    await removeItemFromCartService(userUuid, uuid);
    response.status(200).json({ message: 'Item removed from cart successfully' });
  } catch (error: any) {
    if (error instanceof CartItemNotFoundError) {
      response.status(404).json({ error: 'Cart item not found' });
      return;
    }
    response.status(500).json({ error: 'Internal server error' });
  }
};



/**
 * Deletes all items inside the active cart, resetting it to empty.
 * @param request - Express request recognizing the authenticated owner.
 * @param response - Express response confirming the empty status.
 */
export const clearCart = async (request: Request, response: Response): Promise<void> => {
  try {
    const userUuid = request.user?.uuid;

    if (!userUuid || !UUID_REGEX.test(userUuid)) {
      response.status(400).json({ error: 'Invalid or missing user identity.' });
      return;
    }

    await clearCartService(userUuid);
    response.status(200).json({ message: 'Cart cleared successfully' });
  } catch (error: any) {
    response.status(500).json({ error: 'Internal server error' });
  }
}