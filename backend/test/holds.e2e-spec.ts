const SHORT_TTL_SECONDS = 3;

const previousHoldTtl = vi.hoisted(() => {
  const prev = process.env.HOLD_TTL_SECONDS;
  process.env.HOLD_TTL_SECONDS = '3';
  return prev;
});

import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { HoldExpiryProcessor } from '../src/holds/hold-expiry.processor.js';
import {
  HOLD_EXPIRY_QUEUE,
  type HoldQueueJobData,
  holdExpiryJobId,
} from '../src/holds/holds.constants.js';
import { HoldsService } from '../src/holds/holds.service.js';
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

async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 150,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('Holds & BullMQ Expiry (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let holdsService: HoldsService;
  let holdExpiryQueue: Queue<HoldQueueJobData>;

  let testEventId: string;
  let organizerId: string;
  let attendeeUsers: { id: string; email: string; token: string }[] = [];
  let seatIds: string[] = [];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    prisma = app.get(PrismaService);
    jwtService = app.get(JwtService);
    holdsService = app.get(HoldsService);
    holdExpiryQueue = app.get<Queue<HoldQueueJobData>>(
      getQueueToken(HOLD_EXPIRY_QUEUE),
    );
    const processor = app.get(HoldExpiryProcessor);
    await processor.worker.waitUntilReady();

    const runId = randomUUID().slice(0, 8);

    const organizer = await prisma.user.create({
      data: {
        email: `e2e-org-${runId}@example.com`,
        passwordHash: 'not-used-in-e2e',
        name: 'E2E Organizer',
        role: 'ORGANIZER',
      },
    });
    organizerId = organizer.id;

    const createdAttendees = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        prisma.user.create({
          data: {
            email: `e2e-att-${runId}-${idx}@example.com`,
            passwordHash: 'not-used-in-e2e',
            name: `E2E Attendee ${idx}`,
            role: 'ATTENDEE',
          },
        }),
      ),
    );

    attendeeUsers = await Promise.all(
      createdAttendees.map(async (user) => ({
        id: user.id,
        email: user.email,
        token: await jwtService.signAsync({
          sub: user.id,
          email: user.email,
          role: user.role,
        }),
      })),
    );

    const event = await prisma.event.create({
      data: {
        title: `E2E Hold Test Event ${runId}`,
        slug: `e2e-hold-test-${runId}`,
        startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        rows: 5,
        columns: 5,
        minPrice: '100.50',
        status: 'PUBLISHED',
        organizerId,
      },
    });
    testEventId = event.id;

    const ticketClass = await prisma.ticketClass.create({
      data: {
        eventId: testEventId,
        name: 'Standard',
        price: '100.50',
      },
    });

    const rows = ['A', 'B', 'C', 'D', 'E'];
    const seatData: {
      eventId: string;
      ticketClassId: string;
      row: string;
      number: number;
    }[] = [];
    for (const row of rows) {
      for (let num = 1; num <= 5; num++) {
        seatData.push({
          eventId: testEventId,
          ticketClassId: ticketClass.id,
          row,
          number: num,
        });
      }
    }

    await prisma.seat.createMany({ data: seatData });

    const createdSeats = await prisma.seat.findMany({
      where: { eventId: testEventId },
      orderBy: [{ row: 'asc' }, { number: 'asc' }],
      select: { id: true },
    });
    seatIds = createdSeats.map((seat) => seat.id);
  }, 30_000);

  afterAll(async () => {
    if (previousHoldTtl === undefined) {
      delete process.env.HOLD_TTL_SECONDS;
    } else {
      process.env.HOLD_TTL_SECONDS = previousHoldTtl;
    }

    if (prisma && testEventId) {
      const bookings = await prisma.booking.findMany({
        where: { eventId: testEventId },
        select: { id: true },
      });

      await Promise.all(
        bookings.map((b) =>
          holdExpiryQueue.remove(holdExpiryJobId(b.id)).catch(() => 0),
        ),
      );

      const userIds = [organizerId, ...attendeeUsers.map((u) => u.id)];

      await prisma.bookingEvent.deleteMany({
        where: { booking: { eventId: testEventId } },
      });
      await prisma.bookingSeat.deleteMany({
        where: { booking: { eventId: testEventId } },
      });
      await prisma.seat.updateMany({
        where: { eventId: testEventId },
        data: { status: 'AVAILABLE', currentBookingId: null },
      });
      await prisma.booking.deleteMany({
        where: { eventId: testEventId },
      });
      await prisma.idempotencyRecord.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.event.delete({
        where: { id: testEventId },
      });
      await prisma.user.deleteMany({
        where: { id: { in: userIds } },
      });
    }

    if (app) {
      await app.close();
    }
  }, 30_000);

  it(
    'automatically expires a hold via BullMQ after short TTL and releases seats',
    async () => {
      const user = attendeeUsers[0]!;
      const targetSeats = [seatIds[0]!, seatIds[1]!];

      const createRes = await request(app.getHttpServer())
        .post('/holds')
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', `ttl-${randomUUID()}`)
        .send({ eventId: testEventId, seatIds: targetSeats })
        .expect(201);

      const hold = createRes.body as HoldResponseBody;
      expect(hold.status).toBe('PENDING');
      const remainingMs = Date.parse(hold.expiresAt) - Date.now();
      expect(remainingMs).toBeGreaterThan(0);
      expect(remainingMs).toBeLessThanOrEqual(SHORT_TTL_SECONDS * 1000 + 1_000);
      expect(hold.subtotal).toBe(201);
      expect(hold.serviceFee).toBe(10.05);
      expect(hold.totalPrice).toBe(211.05);
      expect(hold.seats).toHaveLength(2);
      expect(hold.seats.every((s) => s.status === 'HELD')).toBe(true);

      // Delayed job is scheduled in Redis
      const scheduledJob = await holdExpiryQueue.getJob(
        holdExpiryJobId(hold.id),
      );
      expect(scheduledJob).toBeDefined();
      expect(await scheduledJob!.getState()).toBe('delayed');

      // Active hold appears in GET /holds and GET /holds/:id
      const listRes = await request(app.getHttpServer())
        .get('/holds')
        .query({ eventId: testEventId })
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);
      expect(
        (listRes.body as HoldResponseBody[]).some((h) => h.id === hold.id),
      ).toBe(true);

      // Wait for real HoldExpiryProcessor worker to fire after shortTtlSeconds
      await waitForCondition(async () => {
        const current = await prisma.booking.findUnique({
          where: { id: hold.id },
          select: { status: true },
        });
        return current?.status === 'EXPIRED';
      }, 10_000);

      const releasedSeats = await prisma.seat.findMany({
        where: { id: { in: targetSeats } },
        select: { status: true, currentBookingId: true },
      });
      expect(releasedSeats).toHaveLength(2);
      expect(
        releasedSeats.every(
          (s) => s.status === 'AVAILABLE' && s.currentBookingId === null,
        ),
      ).toBe(true);

      const events = await prisma.bookingEvent.findMany({
        where: { bookingId: hold.id },
        select: { action: true },
      });
      expect(events.map((e) => e.action)).toEqual(
        expect.arrayContaining(['CREATED', 'EXPIRED']),
      );

      const afterGetRes = await request(app.getHttpServer())
        .get(`/holds/${hold.id}`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);
      expect((afterGetRes.body as HoldResponseBody).status).toBe('EXPIRED');

      // Released seats can immediately be held again
      const reholdRes = await request(app.getHttpServer())
        .post('/holds')
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', `rehold-${randomUUID()}`)
        .send({ eventId: testEventId, seatIds: targetSeats })
        .expect(201);
      const rehold = reholdRes.body as HoldResponseBody;
      await request(app.getHttpServer())
        .delete(`/holds/${rehold.id}`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(204);
    },
    15_000,
  );

  it('prevents overselling and deadlocks under parallel overlapping hold requests', async () => {
    const targetSeats = [seatIds[2]!, seatIds[3]!];
    const reversedSeats = [seatIds[3]!, seatIds[2]!];

    const responses = await Promise.all(
      attendeeUsers.map((user, idx) =>
        request(app.getHttpServer())
          .post('/holds')
          .set('Authorization', `Bearer ${user.token}`)
          .set('Idempotency-Key', `race-${idx}-${randomUUID()}`)
          .send({
            eventId: testEventId,
            seatIds: idx % 2 === 0 ? targetSeats : reversedSeats,
          }),
      ),
    );

    const created = responses.filter((res) => res.status === 201);
    const conflicts = responses.filter((res) => res.status === 409);

    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(attendeeUsers.length - 1);

    const winnerHold = created[0]!.body as HoldResponseBody;
    const winnerIndex = responses.findIndex((res) => res.status === 201);

    const dbSeats = await prisma.seat.findMany({
      where: { id: { in: targetSeats } },
      select: { status: true, currentBookingId: true },
    });
    expect(
      dbSeats.every(
        (s) => s.status === 'HELD' && s.currentBookingId === winnerHold.id,
      ),
    ).toBe(true);

    // Clean up winning hold
    await request(app.getHttpServer())
      .delete(`/holds/${winnerHold.id}`)
      .set('Authorization', `Bearer ${attendeeUsers[winnerIndex]!.token}`)
      .expect(204);
  });

  it('replays identical idempotency key (even with reordered seats) and rejects payload mismatch with 422', async () => {
    const user = attendeeUsers[1]!;
    const key = `idem-${randomUUID()}`;
    const pair = [seatIds[4]!, seatIds[5]!];
    const differentSeat = [seatIds[6]!];

    const first = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', key)
      .send({ eventId: testEventId, seatIds: [pair[1]!, pair[0]!] })
      .expect(201);

    const replay = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', key)
      .send({ eventId: testEventId, seatIds: [pair[0]!, pair[1]!] })
      .expect(201);

    const firstHold = first.body as HoldResponseBody;
    const replayHold = replay.body as HoldResponseBody;
    expect(replayHold).toEqual(firstHold);

    const matchingBookings = await prisma.booking.count({
      where: { userId: user.id, idempotencyKey: key },
    });
    expect(matchingBookings).toBe(1);

    await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', key)
      .send({ eventId: testEventId, seatIds: differentSeat })
      .expect(422);

    await request(app.getHttpServer())
      .delete(`/holds/${firstHold.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .expect(204);
  });

  it('releases seats, removes the Redis expiry job, and is idempotent on DELETE /holds/:id', async () => {
    const user = attendeeUsers[2]!;
    const targetSeats = [seatIds[7]!, seatIds[8]!];

    const createRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', `cancel-${randomUUID()}`)
      .send({ eventId: testEventId, seatIds: targetSeats })
      .expect(201);
    const hold = createRes.body as HoldResponseBody;

    expect(
      await holdExpiryQueue.getJob(holdExpiryJobId(hold.id)),
    ).toBeDefined();

    await request(app.getHttpServer())
      .delete(`/holds/${hold.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .expect(204);

    const booking = await prisma.booking.findUniqueOrThrow({
      where: { id: hold.id },
      select: { status: true },
    });
    expect(booking.status).toBe('CANCELLED');

    const dbSeats = await prisma.seat.findMany({
      where: { id: { in: targetSeats } },
      select: { status: true, currentBookingId: true },
    });
    expect(
      dbSeats.every(
        (s) => s.status === 'AVAILABLE' && s.currentBookingId === null,
      ),
    ).toBe(true);

    expect(
      await holdExpiryQueue.getJob(holdExpiryJobId(hold.id)),
    ).toBeUndefined();

    // Second DELETE is naturally idempotent (204) and creates no duplicate CANCELLED event
    await request(app.getHttpServer())
      .delete(`/holds/${hold.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .expect(204);

    const cancelEvents = await prisma.bookingEvent.count({
      where: { bookingId: hold.id, action: 'CANCELLED' },
    });
    expect(cancelEvents).toBe(1);
  });

  it('expires overdue holds whose BullMQ job was missed via sweepOverdueHolds', async () => {
    const user = attendeeUsers[3]!;
    const targetSeats = [seatIds[9]!, seatIds[10]!];

    const createRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', `sweep-${randomUUID()}`)
      .send({ eventId: testEventId, seatIds: targetSeats })
      .expect(201);
    const hold = createRes.body as HoldResponseBody;

    // Simulate a missed/lost Redis job and an overdue booking in Postgres
    await holdExpiryQueue.remove(holdExpiryJobId(hold.id));
    await prisma.booking.update({
      where: { id: hold.id },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });

    // Read-time expiry check already reports EXPIRED before sweep runs
    const readRes = await request(app.getHttpServer())
      .get(`/holds/${hold.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .expect(200);
    expect((readRes.body as HoldResponseBody).status).toBe('EXPIRED');

    const sweptCount = await holdsService.sweepOverdueHolds();
    expect(sweptCount).toBeGreaterThanOrEqual(1);

    const booking = await prisma.booking.findUniqueOrThrow({
      where: { id: hold.id },
      select: { status: true },
    });
    expect(booking.status).toBe('EXPIRED');

    const dbSeats = await prisma.seat.findMany({
      where: { id: { in: targetSeats } },
      select: { status: true, currentBookingId: true },
    });
    expect(
      dbSeats.every(
        (s) => s.status === 'AVAILABLE' && s.currentBookingId === null,
      ),
    ).toBe(true);
  });

  it('enforces per-user seat quota under concurrent disjoint hold requests via advisory lock', async () => {
    const user = attendeeUsers[4]!;
    // 3 disjoint groups of 4 seats = 12 total > MAX_SEATS_PER_USER_PER_EVENT (10)
    const batches = [
      seatIds.slice(11, 15),
      seatIds.slice(15, 19),
      seatIds.slice(19, 23),
    ];

    const responses = await Promise.all(
      batches.map((batch, idx) =>
        request(app.getHttpServer())
          .post('/holds')
          .set('Authorization', `Bearer ${user.token}`)
          .set('Idempotency-Key', `quota-${idx}-${randomUUID()}`)
          .send({ eventId: testEventId, seatIds: batch }),
      ),
    );

    const created = responses.filter((res) => res.status === 201);
    const conflicts = responses.filter((res) => res.status === 409);

    expect(created).toHaveLength(2);
    expect(conflicts).toHaveLength(1);

    // Clean up both created holds
    for (const res of created) {
      const hold = res.body as HoldResponseBody;
      await request(app.getHttpServer())
        .delete(`/holds/${hold.id}`)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(204);
    }
  });
});
