import { Router } from "express";
import { authMiddleware } from "../../middleware/authMiddleware";
import { getUserAddresses, createAddress, updateAddress, deleteAddress } from "../../controllers/address/addressController";
import { validate, validateUuidParam } from "../../middleware/validate/validateMiddleware";
import { createAddressSchema, updateAddressSchema } from "../../validators/address.validator";



const router = Router()


//#region address Routes
router.get('/', authMiddleware, getUserAddresses)
router.post('/', authMiddleware, validate(createAddressSchema), createAddress)
router.patch('/:uuid', authMiddleware, validateUuidParam(), validate(updateAddressSchema), updateAddress)
router.delete('/:uuid', authMiddleware, validateUuidParam(), deleteAddress)

//#endregion

export default router