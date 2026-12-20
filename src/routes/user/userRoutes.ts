import { Router } from 'express'
import { getAllUsers, getUserByUuid, updateUser, deleteUser, getMyProfile, updateMyProfile, deleteMyAccount } from '../../controllers/user/userController'
import { authMiddleware } from '../../middleware/authMiddleware'
import { adminMiddleware } from '../../middleware/admin/adminMiddleware'
import { validate, validateUuidParam } from '../../middleware/validate/validateMiddleware'
import { updateUserSchema } from '../../validators/user.validator'

const router = Router()

//#region Customer Self-Management
router.get('/me', authMiddleware, getMyProfile);        
router.patch('/me', authMiddleware, validate(updateUserSchema), updateMyProfile);
router.delete('/me', authMiddleware, deleteMyAccount);
//#endregion

//#region User Routes
router.get('/', authMiddleware, adminMiddleware, getAllUsers)
router.get('/:uuid', authMiddleware, getUserByUuid)
router.patch('/:uuid', authMiddleware, validateUuidParam(), validate(updateUserSchema), updateUser)
router.delete('/:uuid', authMiddleware, validateUuidParam(), deleteUser)
//#endregion

export default router