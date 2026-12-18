# ⚠️WIP..⚠️

## Demo product catalog

The demo product definitions are in `src/data/seedProducts.ts`. Run `npm run seed:products` after configuring the development database in `.env` to insert or update those products and their categories.

Catalog product photos are stored in `public/products/` and served at `http://localhost:5000/products/<filename>` while the API runs on its default port. Product rows keep these paths in `img_url` and `sub_img_url`.
