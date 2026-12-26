# EventFlow Backend

NestJS + TypeScript + PostgreSQL + Prisma API powering **EventFlow**, built around concurrency-safe seat reservations, deterministic deadlock prevention, transactional idempotency, and database-enforced financial invariants.

For deeper schema notes and design invariants, see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Core Engineering Highlights

1. **Pessimistic Locking & Deadlock Prevention ([`src/holds/holds.service.ts`](src/holds/holds.service.ts)):**
   - Deduplicates and sorts requested seat IDs ascending before locking (`ORDER BY id ASC FOR UPDATE`) inside `prisma.$transaction`.
   - Acquires `SELECT id FROM "Event" WHERE id = $1 FOR SHARE` before locking seats so an organizer cannot concurrently cancel or mutate an event mid-hold.
   - Acquires a transaction-scoped advisory lock (`pg_advisory_xact_lock(hashtextextended(...))`) to prevent parallel requests from bypassing the 10-seat per-user-per-event hold limit.
2. **Transactional Idempotency ([`src/idempotency/idempotency.service.ts`](src/idempotency/idempotency.service.ts)):**
   - Enforces `Idempotency-Key` on `POST /holds`, scoped to `(userId, key, endpoint)`.
   - Canonicalizes request payloads recursively and hashes with SHA-256 (`422 Unprocessable Entity` if reused with a different payload).
   - Uses a 60-second `PROCESSING` lease (`lockedUntil`) with fenced compare-and-swap takeover for crash recovery.
   - Commits the cached `2xx` response inside the same database transaction as the mutation; failed mutations roll back and delete the claim so callers can safely retry.
3. **Database-Level Invariants ([`prisma/migrations/`](prisma/migrations/)):**
   - `Booking_amounts_check`: enforces `subtotal >= 0`, `serviceFee >= 0`, and `totalPrice = subtotal + serviceFee` (`Decimal(10, 2)`, default currency `EGP`, 5% service fee computed in integer cents).
   - `Seat_status_booking_check`: enforces `AVAILABLE` ↔ `currentBookingId IS NULL` and `HELD`/`BOOKED` ↔ `currentBookingId IS NOT NULL`.
   - `onDelete: Restrict` on financial/catalog links and an append-only `BookingEvent` audit trail.
4. **Hardened Auth & RBAC ([`src/auth/`](src/auth/)):**
   - `bcrypt` password hashing (12 rounds) and login timing-leak mitigation (dummy bcrypt comparison when the email does not exist to prevent email enumeration).
   - Atomic single-use SHA-256 refresh token rotation inside a database transaction (`POST /auth/refresh`).
   - `AuthGuard` + `RolesGuard` supporting `ATTENDEE`, `ORGANIZER`, and `ADMIN`.

---

## Local Setup

### Prerequisites
- Node.js 22+ and npm
- Docker & Docker Compose

### Steps

```bash
# 1. Configure environment
cp .env.example .env

# 2. Start PostgreSQL 16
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

The server starts on `http://localhost:3001` (validated via [`src/config/env.schema.ts`](src/config/env.schema.ts)).

### Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | `development` \| `production` \| `test` |
| `PORT` | No | `3001` | HTTP server port |
| `DATABASE_URL` | **Yes** | — | PostgreSQL connection string |
| `CORS_ORIGIN` | No | `http://localhost:3000` | Comma-separated allowed CORS origins |
| `JWT_SECRET` | **Yes** | — | JWT signing secret (minimum 32 characters) |
| `JWT_EXPIRES_IN_SECONDS` | No | `3600` | Access token TTL in seconds |
| `REFRESH_TOKEN_EXPIRES_IN_SECONDS` | No | `604800` | Refresh token TTL in seconds (7 days) |

### Seeded Local Accounts

`npm run db:seed` is idempotent and creates sample categories, Cairo venues, published/draft events, seat grids, confirmed bookings, and accounts (all with password `Password123!`):

| Role | Email |
| --- | --- |
| `ADMIN` | `admin@eventflow.dev` |
| `ORGANIZER` | `organizer@eventflow.dev` |
| `ATTENDEE` | `attendee@eventflow.dev` |

---

## Implemented API Endpoints

### Auth
| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `POST` | `/auth/register` | Public | Registers `ATTENDEE` or `ORGANIZER`, returns tokens + user |
| `POST` | `/auth/login` | Public | `200 OK`; dummy-hash check mitigates user enumeration |
| `POST` | `/auth/refresh` | Public | `200 OK`; atomic single-use SHA-256 refresh token rotation |
| `POST` | `/auth/logout` | Public | `204 No Content`; revokes refresh token hash |
| `GET` | `/auth/me` | Authenticated | Returns current user profile |

### Categories & Venues
| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `GET` | `/categories` | Public | List all categories |
| `POST` | `/categories` | `ADMIN` | Create a category |
| `DELETE` | `/categories/:id` | `ADMIN` | `204 No Content`; restricted if referenced by events |
| `GET` | `/venues` | Public | List venues with optional filters |
| `GET` | `/venues/:id` | Public | Venue detail |
| `POST` | `/venues` | `ADMIN` | Create a venue |
| `PATCH` | `/venues/:id` | `ADMIN` | Update a venue |
| `DELETE` | `/venues/:id` | `ADMIN` | `204 No Content`; restricted if referenced by events |

### Events & Seat Maps
| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `GET` | `/events` | Public | Published events with search, category, date, price, city/area, accessibility, sort & pagination |
| `GET` | `/events/:idOrSlug` | Public | Published event detail by UUID or slug |
| `GET` | `/events/:eventId/seats` | Public | Live seat grid, ticket classes, and seat counts by UUID or slug |
| `GET` | `/events/manage` | `ORGANIZER` \| `ADMIN` | Organizer's own events (all events for `ADMIN`) |
| `GET` | `/events/manage/:id` | `ORGANIZER` \| `ADMIN` | Event detail + `seatSummary` |
| `POST` | `/events` | `ORGANIZER` \| `ADMIN` | Creates `DRAFT` event, `Standard`/`VIP` ticket classes, and seat grid |
| `PATCH` | `/events/:id` | `ORGANIZER` \| `ADMIN` | Updates event under `SELECT ... FOR UPDATE`; seat layout & prices can only be changed while `DRAFT` |
| `PATCH` | `/events/:id/publish` | `ORGANIZER` \| `ADMIN` | Transitions `DRAFT` → `PUBLISHED` (requires future `startsAt`, venue, and description) |
| `PATCH` | `/events/:id/cancel` | `ORGANIZER` \| `ADMIN` | Transitions `PUBLISHED` → `CANCELLED` |
| `DELETE` | `/events/:id` | `ORGANIZER` \| `ADMIN` | `204 No Content`; only `DRAFT` events can be deleted |

### Seat Holds
| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `POST` | `/holds` | Authenticated | Requires `Idempotency-Key` header; locks seats (10-min TTL, max 10 seats per hold & per user/event) |
| `GET` | `/holds` | Authenticated | Lists active `PENDING` holds for the current user (optional `?eventId=`) |
| `GET` | `/holds/:id` | Authenticated | Hold detail (returns `EXPIRED` on read if `expiresAt` has passed) |
| `DELETE` | `/holds/:id` | Authenticated | `204 No Content`; transactionally releases `HELD` seats back to `AVAILABLE` |

---

## Scripts & Testing

```bash
npm test              # Run 14 Vitest unit test suites (mocked Prisma)
npm run test:watch    # Vitest in watch mode
npm run test:cov      # Unit test coverage report
npm run lint          # Type-aware Oxlint check
npm run build         # Compile NestJS app to dist/
npm run db:studio     # Open Prisma Studio
```

### Current Known Gaps (Tracked in Roadmap)
- **Delayed hold expiration:** Redis + BullMQ delayed TTL jobs are next in Phase 5. Until that worker is wired, expired `PENDING` holds are surfaced as `EXPIRED` on `GET /holds/:id`, while their `Seat` rows remain `HELD` until released with `DELETE /holds/:id`.
- **Checkout, payments & real-time updates:** Phases 6–7 (`POST /bookings/:id/pay`, ticket issuance, Socket.IO `seats:updated` broadcasts) are not implemented yet.
- **Integration & concurrency tests:** Current tests are unit tests with mocked Prisma; real-PostgreSQL parallel hold-race, deadlock, idempotency replay, and expiry integration tests are scheduled for Phase 8 along with `/health`, rate limiting, and OpenAPI/Swagger docs.
