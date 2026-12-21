import { ResultSetHeader, RowDataPacket } from 'mysql2'
import { v7 as uuidv7 } from 'uuid'
import pool from '../config/database/db'
import { runMigrations } from '../migrations/index'
import products from '../data/seedProducts'
import { logger } from '../config/logger'

const DEMO_STOCK = 10

const seedProducts = async (): Promise<void> => {
  await runMigrations()
  const connection = await pool.getConnection()

  try {
    await connection.beginTransaction()
    const categoryIds = new Map<string, number>()

    for (const categoryName of [...new Set(products.map((product) => product.category))]) {
      const [rows] = await connection.execute<RowDataPacket[]>(
        'SELECT id FROM categories WHERE name = ? LIMIT 1',
        [categoryName]
      )

      if (rows[0]) {
        categoryIds.set(categoryName, Number(rows[0].id))
        continue
      }

      const [result] = await connection.execute<ResultSetHeader>(
        'INSERT INTO categories (uuid, name, img_url) VALUES (?, ?, ?)',
        [uuidv7(), categoryName, null]
      )
      categoryIds.set(categoryName, result.insertId)
    }

    let inserted = 0
    let updated = 0

    for (const product of products) {
      const categoryId = categoryIds.get(product.category)
      if (!categoryId) throw new Error(`Missing category for product: ${product.slug}`)

      const values = [
        categoryId,
        product.name,
        product.price,
        product.old_price,
        product.description,
        DEMO_STOCK,
        product.img_url,
        JSON.stringify(product.sub_img_url),
        product.rating
      ]
      const [existingRows] = await connection.execute<RowDataPacket[]>(
        'SELECT uuid FROM products WHERE slug = ? ORDER BY id LIMIT 1',
        [product.slug]
      )

      if (existingRows[0]) {
        await connection.execute(
          `UPDATE products SET category_id = ?, name = ?, price = ?, old_price = ?, description = ?,
           number_in_stock = ?, img_url = ?, sub_img_url = ?, rating = ? WHERE uuid = ?`,
          [...values, existingRows[0].uuid]
        )
        updated += 1
      } else {
        await connection.execute<ResultSetHeader>(
          `INSERT INTO products
           (uuid, category_id, name, price, old_price, description, number_in_stock, img_url, sub_img_url, rating, slug)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [uuidv7(), ...values, product.slug]
        )
        inserted += 1
      }
    }

    await connection.commit()
    logger.info({ event: 'products_seeded', inserted, updated }, 'Product seed complete')
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

seedProducts()
  .catch((error: unknown) => {
    logger.error({ event: 'products_seed_failed', err: error }, 'Product seed failed')
    process.exitCode = 1
  })
  .finally(async () => {
    await pool.end()
  })