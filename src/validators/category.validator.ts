import { z } from 'zod'
import { urlOrRelativePath } from './url'

// P2-02 category validation. Limits mirror migration 002:
// name VARCHAR(100) UNIQUE, img_url VARCHAR(255) nullable.
export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(100),
  img_url: urlOrRelativePath(255).nullable().optional(),
})

export const updateCategorySchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  img_url: urlOrRelativePath(255).nullable().optional(),
})
