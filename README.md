# Fashion-API

[![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express](https://img.shields.io/badge/Express-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![MySQL](https://img.shields.io/badge/MySQL-4479A1?style=for-the-badge&logo=mysql&logoColor=white)](https://www.mysql.com/)
[![gRPC](https://img.shields.io/badge/gRPC-244C5A?style=for-the-badge&logo=google&logoColor=white)](https://grpc.io/)
[![REST API](https://img.shields.io/badge/REST_API-005571?style=for-the-badge)](https://expressjs.com/)
[![JWT](https://img.shields.io/badge/JWT-000000?style=for-the-badge&logo=jsonwebtokens&logoColor=white)](https://jwt.io/)
[![Argon2](https://img.shields.io/badge/Argon2-6B4FBB?style=for-the-badge)](https://github.com/P-H-C/phc-winner-argon2)
[![Zod](https://img.shields.io/badge/Zod-3E67B1?style=for-the-badge)](https://zod.dev/)
[![Helmet](https://img.shields.io/badge/Helmet-43853D?style=for-the-badge)](https://helmetjs.github.io/)
[![Docker Compose](https://img.shields.io/badge/Docker_Compose-2496ED?style=for-the-badge&logo=docker&logoColor=white)](https://docs.docker.com/compose/)

Fashion's application backend. It owns authentication, products, authoritative order pricing, inventory checks, orders, and payment status. The React storefront uses this REST API; Stripe credentials and PaymentIntent creation live only in Fashion-Payment-Gateway.

## Deployment Architecture

Both backend services are deployed on Railway.

| Service | Platform | Technology |
|---|---|---|
| Fashion-API | Railway | Node.js, Express, TypeScript |
| Fashion-Payment-Gateway | Railway | Node.js, HTTP, gRPC |
| Database | Railway | MySQL |

### Fashion-API
[![Fashion API](https://img.shields.io/website?url=https%3A%2F%2Ffashion-api-production-422f8111.up.railway.app%2Fhealth&label=Fashion-API)](https://fashion-api-production-422f8111.up.railway.app/health)

### Hosting
[![Deployed on Railway](https://img.shields.io/badge/Hosted%20on-Railway-0B0D0E?logo=railway&logoColor=white)](https://railway.app/)

## Payment architecture

```text
React --REST--> Fashion-API --authenticated gRPC/TLS--> Fashion-Payment-Gateway --HTTPS--> Stripe
                      ^                                      |
                      |--- payment-status gRPC callback <----| Stripe signed HTTP webhook
```

At order creation, Fashion-API loads current prices and stock from MySQL, creates the pending order, and calls the existing `PaymentGateway.CreatePaymentIntent` RPC. It saves the returned PaymentIntent ID and returns the client secret for Stripe.js to confirm. The browser never supplies a trusted amount and cannot write `payment_status`.

Stripe webhook delivery remains HTTPS/HTTP because Stripe sends signed HTTP POSTs. Fashion-Payment-Gateway verifies the raw request signature, then calls this API's `PaymentStatusCallback.ReportPaymentEvent` gRPC RPC. The API checks the shared API key, order UUID, PaymentIntent ID, EUR amount against the database total, and event-ID uniqueness in a transaction. It can safely associate a verified intent after a transient lost creation response, but only to a matching pending order. The API remains the sole order/payment-status source of truth; duplicate events are idempotent and payment status is separate from fulfilment status.

Both services must use the matching versioned contract in `proto/payment.proto`. Do not reuse protobuf field numbers; add compatible fields or bump the package version for breaking changes.

## Configuration and local run

Use `.env.example` as the variable reference, create a local ignored `.env`, configure MySQL, then start the database and application. Never commit secrets.

```bash
npm install
npm run test:db:up
npm run build
npm test
npm run test:db:down
npm run dev
```

`authService.test.ts` is a live MySQL integration test. It explicitly targets the dedicated disposable test database `fashion_api_test` with the dedicated user `fashion_api_test` (`127.0.0.1:3307`, password `fashion_api_test_password`); it refuses to run if configured for any other database or user, verifies the active connection before applying the real project migrations, and never reuses the `.env` database settings. Start the database with `npm run test:db:up` (Docker Compose, ephemeral storage; see `docker-compose.test.yml`) and stop it with `npm run test:db:down`. Override the host/port with `TEST_DB_HOST` and `TEST_DB_PORT`, or the test-only password with `TEST_DB_PASSWORD`, if needed.

Payment gRPC settings:

- `PAYMENT_GRPC_ADDRESS`, `PAYMENT_GRPC_API_KEY`, `PAYMENT_GRPC_TLS`, and optional `PAYMENT_GRPC_CA_CERT_PATH` configure the API's Gateway client.
- `PAYMENT_STATUS_GRPC_PORT` (default 50052) is the private callback listener.
- Production requires `PAYMENT_STATUS_GRPC_TLS=true` plus its certificate/key paths or PEM environment variables. The Gateway must trust that certificate using its configured CA path/PEM and connect to this listener via private networking.
- Local TLS may be explicitly disabled only for local development. Never place the shared key in the React app or logs.

The existing HTTP API continues to be the public ingress. The callback gRPC port must not be exposed as a public browser endpoint.

## Logging and monitoring

The backend writes structured JSON logs to stdout (collected by Railway). Logging is configured centrally in `src/config/logger.ts` using Pino, with HTTP request logging from `pino-http` in `src/middleware/httpLogger.ts`.

- `LOG_LEVEL` controls verbosity (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`). Defaults: production `info`, development `debug`, test `silent`. Invalid values fail startup clearly without echoing the value.
- Every HTTP request has a request ID (`req.id`, `req.log` child bindings, `requestId` log field, and the `X-Request-Id` response header). A valid incoming `X-Request-Id` is reused; otherwise a UUID is generated.
- Each request produces one completion log with method, sanitized path/route (no query string), status code, response time, and level: 4xx at `warn`, 5xx at `error`, slow requests (`SLOW_REQUEST_THRESHOLD_MS`, default 1000 ms) at `warn` with `slow: true`.
- Authentication failures (401) are logged without credentials; payment/gRPC callback failures are logged without API keys or payment secrets.
- Structured redaction protects passwords, tokens, authorization/cookie headers, payment fields, application secrets, and personal information in logger output, child bindings, and manually constructed log objects. Request/response bodies, headers, and query strings are never logged.
- Startup, database connection, migration, payment callback, and graceful shutdown events are emitted as structured logs.

This is structured logging only — it is not a full metrics/tracing platform. Railway log search/alerting can identify 4xx/5xx responses, slow requests, and failure events (for example `event: "http_server_error"`, `event: "payment_intent_failed"`, `event: "payment_callback_auth_failed"`); adding metrics, tracing, or external monitoring services is intentionally out of scope.

## Production and Railway coordination

Fashion-API and Fashion-Payment-Gateway must be in the same Railway project/environment. Configure the Gateway client to this service's private hostname and callback port, and configure this service's Gateway client to the Gateway private hostname and gRPC port. Supply matching API keys and valid TLS certificates/CA trust on both channels. The API HTTP service still uses Railway's injected `PORT` and its existing REST health/deployment settings; the private callback gRPC listener uses `PAYMENT_STATUS_GRPC_PORT`.

Before rollout, apply the idempotent schema migration adding `orders.payment_status` and `payment_webhook_events`, start this API's gRPC callback server, then roll out the Gateway and configure Stripe's webhook endpoint. Do not mark an order paid from a browser success route.

Rate limiting uses express-rate-limit's in-process MemoryStore, which is correct for a **single application replica only** (counters reset on restart and are not shared across instances) — do not scale replicas without a shared store. Behind a reverse proxy, set `TRUST_PROXY_HOPS` to the verified number of trusted hops (required in production, startup fails if missing/invalid; development defaults to 0) so IP-based limits key on the real client instead of the proxy.

## Ownership protections

- User order reads are scoped to the authenticated user.
- Fulfilment status updates require an authenticated admin.
- Payment status changes are accepted only from the authenticated Gateway callback and only for the PaymentIntent stored on that order.
- Stripe webhook event IDs are persisted once to safely handle retries and duplicate delivery.
