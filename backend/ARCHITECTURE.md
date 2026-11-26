# Event Flow — Backend Architecture & Progress

## Overview
Production-oriented NestJS backend for **Event Flow**, focused on concurrency-safe seat reservations, deterministic deadlock prevention, idempotent mutations, delayed TTL hold expiry, and real-time seat-map updates.

## Frontend Domain Alignment (`frontend/types/index.ts`)
The Next.js frontend currently models:
- **Event:** `id` (slug/UUID), `title`, `description`, `category` (`Music | Sports | Arts | Theatre | Workshops`), `date`, `doors`, `time`, `endTime`, `venue`, `area`, `city`, `image`, `organizer`, `price`, `vipPrice`, `rows`, `columns`, `status` (`Published | Draft`), `accessible`.
- **Seat:** `id`, `row`, `number`, `tier` (`VIP | Standard`), `price`, `status` (`available | sold | held`).
- **SeatHold:** `eventId`, `seats`, `expiresAt`.
- **Booking:** `id`, `eventId`, `seats`, `total`, `name`, `email`.
- **User:** `name`, `email`, `city`, `notifications` (+ backend `passwordHash`, `role: ORGANIZER | ATTENDEE`).

## Core Invariants
1. **Pessimistic Locking:** `SELECT ... FOR UPDATE` on seat rows inside `prisma.$transaction`.
2. **Deadlock Prevention:** Sort seat IDs ascending before locking (`[...seatIds].sort()`).
3. **Idempotency:** `Idempotency-Key` header persisted in Redis/PostgreSQL for hold and booking confirmation mutations.
4. **Two-Phase Holds:**
   - `AVAILABLE` → `HELD` (creates `SeatHold` with `expiresAt` + schedules delayed BullMQ expiry job).
   - `HELD` → `SOLD` on confirmed checkout (cancels/no-ops expiry job, creates `Booking`).
   - `HELD` → `AVAILABLE` on TTL expiry (BullMQ worker atomically releases seats and emits Socket.IO event to `event:<eventId>` room).

## Implementation Roadmap & Status
- [ ] **Phase 1 — Scaffolding & Infra:** NestJS app in `backend/`, strict TS, Zod validation pipe, Docker Compose (PostgreSQL + Redis), Prisma setup.
- [ ] **Phase 2 — Database Schema & Seeding:** Prisma schema (`User`, `Event`, `Seat`, `SeatHold`, `Booking`, `IdempotencyRecord`), initial migration, and seed script mirroring `frontend/data/events.ts`.
- [ ] **Phase 3 — Auth & RBAC:** Register/login, JWT strategy, `ORGANIZER` vs. `ATTENDEE` guards, `/auth/me`.
- [ ] **Phase 4 — Events & Seat Map API:** Public event listing/detail + seat grid, organizer event creation/publishing (auto-generating seat grid from `rows × columns`).
- [ ] **Phase 5 — Concurrency-Safe Holds & Expiry:** `POST /holds` with sorted `SELECT ... FOR UPDATE`, `Idempotency-Key`, BullMQ delayed expiry worker, and manual hold release.
- [ ] **Phase 6 — Checkout & Bookings:** `POST /bookings` (confirm hold → `SOLD`) with idempotency and transactional checks, user booking history.
- [ ] **Phase 7 — Real-Time Seat Updates:** Socket.IO gateway with per-event rooms broadcasting `seats:updated` on hold, confirm, and expiry.
- [ ] **Phase 8 — Verification & Portfolio Polish:** Concurrency integration tests (parallel hold race → 0 oversells, 0 deadlocks), idempotency replay tests, expiry tests, OpenAPI/Swagger docs, and backend `README.md`.
