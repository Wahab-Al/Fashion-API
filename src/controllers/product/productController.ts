import { NextFunction, Request, Response } from 'express'
import { NotFoundError } from '../../errors/AppError'
import { parsePaginationParams } from '../../validators/pagination.validator'
import { 
  getAllProductsService, 
  getProductByUuidService, 
  getProductBySlugService, 
  createProductService, 
  updateProductService, 
  deleteProductService 
} from '../../services/product/productService'




// GET /api/products
export const getAllProducts = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    const rawSearch = request.query.search
    const search = typeof rawSearch === 'string' ? rawSearch.trim() : ''
    const { limit, offset } = parsePaginationParams(request.query)
    const products = await getAllProductsService(search, limit, offset)
    response.status(200).json({ data: products })
  } catch (error: any) {
    next(error)
  }
}




// GET /api/products/:uuid
export const getProductByUuid = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    const product = await getProductByUuidService(String(request.params.uuid))
    response.status(200).json({ data: product })
  } catch (error: any) {
    next(new NotFoundError('Product not found'))
  }
}




// GET /api/products/slug/:slug
export const getProductBySlug = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    const product = await getProductBySlugService(String(request.params.slug))
    response.status(200).json({ data: product })
  } catch (error: any) {
    next(new NotFoundError('Product not found'))
  }
}




// POST /api/products
export const createProduct = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    // Required-field, type and range validation runs in validate() on the
    // route (createProductSchema) — including accepting price/stock of 0,
    // which the previous falsy presence check incorrectly rejected.
    const product = await createProductService(request.body)
    response.status(201).json({ message: 'Product created successfully', data: product })
  } catch (error: any) {
    next(error)
  }
}




// PATCH /api/products/:uuid
export const updateProduct = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    await updateProductService(String(request.params.uuid), request.body)
    response.status(200).json({ message: 'Product updated successfully' })
  } catch (error: any) {
    next(error)
  }
}




// DELETE /api/products/:uuid
export const deleteProduct = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
  try {
    await deleteProductService(String(request.params.uuid))
    response.status(200).json({ message: 'Product deleted successfully' })
  } catch (error: any) {
    next(error)
  }
}