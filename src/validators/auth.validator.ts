import { z } from 'zod'

export const registerSchema = z.object({
  name: z.string().min(2).max(100),
  surname: z.string().min(2).max(100),
  email: z.email().trim().toLowerCase(),
  // Registration only (raised from 8 to 12): existing accounts are
  // unaffected because login accepts any non-empty password attempt.
  password: z.string().min(12).max(255)
})


export const loginSchema = z.object({
  email: z.email({message: 'Invalid email address'}).trim().toLowerCase(),
  password: z.string().min(1, { message: "Password is required" })
})