import http from 'k6/http';
import { check, group } from 'k6';
import exec from 'k6/execution';
import { Counter, Rate, Trend } from 'k6/metrics';
import {
  BASE_URL,
  FIXTURES_PATH,
  HOLD_EXPECTED_STATUSES,
  SUMMARY_TREND_STATS,
  THINK_TIME_SCALE,
  buildHeaders,
  buildQueryString,
  checkHealth,
  loadFixtures,
  makeClientIp,
  makeIdempotencyKey,
  makeStages,
  parseDurationSeconds,
  parsePositiveInt,
  pickRandom,
  recordResponse,
  safeJson,
  shuffleCopy,
  think,
} from '../lib/common.js';

const TOTAL_VUS = parsePositiveInt(__ENV.VUS, 50);
const DURATION_SECONDS = parseDurationSeconds(__ENV.DURATION, 60);

const ATTENDEE_VUS =
  TOTAL_VUS === 1 ? 1 : Math.max(1, Math.round(TOTAL_VUS * 0.9));
const ORGANIZER_VUS = TOTAL_VUS === 1 ? 0 : Math.max(1, TOTAL_VUS - ATTENDEE_VUS);

const fixtures = loadFixtures(FIXTURES_PATH);
const attendees = fixtures.attendees || [];
const organizers = fixtures.organizers || [];
const categories = fixtures.categories || [];
const venues = fixtures.venues || [];
const journeyEvents =
  fixtures.journeyEvents && fixtures.journeyEvents.length > 0
    ? fixtures.journeyEvents
    : fixtures.stampedeEvent
      ? [fixtures.stampedeEvent]
      : [];
const attendeesWithBookings = attendees.filter(
  (a) => Array.isArray(a.confirmedBookingIds) && a.confirmedBookingIds.length > 0,
);

const holdAttempts = new Counter('journey_hold_attempts');
const holdSuccess = new Counter('journey_hold_success');
const holdConflict409 = new Counter('journey_hold_conflict_409');
const holdConflictRate = new Rate('journey_hold_conflict_rate');
const holdRetries = new Counter('journey_hold_retries');
const holdsReleased = new Counter('journey_holds_released');
const idempotencyReplays = new Counter('journey_idempotency_replays');
const idempotencyReplayMismatch = new Counter(
  'journey_idempotency_replay_mismatch',
);
const noAvailableSeats = new Counter('journey_no_available_seats');

const holdCreateDuration = new Trend('journey_hold_create_duration', true);
const seatMapDuration = new Trend('journey_seat_map_duration', true);

const scenarios = {
  attendees: {
    executor: 'ramping-vus',
    exec: 'attendeeJourney',
    startVUs: 0,
    stages: makeStages(ATTENDEE_VUS, DURATION_SECONDS),
    gracefulRampDown: '15s',
    gracefulStop: '15s',
  },
};

if (ORGANIZER_VUS > 0 && organizers.length > 0) {
  scenarios.organizers = {
    executor: 'ramping-vus',
    exec: 'organizerJourney',
    startVUs: 0,
    stages: makeStages(ORGANIZER_VUS, DURATION_SECONDS),
    gracefulRampDown: '15s',
    gracefulStop: '15s',
  };
}

export const options = {
  scenarios,
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    http_5xx_errors: ['count==0'],
    http_transport_errors: ['count==0'],
    http_rate_limited_429: ['count==0'],
    journey_idempotency_replay_mismatch: ['count==0'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
    http_req_duration: ['p(95)<1500'],
    journey_hold_create_duration: ['p(95)<2000'],
    journey_seat_map_duration: ['p(95)<1500'],
  },
};

export function setup() {
  if (attendees.length === 0) {
    throw new Error(`No attendees found in fixtures at ${FIXTURES_PATH}`);
  }
  if (journeyEvents.length === 0) {
    throw new Error(`No journeyEvents found in fixtures at ${FIXTURES_PATH}`);
  }

  checkHealth(BASE_URL);

  console.log(
    `[realistic-journey] target=${BASE_URL} totalVUs=${TOTAL_VUS} (attendees=${ATTENDEE_VUS}, organizers=${ORGANIZER_VUS}) duration=${DURATION_SECONDS}s thinkScale=${THINK_TIME_SCALE} events=${journeyEvents.length}`,
  );
}

function pickAvailableSeatIds(seats, maxCount) {
  if (!Array.isArray(seats) || seats.length === 0) {
    return [];
  }
  const available = seats.filter((seat) => seat.status === 'AVAILABLE');
  if (available.length === 0) {
    return [];
  }
  const count = Math.min(maxCount, available.length);
  return shuffleCopy(available)
    .slice(0, count)
    .map((seat) => seat.id);
}

function fetchSeatMap(eventId, clientIp) {
  const res = recordResponse(
    http.get(`${BASE_URL}/events/${eventId}/seats`, {
      headers: buildHeaders({ clientIp }),
      tags: { name: 'GET /events/:eventId/seats' },
    }),
  );
  seatMapDuration.add(res.timings.duration);

  const body = safeJson(res);
  check(res, {
    'GET /events/:eventId/seats status 200': (r) => r.status === 200,
    'GET /events/:eventId/seats returns seats array': () =>
      body !== null &&
      body.eventId === eventId &&
      Array.isArray(body.seats),
  });

  return body;
}

function submitHold(attendee, clientIp, eventId, seatIds, idempotencyKey) {
  const res = recordResponse(
    http.post(
      `${BASE_URL}/holds`,
      JSON.stringify({ eventId, seatIds }),
      {
        headers: buildHeaders({
          clientIp,
          accessToken: attendee.accessToken,
          idempotencyKey,
          json: true,
        }),
        responseCallback: HOLD_EXPECTED_STATUSES,
        tags: { name: 'POST /holds' },
      },
    ),
  );
  holdCreateDuration.add(res.timings.duration);
  holdAttempts.add(1);

  if (res.status === 201) {
    holdSuccess.add(1);
    holdConflictRate.add(0);
  } else if (res.status === 409) {
    holdConflict409.add(1);
    holdConflictRate.add(1);
  }

  check(res, {
    'POST /holds returns 201 or 409': (r) =>
      r.status === 201 || r.status === 409,
  });

  return res;
}

function runCatalogBrowse(clientIp, vu, iter) {
  group('browse_catalog', () => {
    const catRes = recordResponse(
      http.get(`${BASE_URL}/categories`, {
        headers: buildHeaders({ clientIp }),
        tags: { name: 'GET /categories' },
      }),
    );
    const catBody = safeJson(catRes);
    check(catRes, {
      'GET /categories status 200': (r) => r.status === 200,
      'GET /categories returns array': () => Array.isArray(catBody),
    });

    const venueFilter =
      (iter + vu) % 2 === 1 && venues.length > 0
        ? { city: pickRandom(venues).city, page: 1 }
        : { page: 1 };
    const venueRes = recordResponse(
      http.get(`${BASE_URL}/venues${buildQueryString(venueFilter)}`, {
        headers: buildHeaders({ clientIp }),
        tags: { name: 'GET /venues' },
      }),
    );
    const venueBody = safeJson(venueRes);
    check(venueRes, {
      'GET /venues status 200': (r) => r.status === 200,
      'GET /venues returns array': () => Array.isArray(venueBody),
    });

    const filterVariant = (iter + vu) % 5;
    let eventQuery = { sort: 'recommended', page: 1, limit: 20 };
    if (filterVariant === 1 && categories.length > 0) {
      eventQuery = {
        sort: 'date',
        category: pickRandom(categories).slug,
        page: 1,
      };
    } else if (filterVariant === 2 && venues.length > 0) {
      eventQuery = {
        sort: 'price-low',
        city: pickRandom(venues).city,
        page: 1,
      };
    } else if (filterVariant === 3) {
      const searchSeed =
        venues.length > 0 ? pickRandom(venues).name.split(' ')[0] : 'Cairo';
      eventQuery = {
        sort: 'price-high',
        search: searchSeed,
        page: 1,
      };
    } else if (filterVariant === 4) {
      eventQuery = { sort: 'recommended', page: 2, limit: 10 };
    }

    const eventsRes = recordResponse(
      http.get(`${BASE_URL}/events${buildQueryString(eventQuery)}`, {
        headers: buildHeaders({ clientIp }),
        tags: { name: 'GET /events' },
      }),
    );
    const eventsBody = safeJson(eventsRes);
    check(eventsRes, {
      'GET /events status 200': (r) => r.status === 200,
      'GET /events returns array': () => Array.isArray(eventsBody),
    });
  });
}

function runSeatShopper(attendee, clientIp, vu, iter, initialEvent, initialSeatMap) {
  group('seat_shopper', () => {
    let targetEvent = initialEvent;
    let seatMap = initialSeatMap;
    const desiredCount = 1 + Math.floor(Math.random() * 3); // 1-3 seats

    let pickedSeatIds = pickAvailableSeatIds(
      seatMap ? seatMap.seats : [],
      desiredCount,
    );

    if (pickedSeatIds.length === 0 && journeyEvents.length > 1) {
      const fallbackEvents = journeyEvents.filter(
        (ev) => ev.id !== initialEvent.id,
      );
      targetEvent = pickRandom(fallbackEvents);
      seatMap = fetchSeatMap(targetEvent.id, clientIp);
      pickedSeatIds = pickAvailableSeatIds(
        seatMap ? seatMap.seats : [],
        desiredCount,
      );
    }

    if (pickedSeatIds.length === 0) {
      noAvailableSeats.add(1);
      return;
    }

    let activeIdemKey = makeIdempotencyKey('journey-hold', vu, iter, 1);
    let activeSeatIds = pickedSeatIds;
    let holdRes = submitHold(
      attendee,
      clientIp,
      targetEvent.id,
      activeSeatIds,
      activeIdemKey,
    );

    // Realistic contention retry: re-fetch live seat map and retry once
    if (holdRes.status === 409) {
      holdRetries.add(1);
      think(0.2, 0.5);

      const refreshedMap = fetchSeatMap(targetEvent.id, clientIp);
      const retrySeatIds = pickAvailableSeatIds(
        refreshedMap ? refreshedMap.seats : [],
        desiredCount,
      );

      if (retrySeatIds.length > 0) {
        activeIdemKey = makeIdempotencyKey('journey-hold', vu, iter, 2);
        activeSeatIds = retrySeatIds;
        holdRes = submitHold(
          attendee,
          clientIp,
          targetEvent.id,
          activeSeatIds,
          activeIdemKey,
        );
      }
    }

    if (holdRes.status !== 201) {
      return;
    }

    const holdBody = safeJson(holdRes);
    const holdId = holdBody && holdBody.id ? holdBody.id : null;
    check(holdRes, {
      'POST /holds 201 returns hold id': () =>
        holdId !== null && holdBody.status === 'PENDING',
    });

    if (!holdId) {
      return;
    }

    try {
      // Occasionally (~30%) verify idempotent replay returns 201 with identical hold ID
      if (Math.random() < 0.3) {
        const replayRes = recordResponse(
          http.post(
            `${BASE_URL}/holds`,
            JSON.stringify({ eventId: targetEvent.id, seatIds: activeSeatIds }),
            {
              headers: buildHeaders({
                clientIp,
                accessToken: attendee.accessToken,
                idempotencyKey: activeIdemKey,
                json: true,
              }),
              tags: { name: 'POST /holds (idempotent replay)' },
            },
          ),
        );
        const replayBody = safeJson(replayRes);
        const replayMatches =
          replayRes.status === 201 &&
          replayBody !== null &&
          replayBody.id === holdId;

        if (replayMatches) {
          idempotencyReplays.add(1);
        } else {
          idempotencyReplayMismatch.add(1);
        }

        check(replayRes, {
          'POST /holds idempotent replay returns 201 with same hold ID': () =>
            replayMatches,
        });
      }

      const listRes = recordResponse(
        http.get(
          `${BASE_URL}/holds${buildQueryString({ eventId: targetEvent.id })}`,
          {
            headers: buildHeaders({
              clientIp,
              accessToken: attendee.accessToken,
            }),
            tags: { name: 'GET /holds' },
          },
        ),
      );
      const listBody = safeJson(listRes);
      check(listRes, {
        'GET /holds status 200': (r) => r.status === 200,
        'GET /holds contains active hold': () =>
          Array.isArray(listBody) && listBody.some((h) => h.id === holdId),
      });

      const detailRes = recordResponse(
        http.get(`${BASE_URL}/holds/${holdId}`, {
          headers: buildHeaders({
            clientIp,
            accessToken: attendee.accessToken,
          }),
          tags: { name: 'GET /holds/:id' },
        }),
      );
      const detailBody = safeJson(detailRes);
      check(detailRes, {
        'GET /holds/:id status 200': (r) => r.status === 200,
        'GET /holds/:id matches hold': () =>
          detailBody !== null && detailBody.id === holdId,
      });

      // Pause to simulate checkout review before releasing seats back to the pool
      think(0.8, 2.0);
    } finally {
      const delRes = recordResponse(
        http.del(`${BASE_URL}/holds/${holdId}`, null, {
          headers: buildHeaders({
            clientIp,
            accessToken: attendee.accessToken,
          }),
          tags: { name: 'DELETE /holds/:id' },
        }),
      );
      if (delRes.status === 204) {
        holdsReleased.add(1);
      }
      check(delRes, {
        'DELETE /holds/:id returns 204': (r) => r.status === 204,
      });
    }
  });
}

function runReturningTicketHolder(attendee, clientIp) {
  group('returning_ticket_holder', () => {
    const holder =
      Array.isArray(attendee.confirmedBookingIds) &&
      attendee.confirmedBookingIds.length > 0
        ? attendee
        : attendeesWithBookings.length > 0
          ? pickRandom(attendeesWithBookings)
          : attendee;

    const upcomingRes = recordResponse(
      http.get(
        `${BASE_URL}/bookings${buildQueryString({
          timeframe: 'upcoming',
          page: 1,
          limit: 20,
        })}`,
        {
          headers: buildHeaders({
            clientIp,
            accessToken: holder.accessToken,
          }),
          tags: { name: 'GET /bookings?timeframe=upcoming' },
        },
      ),
    );
    const upcomingBody = safeJson(upcomingRes);
    check(upcomingRes, {
      'GET /bookings (upcoming) status 200': (r) => r.status === 200,
      'GET /bookings (upcoming) returns array': () =>
        Array.isArray(upcomingBody),
    });

    const pastRes = recordResponse(
      http.get(
        `${BASE_URL}/bookings${buildQueryString({
          timeframe: 'past',
          page: 1,
          limit: 20,
        })}`,
        {
          headers: buildHeaders({
            clientIp,
            accessToken: holder.accessToken,
          }),
          tags: { name: 'GET /bookings?timeframe=past' },
        },
      ),
    );
    const pastBody = safeJson(pastRes);
    check(pastRes, {
      'GET /bookings (past) status 200': (r) => r.status === 200,
      'GET /bookings (past) returns array': () => Array.isArray(pastBody),
    });

    let bookingId = null;
    if (
      Array.isArray(holder.confirmedBookingIds) &&
      holder.confirmedBookingIds.length > 0
    ) {
      bookingId = pickRandom(holder.confirmedBookingIds);
    } else if (Array.isArray(upcomingBody) && upcomingBody.length > 0) {
      bookingId = upcomingBody[0].id;
    }

    if (bookingId) {
      think(0.3, 0.8);
      const detailRes = recordResponse(
        http.get(`${BASE_URL}/bookings/${bookingId}`, {
          headers: buildHeaders({
            clientIp,
            accessToken: holder.accessToken,
          }),
          tags: { name: 'GET /bookings/:id' },
        }),
      );
      const detailBody = safeJson(detailRes);
      check(detailRes, {
        'GET /bookings/:id status 200': (r) => r.status === 200,
        'GET /bookings/:id returns confirmed booking with tickets': () =>
          detailBody !== null &&
          detailBody.id === bookingId &&
          Array.isArray(detailBody.tickets),
      });
    }
  });
}

function runWindowShopper(clientIp, firstEvent) {
  group('window_shopper', () => {
    const candidates =
      journeyEvents.length > 1
        ? journeyEvents.filter((ev) => ev.id !== firstEvent.id)
        : journeyEvents;
    const secondEvent = pickRandom(candidates);
    if (!secondEvent) {
      return;
    }

    think(0.3, 0.9);
    const eventRes = recordResponse(
      http.get(`${BASE_URL}/events/${encodeURIComponent(secondEvent.slug)}`, {
        headers: buildHeaders({ clientIp }),
        tags: { name: 'GET /events/:slug' },
      }),
    );
    const eventBody = safeJson(eventRes);
    check(eventRes, {
      'GET /events/:slug (window shop) status 200': (r) => r.status === 200,
      'GET /events/:slug (window shop) matches event': () =>
        eventBody !== null && eventBody.id === secondEvent.id,
    });

    fetchSeatMap(secondEvent.id, clientIp);
    think(0.4, 1.0);
  });
}

export function attendeeJourney() {
  const vu = exec.vu.idInTest;
  const iter = exec.vu.iterationInScenario;
  const clientIp = makeClientIp(vu, iter, 0);
  const attendee = attendees[(vu - 1) % attendees.length];

  // 1. Browse catalog
  runCatalogBrowse(clientIp, vu, iter);
  think(0.4, 1.2);

  // 2. Open an event and its live seat map
  const event = pickRandom(journeyEvents);
  let seatMap = null;
  group('view_event_and_seats', () => {
    const eventRes = recordResponse(
      http.get(`${BASE_URL}/events/${encodeURIComponent(event.slug)}`, {
        headers: buildHeaders({ clientIp }),
        tags: { name: 'GET /events/:slug' },
      }),
    );
    const eventBody = safeJson(eventRes);
    check(eventRes, {
      'GET /events/:slug status 200': (r) => r.status === 200,
      'GET /events/:slug matches event': () =>
        eventBody !== null && eventBody.id === event.id,
    });

    seatMap = fetchSeatMap(event.id, clientIp);
  });
  think(0.5, 1.5);

  // 3. Session check
  group('auth_session', () => {
    const meRes = recordResponse(
      http.get(`${BASE_URL}/auth/me`, {
        headers: buildHeaders({
          clientIp,
          accessToken: attendee.accessToken,
        }),
        tags: { name: 'GET /auth/me' },
      }),
    );
    const meBody = safeJson(meRes);
    check(meRes, {
      'GET /auth/me status 200': (r) => r.status === 200,
      'GET /auth/me matches user': () =>
        meBody !== null && meBody.id === attendee.id,
    });
  });

  // 4. Weighted realistic funnel: 45% seat shopper, 35% returning ticket holder, 20% window shopper
  const roll = Math.random();
  if (roll < 0.45) {
    runSeatShopper(attendee, clientIp, vu, iter, event, seatMap);
  } else if (roll < 0.8) {
    runReturningTicketHolder(attendee, clientIp);
  } else {
    runWindowShopper(clientIp, event);
  }

  think(0.5, 1.2);
}

export function organizerJourney() {
  const vu = exec.vu.idInTest;
  const iter = exec.vu.iterationInScenario;
  const clientIp = makeClientIp(vu, iter, 1);
  const organizer = organizers[(vu - 1) % organizers.length];

  group('organizer_dashboard', () => {
    const meRes = recordResponse(
      http.get(`${BASE_URL}/auth/me`, {
        headers: buildHeaders({
          clientIp,
          accessToken: organizer.accessToken,
        }),
        tags: { name: 'GET /auth/me' },
      }),
    );
    const meBody = safeJson(meRes);
    check(meRes, {
      'Organizer GET /auth/me status 200': (r) => r.status === 200,
      'Organizer GET /auth/me matches organizer': () =>
        meBody !== null && meBody.id === organizer.id,
    });

    const listRes = recordResponse(
      http.get(
        `${BASE_URL}/events/manage${buildQueryString({ page: 1, limit: 20 })}`,
        {
          headers: buildHeaders({
            clientIp,
            accessToken: organizer.accessToken,
          }),
          tags: { name: 'GET /events/manage' },
        },
      ),
    );
    const managedEvents = safeJson(listRes);
    check(listRes, {
      'GET /events/manage status 200': (r) => r.status === 200,
      'GET /events/manage returns array': () => Array.isArray(managedEvents),
    });

    think(0.4, 1.0);

    if (Array.isArray(managedEvents) && managedEvents.length > 0) {
      const targetEvent = pickRandom(managedEvents);
      const detailRes = recordResponse(
        http.get(`${BASE_URL}/events/manage/${targetEvent.id}`, {
          headers: buildHeaders({
            clientIp,
            accessToken: organizer.accessToken,
          }),
          tags: { name: 'GET /events/manage/:id' },
        }),
      );
      const detailBody = safeJson(detailRes);
      check(detailRes, {
        'GET /events/manage/:id status 200': (r) => r.status === 200,
        'GET /events/manage/:id includes seatSummary': () =>
          detailBody !== null &&
          detailBody.id === targetEvent.id &&
          detailBody.seatSummary !== undefined,
      });

      think(0.3, 0.8);

      const eventBookingsRes = recordResponse(
        http.get(
          `${BASE_URL}/bookings/manage${buildQueryString({
            eventId: targetEvent.id,
            page: 1,
            limit: 20,
          })}`,
          {
            headers: buildHeaders({
              clientIp,
              accessToken: organizer.accessToken,
            }),
            tags: { name: 'GET /bookings/manage' },
          },
        ),
      );
      const eventBookingsBody = safeJson(eventBookingsRes);
      check(eventBookingsRes, {
        'GET /bookings/manage (by event) status 200': (r) => r.status === 200,
        'GET /bookings/manage (by event) returns array': () =>
          Array.isArray(eventBookingsBody),
      });
    }

    const allBookingsRes = recordResponse(
      http.get(
        `${BASE_URL}/bookings/manage${buildQueryString({
          status: 'CONFIRMED',
          page: 1,
          limit: 20,
        })}`,
        {
          headers: buildHeaders({
            clientIp,
            accessToken: organizer.accessToken,
          }),
          tags: { name: 'GET /bookings/manage' },
        },
      ),
    );
    const allBookingsBody = safeJson(allBookingsRes);
    check(allBookingsRes, {
      'GET /bookings/manage status 200': (r) => r.status === 200,
      'GET /bookings/manage returns array': () =>
        Array.isArray(allBookingsBody),
    });
  });

  think(0.6, 1.5);
}
