const E2E_WEBHOOK_SECRET = 'whsec_test_e2e_bookings_secret_987654';

const previousWebhookSecret = vi.hoisted(() => {
  const prev = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_e2e_bookings_secret_987654';
  return prev;
});

import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import Stripe from 'stripe';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { Prisma } from '../src/generated/prisma/client.js';
import {
  HOLD_EXPIRY_QUEUE,
  type HoldQueueJobData,
  holdExpiryJobId,
} from '../src/holds/holds.constants.js';
import { PaymentService } from '../src/payment/payment.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { TicketsService } from '../src/tickets/tickets.service.js';

type HoldBody = {
  id: string;
  totalPrice: number;
};

type PaymentIntentBody = {
  paymentId: string;
  paymentIntentId: string;
  clientSecret: string;
  amount: number;
  currency: string;
};

type BookingBody = {
  id: string;
  status: string;
  attendeeName: string;
  attendeeEmail: string;
  seats: { id: string; status: string }[];
  tickets: { id: string; qrCode: string; status: string }[];
  payment: { id: string; status: string; provider: string } | null;
};

function buildSignedWebhook(
  type: 'payment_intent.succeeded' | 'payment_intent.payment_failed',
  intentId: string,
  bookingId: string,
  failureMessage?: string,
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
        ...(failureMessage
          ? { last_payment_error: { message: failureMessage } }
          : {}),
      },
    },
  });

  const signature = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: E2E_WEBHOOK_SECRET,
  });

  return { payload, signature };
}

describe('Bookings & Stripe Webhooks (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let paymentService: PaymentService;
  let holdExpiryQueue: Queue<HoldQueueJobData>;

  let organizer: { id: string; token: string };
  let attendee: { id: string; token: string };
  let otherAttendee: { id: string; token: string };
  let eventId: string;
  let seatIds: string[] = [];

  const mockIntents = new Map<
    string,
    { id: string; clientSecret: string; status: Stripe.PaymentIntent.Status }
  >();
  let intentCounter = 0;

  let createIntentSpy: ReturnType<typeof vi.spyOn>;
  let refundIntentSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication({ rawBody: true });
    await app.init();

    prisma = app.get(PrismaService);
    jwtService = app.get(JwtService);
    paymentService = app.get(PaymentService);
    holdExpiryQueue = app.get<Queue<HoldQueueJobData>>(
      getQueueToken(HOLD_EXPIRY_QUEUE),
    );

    createIntentSpy = vi
      .spyOn(paymentService, 'createIntent')
      .mockImplementation((params) => {
        intentCounter += 1;
        const id = `pi_e2e_${intentCounter}_${randomUUID().slice(0, 8)}`;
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

    refundIntentSpy = vi
      .spyOn(paymentService, 'refundIntent')
      .mockImplementation((intentId) =>
        Promise.resolve({
          id: `re_e2e_${intentId}`,
          status: 'succeeded',
        }),
      );

    const runId = randomUUID().slice(0, 8);

    const [orgUser, attUser, otherUser] = await Promise.all([
      prisma.user.create({
        data: {
          email: `e2e-book-org-${runId}@example.com`,
          passwordHash: 'not-used',
          name: 'Booking Org',
          role: 'ORGANIZER',
        },
      }),
      prisma.user.create({
        data: {
          email: `e2e-book-att-${runId}@example.com`,
          passwordHash: 'not-used',
          name: 'Booking Attendee',
          role: 'ATTENDEE',
        },
      }),
      prisma.user.create({
        data: {
          email: `e2e-book-other-${runId}@example.com`,
          passwordHash: 'not-used',
          name: 'Other Attendee',
          role: 'ATTENDEE',
        },
      }),
    ]);

    organizer = {
      id: orgUser.id,
      token: await jwtService.signAsync({
        sub: orgUser.id,
        email: orgUser.email,
        role: orgUser.role,
      }),
    };
    attendee = {
      id: attUser.id,
      token: await jwtService.signAsync({
        sub: attUser.id,
        email: attUser.email,
        role: attUser.role,
      }),
    };
    otherAttendee = {
      id: otherUser.id,
      token: await jwtService.signAsync({
        sub: otherUser.id,
        email: otherUser.email,
        role: otherUser.role,
      }),
    };

    const event = await prisma.event.create({
      data: {
        title: `E2E Booking Event ${runId}`,
        slug: `e2e-booking-${runId}`,
        startsAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        rows: 2,
        columns: 5,
        minPrice: '200.00',
        status: 'PUBLISHED',
        organizerId: organizer.id,
      },
    });
    eventId = event.id;

    const ticketClass = await prisma.ticketClass.create({
      data: {
        eventId,
        name: 'Standard',
        price: '200.00',
      },
    });

    await prisma.seat.createMany({
      data: ['A', 'B'].flatMap((row) =>
        [1, 2, 3, 4, 5].map((number) => ({
          eventId,
          ticketClassId: ticketClass.id,
          row,
          number,
        })),
      ),
    });

    const seats = await prisma.seat.findMany({
      where: { eventId },
      orderBy: [{ row: 'asc' }, { number: 'asc' }],
      select: { id: true },
    });
    seatIds = seats.map((s) => s.id);
  }, 30_000);

  afterAll(async () => {
    if (previousWebhookSecret === undefined) {
      delete process.env.STRIPE_WEBHOOK_SECRET;
    } else {
      process.env.STRIPE_WEBHOOK_SECRET = previousWebhookSecret;
    }

    if (prisma && eventId) {
      const bookings = await prisma.booking.findMany({
        where: { eventId },
        select: { id: true },
      });

      await Promise.all(
        bookings.map((b) =>
          holdExpiryQueue.remove(holdExpiryJobId(b.id)).catch(() => 0),
        ),
      );

      const userIds = [organizer.id, attendee.id, otherAttendee.id];

      await prisma.ticket.deleteMany({
        where: { bookingSeat: { booking: { eventId } } },
      });
      await prisma.refund.deleteMany({
        where: { payment: { booking: { eventId } } },
      });
      await prisma.payment.deleteMany({
        where: { booking: { eventId } },
      });
      await prisma.bookingEvent.deleteMany({
        where: { booking: { eventId } },
      });
      await prisma.bookingSeat.deleteMany({
        where: { booking: { eventId } },
      });
      await prisma.seat.updateMany({
        where: { eventId },
        data: { status: 'AVAILABLE', currentBookingId: null },
      });
      await prisma.booking.deleteMany({ where: { eventId } });
      await prisma.idempotencyRecord.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.event.delete({ where: { id: eventId } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }

    if (app) {
      await app.close();
    }
  }, 30_000);

  it('rejects webhook requests with missing or tampered stripe-signature header', async () => {
    await request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send('{}')
      .expect(400);

    await request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=12345,v1=invalid_signature')
      .send(JSON.stringify({ id: 'evt_bad', type: 'payment_intent.succeeded' }))
      .expect(400);
  });

  it('completes checkout end-to-end, enforces idempotency, ignores duplicate webhooks, and serves booking/ticket reads', async () => {
    const holdRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `hold-${randomUUID()}`)
      .send({ eventId, seatIds: [seatIds[0]!, seatIds[1]!] })
      .expect(201);

    const hold = holdRes.body as HoldBody;
    const piKey = `pi-${randomUUID()}`;
    const callsBefore = createIntentSpy.mock.calls.length;

    const piRes = await request(app.getHttpServer())
      .post(`/bookings/${hold.id}/payment-intent`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', piKey)
      .send({ attendeeName: 'Mostafa Updated', attendeeEmail: 'm@example.com' })
      .expect(200);

    const pi = piRes.body as PaymentIntentBody;
    expect(pi.paymentIntentId).toMatch(/^pi_e2e_/);
    expect(pi.clientSecret).toContain('_secret_');
    expect(pi.amount).toBe(hold.totalPrice);
    expect(createIntentSpy.mock.calls.length).toBe(callsBefore + 1);

    // Same Idempotency-Key + same payload replays from Postgres without calling Stripe
    const replayRes = await request(app.getHttpServer())
      .post(`/bookings/${hold.id}/payment-intent`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', piKey)
      .send({ attendeeName: 'Mostafa Updated', attendeeEmail: 'm@example.com' })
      .expect(200);

    expect(replayRes.body).toEqual(pi);
    expect(createIntentSpy.mock.calls.length).toBe(callsBefore + 1);

    // Same Idempotency-Key + different payload returns 422
    await request(app.getHttpServer())
      .post(`/bookings/${hold.id}/payment-intent`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', piKey)
      .send({ attendeeName: 'Different Person' })
      .expect(422);

    // Deliver signed payment_intent.succeeded webhook
    const webhook = buildSignedWebhook(
      'payment_intent.succeeded',
      pi.paymentIntentId,
      hold.id,
    );

    await request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', webhook.signature)
      .send(webhook.payload)
      .expect(200);

    // Duplicate webhook delivery must be a safe no-op
    await request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', webhook.signature)
      .send(webhook.payload)
      .expect(200);

    // Verify GET /bookings/:id returns confirmed booking with 2 QR tickets
    const detailRes = await request(app.getHttpServer())
      .get(`/bookings/${hold.id}`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .expect(200);

    const booking = detailRes.body as BookingBody;
    expect(booking.status).toBe('CONFIRMED');
    expect(booking.attendeeName).toBe('Mostafa Updated');
    expect(booking.attendeeEmail).toBe('m@example.com');
    expect(booking.seats).toHaveLength(2);
    expect(booking.seats.every((s) => s.status === 'BOOKED')).toBe(true);
    expect(booking.tickets).toHaveLength(2);
    const ticketsService = app.get(TicketsService);
    expect(
      booking.tickets.every(
        (t) =>
          /^ef1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/.test(t.qrCode) &&
          ticketsService.verifyQrCode(eventId, t.qrCode),
      ),
    ).toBe(true);
    expect(booking.payment?.status).toBe('SUCCESS');

    // Unrelated attendee cannot read another user's booking
    await request(app.getHttpServer())
      .get(`/bookings/${hold.id}`)
      .set('Authorization', `Bearer ${otherAttendee.token}`)
      .expect(404);

    // Attendee GET /bookings?timeframe=upcoming includes the booking
    const myListRes = await request(app.getHttpServer())
      .get('/bookings')
      .query({ timeframe: 'upcoming' })
      .set('Authorization', `Bearer ${attendee.token}`)
      .expect(200);

    expect(
      (myListRes.body as BookingBody[]).some((b) => b.id === hold.id),
    ).toBe(true);

    // Organizer GET /bookings/manage returns the booking and supports search
    const manageRes = await request(app.getHttpServer())
      .get('/bookings/manage')
      .query({ eventId, search: 'Mostafa Updated' })
      .set('Authorization', `Bearer ${organizer.token}`)
      .expect(200);

    expect(
      (manageRes.body as BookingBody[]).some((b) => b.id === hold.id),
    ).toBe(true);

    // DB partial unique index prevents a second SUCCESS payment for the same booking
    await expect(
      prisma.payment.create({
        data: {
          bookingId: hold.id,
          amount: '420.00',
          currency: 'EGP',
          status: 'SUCCESS',
          provider: 'stripe',
          transactionId: `pi_dup_success_${randomUUID()}`,
        },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002',
    );
  });

  it('keeps hold alive after payment_failed webhook and allows retrying with a new PaymentIntent', async () => {
    const holdRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `hold-retry-${randomUUID()}`)
      .send({ eventId, seatIds: [seatIds[2]!] })
      .expect(201);

    const hold = holdRes.body as HoldBody;

    const firstPiRes = await request(app.getHttpServer())
      .post(`/bookings/${hold.id}/payment-intent`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `pi-fail-${randomUUID()}`)
      .send({})
      .expect(200);

    const firstPi = firstPiRes.body as PaymentIntentBody;

    const failedWebhook = buildSignedWebhook(
      'payment_intent.payment_failed',
      firstPi.paymentIntentId,
      hold.id,
      'Your card was declined.',
    );

    await request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', failedWebhook.signature)
      .send(failedWebhook.payload)
      .expect(200);

    // Hold is still PENDING and seat is still HELD
    const afterFail = await prisma.booking.findUniqueOrThrow({
      where: { id: hold.id },
      include: { activeSeats: true, payments: true },
    });
    expect(afterFail.status).toBe('PENDING');
    expect(afterFail.activeSeats).toHaveLength(1);
    expect(afterFail.activeSeats[0]!.status).toBe('HELD');
    expect(afterFail.payments[0]!.status).toBe('FAILED');

    // Retry creates a brand-new PaymentIntent
    const secondPiRes = await request(app.getHttpServer())
      .post(`/bookings/${hold.id}/payment-intent`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `pi-retry-${randomUUID()}`)
      .send({})
      .expect(200);

    const secondPi = secondPiRes.body as PaymentIntentBody;
    expect(secondPi.paymentIntentId).not.toBe(firstPi.paymentIntentId);

    const succeededWebhook = buildSignedWebhook(
      'payment_intent.succeeded',
      secondPi.paymentIntentId,
      hold.id,
    );

    await request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', succeededWebhook.signature)
      .send(succeededWebhook.payload)
      .expect(200);

    const confirmed = await prisma.booking.findUniqueOrThrow({
      where: { id: hold.id },
      include: { bookingSeats: { include: { ticket: true } } },
    });
    expect(confirmed.status).toBe('CONFIRMED');
    const retryQrCode = confirmed.bookingSeats[0]!.ticket?.qrCode ?? '';
    expect(retryQrCode).toMatch(/^ef1\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/);
    expect(app.get(TicketsService).verifyQrCode(eventId, retryQrCode)).toBe(
      true,
    );
  });

  it('auto-refunds via Stripe if payment_intent.succeeded arrives after hold was released', async () => {
    const holdRes = await request(app.getHttpServer())
      .post('/holds')
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `hold-late-${randomUUID()}`)
      .send({ eventId, seatIds: [seatIds[3]!] })
      .expect(201);

    const hold = holdRes.body as HoldBody;

    const piRes = await request(app.getHttpServer())
      .post(`/bookings/${hold.id}/payment-intent`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .set('Idempotency-Key', `pi-late-${randomUUID()}`)
      .send({})
      .expect(200);

    const pi = piRes.body as PaymentIntentBody;

    // Release hold right before the late webhook arrives
    await request(app.getHttpServer())
      .delete(`/holds/${hold.id}`)
      .set('Authorization', `Bearer ${attendee.token}`)
      .expect(204);

    const refundsBefore = refundIntentSpy.mock.calls.length;
    const lateWebhook = buildSignedWebhook(
      'payment_intent.succeeded',
      pi.paymentIntentId,
      hold.id,
    );

    await request(app.getHttpServer())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', lateWebhook.signature)
      .send(lateWebhook.payload)
      .expect(200);

    expect(refundIntentSpy.mock.calls.length).toBe(refundsBefore + 1);
    expect(refundIntentSpy).toHaveBeenLastCalledWith(
      pi.paymentIntentId,
      'Hold was cancelled before payment succeeded',
    );

    const booking = await prisma.booking.findUniqueOrThrow({
      where: { id: hold.id },
      include: {
        payments: { include: { refunds: true } },
        bookingSeats: { include: { ticket: true } },
      },
    });
    const seat = await prisma.seat.findUniqueOrThrow({
      where: { id: seatIds[3]! },
    });

    expect(booking.status).toBe('CANCELLED');
    expect(seat.status).toBe('AVAILABLE');
    expect(booking.bookingSeats[0]!.ticket).toBeNull();
    expect(booking.payments[0]!.status).toBe('REFUNDED');
    expect(booking.payments[0]!.refunds).toHaveLength(1);
    expect(booking.payments[0]!.refunds[0]!.status).toBe('COMPLETED');
  });
});
