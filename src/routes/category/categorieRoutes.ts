import { Router } from 'express'
import { getAllCategories, getCategoryByUuid, createCategory, updateCategory, deleteCategory } from '../../controllers/category/categorieController'
import { authMiddleware } from '../../middleware/authMiddleware'
import { adminMiddleware } from '../../middleware/admin/adminMiddleware'
import { validate, validateUuidParam } from '../../middleware/validate/validateMiddleware'
import { createCategorySchema, updateCategorySchema } from '../../validators/category.validator'

const router = Router()

//#region Category Routes
router.get('/', getAllCategories)
router.get('/:uuid', getCategoryByUuid)
router.post('/', authMiddleware, adminMiddleware, validate(createCategorySchema), createCategory)
router.patch('/:uuid', authMiddleware, adminMiddleware, validateUuidParam(), validate(updateCategorySchema), updateCategory)
router.delete('/:uuid', authMiddleware, adminMiddleware, validateUuidParam(), deleteCategory)
//#endregion

export default router