import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { Redis } from 'ioredis';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { RedisThrottlerStorage } from '../src/common/throttler/redis-throttler.storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

interface CategoryBody {
  id: string;
  name: string;
  slug: string;
}

interface VenueBody {
  id: string;
  name: string;
  city: string;
  area: string | null;
  street: string | null;
  country: string;
  capacity: number | null;
}

interface TicketClassBody {
  id: string;
  name: string;
  price: number;
}

interface EventBody {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  coverImageUrl: string | null;
  doorsAt: string | null;
  startsAt: string;
  endsAt: string | null;
  rows: number;
  columns: number;
  minPrice: number;
  accessible: boolean;
  status: 'DRAFT' | 'PUBLISHED' | 'CANCELLED';
  category: CategoryBody | null;
  venue: {
    id: string;
    name: string;
    area: string | null;
    city: string;
  } | null;
  organizer: {
    id: string;
    name: string;
  };
  ticketClasses: TicketClassBody[];
}

interface SeatSummaryBody {
  total: number;
  available: number;
  held: number;
  booked: number;
}

interface OrganizerEventDetailBody extends EventBody {
  seatSummary: SeatSummaryBody;
}

interface SeatBody {
  id: string;
  row: string;
  number: number;
  label: string;
  ticketClassId: string;
  tier: string;
  price: number;
  status: 'AVAILABLE' | 'HELD' | 'BOOKED';
}

interface EventSeatsResponseBody {
  eventId: string;
  rows: number;
  columns: number;
  seatSummary: SeatSummaryBody;
  ticketClasses: TicketClassBody[];
  seats: SeatBody[];
}

interface ErrorResponseBody {
  statusCode: number;
  message: string;
}

function futureIso(daysFromNow: number, extraHours = 0): string {
  const ms = daysFromNow * 24 * 60 * 60 * 1000 + extraHours * 60 * 60 * 1000;
  return new Date(Date.now() + ms).toISOString();
}

describe('Categories, Venues & Organizer Event Lifecycle (e2e)', () => {
  const runId = randomUUID().slice(0, 8);

  let app: NestExpressApplication;
  let server: App;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let redis: Redis;
  let throttlerSpy: { mockRestore(): void } | undefined;

  let admin: { id: string; token: string };
  let organizerOne: { id: string; token: string };
  let organizerTwo: { id: string; token: string };
  let sharedCategory: CategoryBody;
  let sharedVenue: VenueBody;

  const createdUserIds = new Set<string>();
  const createdCategoryIds = new Set<string>();
  const createdVenueIds = new Set<string>();
  const createdEventIds = new Set<string>();
  const touchedThrottleKeys = new Set<string>();
  let ipCounter = 10;

  function nextClientIp(): string {
    ipCounter += 1;
    return `198.51.102.${ipCounter}`;
  }

  async function createDraftEvent(
    overrides: Partial<{
      title: string;
      description: string | undefined;
      doorsAt: string;
      startsAt: string;
      endsAt: string;
      rows: number;
      columns: number;
      price: number;
      vipPrice: number;
      accessible: boolean;
      categoryId: string | undefined;
      venueId: string | undefined;
    }> = {},
    token = organizerOne.token,
  ): Promise<EventBody> {
    const payload = {
      title: `Event ${runId} ${randomUUID().slice(0, 6)}`,
      description:
        'A complete event description with enough characters for publishing.',
      doorsAt: futureIso(14, -1),
      startsAt: futureIso(14),
      endsAt: futureIso(14, 3),
      rows: 3,
      columns: 4,
      price: 150,
      vipPrice: 350,
      accessible: true,
      categoryId: sharedCategory.id,
      venueId: sharedVenue.id,
      ...overrides,
    };

    const res = await request(server)
      .post('/events')
      .set('X-Forwarded-For', nextClientIp())
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(201);

    const created = res.body as EventBody;
    createdEventIds.add(created.id);
    return created;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    app.set('trust proxy', 1);
    await app.init();

    server = app.getHttpServer() as App;
    prisma = app.get(PrismaService);
    jwtService = app.get(JwtService);

    redis = new Redis({
      host: process.env.REDIS_HOST ?? 'localhost',
      port: Number(process.env.REDIS_PORT ?? 6379),
    });

    const throttlerStorage = app.get(RedisThrottlerStorage);
    const originalIncrement = throttlerStorage.increment.bind(throttlerStorage);
    throttlerSpy = vi
      .spyOn(throttlerStorage, 'increment')
      .mockImplementation((key, ttl, limit, blockDuration, throttlerName) => {
        const hitKey = `eventflow:throttle:${throttlerName}:${key}`;
        touchedThrottleKeys.add(hitKey);
        touchedThrottleKeys.add(`${hitKey}:blocked`);
        return originalIncrement(key, ttl, limit, blockDuration, throttlerName);
      });

    const [adminUser, orgOneUser, orgTwoUser] = await Promise.all([
      prisma.user.create({
        data: {
          email: `e2e-events-${runId}-admin@example.com`,
          passwordHash: 'not-used-in-e2e',
          name: `Events Admin ${runId}`,
          role: 'ADMIN',
        },
      }),
      prisma.user.create({
        data: {
          email: `e2e-events-${runId}-org1@example.com`,
          passwordHash: 'not-used-in-e2e',
          name: `Events Organizer One ${runId}`,
          role: 'ORGANIZER',
        },
      }),
      prisma.user.create({
        data: {
          email: `e2e-events-${runId}-org2@example.com`,
          passwordHash: 'not-used-in-e2e',
          name: `Events Organizer Two ${runId}`,
          role: 'ORGANIZER',
        },
      }),
    ]);

    createdUserIds.add(adminUser.id);
    createdUserIds.add(orgOneUser.id);
    createdUserIds.add(orgTwoUser.id);

    const [adminToken, orgOneToken, orgTwoToken] = await Promise.all([
      jwtService.signAsync({
        sub: adminUser.id,
        email: adminUser.email,
        role: adminUser.role,
      }),
      jwtService.signAsync({
        sub: orgOneUser.id,
        email: orgOneUser.email,
        role: orgOneUser.role,
      }),
      jwtService.signAsync({
        sub: orgTwoUser.id,
        email: orgTwoUser.email,
        role: orgTwoUser.role,
      }),
    ]);

    admin = { id: adminUser.id, token: adminToken };
    organizerOne = { id: orgOneUser.id, token: orgOneToken };
    organizerTwo = { id: orgTwoUser.id, token: orgTwoToken };

    const [catRes, venueRes] = await Promise.all([
      request(server)
        .post('/categories')
        .set('X-Forwarded-For', nextClientIp())
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ name: `Lifecycle Cat ${runId}` })
        .expect(201),
      request(server)
        .post('/venues')
        .set('X-Forwarded-For', nextClientIp())
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          name: `Lifecycle Venue ${runId}`,
          city: `LifecycleCity-${runId}`,
          area: 'Maadi',
          capacity: 300,
        })
        .expect(201),
    ]);

    sharedCategory = catRes.body as CategoryBody;
    sharedVenue = venueRes.body as VenueBody;
    createdCategoryIds.add(sharedCategory.id);
    createdVenueIds.add(sharedVenue.id);
  }, 30_000);

  afterAll(async () => {
    throttlerSpy?.mockRestore();

    if (prisma) {
      const userIds = [...createdUserIds];

      const eventFilters = [
        ...(createdEventIds.size > 0
          ? [{ id: { in: [...createdEventIds] } }]
          : []),
        ...(userIds.length > 0 ? [{ organizerId: { in: userIds } }] : []),
      ];

      const ownedEvents =
        eventFilters.length > 0
          ? await prisma.event.findMany({
              where: { OR: eventFilters },
              select: { id: true },
            })
          : [];
      const eventIds = ownedEvents.map((e) => e.id);

      if (eventIds.length > 0) {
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
        await prisma.seat.deleteMany({
          where: { eventId: { in: eventIds } },
        });
        await prisma.ticketClass.deleteMany({
          where: { eventId: { in: eventIds } },
        });
        await prisma.event.deleteMany({
          where: { id: { in: eventIds } },
        });
      }

      if (createdVenueIds.size > 0) {
        await prisma.venue.deleteMany({
          where: { id: { in: [...createdVenueIds] } },
        });
      }
      if (createdCategoryIds.size > 0) {
        await prisma.category.deleteMany({
          where: { id: { in: [...createdCategoryIds] } },
        });
      }

      if (userIds.length > 0) {
        await prisma.refreshToken.deleteMany({
          where: { userId: { in: userIds } },
        });
        await prisma.idempotencyRecord.deleteMany({
          where: { userId: { in: userIds } },
        });
        await prisma.user.deleteMany({
          where: { id: { in: userIds } },
        });
      }
    }

    if (redis) {
      if (touchedThrottleKeys.size > 0) {
        await redis.del(...touchedThrottleKeys);
      }
      await redis.quit();
    }

    if (app) {
      await app.close();
    }
  }, 30_000);

  describe('Categories & Venues CRUD', () => {
    it('allows ADMIN to create, list, and delete unused categories while rejecting duplicates with 409', async () => {
      const ip = nextClientIp();

      const createRes = await request(server)
        .post('/categories')
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ name: `Unused Cat ${runId}` })
        .expect(201);
      const created = createRes.body as CategoryBody;
      createdCategoryIds.add(created.id);
      expect(created.slug).toBe(`unused-cat-${runId}`);

      await request(server)
        .post('/categories')
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ name: `Unused Cat ${runId}` })
        .expect(409);

      const listRes = await request(server)
        .get('/categories')
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect(
        (listRes.body as CategoryBody[]).some((c) => c.id === created.id),
      ).toBe(true);

      await request(server)
        .delete(`/categories/${created.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(204);
      expect(
        await prisma.category.findUnique({ where: { id: created.id } }),
      ).toBeNull();

      await request(server)
        .delete(`/categories/${created.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(404);
    });

    it('allows ADMIN to create, list, update, and delete unused venues', async () => {
      const ip = nextClientIp();

      const createRes = await request(server)
        .post('/venues')
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          name: `Unused Hall ${runId}`,
          city: `Giza-${runId}`,
          area: 'Dokki',
          street: '10 Tahrir St',
          capacity: 500,
        })
        .expect(201);
      const venue = createRes.body as VenueBody;
      createdVenueIds.add(venue.id);
      expect(venue.country).toBe('Egypt');
      expect(venue.capacity).toBe(500);

      const updateRes = await request(server)
        .patch(`/venues/${venue.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          name: `Updated Hall ${runId}`,
          capacity: 750,
          area: null,
        })
        .expect(200);
      const updated = updateRes.body as VenueBody;
      expect(updated.name).toBe(`Updated Hall ${runId}`);
      expect(updated.capacity).toBe(750);
      expect(updated.area).toBeNull();

      // Empty PATCH payload rejected with 400
      await request(server)
        .patch(`/venues/${venue.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({})
        .expect(400);

      const listRes = await request(server)
        .get('/venues')
        .query({ city: `Giza-${runId}`, search: `Updated Hall ${runId}` })
        .set('X-Forwarded-For', ip)
        .expect(200);
      const listed = listRes.body as VenueBody[];
      expect(listed).toHaveLength(1);
      expect(listed[0]!.id).toBe(venue.id);

      const detailRes = await request(server)
        .get(`/venues/${venue.id}`)
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((detailRes.body as VenueBody).name).toBe(`Updated Hall ${runId}`);

      await request(server)
        .delete(`/venues/${venue.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(204);

      await request(server)
        .get(`/venues/${venue.id}`)
        .set('X-Forwarded-For', ip)
        .expect(404);
    });

    it('rejects deleting a category or venue referenced by an event with 409', async () => {
      const ip = nextClientIp();

      const [catRes, venueRes] = await Promise.all([
        request(server)
          .post('/categories')
          .set('X-Forwarded-For', nextClientIp())
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ name: `Referenced Cat ${runId}` })
          .expect(201),
        request(server)
          .post('/venues')
          .set('X-Forwarded-For', nextClientIp())
          .set('Authorization', `Bearer ${admin.token}`)
          .send({
            name: `Referenced Arena ${runId}`,
            city: `RefCity-${runId}`,
            area: 'Zamalek',
          })
          .expect(201),
      ]);

      const usedCat = catRes.body as CategoryBody;
      const usedVenue = venueRes.body as VenueBody;
      createdCategoryIds.add(usedCat.id);
      createdVenueIds.add(usedVenue.id);

      const refEvent = await createDraftEvent({
        title: `Ref Guard Event ${runId}`,
        categoryId: usedCat.id,
        venueId: usedVenue.id,
      });

      const delCatRes = await request(server)
        .delete(`/categories/${usedCat.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(409);
      expect((delCatRes.body as ErrorResponseBody).message).toBe(
        'Category is used by events and cannot be deleted',
      );

      const delVenueRes = await request(server)
        .delete(`/venues/${usedVenue.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(409);
      expect((delVenueRes.body as ErrorResponseBody).message).toBe(
        'Venue is used by events and cannot be deleted',
      );

      // Once the referencing draft event is deleted, both category and venue can be deleted
      await request(server)
        .delete(`/events/${refEvent.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(204);

      await request(server)
        .delete(`/categories/${usedCat.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(204);
      await request(server)
        .delete(`/venues/${usedVenue.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(204);
    });
  });

  describe('Organizer Event Lifecycle', () => {
    it('creates a DRAFT event with Standard/VIP ticket classes and exact rows * columns seat grid in Postgres', async () => {
      const draft = await createDraftEvent({
        title: `Grid Creation Event ${runId}`,
        rows: 3,
        columns: 4,
        price: 150,
        vipPrice: 350,
      });

      expect(draft.status).toBe('DRAFT');
      expect(draft.rows).toBe(3);
      expect(draft.columns).toBe(4);
      expect(draft.minPrice).toBe(150);
      expect(draft.category?.id).toBe(sharedCategory.id);
      expect(draft.venue?.id).toBe(sharedVenue.id);
      expect(draft.organizer.id).toBe(organizerOne.id);
      expect(draft.ticketClasses).toEqual([
        { id: expect.any(String) as string, name: 'Standard', price: 150 },
        { id: expect.any(String) as string, name: 'VIP', price: 350 },
      ]);

      const dbClasses = await prisma.ticketClass.findMany({
        where: { eventId: draft.id },
        orderBy: { price: 'asc' },
      });
      expect(dbClasses).toHaveLength(2);
      const standardClass = dbClasses.find((tc) => tc.name === 'Standard')!;
      const vipClass = dbClasses.find((tc) => tc.name === 'VIP')!;

      const seats = await prisma.seat.findMany({
        where: { eventId: draft.id },
        orderBy: [{ row: 'asc' }, { number: 'asc' }],
      });
      expect(seats).toHaveLength(12);
      expect(
        seats.every(
          (s) => s.status === 'AVAILABLE' && s.currentBookingId === null,
        ),
      ).toBe(true);
      // Rows A & B -> VIP (8 seats), Row C -> Standard (4 seats)
      expect(seats.filter((s) => s.ticketClassId === vipClass.id)).toHaveLength(
        8,
      );
      expect(
        seats.filter((s) => s.ticketClassId === standardClass.id),
      ).toHaveLength(4);
    });

    it('hides DRAFT events from public endpoints and enforces ownership across organizers', async () => {
      const ip = nextClientIp();
      const uniqueTitle = `Draft Visibility ${runId}`;
      const draft = await createDraftEvent({
        title: uniqueTitle,
        rows: 3,
        columns: 4,
      });

      // Hidden from public GET /events, GET /events/:idOrSlug, and GET /events/:id/seats
      const publicList = await request(server)
        .get('/events')
        .query({ search: uniqueTitle })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect(publicList.body as EventBody[]).toHaveLength(0);

      await request(server)
        .get(`/events/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .expect(404);
      await request(server)
        .get(`/events/${draft.slug}`)
        .set('X-Forwarded-For', ip)
        .expect(404);
      await request(server)
        .get(`/events/${draft.id}/seats`)
        .set('X-Forwarded-For', ip)
        .expect(404);

      // Visible to owning organizer in /events/manage and /events/manage/:id (with seatSummary)
      const ownerList = await request(server)
        .get('/events/manage')
        .query({ status: 'DRAFT', search: uniqueTitle })
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(200);
      expect((ownerList.body as EventBody[]).map((e) => e.id)).toEqual([
        draft.id,
      ]);

      const ownerDetail = await request(server)
        .get(`/events/manage/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(200);
      expect(
        (ownerDetail.body as OrganizerEventDetailBody).seatSummary,
      ).toEqual({
        total: 12,
        available: 12,
        held: 0,
        booked: 0,
      });

      // Second organizer gets 404 on detail and all mutations, and does not see it in /events/manage
      const otherOrgList = await request(server)
        .get('/events/manage')
        .query({ search: uniqueTitle })
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerTwo.token}`)
        .expect(200);
      expect(otherOrgList.body as EventBody[]).toHaveLength(0);

      await request(server)
        .get(`/events/manage/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerTwo.token}`)
        .expect(404);
      await request(server)
        .patch(`/events/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerTwo.token}`)
        .send({ title: 'Unauthorized Hijack' })
        .expect(404);
      await request(server)
        .patch(`/events/${draft.id}/publish`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerTwo.token}`)
        .expect(404);
      await request(server)
        .delete(`/events/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerTwo.token}`)
        .expect(404);

      // ADMIN can inspect organizerOne's draft event via /events/manage/:id
      const adminDetail = await request(server)
        .get(`/events/manage/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);
      expect((adminDetail.body as OrganizerEventDetailBody).id).toBe(draft.id);
    });

    it('updates a DRAFT event including rows/columns/prices and regenerates the seat grid cleanly', async () => {
      const ip = nextClientIp();
      const draft = await createDraftEvent({
        title: `Draft Update ${runId}`,
        rows: 3,
        columns: 4,
        price: 150,
        vipPrice: 350,
      });

      const initialSeats = await prisma.seat.findMany({
        where: { eventId: draft.id },
        select: { id: true },
      });
      const initialSeatIds = new Set(initialSeats.map((s) => s.id));
      expect(initialSeatIds.size).toBe(12);

      const standardId = draft.ticketClasses.find(
        (tc) => tc.name === 'Standard',
      )!.id;
      const vipId = draft.ticketClasses.find((tc) => tc.name === 'VIP')!.id;

      // Rejects vipPrice < price with 400
      await request(server)
        .patch(`/events/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .send({ price: 500, vipPrice: 400 })
        .expect(400);

      // Valid grid & price update
      const updateRes = await request(server)
        .patch(`/events/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .send({
          title: `Draft Updated Expanded ${runId}`,
          rows: 4,
          columns: 5,
          price: 200,
          vipPrice: 450,
        })
        .expect(200);

      const updated = updateRes.body as EventBody;
      expect(updated.title).toBe(`Draft Updated Expanded ${runId}`);
      expect(updated.rows).toBe(4);
      expect(updated.columns).toBe(5);
      expect(updated.minPrice).toBe(200);
      expect(updated.ticketClasses).toEqual([
        { id: standardId, name: 'Standard', price: 200 },
        { id: vipId, name: 'VIP', price: 450 },
      ]);

      const regeneratedSeats = await prisma.seat.findMany({
        where: { eventId: draft.id },
        orderBy: [{ row: 'asc' }, { number: 'asc' }],
      });
      expect(regeneratedSeats).toHaveLength(20);
      expect(regeneratedSeats.every((s) => !initialSeatIds.has(s.id))).toBe(
        true,
      );
      expect(
        regeneratedSeats.filter((s) => s.ticketClassId === vipId),
      ).toHaveLength(10);
      expect(
        regeneratedSeats.filter((s) => s.ticketClassId === standardId),
      ).toHaveLength(10);
      expect(
        await prisma.ticketClass.count({ where: { eventId: draft.id } }),
      ).toBe(2);
    });

    it('publishes a DRAFT event, exposes public detail and seat map, and enforces post-publish guards', async () => {
      const ip = nextClientIp();
      const draft = await createDraftEvent({
        title: `Publish Flow ${runId}`,
        rows: 4,
        columns: 5,
        price: 200,
        vipPrice: 450,
      });

      const standardId = draft.ticketClasses.find(
        (tc) => tc.name === 'Standard',
      )!.id;
      const vipId = draft.ticketClasses.find((tc) => tc.name === 'VIP')!.id;

      // Publish DRAFT -> PUBLISHED
      const publishRes = await request(server)
        .patch(`/events/${draft.id}/publish`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(200);
      const published = publishRes.body as EventBody;
      expect(published.status).toBe('PUBLISHED');

      // Re-publishing returns 409
      await request(server)
        .patch(`/events/${draft.id}/publish`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(409);

      // Visible via public GET /events/:slug, GET /events/:id, and GET /events/:eventId/seats
      const bySlug = await request(server)
        .get(`/events/${published.slug}`)
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((bySlug.body as EventBody).id).toBe(published.id);

      const seatsRes = await request(server)
        .get(`/events/${published.id}/seats`)
        .set('X-Forwarded-For', ip)
        .expect(200);
      const seatMap = seatsRes.body as EventSeatsResponseBody;
      expect(seatMap.eventId).toBe(published.id);
      expect(seatMap.rows).toBe(4);
      expect(seatMap.columns).toBe(5);
      expect(seatMap.seatSummary).toEqual({
        total: 20,
        available: 20,
        held: 0,
        booked: 0,
      });
      expect(seatMap.ticketClasses).toEqual([
        { id: standardId, name: 'Standard', price: 200 },
        { id: vipId, name: 'VIP', price: 450 },
      ]);
      expect(seatMap.seats).toHaveLength(20);
      expect(seatMap.seats[0]).toEqual({
        id: expect.any(String) as string,
        row: 'A',
        number: 1,
        label: 'A1',
        ticketClassId: vipId,
        tier: 'VIP',
        price: 450,
        status: 'AVAILABLE',
      });
      expect(seatMap.seats[10]).toEqual({
        id: expect.any(String) as string,
        row: 'C',
        number: 1,
        label: 'C1',
        ticketClassId: standardId,
        tier: 'Standard',
        price: 200,
        status: 'AVAILABLE',
      });

      // Slug lookup on /events/:eventId/seats also succeeds
      const seatsBySlug = await request(server)
        .get(`/events/${published.slug}/seats`)
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((seatsBySlug.body as EventSeatsResponseBody).eventId).toBe(
        published.id,
      );

      // Post-publish guards: layout & price changes fail with 409
      for (const forbiddenPatch of [
        { rows: 5 },
        { columns: 6 },
        { price: 250 },
        { vipPrice: 500 },
      ]) {
        const res = await request(server)
          .patch(`/events/${published.id}`)
          .set('X-Forwarded-For', ip)
          .set('Authorization', `Bearer ${organizerOne.token}`)
          .send(forbiddenPatch)
          .expect(409);
        expect((res.body as ErrorResponseBody).message).toBe(
          'Seating layout and ticket prices cannot be changed after publishing',
        );
      }

      // Removing required published fields fails with 400
      await request(server)
        .patch(`/events/${published.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .send({ description: null })
        .expect(400);
      await request(server)
        .patch(`/events/${published.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .send({ venueId: null })
        .expect(400);

      // Non-layout metadata update still succeeds (200)
      const safePatch = await request(server)
        .patch(`/events/${published.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .send({ title: `Publish Flow Renamed ${runId}` })
        .expect(200);
      expect((safePatch.body as EventBody).title).toBe(
        `Publish Flow Renamed ${runId}`,
      );

      // Deleting a PUBLISHED event fails with 409
      const deletePubRes = await request(server)
        .delete(`/events/${published.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(409);
      expect((deletePubRes.body as ErrorResponseBody).message).toBe(
        'Only draft events can be deleted; cancel published events instead',
      );
    });

    it('cancels a PUBLISHED event, removes it from public discovery, and blocks subsequent mutations', async () => {
      const ip = nextClientIp();
      const uniqueTitle = `Cancel Flow ${runId}`;
      const draft = await createDraftEvent({ title: uniqueTitle });

      // Cannot cancel a DRAFT event (409)
      const cancelDraftRes = await request(server)
        .patch(`/events/${draft.id}/cancel`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(409);
      expect((cancelDraftRes.body as ErrorResponseBody).message).toBe(
        'Draft events cannot be cancelled; delete them instead',
      );

      await request(server)
        .patch(`/events/${draft.id}/publish`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(200);

      // Confirm visible publicly before cancel
      const beforeCancel = await request(server)
        .get('/events')
        .query({ search: uniqueTitle })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((beforeCancel.body as EventBody[]).map((e) => e.id)).toEqual([
        draft.id,
      ]);

      // Cancel PUBLISHED -> CANCELLED
      const cancelRes = await request(server)
        .patch(`/events/${draft.id}/cancel`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(200);
      expect((cancelRes.body as EventBody).status).toBe('CANCELLED');

      // Removed from public listing, detail, and seat map
      const afterCancel = await request(server)
        .get('/events')
        .query({ search: uniqueTitle })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect(afterCancel.body as EventBody[]).toHaveLength(0);

      await request(server)
        .get(`/events/${draft.slug}`)
        .set('X-Forwarded-For', ip)
        .expect(404);
      await request(server)
        .get(`/events/${draft.id}/seats`)
        .set('X-Forwarded-For', ip)
        .expect(404);

      // Still visible to organizer under CANCELLED status
      const cancelledDetail = await request(server)
        .get(`/events/manage/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(200);
      expect((cancelledDetail.body as OrganizerEventDetailBody).status).toBe(
        'CANCELLED',
      );

      // Post-cancel guards all reject with 409
      await request(server)
        .patch(`/events/${draft.id}/cancel`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(409);
      await request(server)
        .patch(`/events/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .send({ title: 'Edit After Cancel' })
        .expect(409);
      await request(server)
        .patch(`/events/${draft.id}/publish`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(409);
      await request(server)
        .delete(`/events/${draft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(409);
    });

    it('rejects publishing incomplete drafts (400) and cascades seat & ticketClass deletion on DELETE /events/:id (204)', async () => {
      const ip = nextClientIp();
      const incompleteDraft = await createDraftEvent({
        title: `Disposable Draft ${runId}`,
        description: undefined,
        venueId: undefined,
        categoryId: undefined,
        rows: 3,
        columns: 3,
      });

      // Missing venue/description -> 400 on publish
      await request(server)
        .patch(`/events/${incompleteDraft.id}/publish`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(400);

      expect(
        await prisma.seat.count({ where: { eventId: incompleteDraft.id } }),
      ).toBe(9);
      expect(
        await prisma.ticketClass.count({
          where: { eventId: incompleteDraft.id },
        }),
      ).toBe(2);

      await request(server)
        .delete(`/events/${incompleteDraft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(204);

      expect(
        await prisma.event.findUnique({ where: { id: incompleteDraft.id } }),
      ).toBeNull();
      expect(
        await prisma.seat.count({ where: { eventId: incompleteDraft.id } }),
      ).toBe(0);
      expect(
        await prisma.ticketClass.count({
          where: { eventId: incompleteDraft.id },
        }),
      ).toBe(0);

      await request(server)
        .get(`/events/manage/${incompleteDraft.id}`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${organizerOne.token}`)
        .expect(404);
    });
  });

  describe('Public GET /events Discovery', () => {
    it('supports search, category, city, area, maxPrice, accessible, date window, sort, and pagination', async () => {
      const ip = nextClientIp();
      const discoveryTag = `disc-${runId}`;

      const [jazzCatRes, techCatRes, cairoVenueRes, alexVenueRes] =
        await Promise.all([
          request(server)
            .post('/categories')
            .set('X-Forwarded-For', nextClientIp())
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ name: `Jazz ${runId}` })
            .expect(201),
          request(server)
            .post('/categories')
            .set('X-Forwarded-For', nextClientIp())
            .set('Authorization', `Bearer ${admin.token}`)
            .send({ name: `Tech ${runId}` })
            .expect(201),
          request(server)
            .post('/venues')
            .set('X-Forwarded-For', nextClientIp())
            .set('Authorization', `Bearer ${admin.token}`)
            .send({
              name: `Cairo Stage ${runId}`,
              city: `Cairo-${runId}`,
              area: `Downtown-${runId}`,
            })
            .expect(201),
          request(server)
            .post('/venues')
            .set('X-Forwarded-For', nextClientIp())
            .set('Authorization', `Bearer ${admin.token}`)
            .send({
              name: `Alex Forum ${runId}`,
              city: `Alex-${runId}`,
              area: `Stanley-${runId}`,
            })
            .expect(201),
        ]);

      const jazzCat = jazzCatRes.body as CategoryBody;
      const techCat = techCatRes.body as CategoryBody;
      const cairoVenue = cairoVenueRes.body as VenueBody;
      const alexVenue = alexVenueRes.body as VenueBody;
      createdCategoryIds.add(jazzCat.id);
      createdCategoryIds.add(techCat.id);
      createdVenueIds.add(cairoVenue.id);
      createdVenueIds.add(alexVenue.id);

      async function createAndPublish(payload: {
        title: string;
        startsAt: string;
        price: number;
        vipPrice: number;
        accessible: boolean;
        categoryId: string;
        venueId: string;
      }): Promise<EventBody> {
        const draft = await createDraftEvent({
          ...payload,
          description: `Published discovery fixture for ${discoveryTag} testing.`,
          doorsAt: undefined,
          endsAt: undefined,
          rows: 3,
          columns: 2,
        });

        const pubRes = await request(server)
          .patch(`/events/${draft.id}/publish`)
          .set('X-Forwarded-For', nextClientIp())
          .set('Authorization', `Bearer ${organizerOne.token}`)
          .expect(200);
        return pubRes.body as EventBody;
      }

      const [alpha, beta, gamma] = await Promise.all([
        createAndPublish({
          title: `Alpha Jazz ${discoveryTag}`,
          startsAt: futureIso(5),
          price: 150,
          vipPrice: 300,
          accessible: true,
          categoryId: jazzCat.id,
          venueId: cairoVenue.id,
        }),
        createAndPublish({
          title: `Beta Tech ${discoveryTag}`,
          startsAt: futureIso(10),
          price: 400,
          vipPrice: 800,
          accessible: false,
          categoryId: techCat.id,
          venueId: alexVenue.id,
        }),
        createAndPublish({
          title: `Gamma Jazz ${discoveryTag}`,
          startsAt: futureIso(2),
          price: 250,
          vipPrice: 500,
          accessible: true,
          categoryId: jazzCat.id,
          venueId: cairoVenue.id,
        }),
      ]);

      // Search filter
      const searchAll = await request(server)
        .get('/events')
        .query({ search: discoveryTag })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((searchAll.body as EventBody[]).map((e) => e.id)).toEqual(
        expect.arrayContaining([alpha.id, beta.id, gamma.id]),
      );
      expect(searchAll.body as EventBody[]).toHaveLength(3);

      const searchOne = await request(server)
        .get('/events')
        .query({ search: `Beta Tech ${discoveryTag}` })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((searchOne.body as EventBody[]).map((e) => e.id)).toEqual([
        beta.id,
      ]);

      // Category filter (by slug and case-insensitive name)
      const byCatSlug = await request(server)
        .get('/events')
        .query({ search: discoveryTag, category: jazzCat.slug })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((byCatSlug.body as EventBody[]).map((e) => e.id)).toEqual(
        expect.arrayContaining([alpha.id, gamma.id]),
      );
      expect(byCatSlug.body as EventBody[]).toHaveLength(2);

      const byCatName = await request(server)
        .get('/events')
        .query({
          search: discoveryTag,
          category: techCat.name.toLowerCase(),
        })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((byCatName.body as EventBody[]).map((e) => e.id)).toEqual([
        beta.id,
      ]);

      // City and area filters (case-insensitive)
      const byCity = await request(server)
        .get('/events')
        .query({ city: `alex-${runId}` })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((byCity.body as EventBody[]).map((e) => e.id)).toEqual([beta.id]);

      const byArea = await request(server)
        .get('/events')
        .query({ area: `downtown-${runId}`, sort: 'price-low' })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((byArea.body as EventBody[]).map((e) => e.id)).toEqual([
        alpha.id,
        gamma.id,
      ]);

      // Price filter (maxPrice)
      const byMaxPrice = await request(server)
        .get('/events')
        .query({ search: discoveryTag, maxPrice: '250', sort: 'price-low' })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((byMaxPrice.body as EventBody[]).map((e) => e.id)).toEqual([
        alpha.id,
        gamma.id,
      ]);

      const belowMinPrice = await request(server)
        .get('/events')
        .query({ search: discoveryTag, maxPrice: '100' })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect(belowMinPrice.body as EventBody[]).toHaveLength(0);

      // Accessible filter
      const byAccessible = await request(server)
        .get('/events')
        .query({ search: discoveryTag, accessible: 'false' })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((byAccessible.body as EventBody[]).map((e) => e.id)).toEqual([
        beta.id,
      ]);

      // Date window (from / to) + invalid date range (400)
      const byDateWindow = await request(server)
        .get('/events')
        .query({
          search: discoveryTag,
          from: futureIso(4),
          to: futureIso(7),
        })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((byDateWindow.body as EventBody[]).map((e) => e.id)).toEqual([
        alpha.id,
      ]);

      await request(server)
        .get('/events')
        .query({
          from: futureIso(10),
          to: futureIso(2),
        })
        .set('X-Forwarded-For', ip)
        .expect(400);

      // Sorting: price-low, price-high, date, recommended
      const priceLow = await request(server)
        .get('/events')
        .query({ search: discoveryTag, sort: 'price-low' })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((priceLow.body as EventBody[]).map((e) => e.id)).toEqual([
        alpha.id,
        gamma.id,
        beta.id,
      ]);

      const priceHigh = await request(server)
        .get('/events')
        .query({ search: discoveryTag, sort: 'price-high' })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((priceHigh.body as EventBody[]).map((e) => e.id)).toEqual([
        beta.id,
        gamma.id,
        alpha.id,
      ]);

      const byDate = await request(server)
        .get('/events')
        .query({ search: discoveryTag, sort: 'date' })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((byDate.body as EventBody[]).map((e) => e.id)).toEqual([
        gamma.id,
        alpha.id,
        beta.id,
      ]);

      const recommended = await request(server)
        .get('/events')
        .query({ search: discoveryTag, sort: 'recommended' })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((recommended.body as EventBody[]).map((e) => e.id)).toEqual([
        gamma.id,
        alpha.id,
        beta.id,
      ]);

      // Pagination (limit=2 across pages 1, 2, 3)
      const page1 = await request(server)
        .get('/events')
        .query({
          search: discoveryTag,
          sort: 'price-low',
          limit: '2',
          page: '1',
        })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((page1.body as EventBody[]).map((e) => e.id)).toEqual([
        alpha.id,
        gamma.id,
      ]);

      const page2 = await request(server)
        .get('/events')
        .query({
          search: discoveryTag,
          sort: 'price-low',
          limit: '2',
          page: '2',
        })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect((page2.body as EventBody[]).map((e) => e.id)).toEqual([beta.id]);

      const page3 = await request(server)
        .get('/events')
        .query({
          search: discoveryTag,
          sort: 'price-low',
          limit: '2',
          page: '3',
        })
        .set('X-Forwarded-For', ip)
        .expect(200);
      expect(page3.body as EventBody[]).toHaveLength(0);
    });
  });
});
