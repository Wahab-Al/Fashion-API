import { z } from 'zod'

// P2-02 profile-update validation. Limits mirror migration 001:
// name/surname VARCHAR(100), email VARCHAR(150) UNIQUE. `role` and
// `password` are intentionally absent from the schema (stripped by
// validation; controllers additionally reject them explicitly — C-01).
export const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  surname: z.string().trim().min(2).max(100).optional(),
  email: z.email().trim().toLowerCase().max(150).optional(),
})
