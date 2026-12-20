import { z } from 'zod'
import { urlOrRelativePath } from './url'

// P2-02A product validation. Limits mirror the products migration (003):
// name/slug/description VARCHAR(100/255/255), price & old_price
// DECIMAL(10,2), number_in_stock INT, rating DECIMAL(3,2) (app range 0-5),
// img_url/sub_img_url VARCHAR(500). No slug uniqueness is introduced —
// the slug column remains non-unique by design (no migration in scope).

const hasAtMostTwoDecimals = (value: number): boolean =>
  Math.abs(value * 100 - Math.round(value * 100)) < 1e-6

const money = () => z.number().finite().min(0).max(99999999.99)
  .refine(hasAtMostTwoDecimals, { message: 'Amount must have at most 2 decimal places' })

const rating = () => z.number().finite().min(0).max(5)
  .refine(hasAtMostTwoDecimals, { message: 'Rating must have at most 2 decimal places' })

export const createProductSchema = z.object({
  name: z.string().trim().min(1).max(100),
  price: money(),
  old_price: money().nullable().optional(),
  description: z.string().trim().min(1).max(255),
  number_in_stock: z.number().int().min(0).max(2147483647),
  slug: z.string().max(255).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case'),
  category_id: z.number().int().positive().max(2147483647),
  rating: rating().nullable().optional(),
  img_url: urlOrRelativePath(500).nullable().optional(),
  sub_img_url: urlOrRelativePath(500).nullable().optional(),
})

// PATCH: partial update. category_id is POST-only and stripped here;
// slug is validated when supplied but remains non-updatable in the
// service, preserving existing PATCH behavior.
export const updateProductSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  price: money().optional(),
  old_price: money().nullable().optional(),
  description: z.string().trim().min(1).max(255).optional(),
  number_in_stock: z.number().int().min(0).max(2147483647).optional(),
  slug: z.string().max(255).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case').optional(),
  rating: rating().nullable().optional(),
  img_url: urlOrRelativePath(500).nullable().optional(),
  sub_img_url: urlOrRelativePath(500).nullable().optional(),
})
