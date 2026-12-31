# EventFlow Backend

NestJS 12 + TypeScript + PostgreSQL 16 + Prisma 7 + Redis 7 API powering **EventFlow**, built around concurrency-safe seat reservations, deterministic deadlock prevention, transactional idempotency, delayed hold expiry, Stripe checkout with auto-refunds, and real-time Socket.IO seat updates.

For deeper schema notes, database constraints, and phase-by-phase engineering history, see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Core Engineering Highlights

1. **Pessimistic Locking & Deadlock Prevention ([`src/holds/holds.service.ts`](src/holds/holds.service.ts)):**
   - Deduplicates and sorts requested seat IDs ascending before locking (`ORDER BY id ASC FOR UPDATE`) inside `prisma.$transaction`, guaranteeing a deterministic lock acquisition order across overlapping concurrent requests.
   - Acquires `SELECT id FROM "Event" WHERE id = $1 FOR SHARE` before locking seats so an organizer cannot concurrently cancel or mutate an event mid-hold.
   - Acquires a transaction-scoped PostgreSQL advisory lock (`pg_advisory_xact_lock(hashtextextended(...))`) keyed by `(userId, eventId)` to prevent parallel disjoint requests from bypassing the 10-seat per-user-per-event active hold limit.
2. **Transactional & External Idempotency ([`src/idempotency/idempotency.service.ts`](src/idempotency/idempotency.service.ts)):**
   - Enforces `Idempotency-Key` scoped to `(userId, key, endpoint)` on `POST /holds` (via `execute`) and `POST /bookings/:id/payment-intent` (via `executeExternal`).
   - Canonicalizes request payloads recursively and hashes with SHA-256 (`422 Unprocessable Entity` if a key is reused with a different payload).
   - Uses a 60-second `PROCESSING` lease (`lockedUntil`) with fenced compare-and-swap takeover for crash recovery, returning `409 Conflict` for concurrent in-flight duplicates.
   - Commits cached `2xx` responses inside the same database transaction for DB-only mutations (`POST /holds`); failed mutations roll back and release the claim so callers can safely retry.
3. **Delayed TTL Hold Expiry & Safety-Net Sweeper ([`src/holds/hold-expiry.processor.ts`](src/holds/hold-expiry.processor.ts)):**
   - Runs BullMQ v6 on Redis 7 (`--appendonly yes --maxmemory-policy noeviction`) with an `ioredis` `RedisConnection.clientFactory` for native ESM (`hold-expiry` queue, worker concurrency `5`, 3 attempts with exponential backoff).
   - Enqueues a delayed `expire-hold` job after commit (`HOLD_TTL_SECONDS`, default `600`s) on new holds only (never on idempotent replays), and removes it best-effort on manual release (`DELETE /holds/:id`) or booking confirmation.
   - Runs a 60-second repeatable safety-net sweeper (`sweep-overdue-holds`, batch size `100`) to recover any missed jobs. Both execute atomic `expireHold(bookingId)` (`Booking FOR UPDATE` → `Seat ORDER BY id ASC FOR UPDATE`) and emit `seats:updated` post-commit.
4. **Stripe Checkout, HMAC Webhooks & Auto-Refunds ([`src/payment/payment.service.ts`](src/payment/payment.service.ts), [`src/bookings/bookings.service.ts`](src/bookings/bookings.service.ts), [`src/bookings/stripe-webhook.controller.ts`](src/bookings/stripe-webhook.controller.ts)):**
   - `POST /bookings/:id/payment-intent` locks the active hold, optionally updates `attendeeName`/`attendeeEmail`, creates or reuses a Stripe `PaymentIntent` in `EGP` piasters with deterministic Stripe idempotency keys (`booking:<id>:pi:<key>`), and guards against concurrent payment races and hold expiry.
   - `POST /webhooks/stripe` verifies the `stripe-signature` HMAC asynchronously via `Stripe.webhooks.constructEventAsync` against Express `rawBody` (`rawBody: true` in [`src/main.ts`](src/main.ts)) for cross-runtime compatibility across Node 22 and Bun 1.5.
   - On `payment_intent.succeeded`: atomically marks `Payment` `SUCCESS`, `Booking` `CONFIRMED`, and `Seat` `BOOKED`, issues unique `EF-*` QR `Ticket`s, records `BookingEvent(CONFIRMED)`, broadcasts `seats:updated` post-commit, and cancels the BullMQ expiry job. If the hold expired, was cancelled, or was already confirmed by another payment, triggers an idempotent Stripe auto-refund (`refund:<intentId>`), marks `Payment` `REFUNDED`, and inserts a `COMPLETED` `Refund`.
   - On `payment_intent.payment_failed`: marks the `Payment` `FAILED` and logs `PAYMENT_FAILED` while keeping the active hold alive so the attendee can retry with another card.
   - Partial unique index `Payment_bookingId_success_key` on `Payment(bookingId) WHERE status = 'SUCCESS'` prevents double-confirmation at the database level.
5. **Real-Time Seat Updates via Socket.IO & Redis Pub/Sub ([`src/realtime/`](src/realtime/)):**
   - Exposes the `/seats` WebSocket namespace (`maxHttpBufferSize: 16KB`) with `RedisIoAdapter` (`@socket.io/redis-adapter` + `ioredis`, key prefix `eventflow:socket.io`) for multi-instance fan-out (fail-fast in `production`, in-memory fallback in `development`/`test`).
   - Broadcasts public-only `seats:updated` deltas strictly **post-commit** on hold creation (`HELD`, suppressed on idempotent replays), manual release (`AVAILABLE`), BullMQ/sweeper expiry (`AVAILABLE`), and Stripe confirmation (`BOOKED`).
6. **Distributed Rate Limiting & Health Probe ([`src/common/throttler/`](src/common/throttler/), [`src/app.service.ts`](src/app.service.ts)):**
   - `RedisThrottlerStorage` executes an atomic Redis Lua fixed-window script (`eventflow:throttle:*`, fail-open if Redis is temporarily unreachable), paired with `HttpThrottlerGuard` so WebSocket handlers bypass HTTP rate limits.
   - `GET /health` probes PostgreSQL (`SELECT 1`) and Redis (`PING`) concurrently with a 2-second timeout (`@SkipThrottle()`), returning `200 OK` (`status: 'ok'`) or `503 Service Unavailable` (`status: 'degraded'`).
7. **OpenAPI 3.1 & Swagger UI from Zod v4 Schemas ([`src/docs/`](src/docs/)):**
   - Generates a complete OpenAPI 3.1.0 document directly from the existing Zod v4 DTO schemas via `z.toJSONSchema()` (single source of truth across all 33 REST operations, 25 paths, and 9 controllers; zero `class-validator` / `class-transformer`; zero `$schema` leaks).
   - Serves interactive Swagger UI at `GET /docs` and raw spec JSON at `GET /docs-json`, gated by `SWAGGER_ENABLED` (default `true` outside production, `false` in `production`).
   - `createHelmetMiddleware()` enforces strict default `helmet()` CSP on all API routes and `/docs-json` while relaxing CSP only on `/docs` UI routes.
8. **Database-Level Invariants & Hardened Auth/RBAC ([`prisma/migrations/`](prisma/migrations/), [`src/auth/`](src/auth/)):**
   - SQL `CHECK` constraints (`Booking_amounts_check`, `Seat_status_booking_check`), partial unique index `Payment_bookingId_success_key`, `onDelete: Restrict` on financial/catalog links, and an append-only `BookingEvent` audit trail.
   - `bcrypt` password hashing (12 rounds), login timing-leak mitigation (dummy bcrypt comparison to prevent email enumeration), atomic single-use SHA-256 refresh token rotation via `DELETE ... RETURNING` (`POST /auth/refresh`), and `AuthGuard` + `RolesGuard` (`ATTENDEE`, `ORGANIZER`, `ADMIN`).

---

## Local Setup

### Prerequisites
- Node.js 22+ and npm
- Docker & Docker Compose (for PostgreSQL 16 and Redis 7)
- *(Optional)* [Stripe CLI](https://docs.stripe.com/stripe-cli) for local Stripe webhook forwarding

### Steps

```bash
# 1. Configure environment
cp .env.example .env

# 2. Start PostgreSQL 16 and Redis 7 (with AOF + noeviction)
docker compose up -d

# 3. Install dependencies and generate Prisma client
npm install
npm run db:generate

# 4. Apply migrations and seed sample data
npx prisma migrate deploy
npm run db:seed

# 5. Start the API in watch mode
npm run start:dev
```

Once running (validated on boot via [`src/config/env.schema.ts`](src/config/env.schema.ts)):
- **API Base URL:** `http://localhost:3001`
- **Health Probe:** `http://localhost:3001/health`
- **Swagger UI:** `http://localhost:3001/docs` (when `SWAGGER_ENABLED=true`)
- **OpenAPI 3.1 JSON:** `http://localhost:3001/docs-json` (when `SWAGGER_ENABLED=true`)
- **Socket.IO Namespace:** `http://localhost:3001/seats`

### Local Stripe Webhook Forwarding (Optional)

Stripe keys are optional in `development` and `test` (required in `production`). To test live sandbox `PaymentElement` checkout locally:

```bash
# 1. Authenticate the Stripe CLI with your Stripe sandbox account
stripe login

# 2. Forward Stripe webhook events to the local NestJS API
stripe listen --forward-to localhost:3001/webhooks/stripe
```

Copy your sandbox secret key (`sk_test_...`) and the webhook signing secret (`whsec_...`) printed by `stripe listen` into `backend/.env` (`STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`), and set `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (`pk_test_...`) in `frontend/.env.local`.

### Environment Variables

All environment variables are validated strictly at startup in [`src/config/env.schema.ts`](src/config/env.schema.ts) (see [`.env.example`](.env.example)):

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development` \| `production` \| `test` |
| `PORT` | No | `3001` | HTTP server port |
| `DATABASE_URL` | **Yes** | — | PostgreSQL connection string |
| `CORS_ORIGIN` | No | `http://localhost:3000` | Comma-separated allowed CORS origins (HTTP + Socket.IO) |
| `JWT_SECRET` | **Yes** | — | JWT signing secret (minimum 32 characters) |
| `JWT_EXPIRES_IN_SECONDS` | No | `3600` | Access token TTL in seconds |
| `REFRESH_TOKEN_EXPIRES_IN_SECONDS` | No | `604800` | Refresh token TTL in seconds (7 days) |
| `REDIS_URL` | No | — | Full `redis://` or `rediss://` URL (auth, DB index, `?family=0`, TLS SNI); takes precedence over `REDIS_HOST`/`REDIS_PORT` |
| `REDIS_HOST` | No | `localhost` | Fallback Redis host when `REDIS_URL` is unset (BullMQ, Socket.IO adapter, throttler, health probe) |
| `REDIS_PORT` | No | `6379` | Fallback Redis port (`1`–`65535`) when `REDIS_URL` is unset |
| `HOLD_TTL_SECONDS` | No | `600` | Seat hold expiration TTL in seconds (default 10 minutes) |
| `HOLD_SWEEP_INTERVAL_SECONDS` | No | `60` | Safety-net overdue hold sweeper interval in seconds (e.g. `3600` for scale-to-zero Postgres like Neon) |
| `STRIPE_SECRET_KEY` | **Prod only** | — | Stripe secret/restricted key (`sk_test_`, `sk_live_`, `rk_test_`, `rk_live_`); optional in dev/test |
| `STRIPE_WEBHOOK_SECRET` | **Prod only** | — | Stripe webhook signing secret (`whsec_...`); optional in dev/test |
| `SWAGGER_ENABLED` | No | `true` (non-prod) / `false` (`production`) | Strict boolean (`true`/`false`/`1`/`0`) enabling `GET /docs` and `GET /docs-json` |

### Seeded Local Accounts

`npm run db:seed` is idempotent and creates sample categories, Egyptian venues (10 active + 1 unused for admin delete tests), upcoming/past published, draft, and cancelled events, tiered seat grids, confirmed bookings (including past checked-in `USED` tickets and a failed-card retry), a live 30-minute `PENDING` seat hold, expired/cancelled holds with Stripe auto-refunds, `BookingEvent` audit trails, `IdempotencyRecord` snapshots, and demo accounts (all with password `Password123!`):

| Role | Email |
| --- | --- |
| `ADMIN` | `admin@eventflow.dev` |
| `ORGANIZER` | `organizer@eventflow.dev` *(plus `sports@`, `studio@`, `stage@`, `arts@eventflow.dev`)* |
| `ATTENDEE` | `attendee@eventflow.dev` *(plus `sara.hassan@`, `omar.khalil@`, `layla.mansour@eventflow.dev`)* |

---

## API Reference

All HTTP endpoints default to a Redis-backed rate limit of **100 requests / 60s** per client IP (`trust proxy = 1`) and return `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers (plus `Retry-After` on `429 Too Many Requests`). Routes with stricter limits or `@SkipThrottle()` exemptions are noted below.

### System & OpenAPI Documentation
| Method | Path | Access | Rate Limit | Notes |
| --- | --- | --- | --- | --- |
| `GET` | `/health` | Public | Exempt | Probes Postgres (`SELECT 1`) & Redis (`PING`) with 2s timeout; `200 OK` (`ok`) or `503` (`degraded`) |
| `GET` | `/docs` | Public | — | Interactive Swagger UI (served when `SWAGGER_ENABLED=true`) |
| `GET` | `/docs-json` | Public | — | Raw OpenAPI 3.1.0 JSON specification (served when `SWAGGER_ENABLED=true`) |

### Auth
| Method | Path | Access | Rate Limit | Notes |
| --- | --- | --- | --- | --- |
| `POST` | `/auth/register` | Public | `5 / 60s` | `201 Created`; registers `ATTENDEE` or `ORGANIZER`, returns tokens + user |
| `POST` | `/auth/login` | Public | `10 / 60s` | `200 OK`; dummy-hash comparison mitigates email enumeration |
| `POST` | `/auth/refresh` | Public | `20 / 60s` | `200 OK`; atomic single-use SHA-256 refresh token rotation (`DELETE ... RETURNING`) |
| `POST` | `/auth/logout` | Public | Default | `204 No Content`; revokes refresh token hash |
| `GET` | `/auth/me` | Authenticated | Default | `200 OK`; returns current authenticated user profile |

### Categories & Venues
| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `GET` | `/categories` | Public | List all categories |
| `POST` | `/categories` | `ADMIN` | `201 Created`; create a category |
| `DELETE` | `/categories/:id` | `ADMIN` | `204 No Content`; `409 Conflict` if referenced by events |
| `GET` | `/venues` | Public | List venues with optional filters (`city`, `area`, `search`, `page`) |
| `GET` | `/venues/:id` | Public | Venue detail |
| `POST` | `/venues` | `ADMIN` | `201 Created`; create a venue |
| `PATCH` | `/venues/:id` | `ADMIN` | Update a venue |
| `DELETE` | `/venues/:id` | `ADMIN` | `204 No Content`; `409 Conflict` if referenced by events |

### Events & Seat Maps
| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `GET` | `/events` | Public | Published events with search, category, date range, price, city/area, accessibility, sort & pagination |
| `GET` | `/events/:idOrSlug` | Public | Published event detail by UUID or slug |
| `GET` | `/events/:eventId/seats` | Public | Live seat grid, ticket classes, and seat summary by UUID or slug |
| `GET` | `/events/manage` | `ORGANIZER` \| `ADMIN` | Organizer's own events (all events for `ADMIN`) |
| `GET` | `/events/manage/:id` | `ORGANIZER` \| `ADMIN` | Event detail + `seatSummary` |
| `POST` | `/events` | `ORGANIZER` \| `ADMIN` | `201 Created`; creates `DRAFT` event, `Standard`/`VIP` ticket classes, and seat grid |
| `PATCH` | `/events/:id` | `ORGANIZER` \| `ADMIN` | Updates event under `SELECT ... FOR UPDATE`; seat layout & prices editable only while `DRAFT` |
| `PATCH` | `/events/:id/publish` | `ORGANIZER` \| `ADMIN` | Transitions `DRAFT` → `PUBLISHED` (requires future `startsAt`, venue, and description) |
| `PATCH` | `/events/:id/cancel` | `ORGANIZER` \| `ADMIN` | Transitions `PUBLISHED` → `CANCELLED` |
| `DELETE` | `/events/:id` | `ORGANIZER` \| `ADMIN` | `204 No Content`; only `DRAFT` events can be deleted |

### Seat Holds
| Method | Path | Access | Rate Limit | Notes |
| --- | --- | --- | --- | --- |
| `POST` | `/holds` | Authenticated | `30 / 60s` | `201 Created`; requires `Idempotency-Key` header; locks seats (default 10-min TTL, max 10 seats per hold & per user/event), schedules BullMQ expiry job, broadcasts `seats:updated` (`HELD`) |
| `GET` | `/holds` | Authenticated | Default | Lists active `PENDING` holds for current user (optional `?eventId=`) |
| `GET` | `/holds/:id` | Authenticated | Default | Hold detail (returns `EXPIRED` on read if `expiresAt` has passed) |
| `DELETE` | `/holds/:id` | Authenticated | Default | `204 No Content`; naturally idempotent; releases `HELD` seats to `AVAILABLE`, removes BullMQ job, broadcasts `seats:updated` (`AVAILABLE`) |

### Bookings, Payments & Webhooks
| Method | Path | Access | Rate Limit | Notes |
| --- | --- | --- | --- | --- |
| `POST` | `/bookings/:id/payment-intent` | Authenticated | `15 / 60s` | `200 OK`; requires `Idempotency-Key` header; optional `attendeeName`/`attendeeEmail`; creates or reuses Stripe `PaymentIntent` (`EGP` piasters) and returns `{ paymentId, paymentIntentId, clientSecret, amount, currency }` |
| `GET` | `/bookings` | Authenticated | Default | Lists current user's bookings (`?status=` default `CONFIRMED`, `?timeframe=upcoming\|past`, `?page=`, `?limit=`) |
| `GET` | `/bookings/manage` | `ORGANIZER` \| `ADMIN` | Default | Lists managed bookings (`?eventId=`, `?status=` default `CONFIRMED`, `?search=`, `?page=`, `?limit=`) |
| `GET` | `/bookings/:id` | Authenticated | Default | Booking detail with nested `event`, `seats`, `tickets` (QR codes), and latest `payment` (owner, event organizer, or `ADMIN`) |
| `POST` | `/webhooks/stripe` | Stripe HMAC | Exempt | `200 OK` `{ received: true }`; verifies `stripe-signature` against raw body; handles `payment_intent.succeeded` (confirm + QR tickets + `seats:updated` or auto-refund) and `payment_intent.payment_failed` |

---

## Real-Time Socket.IO Protocol (`/seats`)

Connect using `socket.io-client` to the `/seats` namespace (e.g. `io('http://localhost:3001/seats')`). The gateway enforces a `16KB` `maxHttpBufferSize`, uses `CORS_ORIGIN`, bypasses HTTP throttling via `HttpThrottlerGuard`, and scales horizontally through `RedisIoAdapter` (`eventflow:socket.io`).

### Client → Server Events

Both events validate `{ eventId }` with Zod (normalizing UUIDs) and return an acknowledgement (`RoomAck`):
- Success: `{ ok: true, eventId: string }`
- Failure: `{ ok: false, error: string }`

| Event | Payload | Behavior |
| --- | --- | --- |
| `event:join` | `{ eventId: string }` | Verifies the event exists and is `PUBLISHED`, leaves any prior `event:*` room (each socket belongs to at most 1 event room at a time), and joins `event:<eventId>` |
| `event:leave` | `{ eventId: string }` | Leaves `event:<eventId>` |

### Server → Client Events

| Event | Room | Payload | Triggered On (Post-Commit) |
| --- | --- | --- | --- |
| `seats:updated` | `event:<eventId>` | `{ eventId: string, seatIds: string[], status: 'AVAILABLE' \| 'HELD' \| 'BOOKED', updatedAt: string }` | `POST /holds` (`HELD`, suppressed on idempotency replay), `DELETE /holds/:id` (`AVAILABLE`), BullMQ / sweeper hold expiry (`AVAILABLE`), and Stripe `payment_intent.succeeded` confirmation (`BOOKED`) |

Payloads contain public seat availability deltas only — no user IDs, booking IDs, or PII are ever emitted. Clients resync via `GET /events/:eventId/seats` on reconnect.

---

## Docker Production Build

[`Dockerfile`](Dockerfile) is a 4-stage `oven/bun:1-slim` (Bun 1.5) build (`prod-deps`, `builder`, `migrator`, `runner`) running as the non-root `bun` user. The `migrator` stage runs `prisma migrate deploy` via Bun, and the `runner` stage sets `NODE_ENV=production`, executes `bun dist/main.js`, exposes port `3001`, and includes a built-in `HEALTHCHECK` against `GET /health`. CI unit and live E2E suites continue running on Node 22 (with `Stripe.webhooks.constructEventAsync` ensuring cross-runtime webhook verification).

```bash
# Build the one-shot Prisma migrator image and minimal production runtime image
docker build --target migrator -t eventflow-migrator .
docker build --target runner -t eventflow-backend .

# Apply database migrations against the target PostgreSQL instance
docker run --rm --env-file .env eventflow-migrator

# Run the production API container (requires reachable Postgres & Redis + production env vars)
docker run --rm -p 3001:3001 --env-file .env eventflow-backend
```

> **Production env notes:** Because `runner` sets `NODE_ENV=production`, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are required, `RedisIoAdapter` fails fast if Redis is unreachable, and `SWAGGER_ENABLED` defaults to `false` unless explicitly overridden.

---

## Scripts & Testing

```bash
npm test              # Run 29 Vitest unit test suites (245 tests, mocked Prisma/Redis/Stripe)
npm run test:watch    # Vitest unit tests in watch mode
npm run test:cov      # Unit test coverage report
npm run test:e2e      # Run 9 live PostgreSQL + Redis E2E suites (51 tests)
npm run lint          # Type-aware Oxlint check across src/ and test/
npm run format        # Format src/ and test/ with Prettier
npm run build         # Compile NestJS production bundle to dist/
npm run start:dev     # Watch-mode dev server
npm run start:prod    # Run compiled dist/main.js with Bun
npm run db:generate   # Generate Prisma Client (ESM)
npm run db:migrate    # Run Prisma migrations in dev mode
npm run db:seed       # Run idempotent sample data seed
npm run db:studio     # Open Prisma Studio
```

### Live E2E Test Coverage (`npm run test:e2e`)

All 9 E2E suites run against live PostgreSQL 16 and Redis 7 (start containers first with `docker compose up -d`) and are automatically executed on Node 22 in GitHub Actions CI ([`../.github/workflows/ci.yml`](../.github/workflows/ci.yml)):

| Suite | Tests | Coverage |
| --- | --- | --- |
| `test/app.e2e-spec.ts` | 4 | `GET /health` (`200` healthy, `503` degraded on Postgres/Redis failure) |
| `test/auth.e2e-spec.ts` | 10 | Register/login/me/logout, RBAC matrix (`ATTENDEE`/`ORGANIZER`/`ADMIN`), 4-way concurrent atomic `POST /auth/refresh` rotation |
| `test/bookings.e2e-spec.ts` | 4 | Stripe `PaymentIntent` idempotency, real HMAC webhook signatures, duplicate delivery handling, failed-card retry, late-payment auto-refund, booking/ticket reads |
| `test/concurrency.e2e-spec.ts` | 4 | 8-way `POST /holds` & 6-way `POST /bookings/:id/payment-intent` idempotency races, 24-attendee / 20-seat shuffled deadlock & zero-oversell stress test, 6× `expireHold` vs. signed Stripe webhook races |
| `test/docs.e2e-spec.ts` | 5 | `GET /docs` HTML + compatible CSP, static Swagger assets, `GET /docs-json` OpenAPI 3.1.0 + strict CSP, strict API CSP preservation, `SWAGGER_ENABLED=false` toggle |
| `test/events.e2e-spec.ts` | 10 | Categories/Venues CRUD + FK delete guards, `DRAFT`→`PUBLISHED`→`CANCELLED`/delete lifecycle & seat grid regeneration, public discovery search/filter/sort/pagination |
| `test/holds.e2e-spec.ts` | 6 | Short-TTL BullMQ auto-expiry, parallel hold contention, idempotency replay & `422` mismatch, `DELETE /holds/:id`, `sweepOverdueHolds` recovery, advisory-lock quota |
| `test/realtime.e2e-spec.ts` | 6 | Live Socket.IO `/seats` + Redis adapter, room join/leave guards, Event A/B room isolation & switching, public-only payload hygiene, post-commit broadcasts across all 4 transitions |
| `test/throttler.e2e-spec.ts` | 2 | Redis fixed-window throttling (`429` + `Retry-After` + `X-RateLimit-*` headers) and `GET /health` + `POST /webhooks/stripe` exemptions |

### Constrained Load Testing ([`loadtest/README.md`](loadtest/README.md))

An isolated, resource-capped Docker load-testing suite ([`docker-compose.loadtest.yml`](docker-compose.loadtest.yml) — `api` pinned to `1.0` CPU / `512 MB` RAM, `postgres` `2.0` CPU / `1 GB` RAM, `redis` `0.5` CPU / `256 MB` RAM) tests realistic multi-role traffic (`journey`), hot-seat drops (`stampede`), auth rotation (`auth`), and live Socket.IO `/seats` spectators (`realtime`) with configurable `VUS`/`USERS` and post-run SQL + deadlock verification (`loadtest/verify-invariants.mjs`).

Apples-to-apples 5-minute `journey` benchmarks (`DURATION=5m`, `THINK_TIME_SCALE=1`, zero application-logic changes, `100%` checks, `0` errors, `0` deadlocks, `10/10` SQL invariants PASS on every passing run):

| Runtime (`1.0 CPU / 512 MB`) | Load (`5m`) | Throughput (Reqs / Journeys) | Overall `p50` / `p95` | Seat Map `p95` | Hold Create `p95` | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| **Node 22** (`node:22-alpine`) | `260 VUs` | `217.9 req/s` (`65,960` / `7,443`) | `499ms` / **`1,438ms`** | `1,182ms` | `1,309ms` | **PASS** — Node 22 ceiling (`275 VUs` breached at `1,598ms`) |
| **Bun 1.5** (`oven/bun:1-slim`) | `260 VUs` | **`515.7 req/s`** (`155,632` / `17,596`) | `6.0ms` / **`65.9ms`** | `54.8ms` | `129.2ms` | **PASS** — **2.37× throughput, 22× lower p95** |
| **Bun 1.5** (`oven/bun:1-slim`) | `800 VUs` | **`634.2 req/s`** (`192,674` / `21,474`) | `601ms` / **`1,492ms`** | `910ms` | `1,283ms` | **PASS** — **3.08× VUs, 2.91× RPS** (`700 VUs`: `640.4 req/s` / `1,178ms` p95; `850 VUs` 90s breached at `1,837ms`, `0` errors) |

- **Sustained integrity under peak load (`800 VUs`, Bun 1.5):** `7,486` holds created & released, `4,424` clean `409` conflicts, `2,224` idempotent replays (`0` mismatches), `0` deadlocks, `10/10` SQL invariants PASS (at `260 VUs`: Bun `6,686` holds & `1,997` replays / `0` mismatches vs. Node `2,871` holds & `859` replays / `0` mismatches).
- **Why Bun 1.5 won by ~3× on 1 vCPU:** Under a `1.0` CPU cap, Node 22 saturated CPU around `~218 req/s` on HTTP/Express, JSON serialization, Zod, and JS DB/Redis drivers, whereas Bun 1.5's native Zig `node:http` engine + JSC pushed `~634 req/s` before saturating. Production Docker uses `oven/bun:1-slim` (with `Stripe.webhooks.constructEventAsync`), while CI unit/E2E tests continue running on Node 22.
