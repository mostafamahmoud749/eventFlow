# EventFlow

An event discovery, organizer management, and real-time seat-reservation platform built with a **NestJS 12, TypeScript, PostgreSQL 16, Prisma 7, Redis 7, BullMQ, Socket.IO, and Stripe** backend and a **Next.js 15 (App Router)** frontend.

The backend is engineered around real ticketing-system failure modes: concurrent seat contention, deterministic deadlock prevention, transactional idempotency, delayed TTL hold expiration, webhook-driven payment confirmation with auto-refunds, and multi-instance real-time seat updates.

> **Status:** Complete across all 8 backend engineering phases and full-stack frontend integration (authentication & RBAC, event discovery, live Socket.IO seat maps, concurrency-safe holds with BullMQ auto-expiry, Stripe `PaymentElement` checkout & QR tickets, organizer management, OpenAPI 3.1 docs, multi-stage Docker build, and GitHub Actions CI). See [Roadmap](#roadmap).

---

## Architecture Highlights

- **Pessimistic seat locking & deadlock prevention:** `POST /holds` locks target seat rows inside a PostgreSQL transaction using sorted `ORDER BY id ASC FOR UPDATE`, acquires a `FOR SHARE` lock on the parent `Event` row to prevent concurrent event edits/cancellations, and uses transaction-scoped PostgreSQL advisory locks (`pg_advisory_xact_lock`) to enforce per-user active seat limits (max 10 seats per event).
- **Transactional & external idempotency:** Mutations accepting `Idempotency-Key` (`POST /holds` and `POST /bookings/:id/payment-intent`) run through `IdempotencyService`, storing canonical SHA-256 request hashes (`422` on payload mismatch), using a 60-second `PROCESSING` lease with fenced compare-and-swap crash recovery (`409` on in-flight duplicates), and committing cached `2xx` responses atomically for DB-only mutations.
- **Delayed TTL hold expiry & safety-net sweeper:** Holds expire automatically via BullMQ delayed jobs backed by Redis 7 (`--appendonly yes --maxmemory-policy noeviction`), paired with a 60-second repeatable sweeper (`sweepOverdueHolds`) that atomically releases overdue holds if a job is ever missed.
- **Stripe checkout, HMAC webhooks & auto-refunds:** `POST /bookings/:id/payment-intent` creates or reuses `PaymentIntent`s in `EGP` piasters for Stripe `PaymentElement`. `POST /webhooks/stripe` verifies `stripe-signature` against raw request bodies, atomically confirms bookings and issues `EF-*` QR tickets, guards against double-confirmation with a partial unique index (`Payment_bookingId_success_key`), and issues idempotent Stripe auto-refunds if a late payment succeeds after hold expiry/cancellation.
- **Real-time seat map updates:** Socket.IO `/seats` namespace backed by `@socket.io/redis-adapter` broadcasts public-only `seats:updated` deltas strictly post-commit on hold, release, expiry, and booking confirmation. The frontend `useEventSeatsSocket` hook patches seat state in place and resyncs on reconnect.
- **Rate limiting, health probe & OpenAPI 3.1 docs:** Distributed Redis Lua rate limiting (`@nestjs/throttler` + `HttpThrottlerGuard`), `GET /health` probing Postgres and Redis concurrently (`200`/`503`), and interactive Swagger UI at `GET /docs` + raw OpenAPI 3.1.0 JSON at `GET /docs-json` generated directly from existing Zod v4 schemas via `z.toJSONSchema()`.
- **Database-enforced invariants & hardened auth/RBAC:** PostgreSQL `CHECK` constraints (`Booking_amounts_check`, `Seat_status_booking_check`), `onDelete: Restrict` on financial relations, append-only `BookingEvent` audit trail, bcrypt (12 rounds) with login timing-leak mitigation, atomic single-use SHA-256 refresh token rotation (`DELETE ... RETURNING`), and `AuthGuard` + `RolesGuard` (`ATTENDEE`, `ORGANIZER`, `ADMIN`).

For the full schema design, transaction invariants, and phase history, see [backend/ARCHITECTURE.md](backend/ARCHITECTURE.md) and [backend/README.md](backend/README.md).

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Backend** | Bun 1.5 (production Docker) & Node.js 22 (dev/CI), TypeScript 6 (strict ESM), NestJS 12, PostgreSQL 16, Prisma 7 (`@prisma/adapter-pg`, `partialIndexes`), Redis 7 (`ioredis`), BullMQ 6, Socket.IO 4 (`@socket.io/redis-adapter`), Stripe SDK, Zod v4, JWT, bcrypt, Helmet, `@nestjs/throttler`, `swagger-ui-express` (OpenAPI 3.1) |
| **Frontend** | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4, Axios, Socket.IO Client, Stripe Elements (`@stripe/stripe-js`, `@stripe/react-stripe-js`), Lucide React |
| **Testing, Tooling & CI** | Vitest, Supertest, Oxlint (type-aware), ESLint, Prettier, Docker (multi-stage `migrator` & `runner`), Docker Compose, GitHub Actions |

---

## Repository Structure

```text
eventFlow/
├── .github/
│   └── workflows/
│       └── ci.yml            # GitHub Actions CI (backend lint/build/unit/E2E + frontend lint/typecheck)
├── backend/                  # NestJS 12 + Prisma 7 + PostgreSQL 16 + Redis 7 API
│   ├── prisma/               # Prisma schema & SQL migrations (CHECK constraints + partial unique index)
│   ├── src/
│   │   ├── auth/             # JWT auth, atomic DELETE ... RETURNING refresh rotation, AuthGuard & RolesGuard
│   │   ├── categories/       # Event categories CRUD
│   │   ├── venues/           # Venues CRUD & filtering
│   │   ├── events/           # Public catalog + organizer create/update/publish/cancel/delete
│   │   ├── seats/            # Auto-generated tiered seat grids & live seat map API
│   │   ├── holds/            # Concurrency-safe seat holds + BullMQ delayed expiry & 60s sweeper
│   │   ├── idempotency/      # Transactional & external Idempotency-Key engine with lease recovery
│   │   ├── payment/          # Stripe PaymentIntents, webhook HMAC verification & idempotent refunds
│   │   ├── bookings/         # Checkout payment-intent, Stripe webhook controller, bookings & QR tickets
│   │   ├── realtime/         # Socket.IO /seats gateway, RealtimeService & RedisIoAdapter pub/sub
│   │   ├── docs/             # OpenAPI 3.1 builder from Zod v4 schemas, Swagger UI & route-scoped Helmet CSP
│   │   ├── prisma/           # Global PrismaService + idempotent database seed
│   │   ├── config/           # Zod-validated environment config
│   │   └── common/           # ZodValidationPipe, Redis throttler + HttpThrottlerGuard, shared DTOs
│   ├── test/                 # 9 live PostgreSQL + Redis E2E suites (51 tests)
│   ├── loadtest/             # Configurable k6 + Socket.IO load tests, fixture seeder & SQL invariant verifier
│   ├── Dockerfile            # Multi-stage non-root oven/bun:1-slim build (migrator + runner with /health probe)
│   ├── docker-compose.yml    # Local PostgreSQL 16 & Redis 7 (AOF + noeviction)
│   ├── docker-compose.loadtest.yml # Resource-capped isolated load-testing stack (1 CPU / 512 MB API)
│   ├── ARCHITECTURE.md       # Detailed schema, invariants, and phase checklist
│   └── README.md             # Backend setup, full API/Socket.IO reference, Docker & testing guide
└── frontend/                 # Next.js 15 web client
    ├── app/                  # Public pages, live seat map, Stripe checkout, tickets & organizer dashboard
    ├── components/           # Feature UI (SeatSelection, Checkout, StripePaymentForm, MyTickets, Dashboard)
    ├── lib/
    │   ├── api/              # Axios client with single-flight JWT refresh + auth/catalog/events/seats/holds/bookings APIs
    │   └── socket/           # useEventSeatsSocket hook for /seats live updates & reconnect resync
    └── types/                # Shared TypeScript domain contracts
```

---

## Quick Start (Local Full Stack)

### Prerequisites
- Node.js 22+ and npm
- Docker & Docker Compose (for local PostgreSQL 16 and Redis 7)
- *(Optional)* [Stripe CLI](https://docs.stripe.com/stripe-cli) for local Stripe test checkout webhooks

### 1. Start PostgreSQL 16, Redis 7 & the Backend API

```bash
cd backend
cp .env.example .env
docker compose up -d
npm install
npm run db:generate
npx prisma migrate deploy
npm run db:seed
npm run start:dev
```

- **API:** `http://localhost:3001`
- **Health Probe:** `http://localhost:3001/health`
- **Interactive Swagger UI:** `http://localhost:3001/docs` (OpenAPI 3.1 JSON at `/docs-json`)

See [backend/README.md](backend/README.md) for the complete REST & Socket.IO reference, all environment variables, optional Stripe CLI webhook forwarding (`stripe listen --forward-to localhost:3001/webhooks/stripe`), Docker production build commands, and seeded accounts (`admin@eventflow.dev`, `organizer@eventflow.dev`, `attendee@eventflow.dev` — password: `Password123!`).

### 2. Start the Frontend

In a second terminal:

```bash
cd frontend
cp .env.example .env.local   # Optional: set NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY for live Stripe card checkout
npm install
npm run dev
```

Open `http://localhost:3000`. The frontend defaults to `NEXT_PUBLIC_API_URL=http://localhost:3001` and is wired end-to-end across authentication, event discovery, live Socket.IO seat maps, seat holds, Stripe `PaymentElement` checkout, QR tickets, and the organizer dashboard.

---

## Testing & CI

```bash
# Backend (ensure Postgres 16 & Redis 7 are running via `docker compose up -d` for E2E)
cd backend
npm test          # 29 Vitest unit test suites (245 tests, mocked Prisma/Redis/Stripe)
npm run test:e2e  # 9 live PostgreSQL + Redis E2E suites (51 tests)
npm run lint      # Oxlint (type-aware)
npm run build     # NestJS production build

# Frontend
cd frontend
npm run lint      # ESLint
npm run typecheck # TypeScript --noEmit
npm run build     # Next.js production build
```

- **GitHub Actions CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)):** Runs on every push and pull request to `main` with two jobs:
  - **Backend (Node 22):** Spins up PostgreSQL 16 and Redis 7 service containers, runs `npm ci`, `npm run db:generate`, `npx prisma migrate deploy`, `npm run lint`, `npm run build`, `npm test`, and `npm run test:e2e`.
  - **Frontend:** Runs `npm ci`, `npm run lint`, and `npm run typecheck`.
- **Docker:** Production multi-stage `oven/bun:1-slim` (`migrator` and `runner`) build/run commands are documented in [backend/README.md#docker-production-build](backend/README.md#docker-production-build).
- **Load Testing ([`backend/loadtest/README.md`](backend/loadtest/README.md)):** Reproducible resource-capped Docker suite (`api`: `1.0` CPU / `512 MB` RAM, `postgres`: `2.0` CPU / `1 GB` RAM, `redis`: `0.5` CPU / `256 MB` RAM) covering realistic multi-role journeys, hot-seat ticket-drop stampedes, auth rotation, and live Socket.IO `/seats` spectators with post-run SQL & deadlock verification. Switching the production container from `node:22-alpine` to `oven/bun:1-slim` achieved **3.08× max passing VUs** (`260 → 800 VUs`) and **2.91× sustained throughput** (`217.9 → 634.2 req/s`) with zero app-logic changes (`DURATION=5m`, `THINK_TIME_SCALE=1`, `100%` checks, `0` errors/deadlocks, `10/10` SQL invariants PASS):

| Runtime (`1.0 CPU / 512 MB`) | Load (`5m`) | Throughput (Reqs / Journeys) | Overall `p50` / `p95` | Seat Map `p95` | Hold Create `p95` | Result |
| --- | --- | --- | --- | --- | --- | --- |
| **Node 22** (`node:22-alpine`) | `260 VUs` | `217.9 req/s` (`65,960` / `7,443`) | `499ms` / **`1,438ms`** | `1,182ms` | `1,309ms` | **PASS** (Node 22 max; `275 VUs` breached at `1,598ms`) |
| **Bun 1.5** (`oven/bun:1-slim`) | `260 VUs` | **`515.7 req/s`** (`155,632` / `17,596`) | `6.0ms` / **`65.9ms`** | `54.8ms` | `129.2ms` | **PASS** (**2.37× RPS, 22× lower p95**) |
| **Bun 1.5** (`oven/bun:1-slim`) | `800 VUs` | **`634.2 req/s`** (`192,674` / `21,474`) | `601ms` / **`1,492ms`** | `910ms` | `1,283ms` | **PASS** (**3.08× VUs, 2.91× RPS**; `700 VUs`: `640.4 req/s` / `1,178ms` p95; `850 VUs` 90s breached at `1,837ms`, `0` errors) |

> **Why Bun 1.5 scales ~3× further on 1 vCPU:** Node 22 saturated CPU around `~218 req/s` across HTTP/Express, JSON serialization, Zod validation, and JS PostgreSQL/Redis drivers, whereas Bun 1.5's native Zig `node:http` engine + JSC pushed `~634 req/s` before saturating (`800 VUs` run: `7,486` holds created & released, `4,424` clean `409`s, `2,224` replays with `0` mismatches). Production containers run on `oven/bun:1-slim` (using `Stripe.webhooks.constructEventAsync` for cross-runtime compatibility) while CI unit and E2E tests continue running on Node 22.

---

## Roadmap

- [x] **Phase 1 — Scaffolding & Infra:** NestJS 12 app, strict TypeScript ESM, Zod v4 validation & env schema, Docker Compose (PostgreSQL 16 & Redis 7), global `PrismaModule`.
- [x] **Phase 2 — Database Schema & Migrations:** Full Prisma schema (`User`, `RefreshToken`, `Category`, `Venue`, `Event`, `TicketClass`, `Seat`, `Booking`, `BookingSeat`, `Payment`, `Ticket`, `Refund`, `BookingEvent`, `IdempotencyRecord`), SQL `CHECK` constraints, and idempotent seed script.
- [x] **Phase 3 — Auth & RBAC:** Registration, login with timing-leak mitigation, atomic SHA-256 refresh token rotation (`DELETE ... RETURNING`), logout, `/auth/me`, and role guards (`ATTENDEE`, `ORGANIZER`, `ADMIN`).
- [x] **Phase 4 — Events, Catalog & Seat Maps:** Categories/Venues CRUD, public event search/filter/pagination, live seat grid endpoint, organizer lifecycle management with `SELECT ... FOR UPDATE`, and frontend integration.
- [x] **Phase 5 — Concurrency-Safe Holds & Expiry:** `POST/GET/DELETE /holds` with sorted `ORDER BY id ASC FOR UPDATE`, `Event FOR SHARE`, advisory-lock quotas, transactional `IdempotencyService`, and Redis 7 + BullMQ v6 delayed TTL expiry worker with a 60-second safety-net sweeper.
- [x] **Phase 6 — Checkout & Bookings (Stripe):** `POST /bookings/:id/payment-intent`, Stripe `PaymentElement` checkout UI, HMAC-verified `POST /webhooks/stripe` with atomic QR ticket issuance and late-payment auto-refunds, `Payment_bookingId_success_key` partial unique index, and attendee/organizer bookings & tickets APIs.
- [x] **Phase 7 — Real-Time Seat Updates:** Socket.IO `/seats` namespace with `RedisIoAdapter` pub/sub scaling, post-commit `seats:updated` broadcasts across all 4 seat lifecycle transitions, and frontend `useEventSeatsSocket` integration with live patching and reconnect resync.
- [x] **Phase 8 — Verification & Portfolio Polish:** High-contention concurrency/deadlock/idempotency/expiry-race E2E tests, live Auth/RBAC & Events E2E suites, `GET /health` Postgres+Redis probe, distributed Redis rate limiting, OpenAPI 3.1 / Swagger UI generated from Zod v4 schemas, multi-stage non-root `oven/bun:1-slim` `Dockerfile` (verified up to `800 VUs` / `634.2 req/s` on `1.0 CPU / 512 MB`), GitHub Actions CI (Node 22), and full documentation overhaul.
