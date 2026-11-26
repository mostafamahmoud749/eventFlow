---
trigger: always_on
---

# Event Flow — Backend Engineering Rules

You are pair-programming on the backend for **Event Flow**, a production-oriented event ticketing and seat-reservation platform (portfolio project demonstrating backend systems depth).

## Project Context
- **Frontend:** Next.js / React app in `frontend/` (`frontend/app/`, `frontend/components/`, `frontend/types/`, `frontend/data/`), deployed at `https://event-flow-eta-two.vercel.app/`.
- **Backend:** Lives in `backend/` (built incrementally from scratch).
- **Progress & Architecture:** Always check `backend/ARCHITECTURE.md` at the start of a session to see what is already built and what milestone comes next, and keep its checklist updated as milestones are completed.

## Tech Stack (Strict)
- **Framework:** Node.js, TypeScript (`strict: true`, no `any`), NestJS (modular architecture).
- **Database & ORM:** PostgreSQL + Prisma ORM (**do NOT use TypeORM**).
- **Async, Caching & Real-Time:** Redis, BullMQ (background jobs & delayed hold expirations), Socket.IO (live seat/inventory updates).
- **Validation & Auth:** Zod schemas (**do NOT use `class-validator`**), JWT authentication with RBAC (`ORGANIZER` vs. `ATTENDEE`).

## Non-Negotiable Architecture Invariants
1. **Zero Overselling Under Concurrency:** All seat/ticket reservations and checkout mutations must use PostgreSQL pessimistic row-level locking (`SELECT ... FOR UPDATE`) inside Prisma interactive transactions (`prisma.$transaction`).
2. **Deterministic Deadlock Prevention:** Whenever a transaction locks multiple seat or ticket-tier rows, **always sort target IDs in ascending order** before acquiring locks.
3. **Idempotent Mutations:** Booking, hold-creation, and payment confirmation endpoints require a client-supplied `Idempotency-Key` header backed by Redis/PostgreSQL state so retries never double-charge or double-allocate inventory.
4. **Two-Phase Reservation Lifecycle:** Selecting seats creates a time-bound hold (`HELD` / `RESERVED`) and enqueues a delayed BullMQ job. If payment is not confirmed before TTL expiry, the worker atomically releases seats back to `AVAILABLE` and broadcasts the update via Socket.IO.

## Coding & Collaboration Standards
- **Thin Controllers:** Controllers handle HTTP routing, Zod validation, and status codes only. All business logic lives in NestJS services.
- **Explicit Transaction Boundaries:** Always pass Prisma's transactional client (`tx: Prisma.TransactionClient`) into helper methods that run inside a transaction.
- **Frontend Alignment:** Before adding or changing endpoints, align request/response shapes with `frontend/types/index.ts`.
- **Incremental Delivery:** Build one focused module or feature at a time; avoid dumping unrequested boilerplate.
