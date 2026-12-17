# Event Flow — Backend Architecture & Progress

## Overview
Production-oriented NestJS backend for **Event Flow**, focused on concurrency-safe seat reservations, deterministic deadlock prevention, idempotent mutations, delayed TTL hold expiry, and real-time seat-map updates.

## Frontend Domain Alignment (`frontend/types/index.ts`)
- **Aligned (Phases 3–4):** `AuthUser` / `AuthResponse`, `Category`, `Venue`, `TicketClass`, `Event` (UUID/slug, ISO datetimes `doorsAt`/`startsAt`/`endsAt`, `rows`, `columns`, `minPrice`, `accessible`, `status: DRAFT | PUBLISHED | CANCELLED`, nested `category`/`venue`/`organizer`/`ticketClasses`), `OrganizerEventDetail` (+ `seatSummary`), and `EventSeatsResponse` / `Seat` (`id`, `row`, `number`, `label`, `ticketClassId`, `tier`, `price`, `status: AVAILABLE | HELD | BOOKED`).
- **Pending integration (Phases 5–6):** `SeatHold` (`eventId`, `seats`, `expiresAt`) and `Booking` (`subtotal`, 5% `serviceFee`, `totalPrice`, `attendeeName`, `attendeeEmail`, `seats`, `tickets`).

## Database Schema (`prisma/schema.prisma`)
- **Roles:** `ATTENDEE | ORGANIZER | ADMIN`.
- **Catalog:** `User`, `RefreshToken` (`tokenHash` unique, `expiresAt`), `Category`, `Venue` (address fields inlined: `street?`, `area?`, `city`, `country`), `Event` (`slug`, `doorsAt?`, `startsAt`, `endsAt?`, `rows`, `columns`, `minPrice`, `accessible`, `status`), `TicketClass` (tiered pricing, e.g. `Standard` / `VIP`, `@@unique([eventId, name])`).
- **Seat:** `status` (`AVAILABLE | HELD | BOOKED`), required `ticketClassId`, and `currentBookingId?` — the booking that currently owns the seat (source of truth for hold ownership; the hold deadline is read from `currentBooking.expiresAt`). `@@unique([eventId, row, number])`. Enforced in SQL via `Seat_status_booking_check` (`AVAILABLE` ↔ `currentBookingId IS NULL`, `HELD`/`BOOKED` ↔ `currentBookingId IS NOT NULL`).
- **Booking (= the hold):** A `PENDING` booking *is* the seat hold (no separate `SeatHold` model). Fields: `subtotal`, `serviceFee` (5% platform fee), `totalPrice` (`subtotal + serviceFee`, enforced in SQL via `Booking_amounts_check`), `currency`, `status` (`PENDING | CONFIRMED | CANCELLED | EXPIRED`), `expiresAt`, `attendeeName`, `attendeeEmail` (defaulted from the authenticated `User` on `POST /holds`, updatable at Phase 6 checkout), `idempotencyKey` (`@@unique([userId, idempotencyKey])` as a DB-level safety net).
- **BookingSeat:** Booking ↔ Seat mapping with `unitPrice` snapshot, `@@unique([bookingId, seatId])` (not unique on `seatId` alone so expired/cancelled bookings don't block re-booking).
- **Payment:** `1:N` with `Booking` (allows retry after a failed card); at most one `SUCCESS` per booking enforced in-transaction (+ partial unique index in Phase 6 migration SQL).
- **Ticket:** One per `BookingSeat`, unique `qrCode`, `checkedInAt?`.
- **Refund / BookingEvent:** Refunds per payment (`RefundStatus` enum); append-only booking audit log (`BookingEventAction` enum + `metadata` JSON).
- **IdempotencyRecord:** Primary idempotency mechanism — `@@unique([userId, key, endpoint])`, `requestHash` (detects key reuse with a different payload → 422), `status` (`PROCESSING | COMPLETED`; `FAILED` enum value unused), `lockedUntil` (short processing lease for crash recovery), cached `statusCode` + `responseBody` for replay, `expiresAt` for cleanup. Only successful (2xx) responses are cached: if the handler throws (e.g., 409 seat taken, 400 event not published), the transaction rolls back and the `PROCESSING` claim is deleted so the client can retry with the same key once conditions change without replaying stale errors.
- **Money:** All amounts are `Decimal(10, 2)`, default currency `EGP`.
- **Delete rules:** Financial/booking relations and event catalog links (`Event → Category / Venue / User`) use `onDelete: Restrict`. `Seat → TicketClass` uses `NoAction` so event deletion cascades cleanly.

## Core Invariants
1. **Pessimistic Locking:** `SELECT ... FOR UPDATE` on seat rows inside `prisma.$transaction`.
2. **Deadlock Prevention:** Sort seat IDs ascending before locking (`[...seatIds].sort()`).
3. **Idempotency:** `Idempotency-Key` header persisted in `IdempotencyRecord` (optionally fronted by Redis) for hold creation, payment confirmation, and hold release.
4. **Two-Phase Holds:**
   - `AVAILABLE` → `HELD`: creates a `PENDING` `Booking` with `expiresAt` (10 min), defaults `attendeeName`/`attendeeEmail` from the authenticated `User`, snapshots `subtotal`, 5% `serviceFee`, and `totalPrice`, sets `Seat.currentBookingId`, and schedules a delayed BullMQ expiry job.
   - `HELD` → `BOOKED` on successful payment: `Booking` → `CONFIRMED` (updating `attendeeName`/`attendeeEmail` if provided at checkout), `Payment` → `SUCCESS`, `Ticket`s issued; the expiry job becomes a no-op.
   - `HELD` → `AVAILABLE` on TTL expiry: the BullMQ worker locks the `Booking` row, verifies it is still `PENDING`, marks it `EXPIRED`, releases only seats whose `currentBookingId` matches (so stale jobs never release seats re-held by a newer booking), and emits a Socket.IO event to the `event:<eventId>` room.

## Implementation Roadmap & Status
- [x] **Phase 1 — Scaffolding & Infra:** NestJS app in `backend/`, strict TS, Zod validation pipe, Zod-validated `ConfigModule`, Docker Compose (PostgreSQL; Redis to be added in Phase 5), global `PrismaModule`.
- [x] **Phase 2 — Database Schema & Migrations:** Prisma schema (`User`, `RefreshToken`, `Category`, `Venue`, `Event`, `TicketClass`, `Seat`, `Booking`, `BookingSeat`, `Payment`, `Ticket`, `Refund`, `BookingEvent`, `IdempotencyRecord`) + migrations applied including `Booking` fee breakdown (`subtotal`, `serviceFee`, `totalPrice`) and SQL `CHECK` constraints (`Booking_amounts_check`, `Seat_status_booking_check`; `Payment` partial unique index deferred to Phase 6).
- [x] **Phase 3 — Auth & RBAC:** `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh` (atomic SHA-256 refresh token rotation), `POST /auth/logout`, `GET /auth/me`, JWT `AuthGuard`, `RolesGuard`, `@Roles()`, and `@CurrentUser()` (auth tests deferred to testing phase).
- [x] **Phase 4 — Events & Seat Map API:** Categories & Venues CRUD, public event listing/detail (filtering, sorting, pagination) + live seat grid (`GET /events/:eventId/seats`), organizer event management (`GET /events/manage`, create/update/publish/cancel/delete with `SELECT ... FOR UPDATE` row locks and auto-generated/regenerated seat grids), idempotent Prisma seed (with backed confirmed bookings and zero orphaned holds), and full frontend integration.
- [ ] **Phase 5 — Concurrency-Safe Holds & Expiry:** `POST /holds` with sorted `SELECT ... FOR UPDATE`, `Idempotency-Key`, BullMQ delayed expiry worker, and manual hold release.
- [ ] **Phase 6 — Checkout & Bookings:** `POST /bookings/:id/pay` (confirm hold → `BOOKED`, issue tickets) with idempotency and transactional checks, user booking history.
- [ ] **Phase 7 — Real-Time Seat Updates:** Socket.IO gateway with per-event rooms broadcasting `seats:updated` on hold, confirm, and expiry.
- [ ] **Phase 8 — Verification & Portfolio Polish:** Concurrency integration tests (parallel hold race → 0 oversells, 0 deadlocks), idempotency replay tests, expiry tests, OpenAPI/Swagger docs, and backend `README.md`.
