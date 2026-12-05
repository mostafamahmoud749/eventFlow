import 'dotenv/config';
import { hash } from 'bcrypt';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  type EventStatus,
  type Prisma,
  type Role,
  type SeatStatus,
} from '../generated/prisma/client.js';

const DEMO_PASSWORD = 'Password123!';
const BCRYPT_ROUNDS = 12;

function getCairoUtcOffset(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    timeZoneName: 'longOffset',
  }).formatToParts(date);
  const offsetPart =
    parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT+02:00';
  const match = offsetPart.match(/GMT([+-]\d{2}:\d{2})/);
  return match ? match[1] : '+02:00';
}

function cairoDateFromOffset(daysFromToday: number, time: string): Date {
  const cairoToday = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
  }).format(new Date());
  const [year, month, day] = cairoToday.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1, day + daysFromToday, 12));
  const y = String(target.getUTCFullYear()).padStart(4, '0');
  const m = String(target.getUTCMonth() + 1).padStart(2, '0');
  const d = String(target.getUTCDate()).padStart(2, '0');
  const offset = getCairoUtcOffset(target);
  return new Date(`${y}-${m}-${d}T${time}:00${offset}`);
}

function daysUntilNextEgyptWeekend(): number {
  const cairoToday = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
  }).format(new Date());
  const [year, month, day] = cairoToday.split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
  // Egypt weekend is Friday (5) and Saturday (6).
  if (weekday === 5 || weekday === 6) return 0;
  return (5 - weekday + 7) % 7;
}

type SeedUser = {
  email: string;
  name: string;
  role: Role;
  city: string;
  bio?: string;
};

type SeedVenue = {
  key: string;
  name: string;
  capacity: number;
  street: string;
  area: string;
  city: string;
};

type SeedEvent = {
  slug: string;
  title: string;
  description: string | null;
  categorySlug: string;
  venueKey: string | null;
  organizerEmail: string;
  coverImageUrl: string;
  daysFromToday: number;
  doorsTime?: string;
  startTime: string;
  endTime?: string;
  rows: number;
  columns: number;
  price: number;
  vipPrice: number;
  accessible: boolean;
  status: EventStatus;
  bookedLabels?: string[];
  heldLabels?: string[];
};

const SEED_USERS: SeedUser[] = [
  {
    email: 'admin@eventflow.dev',
    name: 'EventFlow Admin',
    role: 'ADMIN',
    city: 'Cairo',
    bio: 'Platform operations and venue curation for EventFlow.',
  },
  {
    email: 'organizer@eventflow.dev',
    name: 'Nile Live',
    role: 'ORGANIZER',
    city: 'Cairo',
    bio: 'Bringing people together through unforgettable live music and cultural nights in Cairo.',
  },
  {
    email: 'sports@eventflow.dev',
    name: 'Cairo Sporting',
    role: 'ORGANIZER',
    city: 'Cairo',
    bio: 'Match nights, tournaments, and stadium experiences across Egypt.',
  },
  {
    email: 'studio@eventflow.dev',
    name: 'The Clay Studio',
    role: 'ORGANIZER',
    city: 'Cairo',
    bio: 'Hands-on ceramics, craft workshops, and creative afternoons in Zamalek.',
  },
  {
    email: 'stage@eventflow.dev',
    name: 'Cairo Stage',
    role: 'ORGANIZER',
    city: 'Cairo',
    bio: 'Independent theatre productions and contemporary Egyptian storytelling.',
  },
  {
    email: 'arts@eventflow.dev',
    name: 'Cairo Arts',
    role: 'ORGANIZER',
    city: 'Cairo',
    bio: 'Exhibitions, photography walks, and visual arts showcases.',
  },
  {
    email: 'attendee@eventflow.dev',
    name: 'Mostafa Mahmoud',
    role: 'ATTENDEE',
    city: 'Damietta',
  },
];

const SEED_CATEGORIES = [
  { name: 'Music', slug: 'music' },
  { name: 'Sports', slug: 'sports' },
  { name: 'Arts', slug: 'arts' },
  { name: 'Theatre', slug: 'theatre' },
  { name: 'Workshops', slug: 'workshops' },
];

const SEED_VENUES: SeedVenue[] = [
  {
    key: 'cairo-opera-house',
    name: 'Cairo Opera House',
    capacity: 400,
    street: 'Gezira Exhibition Grounds',
    area: 'Zamalek',
    city: 'Cairo',
  },
  {
    key: 'cairo-international-stadium',
    name: 'Cairo International Stadium',
    capacity: 500,
    street: 'Youssef Abbas St',
    area: 'Nasr City',
    city: 'Cairo',
  },
  {
    key: 'zamalek-arts-hub',
    name: 'Zamalek Arts Hub',
    capacity: 80,
    street: '26th of July Corridor',
    area: 'Zamalek',
    city: 'Cairo',
  },
  {
    key: 'auc-tahrir-campus',
    name: 'AUC Tahrir Campus',
    capacity: 300,
    street: '113 Kasr El Aini St',
    area: 'Downtown',
    city: 'Cairo',
  },
  {
    key: 'el-sawy-culturewheel',
    name: 'El Sawy Culturewheel',
    capacity: 250,
    street: 'End of 26th of July St',
    area: 'Zamalek',
    city: 'Cairo',
  },
  {
    key: 'cairo-exhibition-center',
    name: 'Cairo Exhibition Center',
    capacity: 500,
    street: 'Al-Moshir Tantawy Axis',
    area: 'New Cairo',
    city: 'Cairo',
  },
  {
    key: 'room-art-space',
    name: 'Room Art Space',
    capacity: 120,
    street: '10 Etehad Square',
    area: 'Maadi',
    city: 'Cairo',
  },
  {
    key: 'falaki-theatre',
    name: 'Falaki Theatre',
    capacity: 200,
    street: '24 El Falaki St',
    area: 'Downtown',
    city: 'Cairo',
  },
  {
    key: 'bibliotheca-alexandrina',
    name: 'Bibliotheca Alexandrina Auditorium',
    capacity: 350,
    street: 'El Shatby Corniche',
    area: 'Shatby',
    city: 'Alexandria',
  },
  {
    key: 'gem-atrium',
    name: 'Grand Egyptian Museum Atrium',
    capacity: 320,
    street: 'Alexandria Desert Rd',
    area: 'Haram',
    city: 'Giza',
  },
];

function buildSeedEvents(): SeedEvent[] {
  const weekendOffset = daysUntilNextEgyptWeekend();

  return [
    {
      slug: 'cairo-jazz-nights',
      title: 'Cairo Jazz Nights',
      categorySlug: 'music',
      venueKey: 'cairo-opera-house',
      organizerEmail: 'organizer@eventflow.dev',
      coverImageUrl: '/images/jazz.jpg',
      daysFromToday: weekendOffset,
      doorsTime: '19:00',
      startTime: '19:30',
      endTime: '22:00',
      rows: 8,
      columns: 12,
      price: 450,
      vipPrice: 750,
      accessible: true,
      status: 'PUBLISHED',
      bookedLabels: ['A4', 'A5', 'C6', 'E8', 'E9', 'F4'],
      heldLabels: ['B3', 'D5', 'G7'],
      description:
        'An unforgettable evening of live jazz in the heart of Cairo. Join a handpicked ensemble of musicians from Egypt and beyond as they bring timeless classics and contemporary sounds to the beautiful Cairo Opera House. Settle into your seat, let the city slow down, and get lost in the music.',
    },
    {
      slug: 'cairo-derby-night',
      title: 'Cairo Derby Night',
      categorySlug: 'sports',
      venueKey: 'cairo-international-stadium',
      organizerEmail: 'sports@eventflow.dev',
      coverImageUrl: '/images/sports.jpg',
      daysFromToday: weekendOffset + 1,
      doorsTime: '18:30',
      startTime: '19:30',
      endTime: '22:00',
      rows: 10,
      columns: 14,
      price: 300,
      vipPrice: 600,
      accessible: true,
      status: 'PUBLISHED',
      bookedLabels: ['A1', 'A2', 'C3', 'C4', 'D8', 'F10'],
      heldLabels: ['B6', 'E5'],
      description:
        'Feel the energy of match night. Bring your friends for an evening of football, community, and unforgettable moments under the stadium lights.',
    },
    {
      slug: 'clay-and-coffee',
      title: 'Clay & Coffee',
      categorySlug: 'workshops',
      venueKey: 'zamalek-arts-hub',
      organizerEmail: 'studio@eventflow.dev',
      coverImageUrl: '/images/pottery.jpg',
      daysFromToday: 3,
      doorsTime: '10:30',
      startTime: '11:00',
      endTime: '14:00',
      rows: 4,
      columns: 6,
      price: 280,
      vipPrice: 400,
      accessible: true,
      status: 'PUBLISHED',
      bookedLabels: ['A2', 'C3'],
      heldLabels: ['B4'],
      description:
        'Slow down, get your hands a little messy, and make something that is entirely yours. A beginner-friendly pottery workshop with a warm cup of coffee, all materials included, and plenty of guidance from local artists.',
    },
    {
      slug: 'nile-music-fest',
      title: 'Nile Music Fest',
      categorySlug: 'music',
      venueKey: 'auc-tahrir-campus',
      organizerEmail: 'organizer@eventflow.dev',
      coverImageUrl: '/images/music.jpg',
      daysFromToday: 5,
      doorsTime: '18:30',
      startTime: '19:30',
      endTime: '23:00',
      rows: 8,
      columns: 12,
      price: 550,
      vipPrice: 900,
      accessible: true,
      status: 'PUBLISHED',
      bookedLabels: ['A6', 'A7', 'B5', 'D4', 'D5'],
      heldLabels: ['C8', 'E2'],
      description:
        'One stage, a city full of sound. Discover your next favorite artist at an intimate celebration of independent music, with live sets, good food, and even better company.',
    },
    {
      slug: 'the-cairo-letters',
      title: 'The Cairo Letters',
      categorySlug: 'theatre',
      venueKey: 'el-sawy-culturewheel',
      organizerEmail: 'stage@eventflow.dev',
      coverImageUrl: '/images/theatre.jpg',
      daysFromToday: 8,
      doorsTime: '19:00',
      startTime: '19:30',
      endTime: '21:45',
      rows: 7,
      columns: 10,
      price: 400,
      vipPrice: 650,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'A moving original production about the letters we write and the words we leave unsaid. An evening of storytelling, humor, and human connection performed by an exceptional local cast.',
    },
    {
      slug: 'cairo-art-fair',
      title: 'Cairo Art Fair',
      categorySlug: 'arts',
      venueKey: 'cairo-exhibition-center',
      organizerEmail: 'arts@eventflow.dev',
      coverImageUrl: '/images/art.jpg',
      daysFromToday: 11,
      doorsTime: '11:30',
      startTime: '12:00',
      endTime: '18:00',
      rows: 6,
      columns: 10,
      price: 350,
      vipPrice: 500,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'Meet the artists shaping the city. Explore contemporary paintings, photography, and installations in a thoughtfully curated exhibition celebrating fresh perspectives from across Egypt.',
    },
    {
      slug: 'acoustic-sundays',
      title: 'Acoustic Sundays',
      categorySlug: 'music',
      venueKey: 'room-art-space',
      organizerEmail: 'organizer@eventflow.dev',
      coverImageUrl: '/images/jazz.jpg',
      daysFromToday: 14,
      doorsTime: '19:00',
      startTime: '19:30',
      endTime: '22:00',
      rows: 5,
      columns: 8,
      price: 200,
      vipPrice: 350,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'An easy Sunday evening of acoustic favorites and original songs. Take a seat in our cozy listening room and enjoy a close-up performance from emerging local artists.',
    },
    {
      slug: 'through-a-cairo-lens',
      title: 'Through a Cairo Lens',
      categorySlug: 'workshops',
      venueKey: 'auc-tahrir-campus',
      organizerEmail: 'arts@eventflow.dev',
      coverImageUrl: '/images/art.jpg',
      daysFromToday: 16,
      doorsTime: '08:30',
      startTime: '09:00',
      endTime: '12:00',
      rows: 4,
      columns: 6,
      price: 180,
      vipPrice: 250,
      accessible: false,
      status: 'PUBLISHED',
      description:
        'See familiar streets in a new light. A guided photography session exploring composition, natural light, and the everyday stories of Downtown Cairo. Any camera, including your phone, is welcome.',
    },
    {
      slug: 'a-winters-tale',
      title: 'A Winter’s Tale',
      categorySlug: 'theatre',
      venueKey: 'falaki-theatre',
      organizerEmail: 'stage@eventflow.dev',
      coverImageUrl: '/images/theatre.jpg',
      daysFromToday: 21,
      doorsTime: '19:00',
      startTime: '19:30',
      endTime: '22:00',
      rows: 6,
      columns: 10,
      price: 320,
      vipPrice: 500,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'A new interpretation of a timeless story. Step inside a world of beautiful stagecraft, live music, and surprising turns with Cairo’s independent theatre community.',
    },
    {
      slug: 'alexandria-symphony-evening',
      title: 'Alexandria Symphony Evening',
      categorySlug: 'music',
      venueKey: 'bibliotheca-alexandrina',
      organizerEmail: 'organizer@eventflow.dev',
      coverImageUrl: '/images/music.jpg',
      daysFromToday: 24,
      doorsTime: '19:00',
      startTime: '20:00',
      endTime: '22:30',
      rows: 8,
      columns: 12,
      price: 420,
      vipPrice: 780,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'An orchestral night overlooking the Mediterranean. Experience classical masterpieces and modern Egyptian compositions inside the iconic Bibliotheca Alexandrina auditorium.',
    },
    {
      slug: 'pyramids-sunset-jazz',
      title: 'Pyramids Sunset Sessions',
      categorySlug: 'music',
      venueKey: 'gem-atrium',
      organizerEmail: 'organizer@eventflow.dev',
      coverImageUrl: '/images/jazz.jpg',
      daysFromToday: 28,
      doorsTime: '17:00',
      startTime: '18:00',
      endTime: '21:00',
      rows: 8,
      columns: 10,
      price: 650,
      vipPrice: 1200,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'Golden-hour acoustics meet monumental architecture. Join an intimate open-atrium concert featuring brass, oud, and percussion ensembles at the Grand Egyptian Museum.',
    },
    {
      slug: 'rooftop-oud-sessions-draft',
      title: 'Rooftop Oud Sessions',
      categorySlug: 'music',
      venueKey: 'el-sawy-culturewheel',
      organizerEmail: 'organizer@eventflow.dev',
      coverImageUrl: '/images/music.jpg',
      daysFromToday: 30,
      doorsTime: '19:00',
      startTime: '20:00',
      endTime: '22:30',
      rows: 6,
      columns: 8,
      price: 300,
      vipPrice: 550,
      accessible: true,
      status: 'DRAFT',
      description:
        'An intimate Zamalek rooftop evening celebrating contemporary oud players and acoustic storytelling. Ready to publish whenever your team approves the final lineup.',
    },
    {
      slug: 'midnight-vinyl-club-draft',
      title: 'Midnight Vinyl Club',
      categorySlug: 'music',
      venueKey: null,
      organizerEmail: 'organizer@eventflow.dev',
      coverImageUrl: '/images/jazz.jpg',
      daysFromToday: 35,
      startTime: '21:00',
      rows: 5,
      columns: 8,
      price: 250,
      vipPrice: 450,
      accessible: false,
      status: 'DRAFT',
      description: null,
    },
    {
      slug: 'summer-garden-showcase-cancelled',
      title: 'Summer Garden Showcase',
      categorySlug: 'arts',
      venueKey: 'zamalek-arts-hub',
      organizerEmail: 'organizer@eventflow.dev',
      coverImageUrl: '/images/art.jpg',
      daysFromToday: 18,
      doorsTime: '17:30',
      startTime: '18:00',
      endTime: '21:00',
      rows: 5,
      columns: 8,
      price: 220,
      vipPrice: 380,
      accessible: true,
      status: 'CANCELLED',
      description:
        'An outdoor evening art and acoustics showcase in Zamalek that was rescheduled to next season.',
    },
  ];
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to run the seed script');
  }

  const adapter = new PrismaPg({ connectionString });
  const prisma = new PrismaClient({ adapter });

  try {
    const passwordHash = await hash(DEMO_PASSWORD, BCRYPT_ROUNDS);

    // 1. Seed users (idempotent upsert by email)
    const usersByEmail = new Map<string, string>();
    for (const user of SEED_USERS) {
      const record = await prisma.user.upsert({
        where: { email: user.email },
        update: {
          name: user.name,
          role: user.role,
          city: user.city,
          bio: user.bio ?? null,
        },
        create: {
          email: user.email,
          name: user.name,
          passwordHash,
          role: user.role,
          city: user.city,
          bio: user.bio ?? null,
        },
        select: { id: true, email: true },
      });
      usersByEmail.set(record.email, record.id);
    }

    // 2. Seed categories (idempotent upsert by slug)
    const categoriesBySlug = new Map<string, string>();
    for (const category of SEED_CATEGORIES) {
      const record = await prisma.category.upsert({
        where: { slug: category.slug },
        update: { name: category.name },
        create: { name: category.name, slug: category.slug },
        select: { id: true, slug: true },
      });
      categoriesBySlug.set(record.slug, record.id);
    }

    // 3. Seed venues (idempotent match by name + city)
    const venuesByKey = new Map<string, string>();
    for (const venue of SEED_VENUES) {
      const existing = await prisma.venue.findFirst({
        where: { name: venue.name, city: venue.city },
        select: { id: true },
      });

      const record = existing
        ? await prisma.venue.update({
            where: { id: existing.id },
            data: {
              capacity: venue.capacity,
              street: venue.street,
              area: venue.area,
              country: 'Egypt',
            },
            select: { id: true },
          })
        : await prisma.venue.create({
            data: {
              name: venue.name,
              capacity: venue.capacity,
              street: venue.street,
              area: venue.area,
              city: venue.city,
              country: 'Egypt',
            },
            select: { id: true },
          });

      venuesByKey.set(venue.key, record.id);
    }

    // 4. Seed events, ticket classes, and seat grids
    const seedEvents = buildSeedEvents();
    let totalSeatsEnsured = 0;

    for (const item of seedEvents) {
      const organizerId = usersByEmail.get(item.organizerEmail);
      if (!organizerId) {
        throw new Error(`Missing seeded organizer: ${item.organizerEmail}`);
      }

      const categoryId = categoriesBySlug.get(item.categorySlug) ?? null;
      const venueId = item.venueKey
        ? (venuesByKey.get(item.venueKey) ?? null)
        : null;

      const startsAt = cairoDateFromOffset(item.daysFromToday, item.startTime);
      const doorsAt = item.doorsTime
        ? cairoDateFromOffset(item.daysFromToday, item.doorsTime)
        : null;
      const endsAt = item.endTime
        ? cairoDateFromOffset(item.daysFromToday, item.endTime)
        : null;

      const event = await prisma.event.upsert({
        where: { slug: item.slug },
        update: {
          title: item.title,
          description: item.description,
          coverImageUrl: item.coverImageUrl,
          doorsAt,
          startsAt,
          endsAt,
          rows: item.rows,
          columns: item.columns,
          minPrice: item.price,
          accessible: item.accessible,
          status: item.status,
          organizerId,
          categoryId,
          venueId,
        },
        create: {
          title: item.title,
          slug: item.slug,
          description: item.description,
          coverImageUrl: item.coverImageUrl,
          doorsAt,
          startsAt,
          endsAt,
          rows: item.rows,
          columns: item.columns,
          minPrice: item.price,
          accessible: item.accessible,
          status: item.status,
          organizerId,
          categoryId,
          venueId,
        },
        select: { id: true },
      });

      const standardClass = await prisma.ticketClass.upsert({
        where: { eventId_name: { eventId: event.id, name: 'Standard' } },
        update: { price: item.price },
        create: { name: 'Standard', price: item.price, eventId: event.id },
        select: { id: true },
      });

      const vipClass = await prisma.ticketClass.upsert({
        where: { eventId_name: { eventId: event.id, name: 'VIP' } },
        update: { price: item.vipPrice },
        create: { name: 'VIP', price: item.vipPrice, eventId: event.id },
        select: { id: true },
      });

      const bookedSet = new Set(item.bookedLabels ?? []);
      const heldSet = new Set(item.heldLabels ?? []);

      const seats: Prisma.SeatCreateManyInput[] = [];
      for (let rowIndex = 0; rowIndex < item.rows; rowIndex++) {
        const row = String.fromCharCode(65 + rowIndex);
        const ticketClassId = rowIndex < 2 ? vipClass.id : standardClass.id;

        for (let number = 1; number <= item.columns; number++) {
          const label = `${row}${number}`;
          const status: SeatStatus = bookedSet.has(label)
            ? 'BOOKED'
            : heldSet.has(label)
              ? 'HELD'
              : 'AVAILABLE';
          seats.push({ eventId: event.id, row, number, ticketClassId, status });
        }
      }

      await prisma.seat.createMany({
        data: seats,
        skipDuplicates: true,
      });

      totalSeatsEnsured += seats.length;
    }

    console.log('Seed completed successfully:');
    console.log(`- Users: ${SEED_USERS.length}`);
    console.log(`- Categories: ${SEED_CATEGORIES.length}`);
    console.log(`- Venues: ${SEED_VENUES.length}`);
    console.log(
      `- Events: ${seedEvents.length} (${seedEvents.filter((e) => e.status === 'PUBLISHED').length} published, ${seedEvents.filter((e) => e.status === 'DRAFT').length} drafts, ${seedEvents.filter((e) => e.status === 'CANCELLED').length} cancelled)`,
    );
    console.log(`- Seats ensured: ${totalSeatsEnsured}`);
    console.log('');
    console.log('Demo accounts (password for all: Password123!):');
    console.log('  ORGANIZER: organizer@eventflow.dev (Nile Live)');
    console.log('  ATTENDEE:  attendee@eventflow.dev (Mostafa Mahmoud)');
    console.log('  ADMIN:     admin@eventflow.dev (EventFlow Admin)');
  } finally {
    await prisma.$disconnect();
  }
}

await main();
