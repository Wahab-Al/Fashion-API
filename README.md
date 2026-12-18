# ⚠️WIP..⚠️

## Demo product catalog

For local development, copy `.env.example` to `.env`. The example database credentials are for local development only; never use them in production or commit `.env`.

Start the database from this repository with `docker compose up -d mysql`, then wait until `docker compose ps` reports `healthy`. Compose initializes the database and app user automatically. MySQL is bound to localhost, and the API runs on the host using `DB_HOST=127.0.0.1` and the published `DB_PORT`.

In non-production mode, requests from the local loopback address skip rate limiting so Vite reloads do not exhaust the development limit. Rate limiting remains enabled for production and non-local clients.

The demo product definitions are in `src/data/seedProducts.ts`. Run `npm run seed:products` after configuring the development database in `.env` to insert or update those products and their categories.

Catalog product photos are stored in `public/products/` and served at `http://localhost:5000/products/<filename>` while the API runs on its default port. Product rows keep these paths in `img_url` and `sub_img_url`.
