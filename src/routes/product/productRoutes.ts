import { Router } from 'express'
import { getAllProducts, getProductByUuid, getProductBySlug, createProduct, updateProduct, deleteProduct } from '../../controllers/product/productController'
import { authMiddleware } from '../../middleware/authMiddleware'
import { adminMiddleware } from '../../middleware/admin/adminMiddleware'
import { validate, validateUuidParam } from '../../middleware/validate/validateMiddleware'
import { createProductSchema, updateProductSchema } from '../../validators/product.validator'



const router = Router()



//#region Product Routes
router.get('/', getAllProducts)
router.get('/:uuid', getProductByUuid)
router.get('/slug/:slug', getProductBySlug)
router.post('/', authMiddleware, adminMiddleware, validate(createProductSchema), createProduct)
router.patch('/:uuid', authMiddleware, adminMiddleware, validateUuidParam(), validate(updateProductSchema), updateProduct)
router.delete('/:uuid', authMiddleware, adminMiddleware, validateUuidParam(), deleteProduct)

//#endregion

export default router