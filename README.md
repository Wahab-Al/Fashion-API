# Fashion API

REST backend and gRPC client for the Fashion storefront. This service owns authentication, catalog reads, MySQL persistence, and trusted order pricing. Stripe credentials and PaymentIntent creation belong to the separate Fashion payment gateway.

## Architecture

    React storefront -- REST/JSON --> Fashion-API -- private authenticated gRPC/TLS --> Fashion-server -- Stripe API --> Stripe

The storefront should call Fashion-API only. The gRPC contract is in proto/payment.proto; Fashion-server keeps a matching copy at server/proto/payment.proto. Keep both definitions synchronized.

## Local development

Requirements: Node.js, npm, and Docker Compose.

1. Copy .env.example to .env in this repository. Example database credentials are local-only.
2. Start MySQL and wait for its health check:

       docker compose up -d mysql
       docker compose ps

3. Configure and start Fashion-server as documented in its README. Both services must use the exact same PAYMENT_GRPC_API_KEY.
4. Install and start this API:

       npm ci
       npm run dev

The API listens on port 5000 by default. Product images are served under /products/<filename>. Seed demo products with npm run seed:products only when needed. Never commit .env files.

## Production configuration

Inject settings from the deployment secret manager. Do not use example credentials or bake .env files into images.

| Variable | Production requirement |
| --- | --- |
| NODE_ENV | production |
| PORT | Platform-assigned HTTP port |
| DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD | Private MySQL endpoint and dedicated least-privilege app account |
| JWT_SECRET | Long, random, unique secret |
| CORS_ORIGINS | Exact HTTPS storefront origin(s), comma-separated |
| PAYMENT_GRPC_ADDRESS | Private Fashion-server DNS name and gRPC port |
| PAYMENT_GRPC_API_KEY | Exact shared secret configured in Fashion-server |
| PAYMENT_GRPC_TLS | true |
| PAYMENT_GRPC_CA_CERT_PATH | Mounted CA bundle when a private CA is used |

Use encrypted database connections, backups, tested restore procedures, and restricted network access. Tune rate limits, proxy trust, request limits, timeouts, logs, metrics, and alerts for the hosting environment.

## API behavior

Routes are mounted under /api: /auth, /users, /categories, /products, /addresses, /cart, and /orders. Product photos are served from /products.

Order creation accepts product IDs and quantities; browser-supplied prices are ignored. The API reads catalog prices from MySQL, creates a pending order, calls Fashion-server over gRPC, and returns the order and Stripe client secret to the authenticated storefront. Never expose the Stripe secret key in this application or browser.

## Build and operations

    npm ci
    npm test
    npm run build
    npm start

The TypeScript build emits dist/server.js. Verify the production artifact and start command in the deployment image before rollout. The API has no dedicated health endpoint. Database connection checks and migrations currently run during startup; ensure they complete before readiness and use a controlled migration/backup procedure.

## Go-live readiness

This is a production deployment guide, not a certification that the current application is ready for live payments. Close and verify these release blockers first:

1. Payment lifecycle: there is no verified Stripe webhook/reconciliation flow to update orders for success, failure, refunds, or disputes. A successful checkout can leave the persisted order status pending.
2. Authorization review: verify ownership on order-by-UUID reads and restrict status transitions to trusted admin/server logic. A client status update must never prove payment or fulfillment.
3. Startup: database checks and migrations must finish before reporting readiness; add health checks and controlled migration rollout.
4. Build artifact: package.json declares ESM while tsconfig emits CommonJS. Resolve and verify the compiled production start path before deployment.
5. Complete dependency/security audit, cookie/CORS/proxy review, payment idempotency/retry handling, and operational alerting before accepting live payments.
