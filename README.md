# EventFlow

A ticketing platform where many people try to grab the same seats at the same time. Pick seats, get a 10-minute hold, pay with Stripe, get QR tickets. Everyone watching the seat map sees changes live.

The backend exists to answer one question: **how do you guarantee a seat is never sold twice when hundreds of requests race for it?**

**Live demo:** https://event-flow-eta-two.vercel.app/ · **Stack:** NestJS, TypeScript, PostgreSQL, Prisma, Redis, BullMQ, Socket.IO, Stripe · Next.js frontend

---

## Architecture

```mermaid
flowchart LR
    Browser["Next.js frontend"] -- REST --> API["NestJS API"]
    API -- "Socket.IO seat updates" --> Browser
    API -- "transactions + row locks" --> PG[("PostgreSQL")]
    API -- "delayed expiry jobs, rate limits, socket fan-out" --> Redis[("Redis")]
    Redis -- "expire-hold job" --> Worker["BullMQ worker (in API)"]
    Worker --> PG
    Stripe -- "signed webhook" --> API
```

A seat moves through this lifecycle:

```mermaid
stateDiagram-v2
    AVAILABLE --> HELD: POST /holds
    HELD --> AVAILABLE: user releases / TTL expires
    HELD --> BOOKED: Stripe payment_intent.succeeded
```

---

## Key design decisions

**1. Pessimistic row locks, always taken in sorted order.**
`POST /holds` runs `SELECT ... FOR UPDATE` on the requested seats inside one transaction, with seat IDs sorted first ([holds.service.ts](backend/src/holds/holds.service.ts)).
*Why:* during a ticket drop most requests fight over the same few rows. With optimistic locking or `SERIALIZABLE`, most of them would fail and retry, which wastes work exactly when load peaks. Locking in a fixed order means two requests for overlapping seats can never wait on each other in a cycle, so deadlocks are avoided by design rather than retried. *Trade-off:* requests queue on hot rows, so the transaction is kept short and does no network I/O.

**2. An advisory lock for the "max 10 seats per user" rule.**
*Why:* row locks only protect rows that already exist. Two parallel requests from the same user for *different* seats would each count 0 held seats and both succeed (write skew). `pg_advisory_xact_lock(user, event)` makes those two requests run one after the other, and Postgres releases the lock automatically at commit.

**3. The idempotency record is committed in the same transaction as the hold.**
*Why:* if the response were cached in Redis after the commit, a crash between the two steps would let a client retry and create a second hold. Storing the key, request hash and response in Postgres in the same transaction means a retry either replays the stored response or finds nothing at all. Reusing a key with a different body returns `422`.

**4. Hold expiry is a delayed job plus a sweeper, and both are safe to run twice.**
A BullMQ job fires when the TTL ends. A periodic sweeper catches any job that was lost. Expiry locks the booking and re-checks its status before releasing seats, so a duplicate job, or a race with a late Stripe webhook, does nothing harmful. If payment arrives after the hold has expired, the webhook refunds it automatically. Socket.IO updates are sent only *after* commit, so clients never see a change that later rolls back.

More depth (schema, DB constraints, phase history): [backend/ARCHITECTURE.md](backend/ARCHITECTURE.md).

---

## How it's verified

- **E2E tests against real Postgres + Redis**, run in [CI](.github/workflows/ci.yml). These include 24 users racing for 20 seats in shuffled order, duplicate idempotency keys in flight at once, and expiry racing the Stripe webhook. Each test asserts zero overselling and zero deadlocks.
- **Load tests** ([backend/loadtest](backend/loadtest/README.md)) run on a container capped at 1 vCPU / 512 MB. After every run, a script checks the database for double-booked seats, orphaned holds and broken totals. The realistic journey ran with 0 errors, 0 deadlocks and all invariants passing, up to roughly 220 req/s on Node 22 (~630 req/s on Bun). I haven't yet profiled why Node saturates earlier; see the load-test README for caveats.

---

## Run it locally

Requires Node 22+ and Docker.

```bash
# Backend: Postgres + Redis + API on :3001
cd backend
cp .env.example .env
docker compose up -d
npm install && npm run db:generate
npx prisma migrate deploy && npm run db:seed
npm run start:dev

# Frontend on :3000 (second terminal)
cd frontend
cp .env.example .env.local
npm install && npm run dev
```

Log in as `attendee@eventflow.dev` or `organizer@eventflow.dev` (password `Password123!`). API docs are at http://localhost:3001/docs.

Tests: `npm test` (unit) and `npm run test:e2e` (needs `docker compose up -d`) in `backend/`.

Backend setup details, env vars and the endpoint list: [backend/README.md](backend/README.md).
