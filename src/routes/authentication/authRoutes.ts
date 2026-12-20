import { Router } from "express";
import { register, login, logout, logoutAll } from "../../controllers/authentication/authController";
import { optionalAuthMiddleware } from "../../middleware/authMiddleware";
import { validate } from "../../middleware/validate/validateMiddleware";
import { registerSchema, loginSchema } from "../../validators/auth.validator";


const router = Router()


router.post('/register', validate(registerSchema), register)
router.post('/login', validate(loginSchema), login)
// Logout must also work after the access token expired (Phase 1, I-03):
// optionalAuth populates request.user when possible, and the handlers
// authenticate/revoke via the refresh token when it is not.
router.post('/logout', optionalAuthMiddleware, logout)
router.post('/logoutAll', optionalAuthMiddleware, logoutAll)


export default router
