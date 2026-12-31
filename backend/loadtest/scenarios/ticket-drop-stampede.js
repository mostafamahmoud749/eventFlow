import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';
import { Counter, Rate, Trend } from 'k6/metrics';
import {
  BASE_URL,
  FIXTURES_PATH,
  HOLD_EXPECTED_STATUSES,
  SUMMARY_TREND_STATS,
  THINK_TIME_SCALE,
  buildHeaders,
  checkHealth,
  loadFixtures,
  makeClientIp,
  makeIdempotencyKey,
  parseDurationSeconds,
  parsePositiveInt,
  recordResponse,
  safeJson,
  shuffleCopy,
  think,
} from '../lib/common.js';

const VUS = parsePositiveInt(__ENV.VUS, 100);
const MAX_DURATION_SECONDS = parseDurationSeconds(__ENV.DURATION, 120);

const fixtures = loadFixtures(FIXTURES_PATH);
const attendees = fixtures.attendees || [];
const stampedeEvent = fixtures.stampedeEvent;

const holdsWon = new Counter('stampede_holds_won');
const holdsConflict409 = new Counter('stampede_holds_conflict_409');
const holdConflictRate = new Rate('stampede_hold_conflict_rate');
const idempotencyReplays201 = new Counter('stampede_idempotency_replays_201');
const idempotencyInflight409 = new Counter('stampede_idempotency_inflight_409');
const holdsInvalidStatus = new Counter('stampede_holds_invalid_status');
const idempotencyMismatch = new Counter('stampede_idempotency_mismatch');

const seatMapDuration = new Trend('stampede_seat_map_duration', true);
const holdCreateDuration = new Trend('stampede_hold_create_duration', true);

export const options = {
  scenarios: {
    stampede_burst: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: 1,
      maxDuration: `${MAX_DURATION_SECONDS}s`,
    },
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    http_5xx_errors: ['count==0'],
    http_transport_errors: ['count==0'],
    http_rate_limited_429: ['count==0'],
    stampede_holds_invalid_status: ['count==0'],
    stampede_idempotency_mismatch: ['count==0'],
    stampede_holds_won: ['count>0'],
    http_req_failed: ['rate==0'],
    checks: ['rate==1'],
  },
};

export function setup() {
  if (attendees.length === 0) {
    throw new Error(`No attendees found in fixtures at ${FIXTURES_PATH}`);
  }
  if (
    !stampedeEvent ||
    !stampedeEvent.id ||
    !Array.isArray(stampedeEvent.seatIds) ||
    stampedeEvent.seatIds.length === 0
  ) {
    throw new Error(`Invalid stampedeEvent in fixtures at ${FIXTURES_PATH}`);
  }

  checkHealth(BASE_URL);

  console.log(
    `[ticket-drop-stampede] target=${BASE_URL} vus=${VUS} event=${stampedeEvent.slug} seats=${stampedeEvent.seatIds.length} duplicateIdemRate=20% thinkScale=${THINK_TIME_SCALE}`,
  );
}

/**
 * Picks 2-3 overlapping seats with heavy front-row contention and deliberate
 * shuffling/reversal to stress PostgreSQL deadlock-free `ORDER BY id ASC FOR UPDATE`.
 */
function pickContendedSeats(liveSeats, fallbackSeatIds, vu) {
  const orderedIds =
    Array.isArray(liveSeats) && liveSeats.length > 0
      ? liveSeats.map((s) => s.id)
      : fallbackSeatIds;

  const desiredCount = Math.min(vu % 2 === 0 ? 3 : 2, orderedIds.length);
  if (desiredCount === 0) {
    return [];
  }

  // Front ~40% of seats act as the hot VIP/front-row drop pool
  const hotPoolSize = Math.min(
    orderedIds.length,
    Math.max(desiredCount + 2, Math.ceil(orderedIds.length * 0.4)),
  );
  const hotPool = orderedIds.slice(0, hotPoolSize);

  const availableHot = Array.isArray(liveSeats)
    ? liveSeats
        .slice(0, hotPoolSize)
        .filter((s) => s.status === 'AVAILABLE')
        .map((s) => s.id)
    : [];
  const availableAll = Array.isArray(liveSeats)
    ? liveSeats.filter((s) => s.status === 'AVAILABLE').map((s) => s.id)
    : [];

  const chosen = [];
  const seen = new Set();

  function addUnique(id) {
    if (id && !seen.has(id) && chosen.length < desiredCount) {
      seen.add(id);
      chosen.push(id);
    }
  }

  // Start with a deterministic overlapping anchor in the front rows so adjacent VUs collide
  const primaryHotSource = availableHot.length > 0 ? availableHot : hotPool;
  const anchorIdx = (vu - 1) % primaryHotSource.length;
  addUnique(primaryHotSource[anchorIdx]);

  // Add 1 more overlapping front-row seat (adjacent or random within hot pool)
  if (chosen.length < desiredCount && primaryHotSource.length > 1) {
    const secondIdx =
      vu % 3 === 0
        ? (anchorIdx + 1) % primaryHotSource.length
        : Math.floor(Math.random() * primaryHotSource.length);
    addUnique(primaryHotSource[secondIdx]);
  }

  // Fill remaining slot(s) from wider pool (creating cross-row lock overlaps)
  const remainingPool = shuffleCopy(
    availableAll.length >= desiredCount ? availableAll : orderedIds,
  );
  for (let i = 0; i < remainingPool.length && chosen.length < desiredCount; i++) {
    addUnique(remainingPool[i]);
  }

  // Deliberately scramble / reverse seat order across VUs to test deadlock prevention
  const scrambled = shuffleCopy(chosen);
  return vu % 2 === 1 ? scrambled.reverse() : scrambled;
}

function classifyHoldStatus(res) {
  if (res.status !== 201 && res.status !== 409) {
    holdsInvalidStatus.add(1);
    return false;
  }
  return true;
}

function isInFlightIdempotencyConflict(res) {
  if (res.status !== 409) {
    return false;
  }
  const body = safeJson(res);
  const message =
    body && typeof body.message === 'string' ? body.message.toLowerCase() : '';
  return message.includes('idempotency-key') || message.includes('in progress');
}

export default function () {
  const vu = exec.vu.idInTest;
  const iter = exec.vu.iterationInScenario;
  const clientIp = makeClientIp(vu, iter, 1);
  const attendee = attendees[(vu - 1) % attendees.length];

  // 1. Fetch live seat map right at ticket-drop open
  const mapRes = recordResponse(
    http.get(`${BASE_URL}/events/${stampedeEvent.id}/seats`, {
      headers: buildHeaders({ clientIp }),
      tags: { name: 'GET /events/:eventId/seats' },
    }),
  );
  seatMapDuration.add(mapRes.timings.duration);

  const mapBody = safeJson(mapRes);
  check(mapRes, {
    'GET /events/:id/seats returns 200': (r) => r.status === 200,
    'GET /events/:id/seats has seats': () =>
      mapBody !== null &&
      Array.isArray(mapBody.seats) &&
      mapBody.seats.length > 0,
  });

  // Minimal jitter when THINK_TIME_SCALE > 0 (0-40ms), 0ms when THINK_TIME_SCALE=0
  think(0, 0.04);

  const seatIds = pickContendedSeats(
    mapBody ? mapBody.seats : [],
    stampedeEvent.seatIds,
    vu,
  );
  const idempotencyKey = makeIdempotencyKey('stampede', vu, iter, 1);
  const payload = JSON.stringify({
    eventId: stampedeEvent.id,
    seatIds,
  });
  const params = {
    headers: buildHeaders({
      clientIp,
      accessToken: attendee.accessToken,
      idempotencyKey,
      json: true,
    }),
    responseCallback: HOLD_EXPECTED_STATUSES,
    tags: { name: 'POST /holds' },
  };

  // ~20% of VUs fire an immediate concurrent duplicate with the exact same Idempotency-Key & payload
  const sendDuplicate = vu % 5 === 0;

  if (!sendDuplicate) {
    const res = recordResponse(http.post(`${BASE_URL}/holds`, payload, params));
    holdCreateDuration.add(res.timings.duration);
    const validStatus = classifyHoldStatus(res);
    const body = safeJson(res);

    if (res.status === 201) {
      holdsWon.add(1);
      holdConflictRate.add(0);
    } else if (res.status === 409) {
      holdsConflict409.add(1);
      holdConflictRate.add(1);
    }

    check(res, {
      'POST /holds returns strictly 201 or 409': () => validStatus,
      'POST /holds 201 includes valid hold id': () =>
        res.status !== 201 ||
        (body !== null &&
          typeof body.id === 'string' &&
          body.status === 'PENDING'),
    });
    return;
  }

  // Concurrent duplicate pair with identical Idempotency-Key & payload
  const [resA, resB] = http.batch([
    { method: 'POST', url: `${BASE_URL}/holds`, body: payload, params },
    { method: 'POST', url: `${BASE_URL}/holds`, body: payload, params },
  ]);

  recordResponse(resA);
  recordResponse(resB);
  holdCreateDuration.add(resA.timings.duration);
  holdCreateDuration.add(resB.timings.duration);

  const validA = classifyHoldStatus(resA);
  const validB = classifyHoldStatus(resB);
  const bodyA = safeJson(resA);
  const bodyB = safeJson(resB);

  check(
    { resA, resB },
    {
      'POST /holds duplicate pair returns strictly 201 or 409': () =>
        validA && validB,
    },
  );

  if (resA.status === 201 && resB.status === 201) {
    const sameHold =
      bodyA !== null &&
      bodyB !== null &&
      typeof bodyA.id === 'string' &&
      bodyA.id === bodyB.id;
    holdsWon.add(1);
    idempotencyReplays201.add(1);
    holdConflictRate.add(0);
    if (!sameHold) {
      idempotencyMismatch.add(1);
    }
    check(
      { bodyA, bodyB },
      {
        'Concurrent idempotent 201 pair returns identical hold ID': () =>
          sameHold,
      },
    );
    return;
  }

  if (resA.status === 201 || resB.status === 201) {
    const wonBody = resA.status === 201 ? bodyA : bodyB;
    const otherRes = resA.status === 201 ? resB : resA;
    const wonId = wonBody && typeof wonBody.id === 'string' ? wonBody.id : null;

    holdsWon.add(1);
    holdConflictRate.add(0);

    if (isInFlightIdempotencyConflict(otherRes)) {
      idempotencyInflight409.add(1);
    } else if (otherRes.status === 409) {
      holdsConflict409.add(1);
    }

    // Verify immediate replay after commit returns 201 with exact same hold ID
    const replayRes = recordResponse(
      http.post(`${BASE_URL}/holds`, payload, {
        ...params,
        tags: { name: 'POST /holds (idempotent replay)' },
      }),
    );
    holdCreateDuration.add(replayRes.timings.duration);
    const replayBody = safeJson(replayRes);
    const replayOk =
      replayRes.status === 201 &&
      wonId !== null &&
      replayBody !== null &&
      replayBody.id === wonId;

    if (replayOk) {
      idempotencyReplays201.add(1);
    } else {
      idempotencyMismatch.add(1);
    }

    check(replayRes, {
      'Post-commit idempotent replay returns 201 with same hold ID': () =>
        replayOk,
    });
    return;
  }

  // Both returned 409 (seat contention and/or concurrent in-flight lease)
  holdConflictRate.add(1);
  if (isInFlightIdempotencyConflict(resA)) {
    idempotencyInflight409.add(1);
  } else if (resA.status === 409) {
    holdsConflict409.add(1);
  }
  if (isInFlightIdempotencyConflict(resB)) {
    idempotencyInflight409.add(1);
  } else if (resB.status === 409) {
    holdsConflict409.add(1);
  }
}
