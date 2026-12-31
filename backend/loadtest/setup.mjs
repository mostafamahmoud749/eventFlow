#!/usr/bin/env node
import { createHmac, randomUUID } from 'node:crypto';
import { chmod, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from 'bcrypt';
import { Redis } from 'ioredis';
import pg from 'pg';

const { Client } = pg;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATABASE_URL =
  'postgresql://eventflow_loadtest:eventflow_loadtest@127.0.0.1:5433/eventflow_loadtest';
const DEFAULT_REDIS_URL = 'redis://127.0.0.1:6380';
const DEFAULT_JWT_SECRET = 'eventflow-loadtest-jwt-secret-key-0123456789';
const DEFAULT_PASSWORD = 'Password123!';
const BCRYPT_ROUNDS = 12;
const JWT_EXPIRES_IN_SECONDS = 86_400; // 24 hours
const CONFIRMED_BOOKING_ATTENDEE_COUNT = 20;

function parsePositiveInt(raw, fallback, name) {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer (got "${raw}")`);
  }
  return parsed;
}

function assertLoadtestDatabase(databaseUrl) {
  if (process.env.ALLOW_NON_LOADTEST_DB === '1') {
    return;
  }
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error(`Invalid DATABASE_URL: "${databaseUrl}"`);
  }
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  if (!dbName.includes('loadtest') && !dbName.includes('test')) {
    throw new Error(
      `Refusing to reset database "${dbName}" because its name does not contain "loadtest" or "test". ` +
        `Set ALLOW_NON_LOADTEST_DB=1 only if you intentionally want to override this safeguard.`,
    );
  }
}

function signJwtHs256(payload, secret, expiresInSeconds = JWT_EXPIRES_IN_SECONDS) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const body = {
    sub: payload.sub,
    email: payload.email,
    role: payload.role,
    iat: now,
    exp: now + expiresInSeconds,
  };
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(body)).toString('base64url');
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${signature}`;
}

function computeGrid(seatCount) {
  if (seatCount <= 10) {
    return { rows: 1, columns: seatCount };
  }
  if (seatCount % 10 === 0 && seatCount / 10 <= 26) {
    return { rows: seatCount / 10, columns: 10 };
  }

  let best = null;
  for (let cols = 1; cols <= 20; cols++) {
    if (seatCount % cols === 0) {
      const rows = seatCount / cols;
      if (rows <= 26) {
        const distance = Math.abs(cols - 10);
        if (!best || distance < best.distance) {
          best = { rows, columns: cols, distance };
        }
      }
    }
  }
  if (best) {
    return { rows: best.rows, columns: best.columns };
  }

  const columns = Math.max(10, Math.ceil(seatCount / 26));
  const rows = Math.ceil(seatCount / columns);
  return { rows, columns };
}

function formatPiasters(piasters) {
  return (piasters / 100).toFixed(2);
}

const CATEGORIES = [
  { slug: 'music', name: 'Music & Concerts' },
  { slug: 'comedy', name: 'Stand-Up Comedy' },
  { slug: 'tech', name: 'Tech & Conferences' },
  { slug: 'sports', name: 'Sports' },
  { slug: 'theater', name: 'Theater & Arts' },
  { slug: 'workshops', name: 'Workshops' },
];

const VENUES = [
  {
    name: 'Cairo Opera House',
    capacity: 1200,
    street: 'Gezira Exhibition Grounds',
    area: 'Zamalek',
    city: 'Cairo',
  },
  {
    name: 'Cairo International Stadium',
    capacity: 75000,
    street: 'El-Estad El-Bahary St',
    area: 'Nasr City',
    city: 'Cairo',
  },
  {
    name: 'El Sawy Culturewheel',
    capacity: 600,
    street: '26th of July Corridor',
    area: 'Zamalek',
    city: 'Cairo',
  },
  {
    name: 'Bibliotheca Alexandrina',
    capacity: 1600,
    street: 'El-Shatby Corniche',
    area: 'Shatby',
    city: 'Alexandria',
  },
  {
    name: 'The Marquee Theatre',
    capacity: 900,
    street: 'Cairo Festival City',
    area: 'New Cairo',
    city: 'Cairo',
  },
  {
    name: 'Al-Azhar Park Amphitheatre',
    capacity: 850,
    street: 'Salah Salem Rd',
    area: 'El-Darb El-Ahmar',
    city: 'Cairo',
  },
];

const JOURNEY_EVENT_TEMPLATES = [
  {
    title: 'Nile Jazz & Fusion Night',
    description:
      'An open-air evening of contemporary Egyptian jazz, oud improvisation, and brass ensembles overlooking the Nile.',
    categorySlug: 'music',
    standardPrice: 350,
    vipPrice: 700,
    accessible: true,
    daysAhead: 7,
  },
  {
    title: 'Cairo Stand-Up Collective Live',
    description:
      'Six headline Egyptian comedians bring brand-new material to the Zamalek stage for one packed night.',
    categorySlug: 'comedy',
    standardPrice: 250,
    vipPrice: 500,
    accessible: true,
    daysAhead: 12,
  },
  {
    title: 'Egypt Systems & Cloud Summit',
    description:
      'Full-day engineering conference covering distributed databases, high-concurrency backends, and cloud operations.',
    categorySlug: 'tech',
    standardPrice: 500,
    vipPrice: 1000,
    accessible: true,
    daysAhead: 18,
  },
  {
    title: 'Alexandria Symphony Gala',
    description:
      'Classical orchestral showcase featuring Mediterranean symphonies and guest soloists at the Shatby hall.',
    categorySlug: 'theater',
    standardPrice: 400,
    vipPrice: 850,
    accessible: false,
    daysAhead: 24,
  },
  {
    title: 'Cairo Champions Cup Exhibition',
    description:
      'High-energy indoor arena exhibition match with courtside VIP seating and halftime entertainment.',
    categorySlug: 'sports',
    standardPrice: 300,
    vipPrice: 650,
    accessible: true,
    daysAhead: 30,
  },
  {
    title: 'Arabic Calligraphy & Design Lab',
    description:
      'Hands-on studio workshop exploring modern Kufic lettering, editorial composition, and print craft.',
    categorySlug: 'workshops',
    standardPrice: 280,
    vipPrice: 560,
    accessible: false,
    daysAhead: 36,
  },
];

async function batchInsert(client, sqlPrefix, columnsPerRow, rows) {
  if (rows.length === 0) return;
  const maxParams = 60000;
  const batchSize = Math.max(1, Math.floor(maxParams / columnsPerRow));

  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const chunk = rows.slice(offset, offset + batchSize);
    const values = [];
    const placeholders = chunk.map((row, rowIdx) => {
      const base = rowIdx * columnsPerRow;
      const rowPlaceholders = [];
      for (let colIdx = 0; colIdx < columnsPerRow; colIdx++) {
        values.push(row[colIdx]);
        rowPlaceholders.push(`$${base + colIdx + 1}`);
      }
      return `(${rowPlaceholders.join(', ')})`;
    });
    await client.query(`${sqlPrefix} VALUES ${placeholders.join(', ')}`, values);
  }
}

async function flushRedis(redisUrl) {
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 5000,
    commandTimeout: 5000,
    maxRetriesPerRequest: 1,
  });
  redis.on('error', () => {});
  try {
    await redis.connect();
    await redis.flushall();
  } finally {
    if (redis.status === 'ready') {
      await redis.quit().catch(() => redis.disconnect());
    } else {
      redis.disconnect();
    }
  }
}

async function main() {
  const startedAt = Date.now();
  const databaseUrl = process.env.DATABASE_URL || DEFAULT_DATABASE_URL;
  const redisUrl = process.env.REDIS_URL || DEFAULT_REDIS_URL;
  const jwtSecret =
    process.env.JWT_SECRET ||
    process.env.LOADTEST_JWT_SECRET ||
    DEFAULT_JWT_SECRET;
  const usersCount = parsePositiveInt(process.env.USERS, 100, 'USERS');
  const stampedeSeatsCount = parsePositiveInt(
    process.env.STAMPEDE_SEATS,
    50,
    'STAMPEDE_SEATS',
  );
  const journeyEventsCount = parsePositiveInt(
    process.env.JOURNEY_EVENTS,
    6,
    'JOURNEY_EVENTS',
  );
  const fixturesPath = process.env.FIXTURES_PATH
    ? resolve(process.env.FIXTURES_PATH)
    : resolve(SCRIPT_DIR, '.fixtures.json');

  if (jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters long');
  }

  assertLoadtestDatabase(databaseUrl);

  const passwordHash = await hash(DEFAULT_PASSWORD, BCRYPT_ROUNDS);
  const now = new Date();

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  let fixtures;
  let confirmedBookingsCreated = 0;

  try {
    await client.query('BEGIN');

    await client.query(`
      TRUNCATE TABLE
        "Ticket",
        "Refund",
        "Payment",
        "BookingEvent",
        "BookingSeat",
        "IdempotencyRecord",
        "RefreshToken",
        "Seat",
        "Booking",
        "TicketClass",
        "Event",
        "Venue",
        "Category",
        "User"
      RESTART IDENTITY CASCADE
    `);

    // 1. Categories
    const categories = CATEGORIES.map((cat) => ({
      id: randomUUID(),
      slug: cat.slug,
      name: cat.name,
    }));
    const categoryBySlug = new Map(categories.map((cat) => [cat.slug, cat]));

    await batchInsert(
      client,
      'INSERT INTO "Category" ("id", "name", "slug", "createdAt", "updatedAt")',
      5,
      categories.map((c) => [c.id, c.name, c.slug, now, now]),
    );

    // 2. Egyptian Venues
    const venues = VENUES.map((venue) => ({
      id: randomUUID(),
      ...venue,
    }));

    await batchInsert(
      client,
      'INSERT INTO "Venue" ("id", "name", "capacity", "street", "area", "city", "country", "createdAt", "updatedAt")',
      9,
      venues.map((v) => [
        v.id,
        v.name,
        v.capacity,
        v.street,
        v.area,
        v.city,
        'Egypt',
        now,
        now,
      ]),
    );

    // 3. Organizers & Attendees
    const organizers = [
      {
        id: randomUUID(),
        email: 'organizer1@loadtest.eventflow.dev',
        name: 'Nadia Mansour',
        role: 'ORGANIZER',
        city: 'Cairo',
      },
      {
        id: randomUUID(),
        email: 'organizer2@loadtest.eventflow.dev',
        name: 'Karim El-Sayed',
        role: 'ORGANIZER',
        city: 'Alexandria',
      },
    ];

    const attendees = Array.from({ length: usersCount }, (_, idx) => {
      const n = idx + 1;
      return {
        id: randomUUID(),
        email: `attendee${n}@loadtest.eventflow.dev`,
        name: `Loadtest Attendee ${n}`,
        role: 'ATTENDEE',
        city: n % 3 === 0 ? 'Alexandria' : 'Cairo',
      };
    });

    const allUsers = [...organizers, ...attendees];
    await batchInsert(
      client,
      'INSERT INTO "User" ("id", "email", "passwordHash", "name", "role", "city", "notificationsEnabled", "createdAt", "updatedAt")',
      9,
      allUsers.map((u) => [
        u.id,
        u.email,
        passwordHash,
        u.name,
        u.role,
        u.city,
        true,
        now,
        now,
      ]),
    );

    // 4. Events, TicketClasses, and Seats
    const eventRows = [];
    const ticketClassRows = [];
    const seatRows = [];

    function buildEventWithSeats({
      title,
      slug,
      description,
      categoryId,
      venueId,
      organizerId,
      daysAhead,
      rows,
      columns,
      seatLimit,
      standardPrice,
      vipPrice,
      accessible,
    }) {
      const eventId = randomUUID();
      const startsAt = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
      startsAt.setUTCHours(18, 0, 0, 0);
      const doorsAt = new Date(startsAt.getTime() - 60 * 60 * 1000);
      const endsAt = new Date(startsAt.getTime() + 3 * 60 * 60 * 1000);

      eventRows.push([
        eventId,
        title,
        slug,
        description,
        null,
        doorsAt,
        startsAt,
        endsAt,
        rows,
        columns,
        standardPrice.toFixed(2),
        accessible,
        'PUBLISHED',
        organizerId,
        categoryId,
        venueId,
        now,
        now,
      ]);

      const standardClassId = randomUUID();
      const vipClassId = randomUUID();
      ticketClassRows.push(
        [standardClassId, 'Standard', standardPrice.toFixed(2), null, eventId, now, now],
        [vipClassId, 'VIP', vipPrice.toFixed(2), null, eventId, now, now],
      );

      const vipRows = rows <= 1 ? 0 : rows <= 2 ? 1 : 2;
      const seats = [];
      let created = 0;

      for (let r = 0; r < rows && created < seatLimit; r++) {
        const rowLabel = String.fromCharCode(65 + r);
        const isVip = r < vipRows;
        const ticketClassId = isVip ? vipClassId : standardClassId;
        const price = isVip ? vipPrice : standardPrice;

        for (let num = 1; num <= columns && created < seatLimit; num++) {
          const seatId = randomUUID();
          seats.push({ id: seatId, row: rowLabel, number: num, price });
          seatRows.push([
            seatId,
            rowLabel,
            num,
            'AVAILABLE',
            eventId,
            ticketClassId,
            null,
            now,
            now,
          ]);
          created++;
        }
      }

      return { id: eventId, slug, seats };
    }

    // 4a. Stampede Event (all STAMPEDE_SEATS seats AVAILABLE)
    const stampedeGrid = computeGrid(stampedeSeatsCount);
    const stampedeEvent = buildEventWithSeats({
      title: 'Cairo Electro Drop — Flash Sale Edition',
      slug: 'loadtest-stampede-cairo-electro-drop',
      description:
        'High-demand headline electronic showcase in Cairo with limited seating for flash-sale stress testing.',
      categoryId: categoryBySlug.get('music').id,
      venueId: venues[0].id,
      organizerId: organizers[0].id,
      daysAhead: 10,
      rows: stampedeGrid.rows,
      columns: stampedeGrid.columns,
      seatLimit: stampedeSeatsCount,
      standardPrice: 450,
      vipPrice: 900,
      accessible: true,
    });

    // 4b. Journey Events (10x10 = 100 seats each, split across organizers/venues/categories)
    const journeyEvents = [];
    for (let i = 0; i < journeyEventsCount; i++) {
      const tpl = JOURNEY_EVENT_TEMPLATES[i % JOURNEY_EVENT_TEMPLATES.length];
      const suffix = i < JOURNEY_EVENT_TEMPLATES.length ? '' : ` Vol. ${i + 1}`;
      const category = categoryBySlug.get(tpl.categorySlug) ?? categories[i % categories.length];
      const venue = venues[i % venues.length];
      const organizer = organizers[i % organizers.length];

      const event = buildEventWithSeats({
        title: `${tpl.title}${suffix}`,
        slug: `loadtest-journey-event-${i + 1}`,
        description: tpl.description,
        categoryId: category.id,
        venueId: venue.id,
        organizerId: organizer.id,
        daysAhead: tpl.daysAhead + Math.floor(i / JOURNEY_EVENT_TEMPLATES.length) * 7,
        rows: 10,
        columns: 10,
        seatLimit: 100,
        standardPrice: tpl.standardPrice,
        vipPrice: tpl.vipPrice,
        accessible: tpl.accessible,
      });
      journeyEvents.push(event);
    }

    await batchInsert(
      client,
      `INSERT INTO "Event" (
        "id", "title", "slug", "description", "coverImageUrl",
        "doorsAt", "startsAt", "endsAt", "rows", "columns",
        "minPrice", "accessible", "status", "organizerId",
        "categoryId", "venueId", "createdAt", "updatedAt"
      )`,
      18,
      eventRows,
    );

    await batchInsert(
      client,
      'INSERT INTO "TicketClass" ("id", "name", "price", "limit", "eventId", "createdAt", "updatedAt")',
      7,
      ticketClassRows,
    );

    await batchInsert(
      client,
      'INSERT INTO "Seat" ("id", "row", "number", "status", "eventId", "ticketClassId", "currentBookingId", "createdAt", "updatedAt")',
      9,
      seatRows,
    );

    // 5. Confirmed bookings + QR tickets for the first 20 attendees (spread across journeyEvents,
    // taking seats from the back of the hall so front/middle rows stay wide open and stampedeEvent
    // stays 100% AVAILABLE).
    const confirmedAttendeeCount = Math.min(CONFIRMED_BOOKING_ATTENDEE_COUNT, attendees.length);
    const confirmedBookingIdsByUser = new Map();
    const usedBackCursor = new Array(journeyEvents.length).fill(0);

    const bookingRows = [];
    const bookingSeatRows = [];
    const paymentRows = [];
    const ticketRows = [];
    const bookingEventRows = [];
    const seatUpdates = [];

    for (let i = 0; i < confirmedAttendeeCount; i++) {
      const attendee = attendees[i];
      const eventIndex = i % journeyEvents.length;
      const event = journeyEvents[eventIndex];
      const cursor = usedBackCursor[eventIndex];
      const seat = event.seats[event.seats.length - 1 - cursor];
      if (!seat) continue;
      usedBackCursor[eventIndex] = cursor + 1;

      const bookingId = randomUUID();
      const bookingSeatId = randomUUID();
      const paymentId = randomUUID();
      const ticketId = randomUUID();

      const subtotalCents = Math.round(seat.price * 100);
      const serviceFeeCents = Math.round(subtotalCents * 0.05);
      const totalCents = subtotalCents + serviceFeeCents;
      const subtotal = formatPiasters(subtotalCents);
      const serviceFee = formatPiasters(serviceFeeCents);
      const totalPrice = formatPiasters(totalCents);
      const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);
      const transactionId = `pi_lt_${bookingId.replace(/-/g, '').slice(0, 20)}`;
      const qrCode = `EF-${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;

      bookingRows.push([
        bookingId,
        subtotal,
        serviceFee,
        totalPrice,
        'EGP',
        'CONFIRMED',
        expiresAt,
        `seed-confirmed-${i + 1}`,
        attendee.name,
        attendee.email,
        attendee.id,
        event.id,
        now,
        now,
      ]);

      bookingSeatRows.push([
        bookingSeatId,
        seat.price.toFixed(2),
        bookingId,
        seat.id,
        now,
      ]);

      seatUpdates.push([seat.id, bookingId]);

      paymentRows.push([
        paymentId,
        totalPrice,
        'EGP',
        'SUCCESS',
        'stripe',
        transactionId,
        bookingId,
        now,
        now,
      ]);

      ticketRows.push([ticketId, qrCode, 'VALID', null, bookingSeatId, now, now]);

      bookingEventRows.push(
        [
          randomUUID(),
          bookingId,
          'CREATED',
          JSON.stringify({ seatIds: [seat.id], seeded: true }),
          now,
        ],
        [
          randomUUID(),
          bookingId,
          'CONFIRMED',
          JSON.stringify({ paymentId, transactionId, seatIds: [seat.id], seeded: true }),
          now,
        ],
      );

      confirmedBookingIdsByUser.set(attendee.id, [bookingId]);
      confirmedBookingsCreated++;
    }

    await batchInsert(
      client,
      `INSERT INTO "Booking" (
        "id", "subtotal", "serviceFee", "totalPrice", "currency",
        "status", "expiresAt", "idempotencyKey", "attendeeName",
        "attendeeEmail", "userId", "eventId", "createdAt", "updatedAt"
      )`,
      14,
      bookingRows,
    );

    await batchInsert(
      client,
      'INSERT INTO "BookingSeat" ("id", "unitPrice", "bookingId", "seatId", "createdAt")',
      5,
      bookingSeatRows,
    );

    if (seatUpdates.length > 0) {
      await client.query(
        `
          UPDATE "Seat" AS s
          SET "status" = 'BOOKED', "currentBookingId" = u."bookingId", "updatedAt" = $3
          FROM (
            SELECT unnest($1::text[]) AS "seatId", unnest($2::text[]) AS "bookingId"
          ) AS u
          WHERE s."id" = u."seatId"
        `,
        [
          seatUpdates.map(([seatId]) => seatId),
          seatUpdates.map(([, bookingId]) => bookingId),
          now,
        ],
      );
    }

    await batchInsert(
      client,
      'INSERT INTO "Payment" ("id", "amount", "currency", "status", "provider", "transactionId", "bookingId", "createdAt", "updatedAt")',
      9,
      paymentRows,
    );

    await batchInsert(
      client,
      'INSERT INTO "Ticket" ("id", "qrCode", "status", "checkedInAt", "bookingSeatId", "createdAt", "updatedAt")',
      7,
      ticketRows,
    );

    await batchInsert(
      client,
      'INSERT INTO "BookingEvent" ("id", "bookingId", "action", "metadata", "createdAt")',
      5,
      bookingEventRows,
    );

    await client.query('COMMIT');

    // 6. Flush loadtest Redis so prior throttle buckets and BullMQ jobs never bleed
    await flushRedis(redisUrl);

    // 7. Build fixtures JSON with pre-minted HS256 JWT tokens
    fixtures = {
      generatedAt: now.toISOString(),
      attendees: attendees.map((a) => ({
        id: a.id,
        email: a.email,
        name: a.name,
        password: DEFAULT_PASSWORD,
        accessToken: signJwtHs256(
          { sub: a.id, email: a.email, role: a.role },
          jwtSecret,
        ),
        confirmedBookingIds: confirmedBookingIdsByUser.get(a.id) ?? [],
      })),
      organizers: organizers.map((o) => ({
        id: o.id,
        email: o.email,
        name: o.name,
        accessToken: signJwtHs256(
          { sub: o.id, email: o.email, role: o.role },
          jwtSecret,
        ),
      })),
      categories: categories.map((c) => ({
        id: c.id,
        slug: c.slug,
        name: c.name,
      })),
      venues: venues.map((v) => ({
        id: v.id,
        name: v.name,
        city: v.city,
      })),
      stampedeEvent: {
        id: stampedeEvent.id,
        slug: stampedeEvent.slug,
        seatIds: stampedeEvent.seats.map((s) => s.id),
      },
      journeyEvents: journeyEvents.map((e) => ({
        id: e.id,
        slug: e.slug,
        seatIds: e.seats.map((s) => s.id),
      })),
    };

    const tempPath = `${fixturesPath}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(fixtures, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o644,
    });
    await chmod(tempPath, 0o644);
    await rename(tempPath, fixturesPath);

    const elapsedMs = Date.now() - startedAt;
    console.log(
      [
        `[setup] Loadtest fixtures ready in ${elapsedMs}ms`,
        `  attendees: ${fixtures.attendees.length} (${confirmedBookingsCreated} with confirmed bookings + QR tickets)`,
        `  organizers: ${fixtures.organizers.length}`,
        `  categories: ${fixtures.categories.length}, venues: ${fixtures.venues.length}`,
        `  stampedeEvent: ${fixtures.stampedeEvent.slug} (${fixtures.stampedeEvent.seatIds.length} AVAILABLE seats, ${stampedeGrid.rows}x${stampedeGrid.columns})`,
        `  journeyEvents: ${fixtures.journeyEvents.length} (100 seats each)`,
        `  redis: flushed (${redisUrl})`,
        `  fixtures: ${fixturesPath}`,
      ].join('\n'),
    );
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(
    `[setup] Failed: ${error instanceof Error ? error.stack || error.message : String(error)}`,
  );
  process.exit(1);
});
