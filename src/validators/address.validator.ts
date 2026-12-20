import { z } from 'zod'

// P2-02 address validation. Limits mirror migration 006:
// zip_code VARCHAR(20), city VARCHAR(100), street VARCHAR(150),
// state VARCHAR(100) — all nullable in the schema, so no new
// required-field business rules are introduced.
const addressFields = {
  zip_code: z.string().max(20).nullable().optional(),
  city: z.string().max(100).nullable().optional(),
  street: z.string().max(150).nullable().optional(),
  state: z.string().max(100).nullable().optional(),
}

export const createAddressSchema = z.object(addressFields)
export const updateAddressSchema = z.object(addressFields)
