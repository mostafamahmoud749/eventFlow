import 'dotenv/config';
import { createHash, createHmac } from 'node:crypto';
import { hash } from 'bcrypt';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  type BookingEventAction,
  type EventStatus,
  type Prisma,
  type Role,
} from '../generated/prisma/client.js';

const DEMO_PASSWORD = 'Password123!';
const BCRYPT_ROUNDS = 12;
const SERVICE_FEE_BPS = 500; // 5.00%
const HOLD_TTL_MS = 10 * 60 * 1000; // 10 minutes standard hold window
const DEMO_ACTIVE_HOLD_TTL_MS = 30 * 60 * 1000; // 30 minutes live demo hold
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function piastersToDecimal(piasters: number): string {
  return (piasters / 100).toFixed(2);
}

function parseSeatLabel(label: string): { row: string; number: number } {
  const match = /^([A-Z])(\d+)$/.exec(label);
  if (!match) {
    throw new Error(`Invalid seat label in seed data: ${label}`);
  }
  return { row: match[1], number: Number(match[2]) };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry);
      }
    }
    return sorted;
  }
  return value;
}

function hashPayload(payload: unknown): string {
  const serialized = JSON.stringify(canonicalize(payload)) ?? 'null';
  return createHash('sha256').update(serialized).digest('hex');
}

function deterministicHex(seed: string, length: number): string {
  return createHash('sha256').update(seed).digest('hex').slice(0, length);
}

function resolveSeedTicketSigningSecret(): string {
  const configured = process.env.TICKET_SIGNING_SECRET?.trim();
  if (configured) {
    return configured;
  }
  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (jwtSecret) {
    return createHash('sha256')
      .update(`eventflow:ticket-signing-dev-fallback:${jwtSecret}`)
      .digest('hex');
  }
  return 'eventflow-seed-ticket-signing-secret-fallback-32chars';
}

function buildSeedQrCode(
  eventId: string,
  bookingKey: string,
  seatLabel: string,
): string {
  const secret = resolveSeedTicketSigningSecret();
  const code = createHash('sha256')
    .update(`qr:${bookingKey}:${seatLabel}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url');
  const sig = createHmac('sha256', secret)
    .update(`${eventId}:${code}`)
    .digest()
    .subarray(0, 16)
    .toString('base64url');
  return `ef1.${code}.${sig}`;
}

function buildStripeIntentId(seed: string): string {
  return `pi_seed_${deterministicHex(`pi:${seed}`, 20)}`;
}

function buildStripeRefundId(seed: string): string {
  return `re_seed_${deterministicHex(`re:${seed}`, 20)}`;
}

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

function daysUntilUpcomingEgyptWeekend(eveningTime = '19:00'): number {
  const now = new Date();
  const cairoToday = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
  }).format(now);
  const [year, month, day] = cairoToday.split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();

  // Egypt weekend is Friday (5) and Saturday (6).
  // Ensure the spotlight weekend event is always strictly in the future even if seeded Friday/Saturday night.
  if (weekday === 5) {
    return cairoDateFromOffset(0, eveningTime) > now ? 0 : 1;
  }
  if (weekday === 6) {
    return cairoDateFromOffset(0, eveningTime) > now ? 0 : 6;
  }
  return (5 - weekday + 7) % 7;
}

type SeedUser = {
  email: string;
  name: string;
  role: Role;
  city: string;
  phoneNumber: string;
  notificationsEnabled?: boolean;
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
};

type SeedBookingKind =
  | 'CONFIRMED'
  | 'CONFIRMED_AFTER_RETRY'
  | 'PAST_CONFIRMED'
  | 'ACTIVE_HOLD'
  | 'EXPIRED_HOLD'
  | 'EXPIRED_LATE_PAYMENT_REFUNDED'
  | 'CANCELLED_HOLD'
  | 'CANCELLED_EVENT_REFUNDED';

type SeedBookingScenario = {
  key: string;
  eventSlug: string;
  userEmail: string;
  seatLabels: string[];
  kind: SeedBookingKind;
  createdHoursAgo: number;
  attendeeNameOverride?: string;
  attendeeEmailOverride?: string;
  failureReason?: string;
  refundReason?: string;
};

const SEED_USERS: SeedUser[] = [
  {
    email: 'admin@eventflow.dev',
    name: 'EventFlow Admin',
    role: 'ADMIN',
    city: 'Cairo',
    phoneNumber: '+201001000001',
    bio: 'Platform operations, catalog governance, and venue curation for EventFlow.',
  },
  {
    email: 'organizer@eventflow.dev',
    name: 'Nile Live',
    role: 'ORGANIZER',
    city: 'Cairo',
    phoneNumber: '+201002000001',
    bio: 'Bringing people together through unforgettable live music and cultural nights across Egypt.',
  },
  {
    email: 'sports@eventflow.dev',
    name: 'Cairo Sporting',
    role: 'ORGANIZER',
    city: 'Cairo',
    phoneNumber: '+201002000002',
    bio: 'Match nights, championships, and high-energy arena experiences across Cairo.',
  },
  {
    email: 'studio@eventflow.dev',
    name: 'The Clay Studio',
    role: 'ORGANIZER',
    city: 'Cairo',
    phoneNumber: '+201002000003',
    bio: 'Hands-on ceramics, calligraphy workshops, and creative afternoons in Zamalek and Maadi.',
  },
  {
    email: 'stage@eventflow.dev',
    name: 'Cairo Stage',
    role: 'ORGANIZER',
    city: 'Cairo',
    phoneNumber: '+201002000004',
    bio: 'Independent theatre productions, live comedy, and contemporary Egyptian storytelling.',
  },
  {
    email: 'arts@eventflow.dev',
    name: 'Cairo Arts',
    role: 'ORGANIZER',
    city: 'Cairo',
    phoneNumber: '+201002000005',
    bio: 'Contemporary exhibitions, photography walks, and visual arts salons.',
  },
  {
    email: 'attendee@eventflow.dev',
    name: 'Mostafa Mahmoud',
    role: 'ATTENDEE',
    city: 'Damietta',
    phoneNumber: '+201091234567',
    bio: 'Live jazz regular, football fan, and weekend traveller between Damietta and Cairo.',
  },
  {
    email: 'sara.hassan@eventflow.dev',
    name: 'Sara Hassan',
    role: 'ATTENDEE',
    city: 'Cairo',
    phoneNumber: '+201062345678',
    bio: 'Design researcher exploring galleries, ceramics workshops, and chamber concerts in Zamalek.',
  },
  {
    email: 'omar.khalil@eventflow.dev',
    name: 'Omar Khalil',
    role: 'ATTENDEE',
    city: 'Alexandria',
    phoneNumber: '+201123456789',
    bio: 'Independent theatre lover and orchestral music enthusiast.',
  },
  {
    email: 'layla.mansour@eventflow.dev',
    name: 'Layla Mansour',
    role: 'ATTENDEE',
    city: 'Giza',
    phoneNumber: '+201224567890',
    notificationsEnabled: false,
    bio: 'Street photographer and acoustic music fan based in Giza.',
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
  {
    // Intentionally unreferenced by seeded events so ADMIN `DELETE /venues/:id` can be tested directly.
    key: 'al-azhar-park-stage',
    name: 'Al-Azhar Park Lakeside Stage',
    capacity: 280,
    street: 'Salah Salem Rd',
    area: 'Al-Darb Al-Ahmar',
    city: 'Cairo',
  },
];

function buildSeedEvents(): SeedEvent[] {
  const weekendOffset = daysUntilUpcomingEgyptWeekend('19:00');

  return [
    // -------------------------------------------------------------------------
    // Upcoming PUBLISHED events (14 total — exercises Explore pagination > 12)
    // -------------------------------------------------------------------------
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
      slug: 'padel-masters-finals',
      title: 'Cairo Padel Masters Finals',
      categorySlug: 'sports',
      venueKey: 'cairo-exhibition-center',
      organizerEmail: 'sports@eventflow.dev',
      coverImageUrl: '/images/sports.jpg',
      daysFromToday: 10,
      doorsTime: '17:00',
      startTime: '18:00',
      endTime: '21:30',
      rows: 6,
      columns: 10,
      price: 350,
      vipPrice: 700,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'Watch Egypt’s top doubles pairs compete under the arena lights in the championship finals. Courtside VIP seating puts you right on the glass for every rally.',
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
      slug: 'arabic-calligraphy-and-tea',
      title: 'Arabic Calligraphy & Mint Tea',
      categorySlug: 'workshops',
      venueKey: 'room-art-space',
      organizerEmail: 'studio@eventflow.dev',
      coverImageUrl: '/images/pottery.jpg',
      daysFromToday: 13,
      doorsTime: '15:30',
      startTime: '16:00',
      endTime: '18:30',
      rows: 4,
      columns: 6,
      price: 240,
      vipPrice: 360,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'Learn foundational Diwani and Ruq’ah strokes with bamboo qalam pens and handmade ink over fresh mint tea. Take home your custom calligraphy starter kit and framed piece.',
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
      slug: 'comedy-night-at-falaki',
      title: 'Stand-Up Night at Falaki',
      categorySlug: 'theatre',
      venueKey: 'falaki-theatre',
      organizerEmail: 'stage@eventflow.dev',
      coverImageUrl: '/images/theatre.jpg',
      daysFromToday: 19,
      doorsTime: '20:00',
      startTime: '20:30',
      endTime: '22:45',
      rows: 6,
      columns: 10,
      price: 260,
      vipPrice: 420,
      accessible: false,
      status: 'PUBLISHED',
      description:
        'Five of Cairo’s sharpest stand-up voices share one microphone for a night of observational stories, quick crowd work, and non-stop laughter in Downtown.',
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

    // -------------------------------------------------------------------------
    // Past PUBLISHED events (2 total — populates `My tickets -> Past` with USED tickets)
    // -------------------------------------------------------------------------
    {
      slug: 'zamalek-chamber-nights',
      title: 'Zamalek Chamber Nights',
      categorySlug: 'music',
      venueKey: 'cairo-opera-house',
      organizerEmail: 'organizer@eventflow.dev',
      coverImageUrl: '/images/music.jpg',
      daysFromToday: -14,
      doorsTime: '19:00',
      startTime: '19:30',
      endTime: '21:30',
      rows: 6,
      columns: 10,
      price: 380,
      vipPrice: 650,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'An intimate string quartet and nay recital celebrating classic Egyptian cinema scores and contemporary chamber works in the heart of Gezira.',
    },
    {
      slug: 'downtown-film-and-photo-salon',
      title: 'Downtown Film & Photo Salon',
      categorySlug: 'arts',
      venueKey: 'auc-tahrir-campus',
      organizerEmail: 'arts@eventflow.dev',
      coverImageUrl: '/images/art.jpg',
      daysFromToday: -6,
      doorsTime: '17:30',
      startTime: '18:00',
      endTime: '21:00',
      rows: 5,
      columns: 8,
      price: 220,
      vipPrice: 360,
      accessible: true,
      status: 'PUBLISHED',
      description:
        'Archival 35mm street photography projections paired with director Q&As and short documentary screenings in Historic Downtown Cairo.',
    },

    // -------------------------------------------------------------------------
    // DRAFT & CANCELLED events (organizer dashboard lifecycle coverage)
    // -------------------------------------------------------------------------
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
      slug: 'wheel-throwing-intensive-draft',
      title: 'Weekend Wheel-Throwing Intensive',
      categorySlug: 'workshops',
      venueKey: 'zamalek-arts-hub',
      organizerEmail: 'studio@eventflow.dev',
      coverImageUrl: '/images/pottery.jpg',
      daysFromToday: 32,
      doorsTime: '10:00',
      startTime: '10:30',
      endTime: '14:30',
      rows: 4,
      columns: 6,
      price: 420,
      vipPrice: 580,
      accessible: true,
      status: 'DRAFT',
      description:
        'A small-group potter’s wheel intensive focused on centering, trimming, and glazing stoneware bowls from start to finish.',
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

/**
 * Ordered intentionally so historical non-occupying holds (`EXPIRED_*`, `CANCELLED_*`)
 * run before active occupying bookings (`CONFIRMED*`, `PAST_CONFIRMED`, `ACTIVE_HOLD`),
 * allowing realistic seat re-allocation (e.g., seat B5 on `nile-music-fest`).
 */
const SEED_BOOKING_SCENARIOS: SeedBookingScenario[] = [
  // 1. Non-occupying historical holds & cancelled/refunded bookings
  {
    key: 'seed-hold-expired:nile-music-fest:mostafa',
    eventSlug: 'nile-music-fest',
    userEmail: 'attendee@eventflow.dev',
    seatLabels: ['B5', 'B6'],
    kind: 'EXPIRED_HOLD',
    createdHoursAgo: 30,
  },
  {
    key: 'seed-hold-late-refund:padel-masters-finals:sara',
    eventSlug: 'padel-masters-finals',
    userEmail: 'sara.hassan@eventflow.dev',
    seatLabels: ['B2', 'B3'],
    kind: 'EXPIRED_LATE_PAYMENT_REFUNDED',
    createdHoursAgo: 20,
    refundReason: 'Hold was expired before payment succeeded',
  },
  {
    key: 'seed-hold-cancelled:cairo-art-fair:mostafa',
    eventSlug: 'cairo-art-fair',
    userEmail: 'attendee@eventflow.dev',
    seatLabels: ['C2', 'C3'],
    kind: 'CANCELLED_HOLD',
    createdHoursAgo: 16,
  },
  {
    key: 'seed-booking-cancelled:summer-garden-showcase:mostafa',
    eventSlug: 'summer-garden-showcase-cancelled',
    userEmail: 'attendee@eventflow.dev',
    seatLabels: ['A2', 'A3'],
    kind: 'CANCELLED_EVENT_REFUNDED',
    createdHoursAgo: 72,
    refundReason: 'Event cancelled by organizer — full refund issued',
  },

  // 2. Past attended confirmed bookings (with checked-in USED QR tickets)
  {
    key: 'seed-booking-past:zamalek-chamber-nights:mostafa',
    eventSlug: 'zamalek-chamber-nights',
    userEmail: 'attendee@eventflow.dev',
    seatLabels: ['A3', 'A4'],
    kind: 'PAST_CONFIRMED',
    createdHoursAgo: 24 * 18,
  },
  {
    key: 'seed-booking-past:zamalek-chamber-nights:sara',
    eventSlug: 'zamalek-chamber-nights',
    userEmail: 'sara.hassan@eventflow.dev',
    seatLabels: ['C5', 'C6'],
    kind: 'PAST_CONFIRMED',
    createdHoursAgo: 24 * 17,
  },
  {
    key: 'seed-booking-past:downtown-film-and-photo-salon:mostafa',
    eventSlug: 'downtown-film-and-photo-salon',
    userEmail: 'attendee@eventflow.dev',
    seatLabels: ['B2', 'C4'],
    kind: 'PAST_CONFIRMED',
    createdHoursAgo: 24 * 9,
  },

  // 3. Upcoming confirmed bookings across all 5 organizers & 4 attendees
  {
    key: 'seed-booking:cairo-jazz-nights:mostafa',
    eventSlug: 'cairo-jazz-nights',
    userEmail: 'attendee@eventflow.dev',
    seatLabels: ['A4', 'A5', 'C6'],
    kind: 'CONFIRMED',
    createdHoursAgo: 48,
  },
  {
    key: 'seed-booking:cairo-jazz-nights:sara',
    eventSlug: 'cairo-jazz-nights',
    userEmail: 'sara.hassan@eventflow.dev',
    seatLabels: ['E8', 'E9', 'F4'],
    kind: 'CONFIRMED',
    createdHoursAgo: 36,
  },
  {
    key: 'seed-booking:cairo-derby-night:mostafa',
    eventSlug: 'cairo-derby-night',
    userEmail: 'attendee@eventflow.dev',
    seatLabels: ['A1', 'A2', 'C3', 'C4'],
    kind: 'CONFIRMED',
    createdHoursAgo: 40,
  },
  {
    key: 'seed-booking:cairo-derby-night:layla',
    eventSlug: 'cairo-derby-night',
    userEmail: 'layla.mansour@eventflow.dev',
    seatLabels: ['D8', 'D9', 'F10'],
    kind: 'CONFIRMED',
    createdHoursAgo: 26,
  },
  {
    key: 'seed-booking:clay-and-coffee:sara',
    eventSlug: 'clay-and-coffee',
    userEmail: 'sara.hassan@eventflow.dev',
    seatLabels: ['A2', 'A3'],
    kind: 'CONFIRMED',
    createdHoursAgo: 28,
  },
  {
    key: 'seed-booking:clay-and-coffee:layla',
    eventSlug: 'clay-and-coffee',
    userEmail: 'layla.mansour@eventflow.dev',
    seatLabels: ['C3', 'C4'],
    kind: 'CONFIRMED',
    createdHoursAgo: 18,
  },
  {
    key: 'seed-booking:nile-music-fest:omar',
    eventSlug: 'nile-music-fest',
    userEmail: 'omar.khalil@eventflow.dev',
    seatLabels: ['A6', 'A7', 'B5'],
    kind: 'CONFIRMED',
    createdHoursAgo: 24,
  },
  {
    key: 'seed-booking:nile-music-fest:sara',
    eventSlug: 'nile-music-fest',
    userEmail: 'sara.hassan@eventflow.dev',
    seatLabels: ['D4', 'D5'],
    kind: 'CONFIRMED',
    createdHoursAgo: 15,
  },
  {
    key: 'seed-booking:the-cairo-letters:mostafa',
    eventSlug: 'the-cairo-letters',
    userEmail: 'attendee@eventflow.dev',
    seatLabels: ['A5', 'A6'],
    kind: 'CONFIRMED_AFTER_RETRY',
    createdHoursAgo: 12,
    failureReason: 'Your card was declined due to insufficient funds.',
  },
  {
    key: 'seed-booking:the-cairo-letters:omar',
    eventSlug: 'the-cairo-letters',
    userEmail: 'omar.khalil@eventflow.dev',
    seatLabels: ['C4', 'C5', 'C6'],
    kind: 'CONFIRMED',
    createdHoursAgo: 10,
  },
  {
    key: 'seed-booking:padel-masters-finals:omar',
    eventSlug: 'padel-masters-finals',
    userEmail: 'omar.khalil@eventflow.dev',
    seatLabels: ['A3', 'A4'],
    kind: 'CONFIRMED',
    createdHoursAgo: 14,
  },
  {
    key: 'seed-booking:cairo-art-fair:sara',
    eventSlug: 'cairo-art-fair',
    userEmail: 'sara.hassan@eventflow.dev',
    seatLabels: ['A4', 'A5', 'D6'],
    kind: 'CONFIRMED',
    createdHoursAgo: 11,
  },
  {
    key: 'seed-booking:arabic-calligraphy-and-tea:layla',
    eventSlug: 'arabic-calligraphy-and-tea',
    userEmail: 'layla.mansour@eventflow.dev',
    seatLabels: ['A1', 'C2'],
    kind: 'CONFIRMED',
    createdHoursAgo: 9,
  },
  {
    key: 'seed-booking:acoustic-sundays:layla',
    eventSlug: 'acoustic-sundays',
    userEmail: 'layla.mansour@eventflow.dev',
    seatLabels: ['B3', 'B4'],
    kind: 'CONFIRMED',
    createdHoursAgo: 8,
  },
  {
    key: 'seed-booking:acoustic-sundays:sara',
    eventSlug: 'acoustic-sundays',
    userEmail: 'sara.hassan@eventflow.dev',
    seatLabels: ['D2', 'D3'],
    kind: 'CONFIRMED',
    createdHoursAgo: 6,
  },
  {
    key: 'seed-booking:through-a-cairo-lens:layla',
    eventSlug: 'through-a-cairo-lens',
    userEmail: 'layla.mansour@eventflow.dev',
    seatLabels: ['B2', 'C5'],
    kind: 'CONFIRMED',
    createdHoursAgo: 7,
  },
  {
    key: 'seed-booking:comedy-night-at-falaki:layla',
    eventSlug: 'comedy-night-at-falaki',
    userEmail: 'layla.mansour@eventflow.dev',
    seatLabels: ['A7', 'A8'],
    kind: 'CONFIRMED',
    createdHoursAgo: 5,
  },
  {
    key: 'seed-booking:comedy-night-at-falaki:omar',
    eventSlug: 'comedy-night-at-falaki',
    userEmail: 'omar.khalil@eventflow.dev',
    seatLabels: ['D4', 'D5'],
    kind: 'CONFIRMED',
    createdHoursAgo: 4,
  },
  {
    key: 'seed-booking:a-winters-tale:omar',
    eventSlug: 'a-winters-tale',
    userEmail: 'omar.khalil@eventflow.dev',
    seatLabels: ['B4', 'B5'],
    kind: 'CONFIRMED',
    createdHoursAgo: 5,
  },
  {
    key: 'seed-booking:alexandria-symphony-evening:sara',
    eventSlug: 'alexandria-symphony-evening',
    userEmail: 'sara.hassan@eventflow.dev',
    seatLabels: ['A5', 'A6'],
    kind: 'CONFIRMED',
    createdHoursAgo: 19,
  },
  {
    key: 'seed-booking:alexandria-symphony-evening:omar',
    eventSlug: 'alexandria-symphony-evening',
    userEmail: 'omar.khalil@eventflow.dev',
    seatLabels: ['C7', 'C8', 'C9'],
    kind: 'CONFIRMED',
    createdHoursAgo: 3,
  },
  {
    key: 'seed-booking:pyramids-sunset-jazz:omar',
    eventSlug: 'pyramids-sunset-jazz',
    userEmail: 'omar.khalil@eventflow.dev',
    seatLabels: ['A4', 'A5'],
    kind: 'CONFIRMED',
    createdHoursAgo: 22,
  },
  {
    key: 'seed-booking:pyramids-sunset-jazz:layla',
    eventSlug: 'pyramids-sunset-jazz',
    userEmail: 'layla.mansour@eventflow.dev',
    seatLabels: ['E5', 'E6'],
    kind: 'CONFIRMED',
    createdHoursAgo: 2,
  },

  // 4. Live PENDING hold (refreshed to 30m TTL on each seed run; auto-released by 60s sweeper)
  {
    key: 'seed-hold-active:cairo-jazz-nights:omar',
    eventSlug: 'cairo-jazz-nights',
    userEmail: 'omar.khalil@eventflow.dev',
    seatLabels: ['B8', 'B9'],
    kind: 'ACTIVE_HOLD',
    createdHoursAgo: 0,
  },
];

type SeededEventInfo = {
  id: string;
  slug: string;
  startsAt: Date;
};

async function upsertHoldIdempotencyRecord(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    key: string;
    eventId: string;
    seatIds: string[];
    responseBody: Prisma.InputJsonValue;
    createdAt: Date;
    expiresAt: Date;
  },
): Promise<void> {
  const endpoint = 'POST /holds';
  const requestHash = hashPayload({
    eventId: params.eventId,
    seatIds: params.seatIds,
  });

  await tx.idempotencyRecord.upsert({
    where: {
      userId_key_endpoint: {
        userId: params.userId,
        key: params.key,
        endpoint,
      },
    },
    update: {
      requestHash,
      status: 'COMPLETED',
      statusCode: 201,
      responseBody: params.responseBody,
      lockedUntil: null,
      expiresAt: params.expiresAt,
    },
    create: {
      userId: params.userId,
      key: params.key,
      endpoint,
      requestHash,
      status: 'COMPLETED',
      statusCode: 201,
      responseBody: params.responseBody,
      lockedUntil: null,
      expiresAt: params.expiresAt,
      createdAt: params.createdAt,
    },
  });
}

async function upsertPaymentIntentIdempotencyRecord(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    key: string;
    bookingId: string;
    attendeeName: string;
    attendeeEmail: string;
    paymentId: string;
    paymentIntentId: string;
    amount: number;
    createdAt: Date;
    expiresAt: Date;
  },
): Promise<void> {
  const endpoint = `POST /bookings/${params.bookingId}/payment-intent`;
  const requestHash = hashPayload({
    bookingId: params.bookingId,
    attendeeName: params.attendeeName,
    attendeeEmail: params.attendeeEmail,
  });
  const responseBody = {
    paymentId: params.paymentId,
    paymentIntentId: params.paymentIntentId,
    clientSecret: `${params.paymentIntentId}_secret_seed`,
    amount: params.amount,
    currency: 'EGP',
  };

  await tx.idempotencyRecord.upsert({
    where: {
      userId_key_endpoint: {
        userId: params.userId,
        key: params.key,
        endpoint,
      },
    },
    update: {
      requestHash,
      status: 'COMPLETED',
      statusCode: 200,
      responseBody,
      lockedUntil: null,
      expiresAt: params.expiresAt,
    },
    create: {
      userId: params.userId,
      key: params.key,
      endpoint,
      requestHash,
      status: 'COMPLETED',
      statusCode: 200,
      responseBody,
      lockedUntil: null,
      expiresAt: params.expiresAt,
      createdAt: params.createdAt,
    },
  });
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

    // 1. Seed users (idempotent upsert by email, keeping demo password & profile fields synced)
    const usersByEmail = new Map<
      string,
      { id: string; name: string; email: string }
    >();
    for (const user of SEED_USERS) {
      const record = await prisma.user.upsert({
        where: { email: user.email },
        update: {
          name: user.name,
          passwordHash,
          role: user.role,
          city: user.city,
          phoneNumber: user.phoneNumber,
          bio: user.bio ?? null,
          notificationsEnabled: user.notificationsEnabled ?? true,
        },
        create: {
          email: user.email,
          name: user.name,
          passwordHash,
          role: user.role,
          city: user.city,
          phoneNumber: user.phoneNumber,
          bio: user.bio ?? null,
          notificationsEnabled: user.notificationsEnabled ?? true,
        },
        select: { id: true, name: true, email: true },
      });
      usersByEmail.set(record.email, record);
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

    // 4. Seed events, tiered ticket classes (with matching tier limits), and seat grids
    const seedEvents = buildSeedEvents();
    const eventsBySlug = new Map<string, SeededEventInfo>();
    let totalSeatsEnsured = 0;

    for (const item of seedEvents) {
      const organizer = usersByEmail.get(item.organizerEmail);
      if (!organizer) {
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
          organizerId: organizer.id,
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
          organizerId: organizer.id,
          categoryId,
          venueId,
        },
        select: { id: true, slug: true, startsAt: true },
      });
      eventsBySlug.set(event.slug, event);

      const vipSeatLimit = Math.min(2, item.rows) * item.columns;
      const standardSeatLimit = Math.max(0, item.rows - 2) * item.columns;

      const standardClass = await prisma.ticketClass.upsert({
        where: { eventId_name: { eventId: event.id, name: 'Standard' } },
        update: { price: item.price, limit: standardSeatLimit },
        create: {
          name: 'Standard',
          price: item.price,
          limit: standardSeatLimit,
          eventId: event.id,
        },
        select: { id: true },
      });

      const vipClass = await prisma.ticketClass.upsert({
        where: { eventId_name: { eventId: event.id, name: 'VIP' } },
        update: { price: item.vipPrice, limit: vipSeatLimit },
        create: {
          name: 'VIP',
          price: item.vipPrice,
          limit: vipSeatLimit,
          eventId: event.id,
        },
        select: { id: true },
      });

      const seats: Prisma.SeatCreateManyInput[] = [];
      const vipRows: string[] = [];
      const standardRows: string[] = [];

      for (let rowIndex = 0; rowIndex < item.rows; rowIndex++) {
        const row = String.fromCharCode(65 + rowIndex);
        const isVipRow = rowIndex < 2;
        if (isVipRow) {
          vipRows.push(row);
        } else {
          standardRows.push(row);
        }

        for (let number = 1; number <= item.columns; number++) {
          seats.push({
            eventId: event.id,
            row,
            number,
            ticketClassId: isVipRow ? vipClass.id : standardClass.id,
            status: 'AVAILABLE',
          });
        }
      }

      await prisma.seat.createMany({
        data: seats,
        skipDuplicates: true,
      });

      // Keep seat -> ticketClass links consistent across re-seeds
      if (vipRows.length > 0) {
        await prisma.seat.updateMany({
          where: { eventId: event.id, row: { in: vipRows } },
          data: { ticketClassId: vipClass.id },
        });
      }
      if (standardRows.length > 0) {
        await prisma.seat.updateMany({
          where: { eventId: event.id, row: { in: standardRows } },
          data: { ticketClassId: standardClass.id },
        });
      }

      totalSeatsEnsured += seats.length;
    }

    // 5. Reconcile legacy Phase-4 `seed-*` rows & refreshable active demo holds
    const expectedPersistentPairs = new Set<string>();
    for (const scenario of SEED_BOOKING_SCENARIOS) {
      if (scenario.kind === 'ACTIVE_HOLD') continue; // Refreshed on each seed run for a live 30m TTL
      const user = usersByEmail.get(scenario.userEmail);
      if (user) {
        expectedPersistentPairs.add(`${user.id}:${scenario.key}`);
      }
    }

    const existingSeedBookings = await prisma.booking.findMany({
      where: {
        OR: [
          { idempotencyKey: { startsWith: 'seed-' } },
          { payments: { some: { provider: 'seed' } } },
        ],
      },
      select: {
        id: true,
        userId: true,
        idempotencyKey: true,
        payments: { select: { provider: true } },
      },
    });

    const staleSeedBookings = existingSeedBookings.filter(
      (b) =>
        !expectedPersistentPairs.has(`${b.userId}:${b.idempotencyKey}`) ||
        b.payments.some((p) => p.provider === 'seed'),
    );
    const staleSeedBookingIds = staleSeedBookings.map((b) => b.id);
    const staleIdempotencyTargets = staleSeedBookings.flatMap((b) => [
      { userId: b.userId, key: b.idempotencyKey },
      { userId: b.userId, key: `${b.idempotencyKey}:pi` },
    ]);

    if (staleSeedBookingIds.length > 0) {
      await prisma.$transaction(async (tx) => {
        // Release owned seats first to satisfy `Seat_status_booking_check`
        await tx.seat.updateMany({
          where: { currentBookingId: { in: staleSeedBookingIds } },
          data: { status: 'AVAILABLE', currentBookingId: null },
        });
        await tx.refund.deleteMany({
          where: { payment: { bookingId: { in: staleSeedBookingIds } } },
        });
        await tx.payment.deleteMany({
          where: { bookingId: { in: staleSeedBookingIds } },
        });
        await tx.ticket.deleteMany({
          where: { bookingSeat: { bookingId: { in: staleSeedBookingIds } } },
        });
        await tx.bookingSeat.deleteMany({
          where: { bookingId: { in: staleSeedBookingIds } },
        });
        await tx.bookingEvent.deleteMany({
          where: { bookingId: { in: staleSeedBookingIds } },
        });
        await tx.booking.deleteMany({
          where: {
            id:
              staleSeedBookingIds.length === 1
                ? staleSeedBookingIds[0]
                : { in: staleSeedBookingIds },
          },
        });
        if (staleIdempotencyTargets.length > 0) {
          await tx.idempotencyRecord.deleteMany({
            where: { OR: staleIdempotencyTargets },
          });
        }
      });
    }

    // Keep persistent seeded idempotency records within an active 24h TTL window
    await prisma.idempotencyRecord.updateMany({
      where: { key: { startsWith: 'seed-' } },
      data: { expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS) },
    });

    // 6. Seed bookings, holds, payments, retries, refunds, QR tickets, audit events & idempotency records
    let confirmedBookingsCount = 0;
    let pastBookingsCount = 0;
    let activeHoldsCount = 0;
    let expiredOrCancelledCount = 0;
    let refundsCount = 0;

    for (const scenario of SEED_BOOKING_SCENARIOS) {
      const user = usersByEmail.get(scenario.userEmail);
      if (!user) {
        throw new Error(`Missing seeded user: ${scenario.userEmail}`);
      }
      const event = eventsBySlug.get(scenario.eventSlug);
      if (!event) {
        throw new Error(`Missing seeded event: ${scenario.eventSlug}`);
      }

      const attendeeName = scenario.attendeeNameOverride ?? user.name;
      const attendeeEmail = scenario.attendeeEmailOverride ?? user.email;

      const existingBooking = await prisma.booking.findUnique({
        where: {
          userId_idempotencyKey: {
            userId: user.id,
            idempotencyKey: scenario.key,
          },
        },
        select: {
          id: true,
          status: true,
          payments: { select: { id: true, status: true } },
          bookingSeats: { select: { id: true } },
        },
      });

      if (existingBooking) {
        // Keep past checked-in ticket timestamps aligned with relative event dates on re-seed
        if (scenario.kind === 'PAST_CONFIRMED') {
          const checkedInAt = new Date(
            event.startsAt.getTime() - 20 * 60 * 1000,
          );
          await prisma.ticket.updateMany({
            where: {
              bookingSeatId: {
                in: existingBooking.bookingSeats.map((bs) => bs.id),
              },
            },
            data: { status: 'USED', checkedInAt },
          });
          pastBookingsCount += 1;
          confirmedBookingsCount += 1;
        } else if (
          scenario.kind === 'CONFIRMED' ||
          scenario.kind === 'CONFIRMED_AFTER_RETRY'
        ) {
          confirmedBookingsCount += 1;
        } else if (scenario.kind === 'ACTIVE_HOLD') {
          activeHoldsCount += 1;
        } else {
          expiredOrCancelledCount += 1;
          if (
            scenario.kind === 'EXPIRED_LATE_PAYMENT_REFUNDED' ||
            scenario.kind === 'CANCELLED_EVENT_REFUNDED'
          ) {
            refundsCount += 1;
          }
        }
        continue;
      }

      const parsedLabels = scenario.seatLabels.map(parseSeatLabel);
      const occupiesSeats =
        scenario.kind === 'CONFIRMED' ||
        scenario.kind === 'CONFIRMED_AFTER_RETRY' ||
        scenario.kind === 'PAST_CONFIRMED' ||
        scenario.kind === 'ACTIVE_HOLD';

      const outcome = await prisma.$transaction(async (tx) => {
        const targetSeats = await tx.seat.findMany({
          where: {
            eventId: event.id,
            ...(occupiesSeats && {
              status: 'AVAILABLE',
              currentBookingId: null,
            }),
            OR: parsedLabels.map(({ row, number }) => ({ row, number })),
          },
          include: {
            ticketClass: { select: { id: true, name: true, price: true } },
          },
          orderBy: { id: 'asc' },
        });

        if (targetSeats.length !== parsedLabels.length) {
          return false;
        }

        const sortedSeatIds = targetSeats.map((seat) => seat.id);
        const subtotalPiasters = targetSeats.reduce(
          (sum, seat) => sum + Math.round(Number(seat.ticketClass.price) * 100),
          0,
        );
        const serviceFeePiasters = Math.round(
          (subtotalPiasters * SERVICE_FEE_BPS) / 10_000,
        );
        const totalPiasters = subtotalPiasters + serviceFeePiasters;

        const subtotal = piastersToDecimal(subtotalPiasters);
        const serviceFee = piastersToDecimal(serviceFeePiasters);
        const totalPrice = piastersToDecimal(totalPiasters);
        const totalPriceNumber = totalPiasters / 100;

        const now = new Date();
        const createdAt = new Date(
          now.getTime() - scenario.createdHoursAgo * 60 * 60 * 1000,
        );
        const holdExpiresAt =
          scenario.kind === 'ACTIVE_HOLD'
            ? new Date(now.getTime() + DEMO_ACTIVE_HOLD_TTL_MS)
            : new Date(createdAt.getTime() + HOLD_TTL_MS);

        const bookingStatus =
          scenario.kind === 'ACTIVE_HOLD'
            ? 'PENDING'
            : scenario.kind === 'EXPIRED_HOLD' ||
                scenario.kind === 'EXPIRED_LATE_PAYMENT_REFUNDED'
              ? 'EXPIRED'
              : scenario.kind === 'CANCELLED_HOLD' ||
                  scenario.kind === 'CANCELLED_EVENT_REFUNDED'
                ? 'CANCELLED'
                : 'CONFIRMED';

        const booking = await tx.booking.create({
          data: {
            userId: user.id,
            eventId: event.id,
            status: bookingStatus,
            subtotal,
            serviceFee,
            totalPrice,
            currency: 'EGP',
            expiresAt: holdExpiresAt,
            idempotencyKey: scenario.key,
            attendeeName,
            attendeeEmail,
            createdAt,
          },
          select: { id: true },
        });

        const bookingSeats = await tx.bookingSeat.createManyAndReturn({
          data: targetSeats.map((seat) => ({
            bookingId: booking.id,
            seatId: seat.id,
            unitPrice: seat.ticketClass.price,
            createdAt,
          })),
          select: { id: true, seatId: true },
        });

        const seatById = new Map(targetSeats.map((seat) => [seat.id, seat]));

        // Update live Seat ownership & status only for active holds and confirmed bookings
        if (occupiesSeats) {
          const targetSeatStatus =
            scenario.kind === 'ACTIVE_HOLD' ? 'HELD' : 'BOOKED';
          const updated = await tx.seat.updateMany({
            where: {
              id: { in: sortedSeatIds },
              status: 'AVAILABLE',
              currentBookingId: null,
            },
            data: {
              status: targetSeatStatus,
              currentBookingId: booking.id,
            },
          });

          if (updated.count !== sortedSeatIds.length) {
            throw new Error(
              `Concurrent seat conflict while seeding scenario ${scenario.key}`,
            );
          }
        }

        // Persist matching `POST /holds` IdempotencyRecord (24h window from now so active demos stay fresh)
        const holdResponseSnapshot = {
          id: booking.id,
          eventId: event.id,
          status: 'PENDING',
          expiresAt: holdExpiresAt.toISOString(),
          subtotal: subtotalPiasters / 100,
          serviceFee: serviceFeePiasters / 100,
          totalPrice: totalPriceNumber,
          currency: 'EGP',
          attendeeName,
          attendeeEmail,
          seats: [...targetSeats]
            .sort((a, b) => a.row.localeCompare(b.row) || a.number - b.number)
            .map((seat) => ({
              id: seat.id,
              row: seat.row,
              number: seat.number,
              label: `${seat.row}${seat.number}`,
              ticketClassId: seat.ticketClassId,
              tier: seat.ticketClass.name,
              price: Number(seat.ticketClass.price),
              status: 'HELD',
            })),
        };

        await upsertHoldIdempotencyRecord(tx, {
          userId: user.id,
          key: scenario.key,
          eventId: event.id,
          seatIds: sortedSeatIds,
          responseBody: holdResponseSnapshot,
          createdAt,
          expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
        });

        const auditEvents: {
          bookingId: string;
          action: BookingEventAction;
          metadata: Prisma.InputJsonValue;
          createdAt: Date;
        }[] = [
          {
            bookingId: booking.id,
            action: 'CREATED',
            metadata: {
              seatIds: sortedSeatIds,
              expiresAt: holdExpiresAt.toISOString(),
            },
            createdAt,
          },
        ];

        // Branch by lifecycle scenario to wire Payments, Refunds, Tickets & BookingEvents
        if (
          scenario.kind === 'CONFIRMED' ||
          scenario.kind === 'CONFIRMED_AFTER_RETRY' ||
          scenario.kind === 'PAST_CONFIRMED'
        ) {
          if (scenario.kind === 'CONFIRMED_AFTER_RETRY') {
            const failedAt = new Date(createdAt.getTime() + 2 * 60 * 1000);
            const failedIntentId = buildStripeIntentId(
              `${scenario.key}:attempt-1`,
            );
            const failedPayment = await tx.payment.create({
              data: {
                bookingId: booking.id,
                amount: totalPrice,
                currency: 'EGP',
                status: 'FAILED',
                provider: 'stripe',
                transactionId: failedIntentId,
                createdAt: failedAt,
              },
              select: { id: true },
            });

            auditEvents.push({
              bookingId: booking.id,
              action: 'PAYMENT_FAILED',
              metadata: {
                paymentId: failedPayment.id,
                transactionId: failedIntentId,
                ...(scenario.failureReason
                  ? { reason: scenario.failureReason }
                  : {}),
              },
              createdAt: failedAt,
            });
          }

          const confirmedAt = new Date(createdAt.getTime() + 4 * 60 * 1000);
          const successIntentId = buildStripeIntentId(
            `${scenario.key}:success`,
          );
          const payment = await tx.payment.create({
            data: {
              bookingId: booking.id,
              amount: totalPrice,
              currency: 'EGP',
              status: 'SUCCESS',
              provider: 'stripe',
              transactionId: successIntentId,
              createdAt: confirmedAt,
            },
            select: { id: true },
          });

          const isPast = scenario.kind === 'PAST_CONFIRMED';
          const checkedInAt = isPast
            ? new Date(event.startsAt.getTime() - 20 * 60 * 1000)
            : null;

          await tx.ticket.createMany({
            data: bookingSeats.map((bs) => {
              const seat = seatById.get(bs.seatId)!;
              return {
                bookingSeatId: bs.id,
                qrCode: buildSeedQrCode(
                  event.id,
                  scenario.key,
                  `${seat.row}${seat.number}`,
                ),
                status: isPast ? 'USED' : 'VALID',
                checkedInAt,
                createdAt: confirmedAt,
              };
            }),
          });

          auditEvents.push({
            bookingId: booking.id,
            action: 'CONFIRMED',
            metadata: {
              paymentId: payment.id,
              transactionId: successIntentId,
              seatIds: sortedSeatIds,
            },
            createdAt: confirmedAt,
          });

          await upsertPaymentIntentIdempotencyRecord(tx, {
            userId: user.id,
            key: `${scenario.key}:pi`,
            bookingId: booking.id,
            attendeeName,
            attendeeEmail,
            paymentId: payment.id,
            paymentIntentId: successIntentId,
            amount: totalPriceNumber,
            createdAt: confirmedAt,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
          });
        } else if (scenario.kind === 'EXPIRED_HOLD') {
          auditEvents.push({
            bookingId: booking.id,
            action: 'EXPIRED',
            metadata: {
              seatIds: sortedSeatIds,
              expiredAt: holdExpiresAt.toISOString(),
            },
            createdAt: holdExpiresAt,
          });
        } else if (scenario.kind === 'EXPIRED_LATE_PAYMENT_REFUNDED') {
          const refundedAt = new Date(holdExpiresAt.getTime() + 45 * 1000);
          const lateIntentId = buildStripeIntentId(`${scenario.key}:late`);
          const providerRefundId = buildStripeRefundId(`${scenario.key}:late`);
          const reason =
            scenario.refundReason ??
            'Hold was expired before payment succeeded';

          const payment = await tx.payment.create({
            data: {
              bookingId: booking.id,
              amount: totalPrice,
              currency: 'EGP',
              status: 'REFUNDED',
              provider: 'stripe',
              transactionId: lateIntentId,
              createdAt: new Date(holdExpiresAt.getTime() - 30 * 1000),
            },
            select: { id: true },
          });

          await tx.refund.create({
            data: {
              paymentId: payment.id,
              amount: totalPrice,
              reason,
              status: 'COMPLETED',
              providerRefundId,
              createdAt: refundedAt,
            },
          });

          auditEvents.push(
            {
              bookingId: booking.id,
              action: 'EXPIRED',
              metadata: {
                seatIds: sortedSeatIds,
                expiredAt: holdExpiresAt.toISOString(),
              },
              createdAt: holdExpiresAt,
            },
            {
              bookingId: booking.id,
              action: 'REFUNDED',
              metadata: {
                paymentId: payment.id,
                transactionId: lateIntentId,
                providerRefundId,
                reason,
              },
              createdAt: refundedAt,
            },
          );
        } else if (scenario.kind === 'CANCELLED_HOLD') {
          const releasedAt = new Date(createdAt.getTime() + 3 * 60 * 1000);
          auditEvents.push({
            bookingId: booking.id,
            action: 'CANCELLED',
            metadata: {
              seatIds: sortedSeatIds,
              releasedAt: releasedAt.toISOString(),
            },
            createdAt: releasedAt,
          });
        } else if (scenario.kind === 'CANCELLED_EVENT_REFUNDED') {
          const confirmedAt = new Date(createdAt.getTime() + 3 * 60 * 1000);
          const cancelledAt = new Date(
            createdAt.getTime() + 24 * 60 * 60 * 1000,
          );
          const refundedAt = new Date(cancelledAt.getTime() + 60 * 1000);
          const intentId = buildStripeIntentId(`${scenario.key}:paid`);
          const providerRefundId = buildStripeRefundId(
            `${scenario.key}:event-cancel`,
          );
          const reason =
            scenario.refundReason ?? 'Event cancelled by organizer';

          const payment = await tx.payment.create({
            data: {
              bookingId: booking.id,
              amount: totalPrice,
              currency: 'EGP',
              status: 'REFUNDED',
              provider: 'stripe',
              transactionId: intentId,
              createdAt: confirmedAt,
            },
            select: { id: true },
          });

          await tx.ticket.createMany({
            data: bookingSeats.map((bs) => {
              const seat = seatById.get(bs.seatId)!;
              return {
                bookingSeatId: bs.id,
                qrCode: buildSeedQrCode(
                  event.id,
                  scenario.key,
                  `${seat.row}${seat.number}`,
                ),
                status: 'CANCELLED',
                checkedInAt: null,
                createdAt: confirmedAt,
              };
            }),
          });

          await tx.refund.create({
            data: {
              paymentId: payment.id,
              amount: totalPrice,
              reason,
              status: 'COMPLETED',
              providerRefundId,
              createdAt: refundedAt,
            },
          });

          auditEvents.push(
            {
              bookingId: booking.id,
              action: 'CONFIRMED',
              metadata: {
                paymentId: payment.id,
                transactionId: intentId,
                seatIds: sortedSeatIds,
              },
              createdAt: confirmedAt,
            },
            {
              bookingId: booking.id,
              action: 'CANCELLED',
              metadata: {
                seatIds: sortedSeatIds,
                reason,
                cancelledAt: cancelledAt.toISOString(),
              },
              createdAt: cancelledAt,
            },
            {
              bookingId: booking.id,
              action: 'REFUNDED',
              metadata: {
                paymentId: payment.id,
                transactionId: intentId,
                providerRefundId,
                reason,
              },
              createdAt: refundedAt,
            },
          );
        }

        await tx.bookingEvent.createMany({ data: auditEvents });
        return true;
      });

      if (outcome) {
        if (scenario.kind === 'PAST_CONFIRMED') {
          pastBookingsCount += 1;
          confirmedBookingsCount += 1;
        } else if (
          scenario.kind === 'CONFIRMED' ||
          scenario.kind === 'CONFIRMED_AFTER_RETRY'
        ) {
          confirmedBookingsCount += 1;
        } else if (scenario.kind === 'ACTIVE_HOLD') {
          activeHoldsCount += 1;
        } else {
          expiredOrCancelledCount += 1;
          if (
            scenario.kind === 'EXPIRED_LATE_PAYMENT_REFUNDED' ||
            scenario.kind === 'CANCELLED_EVENT_REFUNDED'
          ) {
            refundsCount += 1;
          }
        }
      }
    }

    const upcomingPublishedCount = seedEvents.filter(
      (e) => e.status === 'PUBLISHED' && e.daysFromToday >= 0,
    ).length;
    const pastPublishedCount = seedEvents.filter(
      (e) => e.status === 'PUBLISHED' && e.daysFromToday < 0,
    ).length;
    const draftCount = seedEvents.filter((e) => e.status === 'DRAFT').length;
    const cancelledCount = seedEvents.filter(
      (e) => e.status === 'CANCELLED',
    ).length;

    console.log('Seed completed successfully:');
    console.log(
      `- Users: ${SEED_USERS.length} (1 admin, 5 organizers, 4 attendees)`,
    );
    console.log(`- Categories: ${SEED_CATEGORIES.length}`);
    console.log(
      `- Venues: ${SEED_VENUES.length} (10 active + 1 unused for admin delete tests)`,
    );
    console.log(
      `- Events: ${seedEvents.length} (${upcomingPublishedCount} upcoming published, ${pastPublishedCount} past published, ${draftCount} drafts, ${cancelledCount} cancelled)`,
    );
    console.log(`- Seats ensured: ${totalSeatsEnsured}`);
    console.log(
      `- Bookings & holds ensured: ${confirmedBookingsCount} confirmed (${pastBookingsCount} past checked-in), ${activeHoldsCount} active hold, ${expiredOrCancelledCount} expired/cancelled (${refundsCount} refunded)`,
    );
    console.log('');
    console.log('Demo accounts (password for all: Password123!):');
    console.log('  ADMIN:     admin@eventflow.dev (EventFlow Admin)');
    console.log(
      '  ORGANIZER: organizer@eventflow.dev (Nile Live — plus sports@, studio@, stage@, arts@eventflow.dev)',
    );
    console.log(
      '  ATTENDEE:  attendee@eventflow.dev (Mostafa Mahmoud — plus sara.hassan@, omar.khalil@, layla.mansour@eventflow.dev)',
    );
  } finally {
    await prisma.$disconnect();
  }
}

await main();
