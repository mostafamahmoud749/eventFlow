# Load Tests

k6 and Socket.IO load tests that run against an isolated, resource-capped Docker stack. After each run, a verifier checks the database for correctness problems that load can expose.

| Service | Limit |
| --- | --- |
| `api` | 1.0 CPU / 512 MB |
| `postgres` | 2.0 CPU / 1 GB |
| `redis` | 0.5 CPU / 256 MB |

## Scenarios

Run from `backend/`:

```bash
./loadtest/run.sh journey     # realistic mix: browse, seat maps, hold/retry/release, bookings, organizer pages
./loadtest/run.sh stampede    # 100 users race for 50 seats in scrambled order + duplicate idempotency keys
./loadtest/run.sh auth        # register → me → refresh (replay must 401) → login → logout
./loadtest/run.sh realtime    # Socket.IO spectators listening for seats:updated (see below)
./loadtest/run.sh all

VUS=200 DURATION=60s ./loadtest/run.sh journey     # override load
THINK_TIME_SCALE=0 ./loadtest/run.sh journey       # no pauses (max stress)
```

Other knobs: `STAMPEDE_SEATS`, `USERS`, `KEEP_UP=1`, `SKIP_SETUP=1`, `SKIP_BUILD=1`, `USE_LOCAL_K6=1` (see [run.sh](run.sh)).

`realtime` on its own connects spectators to an idle stack, so no `seats:updated` broadcasts arrive. To watch live updates, generate writes from a second terminal against the same stack:

```bash
# Terminal 1: seed, connect 100 spectators for 40s, keep the stack up
KEEP_UP=1 USERS=100 DURATION=40 ./loadtest/run.sh realtime

# Terminal 2 (once terminal 1 is listening): mutate seats without resetting state
SKIP_SETUP=1 KEEP_UP=1 VUS=100 ./loadtest/run.sh stampede
```

Runs with `KEEP_UP=1` leave the stack running. Tear it down (including volumes) with:

```bash
docker compose -f docker-compose.loadtest.yml down -v
```

Notes on how the tests are set up:
- Each virtual user gets its own `X-Forwarded-For` IP, so the real rate limiter stays on and behaves as it would for distinct clients.
- JWTs are pre-minted in [setup.mjs](setup.mjs), so `journey` and `stampede` don't include bcrypt cost. `auth` does, and it's CPU-heavy on 1 vCPU.
- Stripe `payment-intent` calls are excluded because they would hit Stripe's real API. Payment flows are covered by the E2E tests instead.

## Invariants checked after every run

[verify-invariants.mjs](verify-invariants.mjs) fails the run if any of these are found:

- a seat referenced by more than one active booking (overselling)
- a seat whose status disagrees with its booking (`HELD` ↔ `PENDING`, `BOOKED` ↔ `CONFIRMED`)
- an orphaned seat state (`HELD`/`BOOKED` with no booking, or `AVAILABLE` with one)
- a user holding more than 10 seats for one event
- `totalPrice ≠ subtotal + serviceFee`
- any `deadlock detected` / `40P01` in the Postgres or API logs

## Results

`journey`, 5-minute runs, normal think time. The pass threshold is overall p95 < 1.5 s. Every passing run had 0 errors, 0 deadlocks and all invariants passing.

| Runtime | Highest passing load | Throughput at that load | p95 |
| --- | --- | --- | --- |
| Node 22 (`node:22-alpine`) | 260 VUs (p95 > 1.5 s at 275) | ~218 req/s | 1.44 s |
| Bun 1.5 (`oven/bun:1-slim`) | 800 VUs (p95 > 1.5 s at 850) | ~634 req/s | 1.49 s |

**How to read this:**

- **The useful number is the throughput ceiling**, meaning how many req/s the 1-CPU container handles before latency breaks the threshold. Comparing latency at a single fixed load is misleading: at 260 VUs Node was already at its CPU limit and requests were queueing (p50 ≈ 500 ms) while Bun wasn't, so any latency ratio at that point mostly measures *where each runtime sits on its saturation curve*, not how fast it is.
- **Root cause not yet profiled.** ~218 req/s works out to roughly 4–5 ms of CPU per request on Node. That's high for these endpoints, so something specific is probably hot (candidates: Prisma's query layer, JSON serialization of seat maps, per-request middleware). Until a CPU profile shows where the time goes, the gap is an observation, not a claim that "Bun is 3× faster".
- **The two runs are not perfectly controlled.** The images differ in base OS (Alpine/musl vs. Debian/glibc) and lockfile (`npm` vs. `bun`), either of which can affect results.
- Everything ran on one machine over Docker's bridge network (~0.2 ms to the DB). With a cloud database 5–15 ms away, locks are held longer and throughput would be lower.

### Profiling Node (next step)

Temporarily change the `runner` stage's `CMD` to `["node", "--cpu-prof", "--cpu-prof-dir=/tmp/prof", "dist/main.js"]` on a `node:22` base, run `VUS=260 DURATION=60s KEEP_UP=1 ./loadtest/run.sh journey`, stop the container with `docker stop eventflow-lt-api` (the profile is written on exit), copy out `/tmp/prof/*.cpuprofile`, and open it in Chrome DevTools → Performance. Look at the heaviest frames in the bottom-up view. Tear down afterwards with `docker compose -f docker-compose.loadtest.yml down -v`.

## Layout

```text
loadtest/
├── run.sh                  # runner (Docker k6, local k6, or Node for realtime)
├── setup.mjs               # reset/seed DB, flush Redis, pre-mint JWTs
├── verify-invariants.mjs   # post-run DB + deadlock checks
├── lib/common.js           # shared k6 helpers
└── scenarios/              # journey, stampede, auth (k6), realtime (Node)
```
