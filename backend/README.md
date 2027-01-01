# EventFlow Backend

NestJS + PostgreSQL + Redis API for EventFlow. For *why* it's built this way, see the [root README](../README.md). For schema and constraint details, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Setup

```bash
cp .env.example .env
docker compose up -d          # Postgres 16 + Redis 7
npm install
npm run db:generate
npx prisma migrate deploy
npm run db:seed               # demo data, password for all accounts: Password123!
npm run start:dev             # http://localhost:3001
```

- Swagger UI: http://localhost:3001/docs (generated from the Zod schemas)
- Health: `GET /health` checks Postgres and Redis, returns `200` or `503`
- Seed accounts: `admin@`, `organizer@`, `attendee@eventflow.dev`

**Stripe (optional locally):** put `sk_test_...` in `STRIPE_SECRET_KEY`, then run `stripe listen --forward-to localhost:3001/webhooks/stripe` and copy the `whsec_...` it prints into `STRIPE_WEBHOOK_SECRET`. For the checkout form (`PaymentElement`) to render, also set `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_...` in `frontend/.env.local`.

## Environment variables

All are validated at startup in [env.schema.ts](src/config/env.schema.ts).

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | yes | — | Postgres connection string |
| `JWT_SECRET` | yes | — | ≥ 32 chars |
| `REDIS_URL` | no | — | Overrides `REDIS_HOST` / `REDIS_PORT` (`localhost:6379`) |
| `PORT` | no | `3001` | |
| `CORS_ORIGIN` | no | `http://localhost:3000` | Comma-separated |
| `JWT_EXPIRES_IN_SECONDS` | no | `3600` | |
| `REFRESH_TOKEN_EXPIRES_IN_SECONDS` | no | `604800` | |
| `HOLD_TTL_SECONDS` | no | `600` | Seat hold lifetime |
| `HOLD_SWEEP_INTERVAL_SECONDS` | no | `60` | Safety-net sweeper interval |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | prod only | — | |
| `SWAGGER_ENABLED` | no | `true` outside prod | |

## Main endpoints

Full reference with request/response schemas: `/docs`.

| Area | Endpoints |
| --- | --- |
| Auth | `POST /auth/register`, `/login`, `/refresh` (single-use rotation), `/logout`, `GET /auth/me` |
| Catalog | `GET /events`, `GET /events/:idOrSlug`, `GET /events/:id/seats`, `GET /categories`, `GET /venues` |
| Organizer | `GET /events/manage`, `GET /events/manage/:id`, `POST /events`, `PATCH /events/:id`, `PATCH /events/:id/publish`, `PATCH /events/:id/cancel`, `DELETE /events/:id`, `GET /bookings/manage` |
| Holds | `POST /holds` (needs `Idempotency-Key`), `GET /holds`, `GET /holds/:id`, `DELETE /holds/:id` |
| Checkout | `POST /bookings/:id/payment-intent` (needs `Idempotency-Key`), `POST /webhooks/stripe` |
| Bookings | `GET /bookings`, `GET /bookings/:id` |

**Realtime:** connect to the `/seats` Socket.IO namespace and emit `event:join { eventId }`. You'll receive `seats:updated { eventId, seatIds, status }` after each hold, release, expiry or confirmation. Payloads contain no user data. Clients refetch the seat map on reconnect.

## Tests

```bash
npm test            # unit tests (mocked Prisma / Redis / Stripe)
npm run test:e2e    # real Postgres + Redis, run `docker compose up -d` first
npm run lint
```

The E2E suites in [test/](test/) cover concurrency (oversell, deadlocks, idempotency races, expiry vs. webhook), holds and BullMQ expiry, Stripe webhooks with real signatures, auth/RBAC, realtime broadcasts, and rate limiting.

Load testing: [loadtest/README.md](loadtest/README.md).

## Docker

```bash
docker build --target migrator -t eventflow-migrator .
docker build --target runner   -t eventflow-backend .
docker run --rm --env-file .env eventflow-migrator     # prisma migrate deploy
docker run --rm -p 3001:3001 --env-file .env eventflow-backend
```

The runtime image uses Bun. CI runs the tests on Node 22.
