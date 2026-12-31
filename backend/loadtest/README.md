# EventFlow Load-Testing Suite

Reproducible, resource-constrained load and concurrency testing suite for the EventFlow backend. Runs against an isolated Docker Compose stack with zero changes to production application code (`backend/src/` and `frontend/` remain untouched).

## Constrained Container Limits

Defined in [`docker-compose.loadtest.yml`](../docker-compose.loadtest.yml) (isolated Compose project `eventflow-loadtest`, dedicated volumes, non-conflicting host ports):

| Service | Image / Target | CPU Limit | RAM Limit | Host Port | Notes |
| --- | --- | --- | --- | --- | --- |
| `api` | `./Dockerfile` (`runner`) | `1.0` CPU | `512 MB` | `3002 -> 3001` | `oven/bun:1-slim`, `NODE_ENV=production`, `SWAGGER_ENABLED=false` |
| `postgres` | `postgres:16-alpine` | `2.0` CPU | `1 GB` | `5433 -> 5432` | `max_connections=100`, verbose error logging |
| `redis` | `redis:7-alpine` | `0.5` CPU | `256 MB` | `6380 -> 6379` | `--appendonly yes --maxmemory-policy noeviction` |
| `migrator` | `./Dockerfile` (`migrator`) | — | — | — | Runs `prisma migrate deploy` via Bun before `api` starts |

## Verified Single-Node Benchmarks (`journey`: Node 22 vs. Bun 1.5)

Measured locally under identical [`docker-compose.loadtest.yml`](../docker-compose.loadtest.yml) limits (`api`: `1.0` CPU / `512 MB` RAM, `postgres`: `2.0` CPU / `1 GB` RAM, `redis`: `0.5` CPU / `256 MB` RAM) with `DURATION=5m`, `THINK_TIME_SCALE=1`, and zero application-logic changes. Every passing run recorded **`100%` checks**, **`0` errors**, **`0` deadlocks**, and **`10/10` SQL invariants PASS**.

Switching the production container from `node:22-alpine` to `oven/bun:1-slim` (Bun 1.5) delivered **3.08× max passing VUs** (`260 → 800 VUs`) and **2.91× sustained throughput** (`217.9 → 634.2 req/s`) on identical `1.0 CPU / 512 MB` hardware:

| Metric | Node 22 — `260 VUs` (Max) | Bun 1.5 — `260 VUs` (Same Load) | Bun 1.5 — `800 VUs` (Max) | Threshold |
| --- | --- | --- | --- | --- |
| **Container Image** | `node:22-alpine` | `oven/bun:1-slim` | `oven/bun:1-slim` | — |
| **Throughput** | **`217.9 req/s`** | **`515.7 req/s`** (**2.37×**) | **`634.2 req/s`** (**2.91×**) | — |
| **Total Requests / Journeys** | `65,960` / `7,443` | `155,632` / `17,596` | `192,674` / `21,474` | — |
| **Checks Passed** | **`100%`** | **`100%`** | **`100%`** | `> 99%` |
| **HTTP `5xx` / Failed / Transport / `429`** | **`0`** / **`0.00%`** / **`0`** / **`0`** | **`0`** / **`0.00%`** / **`0`** / **`0`** | **`0`** / **`0.00%`** / **`0`** / **`0`** | `0` / `< 1%` |
| **Holds Created & Released** | `2,871` (`444` clean `409`s) | `6,686` | `7,486` (`4,424` clean `409`s) | — |
| **Idempotent Replays / Mismatches** | `859` / **`0`** | `1,997` / **`0`** | `2,224` / **`0`** | `0` mismatches |
| **Overall Latency (`http_req_duration`)** | `p50 = 499ms` \| **`p95 = 1,438ms`** | `p50 = 6.0ms` \| **`p95 = 65.9ms`** (**22× lower**) | `p50 = 601ms` \| **`p95 = 1,492ms`** | `p95 < 1,500ms` |
| **Seat Map (`GET /events/:id/seats`)** | **`p95 = 1,182ms`** | **`p95 = 54.8ms`** | **`p95 = 910ms`** | `p95 < 1,500ms` |
| **Hold Creation (`POST /holds`)** | **`p95 = 1,309ms`** | **`p95 = 129.2ms`** | **`p95 = 1,283ms`** | `p95 < 2,000ms` |
| **Post-Run SQL & Deadlock Invariants** | **10/10 PASS** (`0` deadlocks) | **10/10 PASS** (`0` deadlocks) | **10/10 PASS** (`0` deadlocks) | All pass |
| **Verdict** | **PASS (Node 22 ceiling)** | **PASS (2.37× RPS, 22× lower p95)** | **PASS (3.08× VUs, 2.91× RPS)** | All pass |

### Ceiling & Runtime Notes
- **Sustained 5-minute ceilings (`1.0 CPU / 512 MB`):**
  - **Node 22 (`node:22-alpine`):** Max passing **`260 VUs`** (`217.9 req/s`, `p95 = 1,438ms`). Stepping up to `275 VUs` (5m) breached `< 1,500ms` at `p95 = 1,598ms`.
  - **Bun 1.5 (`oven/bun:1-slim`):** Passed `700 VUs` (5m) at `640.4 req/s` (`p95 = 1,178ms`) and maxed out passing at **`800 VUs`** (5m, `634.2 req/s`, `p95 = 1,492ms`). At `850 VUs` (90s), overall `p95` breached `< 1,500ms` at `1,837ms` while maintaining `0` errors.
- **Why Bun 1.5 scales ~3× further on 1 vCPU:** Under a `1.0` vCPU cap, Node 22 saturated CPU around `~218 req/s` across HTTP/Express request handling, JSON serialization, Zod validation, and JS PostgreSQL/Redis drivers. Bun 1.5's native Zig `node:http` engine and JavaScriptCore (JSC) pushed `~634 req/s` on the same container budget before saturating.
- **Production vs. CI runtime split:** The production container runs on `oven/bun:1-slim` (with `Stripe.webhooks.constructEventAsync` for cross-runtime WebCrypto compatibility), while GitHub Actions CI unit and live E2E tests continue running on Node 22.

> **Methodology note:** Local Docker bridge networking has ~0.2ms API ↔ Postgres/Redis RTT, so these numbers represent single-container compute/locking capacity under constrained CPU/RAM; over remote cloud DB RTT (5–15ms), expect higher lock hold times and lower single-node RPS.

## Quick Start (Run From `backend/`)

All commands below are run from the `backend/` directory using `./loadtest/run.sh`:

```bash
cd backend
```

### 1. Whole-Platform Realistic Journey (`journey`)
Multi-persona traffic with ramp-up, steady state, and ramp-down (`~90%` attendees browsing catalog, opening event + seat maps, checking `/auth/me`, then splitting across ~45% seat shoppers with hold/retry/idempotent-replay/release, ~35% returning ticket holders viewing confirmed bookings, and ~20% window shoppers; `~10%` organizers viewing `/events/manage`, `/events/manage/:id`, and `/bookings/manage`).

```bash
# Default (50 VUs, 60s)
./loadtest/run.sh journey

# Custom user count & duration
VUS=200 DURATION=60s ./loadtest/run.sh journey

# Max-stress mode (no think-time pauses)
VUS=100 DURATION=45s THINK_TIME_SCALE=0 ./loadtest/run.sh journey
```

### 2. High-Contention Ticket-Drop Stampede (`stampede`)
Coordinated simultaneous burst of `VUS` attendees targeting a single limited-seat event (`STAMPEDE_SEATS`, default `50`), picking 2–3 overlapping front-row seats in scrambled order to stress PostgreSQL deadlock-free `ORDER BY id ASC FOR UPDATE`. Twenty percent of VUs also send simultaneous duplicate `POST /holds` requests with the exact same `Idempotency-Key` and payload to stress in-flight lease conflicts (`409`) and post-commit idempotent replays (`201`).

```bash
# Default (100 VUs competing for 50 seats)
./loadtest/run.sh stampede

# Custom burst size & seat pool
VUS=150 STAMPEDE_SEATS=50 ./loadtest/run.sh stampede
```

### 3. Auth Lifecycle & Atomic Refresh Rotation (`auth`)
Exercises `POST /auth/register` → `GET /auth/me` → `POST /auth/refresh` (verifies rotation AND asserts replaying the spent refresh token returns `401`) → `POST /auth/login` → `POST /auth/logout` with per-iteration synthetic `X-Forwarded-For` IPs.

```bash
# Default (10 VUs, 30s)
./loadtest/run.sh auth

# Custom concurrency (note: bcrypt cost 12 is CPU-intensive on 1 vCPU)
VUS=15 DURATION=30s ./loadtest/run.sh auth
```

### 4. Concurrent Socket.IO `/seats` Spectators (`realtime`)
Connects `USERS` concurrent `socket.io-client` WebSocket viewers to `/seats`, joins `stampedeEvent` and `journeyEvents` rooms via `event:join` (asserting `{ ok: true }`), validates incoming `seats:updated` broadcasts (including room isolation), tracks connect/join latencies, and leaves cleanly via `event:leave`.

```bash
# Default (50 spectators, 30s)
./loadtest/run.sh realtime

# Custom spectator count & duration
USERS=100 DURATION=30 ./loadtest/run.sh realtime

# Focus all spectators on a single target group (all | stampede | journey | <eventId>)
TARGET_EVENT=stampede USERS=100 DURATION=30 ./loadtest/run.sh realtime
```

### 5. Run Full Suite Sequentially (`all`)

```bash
./loadtest/run.sh all
```

## Watching Live `seats:updated` Broadcasts Under Load (`realtime` + `stampede` / `journey`)

Run Socket.IO spectators concurrently while a write-heavy HTTP scenario mutates seats so you can observe real-time `HELD` and `AVAILABLE` broadcasts flowing through the Socket.IO Redis adapter:

```bash
# Terminal 1: boot stack, seed clean state, and hold 100 spectators connected for 40s
KEEP_UP=1 USERS=100 DURATION=40 ./loadtest/run.sh realtime

# Terminal 2 (once Terminal 1 logs "connected=... joined=... — listening"):
# Fire the ticket-drop stampede against the same running stack without resetting DB/Redis
SKIP_SETUP=1 KEEP_UP=1 VUS=100 ./loadtest/run.sh stampede

# Or run the realistic journey to see both HELD and AVAILABLE broadcasts in real time:
SKIP_SETUP=1 KEEP_UP=1 VUS=50 DURATION=25s ./loadtest/run.sh journey

# When finished, tear down the isolated loadtest stack and ephemeral volumes:
docker compose -f docker-compose.loadtest.yml down -v
```

## Configurable Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `VUS` | `journey`: `50`, `stampede`: `100`, `auth`: `10` | Concurrent virtual users (also accepted by `realtime`) |
| `USERS` | `50` (`realtime`), min `100` seeded | Concurrent spectators for `realtime` and minimum seeded attendees |
| `DURATION` | `journey`: `60s`, `stampede`: `30s`, `auth`: `30s`, `realtime`: `30` | Test duration (`60s`, `2m`, or seconds) |
| `STAMPEDE_SEATS` | `50` | Available seat count on `stampedeEvent` |
| `JOURNEY_EVENTS` | `6` | Number of 100-seat published events seeded for `journey` |
| `THINK_TIME_SCALE` | `1` | Pacing multiplier for k6 think times (`0` disables pauses for max stress) |
| `TARGET_EVENT` | `all` | `realtime` room target: `all` (50% stampede / 50% journey), `stampede`, `journey`, or UUID |
| `KEEP_UP` | `0` | Set `1` to keep the Docker loadtest stack running after completion |
| `SKIP_BUILD` | `0` | Set `1` to reuse existing loadtest Docker images |
| `SKIP_SETUP` | `0` | Set `1` to skip DB reset & Redis flush (for concurrent runs against the same state) |
| `USE_LOCAL_K6` | `0` | Set `1` to use a locally installed `k6` binary instead of `grafana/k6:latest` |
| `BASE_URL` | `http://api:3001` (k6 in Docker) / `http://127.0.0.1:3002` (host) | API base URL override |
| `FIXTURES_PATH` | `/scripts/.fixtures.json` (k6) / `backend/loadtest/.fixtures.json` (host) | Path to generated fixture file |

## Rate Limiting & Realistic Client Identity

The EventFlow API runs with `app.set('trust proxy', 1)` and Redis Lua fixed-window throttling (`100 req/60s` default, `30/60s` on `POST /holds`, `5/60s` on `POST /auth/register`, `10/60s` on `POST /auth/login`, `20/60s` on `POST /auth/refresh`).

Rather than disabling or loosening throttling, [`lib/common.js`](./lib/common.js) assigns each `(VU, iteration)` session a unique RFC 1918 `X-Forwarded-For` address (`10.a.b.c`) and reuses it across every request in that session. Every virtual user therefore exercises the real Redis Lua rate limiter independently—just like distinct clients on the internet—without collapsing onto one localhost IP.

## Why Stripe Payment Intent Calls Are Excluded

Offline load scenarios intentionally do **not** call `POST /bookings/:id/payment-intent` because that endpoint makes live network requests to Stripe's external API (`PaymentService`), and we do not mock Stripe inside production application code. Checkout payment-intent idempotency, HMAC-signed Stripe webhooks, failed-card retries, late-payment auto-refunds, and `expireHold` vs. webhook concurrency races are already covered end-to-end in [`test/bookings.e2e-spec.ts`](../test/bookings.e2e-spec.ts) and [`test/concurrency.e2e-spec.ts`](../test/concurrency.e2e-spec.ts).

## Post-Run Invariant Verification (`verify-invariants.mjs`)

After every HTTP scenario (`stampede`, `journey`, `auth`), `run.sh` automatically runs [`verify-invariants.mjs`](./verify-invariants.mjs) against the loadtest PostgreSQL instance and container logs, failing with a non-zero exit code if any invariant is broken:

1. **Zero overselling / double-allocation:** 0 seats referenced by more than one active (`PENDING` or `CONFIRMED`) booking.
2. **Ownership consistency:** Every active `BookingSeat` row matches `Seat.currentBookingId` and expected seat status (`PENDING -> HELD`, `CONFIRMED -> BOOKED`).
3. **Zero orphaned seat states:** 0 `HELD`/`BOOKED` seats with `currentBookingId IS NULL`, and 0 `AVAILABLE` seats with `currentBookingId IS NOT NULL`.
4. **Booking-status alignment:** Every `HELD` seat points to a `PENDING` booking; every `BOOKED` seat points to a `CONFIRMED` booking.
5. **Per-user seat quota:** 0 users holding more than 10 active seats on any single event (`MAX_SEATS_PER_USER_PER_EVENT`).
6. **Financial integrity:** Every booking satisfies `subtotal >= 0`, `serviceFee >= 0`, and `totalPrice = subtotal + serviceFee`.
7. **Zero deadlocks:** Scans both `eventflow-lt-postgres` and `eventflow-lt-api` Docker logs for PostgreSQL `40P01` / `deadlock detected` errors.

You can also invoke it standalone while a `KEEP_UP=1` stack is running:

```bash
node loadtest/verify-invariants.mjs
```

## Directory Layout

```text
backend/
├── docker-compose.loadtest.yml          # Resource-constrained isolated stack
└── loadtest/
    ├── README.md                        # This guide
    ├── run.sh                           # One-command runner (Docker k6 / local k6 / Node realtime)
    ├── setup.mjs                        # Idempotent DB reset/seed, Redis flush, JWT pre-minting
    ├── verify-invariants.mjs            # Post-run DB integrity & deadlock log verifier
    ├── lib/
    │   └── common.js                    # Shared k6 helpers, synthetic IPs, metrics, pacing
    └── scenarios/
        ├── realistic-journey.js         # Multi-persona whole-platform journey (k6)
        ├── ticket-drop-stampede.js      # Hot-seat burst + duplicate idempotency stress (k6)
        ├── auth-flow.js                 # Register / me / single-use refresh / login / logout (k6)
        └── realtime-spectators.mjs      # Concurrent Socket.IO /seats spectators (Node ESM)
```
