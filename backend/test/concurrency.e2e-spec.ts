const E2E_WEBHOOK_SECRET = 'whsec_test_e2e_concurrency_secret_246810';

const previousEnv = vi.hoisted(() => {
  const prev = {
    stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    holdTtlSeconds: process.env.HOLD_TTL_SECONDS,
  };
  process.env.STRIPE_WEBHOOK_SECRET =
    'whsec_test_e2e_concurrency_secret_246810';
  process.env.HOLD_TTL_SECONDS = '60';
  return prev;
});

import { createHash, randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import Stripe from 'stripe';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { MockInstance } from 'vitest';
import { AppModule } from '../src/app.module.js';
import type { Env } from '../src/config/env.schema.js';
import { getRedisConnectionConfig } from '../src/config/redis-config.js';
import { HoldExpiryProcessor } from '../src/holds/hold-expiry.processor.js';
import {
  HOLD_EXPIRY_QUEUE,
  type HoldQueueJobData,
  holdExpiryJobId,
} from '../src/holds/holds.constants.js';
import { HoldsService } from '../src/holds/holds.service.js';
import { PaymentService } from '../src/payment/payment.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

interface HoldResponseBody {
  id: string;
  eventId: string;
  status: string;
  expiresAt: string;
  subtotal: number;
  serviceFee: number;
  totalPrice: number;
  currency: string;
  attendeeName: string;
  attendeeEmail: string;
  seats: {
    id: string;
    row: string;
    number: number;
    label: string;
    ticketClassId: string;
    tier: string;
    price: number;
    status: string;
  }[];
}

interface PaymentIntentResponseBody {
  paymentId: string;
  paymentIntentId: string;
  clientSecret: string;
  amount: number;
  currency: string;
}

interface TestAttendee {
  id: string;
  email: string;
  token: string;
  ip: string;
}

const THROTTLED_ROUTES = [
  'HoldsController-createHold',
  'HoldsController-deleteHold',
  'BookingsController-createPaymentIntent',
] as const;

const STRESS_ATTENDEE_COUNT = 24;
const EXPIRY_RACE_TRIALS = 6;

const SCENARIO_1_IP = '198.51.100.1';
const SCENARIO_2_IP = '198.51.100.2';

function throttleKeysForIps(ips: Iterable<string>): string[] {
  const keys: string[] = [];
  for (const ip of ips) {
    for (const route of THROTTLED_ROUTES) {
      const hash = createHash('sha256')
        .update(`${route}-default-${ip}`)
        .digest('hex');
      const hitKey = `eventflow:throttle:default:${hash}`;
      keys.push(hitKey, `${hitKey}:blocked`);
    }
  }
  return keys;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildSignedWebhook(
  type: 'payment_intent.succeeded' | 'payment_intent.payment_failed',
  intentId: string,
  bookingId: string,
) {
  const payload = JSON.stringify({
    id: `evt_${randomUUID().replace(/-/g, '')}`,
    object: 'event',
    type,
    data: {
      object: {
        id: intentId,
        object: 'payment_intent',
        metadata: { bookingId },
      },
    },
  });

  const signature = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: E2E_WEBHOOK_SECRET,
  });

  return { payload, signature };
}

describe('Concurrency, Idempotency Races & Expiry-vs-Checkout (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let holdsService: HoldsService;
  let paymentService: PaymentService;
  let holdExpiryQueue: Queue<HoldQueueJobData>;
  let redis: Redis;

  let runId = '';
  let organizerId = '';
  let attendees: TestAttendee[] = [];
  let raceEventId = '';
  let stressEventId = '';
  let raceSeatIds: string[] = [];
  let stressSeatIds: string[] = [];
  const usedIps = new Set<string>([SCENARIO_1_IP, SCENARIO_2_IP]);

  const mockIntents = new Map<
    string,
    { id: string; clientSecret: string; status: Stripe.PaymentIntent.Status }
  >();
  let intentCounter = 0;
  let createIntentDelayMs = 0;

  let createIntentSpy: MockInstance<PaymentService['createIntent']>;
  let refundIntentSpy: MockInstance<PaymentService['refundIntent']>;

  async function clearTestThrottleKeys(): Promise<void> {
    if (!redis || usedIps.size === 0) return;
    const keys = throttleKeysForIps(usedIps);
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  }

  async function createEventWithSeats(params: {
    title: string;
    slug: string;
    rows: string[];
    columns: number;
    price: string;
  }): Promise<{ eventId: string; seatIds: string[] }> {
    const event = await prisma.event.create({
      data: {
        title: params.title,
        slug: params.slug,
        startsAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        rows: params.rows.length,
        columns: params.columns,
        minPrice: params.price,
        status: 'PUBLISHED',
        organizerId,
      },
    });

    const ticketClass = await prisma.ticketClass.create({
      data: {
        eventId: event.id,
        name: 'Standard',
        price: params.price,
      },
    });

    await prisma.seat.createMany({
      data: params.rows.flatMap((row) =>
        Array.from({ length: params.columns }, (_, colIdx) => ({
          eventId: event.id,
          ticketClassId: ticketClass.id,
          row,
          number: colIdx + 1,
        })),
      ),
    });

    const seats = await prisma.seat.findMany({
      where: { eventId: event.id },
      orderBy: [{ row: 'asc' }, { number: 'asc' }],
      select: { id: true },
    });

    return {
      eventId: event.id,
      seatIds: seats.map((seat) => seat.id),
    };
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({
      rawBody: true,
    });
    app.set('trust proxy', 1);
    await app.init();

    prisma = app.get(PrismaService);
    jwtService = app.get(JwtService);
    holdsService = app.get(HoldsService);
    paymentService = app.get(PaymentService);
    holdExpiryQueue = app.get<Queue<HoldQueueJobData>>(
      getQueueToken(HOLD_EXPIRY_QUEUE),
    );
    const config = app.get(ConfigService<Env, true>);
    const processor = app.get(HoldExpiryProcessor);
    await processor.worker.waitUntilReady();

    redis = new Redis(getRedisConnectionConfig(config));

    createIntentSpy = vi
      .spyOn(paymentService, 'createIntent')
      .mockImplementation(async (params) => {
        if (createIntentDelayMs > 0) {
          await delay(createIntentDelayMs);
        }
        intentCounter += 1;
        const id = `pi_conc_${intentCounter}_${randomUUID().slice(0, 8)}`;
        const entry = {
          id,
          clientSecret: `${id}_secret_test`,
          status: 'requires_payment_method' as const,
        };
        mockIntents.set(id, entry);
        expect(params.amountCents).toBeGreaterThan(0);
        return entry;
      });

    vi.spyOn(paymentService, 'getIntent').mockImplementation((intentId) => {
      const entry = mockIntents.get(intentId);
      if (!entry) {
        return Promise.reject(new Error(`Unknown mock intent ${intentId}`));
      }
      return Promise.resolve(entry);
    });

    vi.spyOn(paymentService, 'cancelIntent').mockImplementation((intentId) => {
      const entry = mockIntents.get(intentId);
      if (entry) entry.status = 'canceled';
      return Promise.resolve();
    });

    refundIntentSpy = vi
      .spyOn(paymentService, 'refundIntent')
      .mockImplementation((intentId) =>
        Promise.resolve({
          id: `re_conc_${intentId}`,
          status: 'succeeded',
        }),
      );

    runId = randomUUID().slice(0, 8);

    const organizer = await prisma.user.create({
      data: {
        email: `e2e-conc-org-${runId}@example.com`,
        passwordHash: 'not-used-in-e2e',
        name: 'Concurrency E2E Organizer',
        role: 'ORGANIZER',
      },
    });
    organizerId = organizer.id;

    const createdAttendees = await Promise.all(
      Array.from({ length: STRESS_ATTENDEE_COUNT }, (_, idx) =>
        prisma.user.create({
          data: {
            email: `e2e-conc-att-${runId}-${idx}@example.com`,
            passwordHash: 'not-used-in-e2e',
            name: `Concurrency Attendee ${idx}`,
            role: 'ATTENDEE',
          },
        }),
      ),
    );

    attendees = await Promise.all(
      createdAttendees.map(async (user, idx) => {
        const ip = `198.51.100.${idx + 10}`;
        usedIps.add(ip);
        return {
          id: user.id,
          email: user.email,
          ip,
          token: await jwtService.signAsync({
            sub: user.id,
            email: user.email,
            role: user.role,
          }),
        };
      }),
    );

    for (let trial = 0; trial < EXPIRY_RACE_TRIALS; trial++) {
      usedIps.add(`198.51.100.${40 + trial}`);
    }

    await clearTestThrottleKeys();

    const raceEvent = await createEventWithSeats({
      title: `E2E Concurrency Races ${runId}`,
      slug: `e2e-conc-races-${runId}`,
      rows: ['A', 'B', 'C', 'D'],
      columns: 4,
      price: '150.00',
    });
    raceEventId = raceEvent.eventId;
    raceSeatIds = raceEvent.seatIds;

    const stressEvent = await createEventWithSeats({
      title: `E2E Concurrency Stress ${runId}`,
      slug: `e2e-conc-stress-${runId}`,
      rows: ['A', 'B', 'C', 'D'],
      columns: 5,
      price: '120.00',
    });
    stressEventId = stressEvent.eventId;
    stressSeatIds = stressEvent.seatIds;
  }, 30_000);

  afterAll(async () => {
    if (previousEnv.stripeWebhookSecret === undefined) {
      delete process.env.STRIPE_WEBHOOK_SECRET;
    } else {
      process.env.STRIPE_WEBHOOK_SECRET = previousEnv.stripeWebhookSecret;
    }

    if (previousEnv.holdTtlSeconds === undefined) {
      delete process.env.HOLD_TTL_SECONDS;
    } else {
      process.env.HOLD_TTL_SECONDS = previousEnv.holdTtlSeconds;
    }

    const eventIds = [raceEventId, stressEventId].filter(Boolean);
    const userIds = [organizerId, ...attendees.map((a) => a.id)].filter(
      Boolean,
    );

    try {
      if (prisma && eventIds.length > 0) {
        const bookings = await prisma.booking.findMany({
          where: { eventId: { in: eventIds } },
          select: { id: true },
        });

        await Promise.all(
          bookings.map((b) =>
            holdExpiryQueue.remove(holdExpiryJobId(b.id)).catch(() => 0),
          ),
        );

        await prisma.ticket.deleteMany({
          where: { bookingSeat: { booking: { eventId: { in: eventIds } } } },
        });
        await prisma.refund.deleteMany({
          where: { payment: { booking: { eventId: { in: eventIds } } } },
        });
        await prisma.payment.deleteMany({
          where: { booking: { eventId: { in: eventIds } } },
        });
        await prisma.bookingEvent.deleteMany({
          where: { booking: { eventId: { in: eventIds } } },
        });
        await prisma.bookingSeat.deleteMany({
          where: { booking: { eventId: { in: eventIds } } },
        });
        await prisma.seat.updateMany({
          where: { eventId: { in: eventIds } },
          data: { status: 'AVAILABLE', currentBookingId: null },
        });
        await prisma.booking.deleteMany({
          where: { eventId: { in: eventIds } },
        });
        await prisma.event.deleteMany({
          where: { id: { in: eventIds } },
        });
      }

      if (prisma && userIds.length > 0) {
        await prisma.idempotencyRecord.deleteMany({
          where: { userId: { in: userIds } },
        });
        await prisma.user.deleteMany({
          where: { id: { in: userIds } },
        });
      }

      await clearTestThrottleKeys();
    } finally {
      if (redis) {
        await redis.quit().catch(() => {});
      }

      if (app) {
        await app.close();
      }
    }
  }, 30_000);

  it('handles 8 concurrent identical Idempotency-Key POST /holds requests without duplicates or 500s', async () => {
    const server = app.getHttpServer() as App;
    const attendee = attendees[0]!;
    const targetSeats = [raceSeatIds[0]!, raceSeatIds[1]!];
    const idempotencyKey = `conc-hold-idem-${runId}-${randomUUID()}`;

    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        request(server)
          .post('/holds')
          .set('Authorization', `Bearer ${attendee.token}`)
          .set('X-Forwarded-For', SCENARIO_1_IP)
          .set('Idempotency-Key', idempotencyKey)
          .send({ eventId: raceEventId, seatIds: targetSeats }),
      ),
    );

    for (const res of responses) {
      expect([201, 409]).toContain(res.status);
    }

    const createdResponses = responses.filter((res) => res.status === 201);
    expect(createdResponses.length).toBeGreaterThanOrEqual(1);

    const winnerHold = createdResponses[0]!.body as HoldResponseBody;
    for (const res of createdResponses) {
      expect(res.body).toEqual(winnerHold);
    }

    const bookingCount = await prisma.booking.count({
      where: { userId: attendee.id, idempotencyKey },
    });
    expect(bookingCount).toBe(1);

    const idemRecord = await prisma.idempotencyRecord.findUnique({
      where: {
        userId_key_endpoint: {
          userId: attendee.id,
          key: idempotencyKey,
          endpoint: 'POST /holds',
        },
      },
      select: { status: true, statusCode: true },
    });
    expect(idemRecord).toEqual({ status: 'COMPLETED', statusCode: 201 });

    const dbSeats = await prisma.seat.findMany({
      where: { id: { in: targetSeats } },
      select: { id: true, status: true, currentBookingId: true },
    });
    expect(dbSeats).toHaveLength(targetSeats.length);
    expect(
      dbSeats.every(
        (seat) =>
          seat.status === 'HELD' && seat.currentBookingId === winnerHold.id,
      ),
    ).toBe(true);

    const replayRes = await request(server)
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('X-Forwarded-For', SCENARIO_1_IP)
      .set('Idempotency-Key', idempotencyKey)
      .send({ eventId: raceEventId, seatIds: targetSeats })
      .expect(201);

    expect(replayRes.body).toEqual(winnerHold);
  }, 15_000);

  it('handles 6 concurrent identical Idempotency-Key POST /bookings/:id/payment-intent requests with strictly one Stripe call', async () => {
    const server = app.getHttpServer() as App;
    const attendee = attendees[1]!;
    const targetSeats = [raceSeatIds[2]!, raceSeatIds[3]!];

    const holdRes = await request(server)
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('X-Forwarded-For', SCENARIO_2_IP)
      .set('Idempotency-Key', `conc-pi-hold-${runId}-${randomUUID()}`)
      .send({ eventId: raceEventId, seatIds: targetSeats })
      .expect(201);

    const hold = holdRes.body as HoldResponseBody;
    const piKey = `conc-pi-idem-${runId}-${randomUUID()}`;
    const payload = {
      attendeeName: 'Concurrent Checkout User',
      attendeeEmail: attendee.email,
    };

    const callsBefore = createIntentSpy.mock.calls.length;
    createIntentDelayMs = 60;

    let responses: request.Response[];
    try {
      responses = await Promise.all(
        Array.from({ length: 6 }, () =>
          request(server)
            .post(`/bookings/${hold.id}/payment-intent`)
            .set('Authorization', `Bearer ${attendee.token}`)
            .set('X-Forwarded-For', SCENARIO_2_IP)
            .set('Idempotency-Key', piKey)
            .send(payload),
        ),
      );
    } finally {
      createIntentDelayMs = 0;
    }

    for (const res of responses) {
      expect([200, 409]).toContain(res.status);
    }

    const okResponses = responses.filter((res) => res.status === 200);
    expect(okResponses.length).toBeGreaterThanOrEqual(1);

    const winnerPi = okResponses[0]!.body as PaymentIntentResponseBody;
    for (const res of okResponses) {
      expect(res.body).toEqual(winnerPi);
    }

    expect(createIntentSpy.mock.calls.length).toBe(callsBefore + 1);

    const dbPayments = await prisma.payment.findMany({
      where: { bookingId: hold.id },
      select: { id: true, status: true, transactionId: true },
    });
    expect(dbPayments).toHaveLength(1);
    expect(dbPayments[0]!.status).toBe('PENDING');
    expect(dbPayments[0]!.id).toBe(winnerPi.paymentId);
    expect(dbPayments[0]!.transactionId).toBe(winnerPi.paymentIntentId);

    const idemRecord = await prisma.idempotencyRecord.findUnique({
      where: {
        userId_key_endpoint: {
          userId: attendee.id,
          key: piKey,
          endpoint: `POST /bookings/${hold.id}/payment-intent`,
        },
      },
      select: { status: true, statusCode: true },
    });
    expect(idemRecord).toEqual({ status: 'COMPLETED', statusCode: 200 });

    const replayRes = await request(server)
      .post(`/bookings/${hold.id}/payment-intent`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('X-Forwarded-For', SCENARIO_2_IP)
      .set('Idempotency-Key', piKey)
      .send(payload)
      .expect(200);

    expect(replayRes.body).toEqual(winnerPi);
    expect(createIntentSpy.mock.calls.length).toBe(callsBefore + 1);
  }, 15_000);

  it('prevents deadlocks and overselling under 24 concurrent shuffled multi-seat hold requests across 20 seats', async () => {
    const server = app.getHttpServer() as App;
    expect(stressSeatIds).toHaveLength(20);
    expect(attendees).toHaveLength(STRESS_ATTENDEE_COUNT);

    // Sort seat UUIDs lexicographically so deliberate reversed/cyclic patterns
    // directly oppose Postgres ORDER BY id ASC lock order if sorting were missing.
    const s = [...stressSeatIds].sort();

    const overlappingSeatPatterns: number[][] = [
      // Group 0 (seats 0..3): ascending, reversed, shifted, cyclic
      [0, 1, 2],
      [2, 1, 0],
      [1, 2, 3],
      [3, 0, 1],
      // Group 1 (seats 4..7)
      [4, 5, 6],
      [6, 5, 4],
      [5, 6, 7],
      [7, 4, 5],
      // Group 2 (seats 8..11)
      [8, 9, 10],
      [10, 9, 8],
      [9, 10, 11],
      [11, 8, 9],
      // Group 3 (seats 12..15)
      [12, 13, 14],
      [14, 13, 12],
      [13, 14, 15],
      [15, 12, 13],
      // Group 4 (seats 16..19)
      [16, 17, 18],
      [18, 17, 16],
      [17, 18, 19],
      [19, 16, 17],
      // Cross-group 4-seat shuffled & wrap-around deadlock cycles
      [5, 2, 4, 3],
      [9, 8, 7, 6],
      [13, 10, 12, 11],
      [19, 0, 16, 15],
    ];

    expect(overlappingSeatPatterns).toHaveLength(STRESS_ATTENDEE_COUNT);

    const responses = await Promise.all(
      attendees.map((attendee, idx) =>
        request(server)
          .post('/holds')
          .set('Authorization', `Bearer ${attendee.token}`)
          .set('X-Forwarded-For', attendee.ip)
          .set('Idempotency-Key', `conc-stress-${runId}-${idx}-${randomUUID()}`)
          .send({
            eventId: stressEventId,
            seatIds: overlappingSeatPatterns[idx]!.map(
              (seatIdx) => s[seatIdx]!,
            ),
          }),
      ),
    );

    for (const res of responses) {
      expect([201, 409]).toContain(res.status);
    }

    const createdResponses = responses.filter((res) => res.status === 201);
    const conflictResponses = responses.filter((res) => res.status === 409);

    expect(createdResponses.length).toBeGreaterThanOrEqual(2);
    expect(createdResponses.length + conflictResponses.length).toBe(
      STRESS_ATTENDEE_COUNT,
    );

    const claimedSeatToBooking = new Map<string, string>();
    let totalClaimedSeats = 0;

    for (const res of createdResponses) {
      const hold = res.body as HoldResponseBody;
      expect(hold.status).toBe('PENDING');
      expect(hold.seats.length).toBeGreaterThanOrEqual(3);

      for (const seat of hold.seats) {
        expect(seat.status).toBe('HELD');
        expect(claimedSeatToBooking.has(seat.id)).toBe(false);
        claimedSeatToBooking.set(seat.id, hold.id);
        totalClaimedSeats += 1;
      }
    }

    expect(claimedSeatToBooking.size).toBe(totalClaimedSeats);

    const [dbSeats, dbBookings, dbBookingSeatCount] = await Promise.all([
      prisma.seat.findMany({
        where: { eventId: stressEventId },
        select: { id: true, status: true, currentBookingId: true },
      }),
      prisma.booking.findMany({
        where: { eventId: stressEventId },
        select: { id: true, status: true },
      }),
      prisma.bookingSeat.count({
        where: { booking: { eventId: stressEventId } },
      }),
    ]);

    expect(dbBookings).toHaveLength(createdResponses.length);
    expect(dbBookings.every((b) => b.status === 'PENDING')).toBe(true);
    expect(dbBookingSeatCount).toBe(totalClaimedSeats);
    const validPendingBookingIds = new Set(dbBookings.map((b) => b.id));

    const heldSeats = dbSeats.filter((seat) => seat.status === 'HELD');
    const availableSeats = dbSeats.filter(
      (seat) => seat.status === 'AVAILABLE',
    );

    expect(heldSeats).toHaveLength(totalClaimedSeats);
    expect(heldSeats.length + availableSeats.length).toBe(20);

    for (const seat of heldSeats) {
      expect(seat.currentBookingId).not.toBeNull();
      expect(validPendingBookingIds.has(seat.currentBookingId!)).toBe(true);
      expect(claimedSeatToBooking.get(seat.id)).toBe(seat.currentBookingId);
    }

    for (const seat of availableSeats) {
      expect(seat.currentBookingId).toBeNull();
    }
  }, 20_000);

  it('never leaves split-brain state across 6 concurrent expireHold vs Stripe payment_intent.succeeded webhook races', async () => {
    const server = app.getHttpServer() as App;

    for (let trial = 0; trial < EXPIRY_RACE_TRIALS; trial++) {
      const attendee = attendees[2 + trial]!;
      const trialIp = `198.51.100.${40 + trial}`;
      const trialSeatIds = [
        raceSeatIds[4 + trial * 2]!,
        raceSeatIds[5 + trial * 2]!,
      ];

      const holdRes = await request(server)
        .post('/holds')
        .set('Authorization', `Bearer ${attendee.token}`)
        .set('X-Forwarded-For', trialIp)
        .set(
          'Idempotency-Key',
          `conc-race-hold-${runId}-${trial}-${randomUUID()}`,
        )
        .send({ eventId: raceEventId, seatIds: trialSeatIds })
        .expect(201);

      const hold = holdRes.body as HoldResponseBody;

      const piRes = await request(server)
        .post(`/bookings/${hold.id}/payment-intent`)
        .set('Authorization', `Bearer ${attendee.token}`)
        .set('X-Forwarded-For', trialIp)
        .set(
          'Idempotency-Key',
          `conc-race-pi-${runId}-${trial}-${randomUUID()}`,
        )
        .send({})
        .expect(200);

      const pi = piRes.body as PaymentIntentResponseBody;

      await prisma.booking.update({
        where: { id: hold.id },
        data: { expiresAt: new Date(Date.now() - 2_000) },
      });

      const webhook = buildSignedWebhook(
        'payment_intent.succeeded',
        pi.paymentIntentId,
        hold.id,
      );

      // Trigger Supertest's lazy HTTP dispatch immediately, while sweeping
      // 0..5ms micro-offsets on expireHold to hit the live Booking FOR UPDATE
      // contention window across both orderings without serializing the race.
      const webhookPromise = request(server)
        .post('/webhooks/stripe')
        .set('Content-Type', 'application/json')
        .set('stripe-signature', webhook.signature)
        .send(webhook.payload)
        .then((res) => res);

      const expirePromise = (async () => {
        if (trial > 0) {
          await delay(trial);
        }
        return holdsService.expireHold(hold.id);
      })();

      const [expired, webhookRes] = await Promise.all([
        expirePromise,
        webhookPromise,
      ]);

      expect(webhookRes.status).toBe(200);

      const [booking, seats] = await Promise.all([
        prisma.booking.findUniqueOrThrow({
          where: { id: hold.id },
          include: {
            bookingSeats: {
              include: { ticket: true },
            },
            payments: {
              include: { refunds: true },
            },
            events: {
              select: { action: true },
            },
          },
        }),
        prisma.seat.findMany({
          where: { id: { in: trialSeatIds } },
          select: { id: true, status: true, currentBookingId: true },
        }),
      ]);

      expect(['CONFIRMED', 'EXPIRED']).toContain(booking.status);
      expect(booking.payments).toHaveLength(1);
      expect(seats).toHaveLength(trialSeatIds.length);

      const payment = booking.payments[0]!;
      const eventActions = booking.events.map((e) => e.action);
      const refundsForIntent = refundIntentSpy.mock.calls.filter(
        ([intentId]) => intentId === pi.paymentIntentId,
      );

      if (booking.status === 'CONFIRMED') {
        // Webhook won first
        expect(expired).toBe(false);
        expect(
          seats.every(
            (seat) =>
              seat.status === 'BOOKED' && seat.currentBookingId === hold.id,
          ),
        ).toBe(true);
        expect(booking.bookingSeats).toHaveLength(trialSeatIds.length);
        expect(
          booking.bookingSeats.every(
            (bs) =>
              bs.ticket !== null &&
              /^ef1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/.test(
                bs.ticket.qrCode,
              ) &&
              bs.ticket.status === 'VALID',
          ),
        ).toBe(true);
        const uniqueQrCodes = new Set(
          booking.bookingSeats.map((bs) => bs.ticket!.qrCode),
        );
        expect(uniqueQrCodes.size).toBe(trialSeatIds.length);
        expect(payment.status).toBe('SUCCESS');
        expect(payment.refunds).toHaveLength(0);
        expect(refundsForIntent).toHaveLength(0);
        expect(eventActions).toContain('CONFIRMED');
        expect(eventActions).not.toContain('EXPIRED');
        expect(eventActions).not.toContain('REFUNDED');
      } else {
        // Expiry won first
        expect(booking.status).toBe('EXPIRED');
        expect(expired).toBe(true);
        expect(
          seats.every(
            (seat) =>
              seat.status === 'AVAILABLE' && seat.currentBookingId === null,
          ),
        ).toBe(true);
        expect(booking.bookingSeats.every((bs) => bs.ticket === null)).toBe(
          true,
        );
        expect(payment.status).toBe('REFUNDED');
        expect(payment.refunds).toHaveLength(1);
        expect(payment.refunds[0]!.status).toBe('COMPLETED');
        expect(refundsForIntent).toHaveLength(1);
        expect(refundsForIntent[0]![1]).toBe(
          'Hold was expired before payment succeeded',
        );
        expect(eventActions).toContain('EXPIRED');
        expect(eventActions).toContain('REFUNDED');
        expect(eventActions).not.toContain('CONFIRMED');
      }
    }
  }, 30_000);
});
