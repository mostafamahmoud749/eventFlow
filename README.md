# EventFlow

An event discovery, organizer management, and seat-reservation platform built with a **NestJS, TypeScript, PostgreSQL, and Prisma** backend and a **Next.js (App Router)** frontend.

The backend focuses on real ticketing-system failure modes: concurrent seat selection, deadlock prevention, idempotent mutations, database-enforced invariants, and role-based access control.

> **Status:** Actively in development. Auth, catalog, event/seat-map APIs, concurrency-safe seat holds, and transactional idempotency are implemented. Redis + BullMQ delayed hold expiry, checkout/ticket issuance, Socket.IO seat updates, real-PostgreSQL concurrency tests, and backend deployment are next (see [Roadmap](#roadmap)).

---

## Architecture Highlights

- **Pessimistic seat locking & deadlock prevention:** `POST /holds` locks target seat rows inside a PostgreSQL transaction using sorted `ORDER BY id ASC FOR UPDATE`, acquires a `FOR SHARE` lock on the parent `Event` row to prevent concurrent event edits/cancellations, and uses transaction-scoped PostgreSQL advisory locks (`pg_advisory_xact_lock`) to enforce per-user active seat limits (max 10 seats per event).
- **Transactional idempotency:** Mutations accepting `Idempotency-Key` run through `IdempotencyService`, which stores canonical SHA-256 request hashes (`422` on payload mismatch), uses a 60-second `PROCESSING` lease with fenced compare-and-swap takeover for crash recovery, and commits the cached `2xx` response atomically inside the same database transaction as the business mutation.
- **Database-enforced invariants:** Financial math (`totalPrice = subtotal + serviceFee`, `Decimal(10, 2)`, integer-cent calculation) and seat ownership (`AVAILABLE` requires `currentBookingId IS NULL`; `HELD`/`BOOKED` requires `currentBookingId IS NOT NULL`) are enforced directly in PostgreSQL via `CHECK` constraints alongside `onDelete: Restrict` on financial relations and an append-only `BookingEvent` audit log.
- **Hardened authentication & RBAC:** JWT access tokens with `AuthGuard` + `RolesGuard` (`ATTENDEE`, `ORGANIZER`, `ADMIN`), bcrypt password hashing (12 rounds), login timing-leak mitigation (dummy bcrypt hash comparison to prevent email enumeration), and atomic single-use SHA-256 refresh token rotation.
- **Strict validation everywhere:** Zod v4 schemas validate HTTP bodies, params, query strings, and startup environment variables (`env.schema.ts` fails fast on boot).

For the full schema design and transaction invariants, see [backend/ARCHITECTURE.md](backend/ARCHITECTURE.md).

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Backend** | Node.js, TypeScript (strict ESM), NestJS 12, PostgreSQL 16, Prisma 7 (`@prisma/adapter-pg`), Zod v4, JWT, bcrypt, Helmet |
| **Frontend** | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4, Axios, Lucide React |
| **Testing & Tooling** | Vitest, Oxlint, ESLint, Prettier, Docker Compose |

---

## Repository Structure

```text
eventFlow/
├── backend/                  # NestJS + Prisma + PostgreSQL API
│   ├── prisma/               # Prisma schema & SQL migrations (incl. CHECK constraints)
│   ├── src/
│   │   ├── auth/             # JWT auth, atomic refresh rotation, AuthGuard & RolesGuard
│   │   ├── categories/       # Event categories CRUD
│   │   ├── venues/           # Venues CRUD & filtering
│   │   ├── events/           # Public catalog + organizer create/update/publish/cancel/delete
│   │   ├── seats/            # Auto-generated tiered seat grids & live seat map API
│   │   ├── holds/            # Concurrency-safe seat holds (POST/GET/DELETE /holds)
│   │   ├── idempotency/      # Transactional Idempotency-Key engine with lease recovery
│   │   ├── prisma/           # Global PrismaService + idempotent database seed
│   │   ├── config/           # Zod-validated environment config
│   │   └── common/           # ZodValidationPipe, UUID/pagination/idempotency DTOs
│   ├── docker-compose.yml    # Local PostgreSQL 16 container
│   ├── ARCHITECTURE.md       # Detailed schema, invariants, and phase checklist
│   └── README.md             # Backend setup, endpoints, and testing guide
└── frontend/                 # Next.js 15 web client
    ├── app/                  # Public pages, seat map, checkout, account & organizer dashboard
    ├── components/           # Feature UI components
    ├── lib/api/              # Axios client with JWT refresh + API modules (auth, catalog, events, seats)
    └── types/                # Shared TypeScript domain contracts
```

---

## Quick Start (Local Full Stack)

### Prerequisites
- Node.js 22+ and npm
- Docker & Docker Compose (for local PostgreSQL 16)

### 1. Start PostgreSQL & the Backend API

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

The API listens on `http://localhost:3001`.  
See [backend/README.md](backend/README.md) for the full endpoint reference, environment variables, and seeded accounts (`admin@eventflow.dev`, `organizer@eventflow.dev`, `attendee@eventflow.dev` — password: `Password123!`).

### 2. Start the Frontend

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`. The frontend defaults to `NEXT_PUBLIC_API_URL=http://localhost:3001`.

> **Frontend integration note:** Authentication, categories/venues, public event discovery, seat map loading, and organizer event management (create, edit, publish, cancel) are wired to the local NestJS API. Holds/checkout UI wiring and live backend hosting are in progress.

---

## Running Checks & Tests

```bash
# Backend
cd backend
npm test          # 14 Vitest unit test suites (mocked Prisma)
npm run lint      # Oxlint (type-aware)
npm run build     # NestJS production build

# Frontend
cd frontend
npm run lint
npm run typecheck
npm run build
```

---

## Roadmap

- [x] **Phase 1 — Scaffolding & Infra:** NestJS app, strict TypeScript, Zod validation & env schema, Docker Compose (PostgreSQL 16), global `PrismaModule`.
- [x] **Phase 2 — Database Schema & Migrations:** Full Prisma schema (`User`, `RefreshToken`, `Category`, `Venue`, `Event`, `TicketClass`, `Seat`, `Booking`, `BookingSeat`, `Payment`, `Ticket`, `Refund`, `BookingEvent`, `IdempotencyRecord`), SQL `CHECK` constraints, and idempotent seed script.
- [x] **Phase 3 — Auth & RBAC:** Registration, login with timing-leak mitigation, atomic SHA-256 refresh token rotation, logout, `/auth/me`, and role guards.
- [x] **Phase 4 — Events, Catalog & Seat Maps:** Categories/Venues CRUD, public event search/filter/pagination, live seat grid endpoint, organizer lifecycle management with `SELECT ... FOR UPDATE`, and frontend integration.
- [ ] **Phase 5 — Concurrency-Safe Holds & Expiry:**
  - [x] `POST /holds`, `GET /holds`, `GET /holds/:id`, `DELETE /holds/:id` with sorted `FOR UPDATE`, `FOR SHARE`, advisory locks, transactional `IdempotencyService`, and unit test coverage.
  - [ ] Redis + BullMQ delayed TTL expiry worker to automatically release expired `HELD` seats back to `AVAILABLE` *(currently expired holds report `EXPIRED` on `GET /holds/:id` and are released via `DELETE /holds/:id`)*.
- [ ] **Phase 6 — Checkout & Bookings:** `POST /bookings/:id/pay`, payment confirmation, ticket QR issuance, user booking history, and frontend checkout wiring.
- [ ] **Phase 7 — Real-Time Seat Updates:** Socket.IO gateway with per-event rooms broadcasting `seats:updated` on hold, confirm, and expiry.
- [ ] **Phase 8 — Integration Tests & Production Polish:** Real-PostgreSQL parallel concurrency & deadlock tests, idempotency replay/expiry integration tests, `/health` check, rate limiting, OpenAPI/Swagger docs, GitHub Actions CI, and live backend deployment.
