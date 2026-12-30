const SHORT_TTL_SECONDS = 3;
const E2E_WEBHOOK_SECRET = 'whsec_test_e2e_realtime_secret_987654';

const previousEnv = vi.hoisted(() => {
  const prev = {
    holdTtlSeconds: process.env.HOLD_TTL_SECONDS,
    stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  };
  process.env.HOLD_TTL_SECONDS = '3';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_e2e_realtime_secret_987654';
  return prev;
});

import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { io, type Socket as ClientSocket } from 'socket.io-client';
import Stripe from 'stripe';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { Env } from '../src/config/env.schema.js';
import { HoldExpiryProcessor } from '../src/holds/hold-expiry.processor.js';
import {
  HOLD_EXPIRY_QUEUE,
  type HoldQueueJobData,
  holdExpiryJobId,
} from '../src/holds/holds.constants.js';
import { PaymentService } from '../src/payment/payment.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RedisIoAdapter } from '../src/realtime/redis-io.adapter.js';
import type { RoomAck } from '../src/realtime/types/room-ack.js';
import type { SeatsUpdatedPayload } from '../src/realtime/types/seats-updated-payload.js';

interface HoldResponseBody {
  id: string;
  eventId: string;
  status: string;
  expiresAt: string;
  totalPrice: number;
  seats: { id: string; status: string }[];
}

interface PaymentIntentResponseBody {
  paymentId: string;
  paymentIntentId: string;
  clientSecret: string;
  amount: number;
  currency: string;
}

interface ServerToClientEvents {
  'seats:updated': (payload: SeatsUpdatedPayload) => void;
}

interface ClientToServerEvents {
  'event:join': (payload: unknown, ack: (response: RoomAck) => void) => void;
  'event:leave': (payload: unknown, ack: (response: RoomAck) => void) => void;
}

type SeatsClientSocket = ClientSocket<
  ServerToClientEvents,
  ClientToServerEvents
>;

interface PendingWaiter {
  predicate: (payload: SeatsUpdatedPayload) => boolean;
  resolve: (payload: SeatsUpdatedPayload) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface TrackedClient {
  socket: SeatsClientSocket;
  allEvents: SeatsUpdatedPayload[];
  join: (payload: unknown) => Promise<RoomAck>;
  leave: (payload: unknown) => Promise<RoomAck>;
  waitForUpdate: (
    predicate?: (payload: SeatsUpdatedPayload) => boolean,
    timeoutMs?: number,
  ) => Promise<SeatsUpdatedPayload>;
  disconnect: () => void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertPublicSeatsUpdatedPayload(
  payload: SeatsUpdatedPayload,
  expected: {
    eventId: string;
    seatIds: string[];
    status: SeatsUpdatedPayload['status'];
  },
): void {
  expect(Object.keys(payload).sort()).toEqual([
    'eventId',
    'seatIds',
    'status',
    'updatedAt',
  ]);
  expect(payload.eventId).toBe(expected.eventId);
  expect(payload.seatIds).toEqual(expected.seatIds);
  expect(payload.status).toBe(expected.status);
  expect(typeof payload.updatedAt).toBe('string');
  expect(Number.isNaN(Date.parse(payload.updatedAt))).toBe(false);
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

async function connectClient(serverUrl: string): Promise<TrackedClient> {
  const socket = io(`${serverUrl}/seats`, {
    forceNew: true,
    transports: ['websocket'],
    reconnection: false,
  }) as SeatsClientSocket;

  const allEvents: SeatsUpdatedPayload[] = [];
  const unreadEvents: SeatsUpdatedPayload[] = [];
  const waiters: PendingWaiter[] = [];

  socket.on('seats:updated', (payload: SeatsUpdatedPayload) => {
    allEvents.push(payload);
    const waiterIndex = waiters.findIndex((waiter) =>
      waiter.predicate(payload),
    );
    if (waiterIndex !== -1) {
      const [waiter] = waiters.splice(waiterIndex, 1);
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(payload);
      }
      return;
    }
    unreadEvents.push(payload);
  });

  await new Promise<void>((resolve, reject) => {
    const onConnect = () => {
      clearTimeout(timer);
      socket.off('connect_error', onConnectError);
      resolve();
    };
    const onConnectError = (err: Error) => {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.disconnect();
      reject(err);
    };
    const timer = setTimeout(() => {
      socket.off('connect', onConnect);
      socket.off('connect_error', onConnectError);
      socket.disconnect();
      reject(new Error('Timed out waiting for Socket.IO client connection'));
    }, 5_000);

    socket.once('connect', onConnect);
    socket.once('connect_error', onConnectError);
  });

  return {
    socket,
    allEvents,
    join: (payload: unknown) =>
      socket.timeout(5_000).emitWithAck('event:join', payload),
    leave: (payload: unknown) =>
      socket.timeout(5_000).emitWithAck('event:leave', payload),
    waitForUpdate: (
      predicate: (payload: SeatsUpdatedPayload) => boolean = () => true,
      timeoutMs = 5_000,
    ) => {
      const matchIndex = unreadEvents.findIndex(predicate);
      if (matchIndex !== -1) {
        const [matched] = unreadEvents.splice(matchIndex, 1);
        return Promise.resolve(matched!);
      }

      return new Promise<SeatsUpdatedPayload>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(waiter);
          if (idx !== -1) {
            waiters.splice(idx, 1);
          }
          reject(
            new Error(
              `Timed out waiting for seats:updated after ${timeoutMs}ms`,
            ),
          );
        }, timeoutMs);

        const waiter: PendingWaiter = {
          predicate,
          resolve,
          timer,
        };
        waiters.push(waiter);
      });
    },
    disconnect: () => {
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
      }
      socket.removeAllListeners();
      socket.disconnect();
    },
  };
}

describe('Real-Time Seat Updates (e2e)', () => {
  let app: INestApplication<App>;
  let redisIoAdapter: RedisIoAdapter | undefined;
  let redisCleanupClient: Redis | undefined;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let paymentService: PaymentService;
  let holdExpiryQueue: Queue<HoldQueueJobData>;
  let serverUrl: string;

  let organizerId: string;
  let attendee: { id: string; email: string; token: string };
  let eventAId: string;
  let eventBId: string;
  let draftEventId: string;
  let eventASeatIds: string[] = [];
  let eventBSeatIds: string[] = [];

  const activeClients: TrackedClient[] = [];
  const mockIntents = new Map<
    string,
    { id: string; clientSecret: string; status: Stripe.PaymentIntent.Status }
  >();
  let intentCounter = 0;

  async function openClient(): Promise<TrackedClient> {
    const client = await connectClient(serverUrl);
    activeClients.push(client);
    return client;
  }

  async function seedEventWithSeats(params: {
    title: string;
    slug: string;
    status: 'PUBLISHED' | 'DRAFT';
    rows: string[];
    columns: number;
  }): Promise<{ eventId: string; seatIds: string[] }> {
    const event = await prisma.event.create({
      data: {
        title: params.title,
        slug: params.slug,
        startsAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        rows: params.rows.length,
        columns: params.columns,
        minPrice: '150.00',
        status: params.status,
        organizerId,
      },
    });

    const ticketClass = await prisma.ticketClass.create({
      data: {
        eventId: event.id,
        name: 'Standard',
        price: '150.00',
      },
    });

    await prisma.seat.createMany({
      data: params.rows.flatMap((row) =>
        Array.from({ length: params.columns }, (_, idx) => ({
          eventId: event.id,
          ticketClassId: ticketClass.id,
          row,
          number: idx + 1,
        })),
      ),
    });

    const seats = await prisma.seat.findMany({
      where: { eventId: event.id },
      orderBy: [{ row: 'asc' }, { number: 'asc' }],
      select: { id: true },
    });

    return { eventId: event.id, seatIds: seats.map((seat) => seat.id) };
  }

  beforeAll(async () => {
    const runId = randomUUID().slice(0, 8);

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication({ rawBody: true });

    const config = app.get<ConfigService<Env, true>>(ConfigService);
    const corsOrigins = config
      .get('CORS_ORIGIN', { infer: true })
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    const redisHost = config.get('REDIS_HOST', { infer: true });
    const redisPort = config.get('REDIS_PORT', { infer: true });

    redisIoAdapter = new RedisIoAdapter(app, {
      corsOrigins,
      redisHost,
      redisPort,
      keyPrefix: `eventflow:socket.io:e2e:${runId}`,
    });
    await redisIoAdapter.connectToRedis();
    expect(redisIoAdapter.isRedisConnected).toBe(true);
    app.useWebSocketAdapter(redisIoAdapter);

    await app.listen(0, '127.0.0.1');
    serverUrl = await app.getUrl();

    redisCleanupClient = new Redis({
      host: redisHost,
      port: redisPort,
      lazyConnect: true,
    });
    redisCleanupClient.on('error', () => {});
    await redisCleanupClient.connect();

    prisma = app.get(PrismaService);
    jwtService = app.get(JwtService);
    paymentService = app.get(PaymentService);
    holdExpiryQueue = app.get<Queue<HoldQueueJobData>>(
      getQueueToken(HOLD_EXPIRY_QUEUE),
    );
    const processor = app.get(HoldExpiryProcessor);
    await processor.worker.waitUntilReady();

    vi.spyOn(paymentService, 'createIntent').mockImplementation((params) => {
      intentCounter += 1;
      const id = `pi_e2e_rt_${intentCounter}_${randomUUID().slice(0, 8)}`;
      const entry = {
        id,
        clientSecret: `${id}_secret_test`,
        status: 'requires_payment_method' as const,
      };
      mockIntents.set(id, entry);
      expect(params.amountCents).toBeGreaterThan(0);
      return Promise.resolve(entry);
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

    vi.spyOn(paymentService, 'refundIntent').mockImplementation((intentId) =>
      Promise.resolve({
        id: `re_e2e_rt_${intentId}`,
        status: 'succeeded',
      }),
    );

    const [orgUser, attUser] = await Promise.all([
      prisma.user.create({
        data: {
          email: `e2e-rt-org-${runId}@example.com`,
          passwordHash: 'not-used-in-e2e',
          name: 'Realtime E2E Organizer',
          role: 'ORGANIZER',
        },
      }),
      prisma.user.create({
        data: {
          email: `e2e-rt-att-${runId}@example.com`,
          passwordHash: 'not-used-in-e2e',
          name: 'Realtime E2E Attendee',
          role: 'ATTENDEE',
        },
      }),
    ]);

    organizerId = orgUser.id;
    attendee = {
      id: attUser.id,
      email: attUser.email,
      token: await jwtService.signAsync({
        sub: attUser.id,
        email: attUser.email,
        role: attUser.role,
      }),
    };

    const [seededA, seededB, seededDraft] = await Promise.all([
      seedEventWithSeats({
        title: `E2E Realtime Event A ${runId}`,
        slug: `e2e-rt-event-a-${runId}`,
        status: 'PUBLISHED',
        rows: ['A', 'B'],
        columns: 6,
      }),
      seedEventWithSeats({
        title: `E2E Realtime Event B ${runId}`,
        slug: `e2e-rt-event-b-${runId}`,
        status: 'PUBLISHED',
        rows: ['A'],
        columns: 4,
      }),
      seedEventWithSeats({
        title: `E2E Realtime Draft Event ${runId}`,
        slug: `e2e-rt-draft-${runId}`,
        status: 'DRAFT',
        rows: ['A'],
        columns: 2,
      }),
    ]);

    eventAId = seededA.eventId;
    eventASeatIds = seededA.seatIds;
    eventBId = seededB.eventId;
    eventBSeatIds = seededB.seatIds;
    draftEventId = seededDraft.eventId;
  }, 30_000);

  afterEach(() => {
    for (const client of activeClients.splice(0)) {
      client.disconnect();
    }
  });

  afterAll(async () => {
    if (previousEnv.holdTtlSeconds === undefined) {
      delete process.env.HOLD_TTL_SECONDS;
    } else {
      process.env.HOLD_TTL_SECONDS = previousEnv.holdTtlSeconds;
    }

    if (previousEnv.stripeWebhookSecret === undefined) {
      delete process.env.STRIPE_WEBHOOK_SECRET;
    } else {
      process.env.STRIPE_WEBHOOK_SECRET = previousEnv.stripeWebhookSecret;
    }

    for (const client of activeClients.splice(0)) {
      client.disconnect();
    }

    try {
      const eventIds = [eventAId, eventBId, draftEventId].filter(Boolean);
      const userIds = [organizerId, attendee?.id].filter(Boolean);

      if (prisma && eventIds.length > 0) {
        const bookings = await prisma.booking.findMany({
          where: { eventId: { in: eventIds } },
          select: { id: true },
        });

        if (holdExpiryQueue) {
          await Promise.all(
            bookings.map((booking) =>
              holdExpiryQueue
                .remove(holdExpiryJobId(booking.id))
                .catch(() => 0),
            ),
          );
        }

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
        if (userIds.length > 0) {
          await prisma.idempotencyRecord.deleteMany({
            where: { userId: { in: userIds } },
          });
        }
        await prisma.event.deleteMany({
          where: { id: { in: eventIds } },
        });
      }

      if (prisma && userIds.length > 0) {
        await prisma.user.deleteMany({
          where: { id: { in: userIds } },
        });
      }

      if (redisCleanupClient?.status === 'ready') {
        const throttleKeys = await redisCleanupClient.keys(
          'eventflow:throttle:*',
        );
        if (throttleKeys.length > 0) {
          await redisCleanupClient.del(...throttleKeys);
        }
      }
    } finally {
      if (redisCleanupClient) {
        if (redisCleanupClient.status === 'ready') {
          await redisCleanupClient.quit().catch(() => {
            redisCleanupClient?.disconnect();
          });
        } else {
          redisCleanupClient.disconnect();
        }
      }

      if (app) {
        await app.close();
      }

      if (redisIoAdapter) {
        await redisIoAdapter.dispose();
      }
    }
  }, 30_000);

  it('enforces event:join and event:leave guards, normalizes uppercase UUIDs, and unsubscribes on event:leave', async () => {
    const client = await openClient();
    const observer = await openClient();

    await expect(client.join({ eventId: 'not-a-uuid' })).resolves.toEqual({
      ok: false,
      error: 'Invalid event ID',
    });

    await expect(client.leave({ eventId: 'not-a-uuid' })).resolves.toEqual({
      ok: false,
      error: 'Invalid event ID',
    });

    await expect(client.join({ eventId: randomUUID() })).resolves.toEqual({
      ok: false,
      error: 'Event not found',
    });

    await expect(client.join({ eventId: draftEventId })).resolves.toEqual({
      ok: false,
      error: 'Event not found',
    });

    await expect(
      client.join({ eventId: eventAId.toUpperCase() }),
    ).resolves.toEqual({
      ok: true,
      eventId: eventAId,
    });

    await expect(observer.join({ eventId: eventAId })).resolves.toEqual({
      ok: true,
      eventId: eventAId,
    });

    await expect(client.leave({ eventId: eventAId })).resolves.toEqual({
      ok: true,
      eventId: eventAId,
    });

    const targetSeat = [eventASeatIds[0]!];
    const observerHeldPromise = observer.waitForUpdate(
      (payload) => payload.status === 'HELD',
    );

    const holdRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `rt-leave-${randomUUID()}`)
      .send({ eventId: eventAId, seatIds: targetSeat })
      .expect(201);
    const hold = holdRes.body as HoldResponseBody;

    const observerHeld = await observerHeldPromise;
    assertPublicSeatsUpdatedPayload(observerHeld, {
      eventId: eventAId,
      seatIds: targetSeat,
      status: 'HELD',
    });

    await delay(300);
    expect(client.allEvents).toHaveLength(0);

    const observerReleasedPromise = observer.waitForUpdate(
      (payload) => payload.status === 'AVAILABLE',
    );
    await request(app.getHttpServer())
      .delete(`/holds/${hold.id}`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .expect(204);
    await observerReleasedPromise;
  });

  it('isolates rooms between Event A and Event B and exposes only public payload keys', async () => {
    const clientA = await openClient();
    const clientB = await openClient();

    await expect(clientA.join({ eventId: eventAId })).resolves.toEqual({
      ok: true,
      eventId: eventAId,
    });
    await expect(clientB.join({ eventId: eventBId })).resolves.toEqual({
      ok: true,
      eventId: eventBId,
    });

    const targetSeats = [eventASeatIds[1]!, eventASeatIds[2]!].sort();
    const heldPromise = clientA.waitForUpdate(
      (payload) => payload.status === 'HELD',
    );

    const holdRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `rt-iso-${randomUUID()}`)
      .send({ eventId: eventAId, seatIds: targetSeats })
      .expect(201);
    const hold = holdRes.body as HoldResponseBody;

    const heldPayload = await heldPromise;
    assertPublicSeatsUpdatedPayload(heldPayload, {
      eventId: eventAId,
      seatIds: targetSeats,
      status: 'HELD',
    });

    await delay(300);
    expect(clientB.allEvents).toHaveLength(0);

    const releasedPromise = clientA.waitForUpdate(
      (payload) => payload.status === 'AVAILABLE',
    );
    await request(app.getHttpServer())
      .delete(`/holds/${hold.id}`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .expect(204);

    const releasedPayload = await releasedPromise;
    assertPublicSeatsUpdatedPayload(releasedPayload, {
      eventId: eventAId,
      seatIds: targetSeats,
      status: 'AVAILABLE',
    });

    await delay(250);
    expect(clientB.allEvents).toHaveLength(0);
  });

  it('switches a client from Event A to Event B on event:join and stops delivering Event A updates', async () => {
    const switcher = await openClient();
    const probeA = await openClient();

    await expect(switcher.join({ eventId: eventAId })).resolves.toEqual({
      ok: true,
      eventId: eventAId,
    });
    await expect(probeA.join({ eventId: eventAId })).resolves.toEqual({
      ok: true,
      eventId: eventAId,
    });

    await expect(switcher.join({ eventId: eventBId })).resolves.toEqual({
      ok: true,
      eventId: eventBId,
    });

    const seatA = [eventASeatIds[3]!];
    const probeAHeldPromise = probeA.waitForUpdate(
      (payload) => payload.status === 'HELD',
    );
    const holdARes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `rt-switch-a-${randomUUID()}`)
      .send({ eventId: eventAId, seatIds: seatA })
      .expect(201);
    const holdA = holdARes.body as HoldResponseBody;

    await probeAHeldPromise;
    await delay(300);
    expect(switcher.allEvents).toHaveLength(0);

    const probeAReleasedPromise = probeA.waitForUpdate(
      (payload) => payload.status === 'AVAILABLE',
    );
    await request(app.getHttpServer())
      .delete(`/holds/${holdA.id}`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .expect(204);
    await probeAReleasedPromise;

    const seatB = [eventBSeatIds[0]!];
    const switcherHeldPromise = switcher.waitForUpdate(
      (payload) => payload.status === 'HELD',
    );
    const holdBRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `rt-switch-b-${randomUUID()}`)
      .send({ eventId: eventBId, seatIds: seatB })
      .expect(201);
    const holdB = holdBRes.body as HoldResponseBody;

    const switcherHeld = await switcherHeldPromise;
    assertPublicSeatsUpdatedPayload(switcherHeld, {
      eventId: eventBId,
      seatIds: seatB,
      status: 'HELD',
    });

    const switcherReleasedPromise = switcher.waitForUpdate(
      (payload) => payload.status === 'AVAILABLE',
    );
    await request(app.getHttpServer())
      .delete(`/holds/${holdB.id}`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .expect(204);

    const switcherReleased = await switcherReleasedPromise;
    assertPublicSeatsUpdatedPayload(switcherReleased, {
      eventId: eventBId,
      seatIds: seatB,
      status: 'AVAILABLE',
    });

    expect(probeA.allEvents.every((event) => event.eventId === eventAId)).toBe(
      true,
    );
  });

  it('broadcasts HELD with sorted seatIds on POST /holds, suppresses duplicates on replay, and broadcasts AVAILABLE on DELETE /holds/:id', async () => {
    const client = await openClient();
    await expect(client.join({ eventId: eventAId })).resolves.toEqual({
      ok: true,
      eventId: eventAId,
    });

    const rawPair = [eventASeatIds[4]!, eventASeatIds[5]!];
    const expectedSorted = [...rawPair].sort();
    const reversedPair = [...expectedSorted].reverse();
    const idemKey = `rt-idem-${randomUUID()}`;

    const heldPromise = client.waitForUpdate(
      (payload) => payload.status === 'HELD',
    );
    const createRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', idemKey)
      .send({ eventId: eventAId, seatIds: reversedPair })
      .expect(201);
    const hold = createRes.body as HoldResponseBody;

    const heldPayload = await heldPromise;
    assertPublicSeatsUpdatedPayload(heldPayload, {
      eventId: eventAId,
      seatIds: expectedSorted,
      status: 'HELD',
    });

    const replayRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', idemKey)
      .send({ eventId: eventAId, seatIds: expectedSorted })
      .expect(201);
    expect(replayRes.body).toEqual(hold);

    await delay(400);
    expect(client.allEvents).toHaveLength(1);

    const releasedPromise = client.waitForUpdate(
      (payload) => payload.status === 'AVAILABLE',
    );
    await request(app.getHttpServer())
      .delete(`/holds/${hold.id}`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .expect(204);

    const releasedPayload = await releasedPromise;
    assertPublicSeatsUpdatedPayload(releasedPayload, {
      eventId: eventAId,
      seatIds: expectedSorted,
      status: 'AVAILABLE',
    });

    await request(app.getHttpServer())
      .delete(`/holds/${hold.id}`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .expect(204);

    await delay(300);
    expect(client.allEvents).toHaveLength(2);
  });

  it('automatically broadcasts AVAILABLE when BullMQ expires a short-TTL hold', async () => {
    const client = await openClient();
    await expect(client.join({ eventId: eventAId })).resolves.toEqual({
      ok: true,
      eventId: eventAId,
    });

    const expectedSorted = [eventASeatIds[6]!, eventASeatIds[7]!].sort();

    const heldPromise = client.waitForUpdate(
      (payload) => payload.status === 'HELD',
    );
    const createRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `rt-ttl-${randomUUID()}`)
      .send({ eventId: eventAId, seatIds: expectedSorted })
      .expect(201);
    const hold = createRes.body as HoldResponseBody;

    const remainingMs = Date.parse(hold.expiresAt) - Date.now();
    expect(remainingMs).toBeGreaterThan(0);
    expect(remainingMs).toBeLessThanOrEqual(SHORT_TTL_SECONDS * 1000 + 1_000);

    const heldPayload = await heldPromise;
    assertPublicSeatsUpdatedPayload(heldPayload, {
      eventId: eventAId,
      seatIds: expectedSorted,
      status: 'HELD',
    });

    const expiredPayload = await client.waitForUpdate(
      (payload) => payload.status === 'AVAILABLE',
      10_000,
    );
    assertPublicSeatsUpdatedPayload(expiredPayload, {
      eventId: eventAId,
      seatIds: expectedSorted,
      status: 'AVAILABLE',
    });

    const [booking, seats] = await Promise.all([
      prisma.booking.findUniqueOrThrow({
        where: { id: hold.id },
        select: { status: true },
      }),
      prisma.seat.findMany({
        where: { id: { in: expectedSorted } },
        select: { status: true, currentBookingId: true },
      }),
    ]);

    expect(booking.status).toBe('EXPIRED');
    expect(seats).toHaveLength(2);
    expect(
      seats.every(
        (seat) => seat.status === 'AVAILABLE' && seat.currentBookingId === null,
      ),
    ).toBe(true);
  }, 15_000);

  it('broadcasts BOOKED on signed Stripe payment_intent.succeeded webhook and ignores duplicate delivery', async () => {
    const client = await openClient();
    await expect(client.join({ eventId: eventAId })).resolves.toEqual({
      ok: true,
      eventId: eventAId,
    });

    const expectedSorted = [eventASeatIds[8]!, eventASeatIds[9]!].sort();

    const heldPromise = client.waitForUpdate(
      (payload) => payload.status === 'HELD',
    );
    const holdRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `rt-book-${randomUUID()}`)
      .send({ eventId: eventAId, seatIds: expectedSorted })
      .expect(201);
    const hold = holdRes.body as HoldResponseBody;

    const heldPayload = await heldPromise;
    assertPublicSeatsUpdatedPayload(heldPayload, {
      eventId: eventAId,
      seatIds: expectedSorted,
      status: 'HELD',
    });

    const piRes = await request(app.getHttpServer())
      .post(`/bookings/${hold.id}/payment-intent`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `rt-pi-${randomUUID()}`)
      .send({
        attendeeName: 'Realtime Buyer',
        attendeeEmail: 'buyer@example.com',
      })
      .expect(200);
    const pi = piRes.body as PaymentIntentResponseBody;

    const webhook = buildSignedWebhook(
      'payment_intent.succeeded',
      pi.paymentIntentId,
      hold.id,
    );

    const bookedPromise = client.waitForUpdate(
      (payload) => payload.status === 'BOOKED',
    );
    await request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', webhook.signature)
      .send(webhook.payload)
      .expect(200);

    const bookedPayload = await bookedPromise;
    assertPublicSeatsUpdatedPayload(bookedPayload, {
      eventId: eventAId,
      seatIds: expectedSorted,
      status: 'BOOKED',
    });

    const [booking, seats] = await Promise.all([
      prisma.booking.findUniqueOrThrow({
        where: { id: hold.id },
        select: { status: true },
      }),
      prisma.seat.findMany({
        where: { id: { in: expectedSorted } },
        select: { status: true, currentBookingId: true },
      }),
    ]);

    expect(booking.status).toBe('CONFIRMED');
    expect(seats).toHaveLength(2);
    expect(
      seats.every(
        (seat) => seat.status === 'BOOKED' && seat.currentBookingId === hold.id,
      ),
    ).toBe(true);

    await request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', webhook.signature)
      .send(webhook.payload)
      .expect(200);

    await delay(300);
    expect(client.allEvents).toHaveLength(2);
  });
});
