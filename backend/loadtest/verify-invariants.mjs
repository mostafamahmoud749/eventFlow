#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Client } = pg;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATABASE_URL =
  'postgresql://eventflow_loadtest:eventflow_loadtest@127.0.0.1:5433/eventflow_loadtest';
const DEFAULT_API_CONTAINER = 'eventflow-lt-api';
const DEFAULT_POSTGRES_CONTAINER = 'eventflow-lt-postgres';
const MAX_SEATS_PER_USER_PER_EVENT = 10;
const DEADLOCK_PATTERN = /\b40P01\b|deadlock detected/i;

function fetchDockerLogs(containerName, since) {
  const args = ['logs'];
  if (since) {
    args.push('--since', since);
  }
  args.push(containerName);

  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });

  if (result.error) {
    return {
      ok: false,
      error: `Failed to execute docker logs for ${containerName}: ${result.error.message}`,
      lines: [],
    };
  }
  if (result.status !== 0) {
    return {
      ok: false,
      error: `docker logs ${containerName} exited ${result.status}: ${(result.stderr || '').trim()}`,
      lines: [],
    };
  }

  const combined = `${result.stdout || ''}\n${result.stderr || ''}`;
  const lines = combined.split(/\r?\n/).filter(Boolean);
  return { ok: true, error: null, lines };
}

function formatMap(rows, keyCol, valCol, orderedKeys) {
  const map = new Map(rows.map((r) => [r[keyCol], Number(r[valCol])]));
  const keys = orderedKeys
    ? [...orderedKeys, ...[...map.keys()].filter((k) => !orderedKeys.includes(k))]
    : [...map.keys()];
  return keys.map((k) => `${k}=${map.get(k) ?? 0}`).join(', ');
}

async function tryLoadFixtures(fixturesPath) {
  try {
    const raw = await readFile(fixturesPath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL || DEFAULT_DATABASE_URL;
  const apiContainer = process.env.API_CONTAINER || DEFAULT_API_CONTAINER;
  const postgresContainer =
    process.env.POSTGRES_CONTAINER || DEFAULT_POSTGRES_CONTAINER;
  const logSince = process.env.LOG_SINCE || '';
  const skipDockerLogs =
    process.env.SKIP_DOCKER_LOGS === '1' ||
    process.argv.includes('--skip-docker-logs');
  const fixturesPath = process.env.FIXTURES_PATH
    ? resolve(process.env.FIXTURES_PATH)
    : resolve(SCRIPT_DIR, '.fixtures.json');

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  const checks = [];
  let summary;

  try {
    // 1. Seats referenced by >1 active (PENDING / CONFIRMED) booking
    const doubleAllocated = await client.query(`
      SELECT bs."seatId", COUNT(DISTINCT b."id")::int AS active_booking_count
      FROM "BookingSeat" bs
      JOIN "Booking" b ON b."id" = bs."bookingId"
      WHERE b."status" IN ('PENDING', 'CONFIRMED')
      GROUP BY bs."seatId"
      HAVING COUNT(DISTINCT b."id") > 1
    `);
    checks.push({
      name: 'Zero double-allocated seats (>1 active PENDING/CONFIRMED booking)',
      pass: doubleAllocated.rowCount === 0,
      detail:
        doubleAllocated.rowCount === 0
          ? '0 violations'
          : `${doubleAllocated.rowCount} seat(s): ${JSON.stringify(doubleAllocated.rows.slice(0, 5))}`,
    });

    // 2. Active BookingSeat ownership matches Seat.currentBookingId & status
    const ownershipMismatch = await client.query(`
      SELECT bs."seatId", b."id" AS booking_id, b."status" AS booking_status,
             s."status" AS seat_status, s."currentBookingId"
      FROM "BookingSeat" bs
      JOIN "Booking" b ON b."id" = bs."bookingId"
      JOIN "Seat" s ON s."id" = bs."seatId"
      WHERE b."status" IN ('PENDING', 'CONFIRMED')
        AND (
          s."currentBookingId" IS DISTINCT FROM b."id"
          OR (b."status" = 'PENDING' AND s."status" <> 'HELD')
          OR (b."status" = 'CONFIRMED' AND s."status" <> 'BOOKED')
        )
    `);
    checks.push({
      name: 'Active bookings own every seat in BookingSeat with matching Seat status',
      pass: ownershipMismatch.rowCount === 0,
      detail:
        ownershipMismatch.rowCount === 0
          ? '0 mismatches'
          : `${ownershipMismatch.rowCount} mismatch(es): ${JSON.stringify(ownershipMismatch.rows.slice(0, 5))}`,
    });

    // 3. HELD/BOOKED seats must have non-null currentBookingId
    const orphanOccupied = await client.query(`
      SELECT COUNT(*)::int AS count
      FROM "Seat"
      WHERE "status" IN ('HELD', 'BOOKED') AND "currentBookingId" IS NULL
    `);
    const orphanOccupiedCount = orphanOccupied.rows[0].count;
    checks.push({
      name: 'Zero HELD/BOOKED seats with currentBookingId IS NULL',
      pass: orphanOccupiedCount === 0,
      detail: `${orphanOccupiedCount} violation(s)`,
    });

    // 4. AVAILABLE seats must have currentBookingId IS NULL
    const danglingAvailable = await client.query(`
      SELECT COUNT(*)::int AS count
      FROM "Seat"
      WHERE "status" = 'AVAILABLE' AND "currentBookingId" IS NOT NULL
    `);
    const danglingAvailableCount = danglingAvailable.rows[0].count;
    checks.push({
      name: 'Zero AVAILABLE seats with currentBookingId IS NOT NULL',
      pass: danglingAvailableCount === 0,
      detail: `${danglingAvailableCount} violation(s)`,
    });

    // 5. Every HELD seat points to a PENDING booking
    const heldNonPending = await client.query(`
      SELECT COUNT(*)::int AS count
      FROM "Seat" s
      LEFT JOIN "Booking" b ON b."id" = s."currentBookingId"
      WHERE s."status" = 'HELD' AND (b."id" IS NULL OR b."status" <> 'PENDING')
    `);
    const heldNonPendingCount = heldNonPending.rows[0].count;
    checks.push({
      name: 'Every HELD seat currentBookingId points to a PENDING booking',
      pass: heldNonPendingCount === 0,
      detail: `${heldNonPendingCount} violation(s)`,
    });

    // 6. Every BOOKED seat points to a CONFIRMED booking
    const bookedNonConfirmed = await client.query(`
      SELECT COUNT(*)::int AS count
      FROM "Seat" s
      LEFT JOIN "Booking" b ON b."id" = s."currentBookingId"
      WHERE s."status" = 'BOOKED' AND (b."id" IS NULL OR b."status" <> 'CONFIRMED')
    `);
    const bookedNonConfirmedCount = bookedNonConfirmed.rows[0].count;
    checks.push({
      name: 'Every BOOKED seat currentBookingId points to a CONFIRMED booking',
      pass: bookedNonConfirmedCount === 0,
      detail: `${bookedNonConfirmedCount} violation(s)`,
    });

    // 7. Zero users holding > MAX_SEATS_PER_USER_PER_EVENT active seats on any single event
    const quotaViolations = await client.query(
      `
      SELECT b."userId", s."eventId", COUNT(*)::int AS held_seats
      FROM "Seat" s
      JOIN "Booking" b ON b."id" = s."currentBookingId"
      WHERE s."status" = 'HELD'
        AND b."status" = 'PENDING'
        AND b."expiresAt" > NOW()
      GROUP BY b."userId", s."eventId"
      HAVING COUNT(*) > $1
    `,
      [MAX_SEATS_PER_USER_PER_EVENT],
    );
    checks.push({
      name: `Zero users holding >${MAX_SEATS_PER_USER_PER_EVENT} active seats on any single event`,
      pass: quotaViolations.rowCount === 0,
      detail:
        quotaViolations.rowCount === 0
          ? '0 violations'
          : `${quotaViolations.rowCount} violation(s): ${JSON.stringify(quotaViolations.rows.slice(0, 5))}`,
    });

    // 8. Booking financial breakdown integrity (subtotal + serviceFee = totalPrice)
    const amountViolations = await client.query(`
      SELECT COUNT(*)::int AS count
      FROM "Booking"
      WHERE "subtotal" < 0
         OR "serviceFee" < 0
         OR "totalPrice" <> "subtotal" + "serviceFee"
    `);
    const amountViolationCount = amountViolations.rows[0].count;
    checks.push({
      name: 'Booking financial breakdown integrity (subtotal + serviceFee = totalPrice)',
      pass: amountViolationCount === 0,
      detail: `${amountViolationCount} violation(s)`,
    });

    // Summary counts (run sequentially on a single pg.Client to avoid pg v9 pipelining deprecation)
    const bookingsByStatus = await client.query(
      `SELECT "status", COUNT(*)::int AS count FROM "Booking" GROUP BY "status"`,
    );
    const seatsByStatus = await client.query(
      `SELECT "status", COUNT(*)::int AS count FROM "Seat" GROUP BY "status"`,
    );
    const idempotencyByStatus = await client.query(
      `SELECT "status", COUNT(*)::int AS count FROM "IdempotencyRecord" GROUP BY "status"`,
    );
    const ticketCount = await client.query(
      `SELECT COUNT(*)::int AS count FROM "Ticket"`,
    );
    const bookingEventCount = await client.query(
      `SELECT COUNT(*)::int AS count FROM "BookingEvent"`,
    );

    const fixtures = await tryLoadFixtures(fixturesPath);
    let stampedeSeatsSummary = null;
    if (fixtures?.stampedeEvent?.id) {
      const stampedeSeats = await client.query(
        `SELECT "status", COUNT(*)::int AS count FROM "Seat" WHERE "eventId" = $1 GROUP BY "status"`,
        [fixtures.stampedeEvent.id],
      );
      if (stampedeSeats.rowCount > 0) {
        stampedeSeatsSummary = formatMap(stampedeSeats.rows, 'status', 'count', [
          'AVAILABLE',
          'HELD',
          'BOOKED',
        ]);
      }
    }

    summary = {
      bookings: formatMap(bookingsByStatus.rows, 'status', 'count', [
        'PENDING',
        'CONFIRMED',
        'CANCELLED',
        'EXPIRED',
      ]),
      seats: formatMap(seatsByStatus.rows, 'status', 'count', [
        'AVAILABLE',
        'HELD',
        'BOOKED',
      ]),
      stampedeSeats: stampedeSeatsSummary,
      idempotency: formatMap(idempotencyByStatus.rows, 'status', 'count', [
        'PROCESSING',
        'COMPLETED',
        'FAILED',
      ]),
      tickets: ticketCount.rows[0].count,
      bookingEvents: bookingEventCount.rows[0].count,
    };
  } finally {
    await client.end();
  }

  // 9 & 10. Check Docker logs for Postgres deadlocks (40P01 / deadlock detected)
  if (skipDockerLogs) {
    checks.push({
      name: 'Zero PostgreSQL deadlocks in Postgres & API container logs',
      pass: true,
      detail: 'skipped (--skip-docker-logs / SKIP_DOCKER_LOGS=1)',
    });
  } else {
    for (const [label, container] of [
      ['PostgreSQL', postgresContainer],
      ['API', apiContainer],
    ]) {
      const logs = fetchDockerLogs(container, logSince);
      if (!logs.ok) {
        checks.push({
          name: `Zero PostgreSQL deadlocks (40P01) in ${label} container logs (${container})`,
          pass: false,
          detail: logs.error,
        });
      } else {
        const matches = logs.lines.filter((line) => DEADLOCK_PATTERN.test(line));
        checks.push({
          name: `Zero PostgreSQL deadlocks (40P01) in ${label} container logs (${container})`,
          pass: matches.length === 0,
          detail:
            matches.length === 0
              ? `0 deadlocks across ${logs.lines.length} log line(s)`
              : `${matches.length} deadlock match(es): ${matches.slice(0, 3).join(' | ')}`,
        });
      }
    }
  }

  // Print crisp report
  console.log('\n=== EventFlow Loadtest Invariant Verification ===');
  for (const check of checks) {
    const tag = check.pass ? 'PASS' : 'FAIL';
    console.log(`  [${tag}] ${check.name} (${check.detail})`);
  }

  console.log('\n--- Database State Summary ---');
  console.log(`  Bookings:           ${summary.bookings}`);
  console.log(`  Seats (all):        ${summary.seats}`);
  if (summary.stampedeSeats) {
    console.log(`  Seats (stampede):   ${summary.stampedeSeats}`);
  }
  console.log(`  IdempotencyRecords: ${summary.idempotency}`);
  console.log(`  Tickets:            ${summary.tickets}`);
  console.log(`  BookingEvents:      ${summary.bookingEvents}`);

  const failed = checks.filter((c) => !c.pass);
  if (failed.length > 0) {
    console.error(`\n[verify-invariants] FAILED: ${failed.length} invariant(s) violated.`);
    process.exit(1);
  }

  console.log(`\n[verify-invariants] PASSED: all ${checks.length} invariants verified.`);
}

main().catch((error) => {
  console.error(
    `[verify-invariants] Error: ${error instanceof Error ? error.stack || error.message : String(error)}`,
  );
  process.exit(1);
});
