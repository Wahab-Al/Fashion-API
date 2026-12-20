import { z } from 'zod'

// P2-02 category validation. Limits mirror migration 002:
// name VARCHAR(100) UNIQUE, img_url VARCHAR(255) nullable.
export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(100),
  img_url: z.string().max(255).nullable().optional(),
})

export const updateCategorySchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  img_url: z.string().max(255).nullable().optional(),
})
