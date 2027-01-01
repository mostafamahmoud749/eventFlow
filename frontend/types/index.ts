// ---------------------------------------------------------------------------
// Phase 4: Catalog, Events & Seat Map (matches backend API contract)
// ---------------------------------------------------------------------------

export type EventStatus = 'DRAFT' | 'PUBLISHED' | 'CANCELLED';

export type SeatStatus = 'AVAILABLE' | 'HELD' | 'BOOKED';

export type EventSort = 'recommended' | 'date' | 'price-low' | 'price-high';

export type Category = {
  id: string;
  name: string;
  slug: string;
};

export type Venue = {
  id: string;
  name: string;
  capacity: number | null;
  street: string | null;
  area: string | null;
  city: string;
  country: string;
  createdAt: string;
  updatedAt: string;
};

export type EventVenue = Pick<Venue, 'id' | 'name' | 'area' | 'city'>;

export type EventOrganizer = {
  id: string;
  name: string;
};

export type TicketClass = {
  id: string;
  name: string;
  price: number;
};

export type SeatSummary = {
  total: number;
  available: number;
  held: number;
  booked: number;
};

export type Event = {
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
  status: EventStatus;
  organizerId: string;
  categoryId: string | null;
  venueId: string | null;
  createdAt: string;
  updatedAt: string;
  category: Category | null;
  venue: EventVenue | null;
  organizer: EventOrganizer;
  ticketClasses: TicketClass[];
};

export type OrganizerEventDetail = Event & {
  seatSummary: SeatSummary;
};

export type Seat = {
  id: string;
  row: string;
  number: number;
  label: string;
  ticketClassId: string;
  tier: string;
  price: number;
  status: SeatStatus;
};

export type HoldStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';

export type SeatHold = {
  id: string;
  eventId: string;
  status: HoldStatus;
  expiresAt: string;
  subtotal: number;
  serviceFee: number;
  totalPrice: number;
  currency: string;
  attendeeName: string;
  attendeeEmail: string;
  seats: Seat[];
};

export type CreateHoldRequest = {
  eventId: string;
  seatIds: string[];
};

export type EventSeatsResponse = {
  eventId: string;
  rows: number;
  columns: number;
  seatSummary: SeatSummary;
  ticketClasses: TicketClass[];
  seats: Seat[];
};

export type EventQueryParams = {
  search?: string;
  category?: string;
  from?: string;
  to?: string;
  maxPrice?: number;
  city?: string;
  area?: string;
  accessible?: boolean;
  sort?: EventSort;
  page?: number;
  limit?: number;
};

export type OrganizerEventQueryParams = {
  status?: EventStatus;
  search?: string;
  page?: number;
  limit?: number;
};

export type CreateEventRequest = {
  title: string;
  description?: string;
  coverImageUrl?: string;
  doorsAt?: string;
  startsAt: string;
  endsAt?: string;
  rows: number;
  columns: number;
  price: number;
  vipPrice: number;
  accessible?: boolean;
  categoryId?: string;
  venueId?: string;
};

export type UpdateEventRequest = {
  title?: string;
  description?: string | null;
  coverImageUrl?: string | null;
  doorsAt?: string | null;
  startsAt?: string;
  endsAt?: string | null;
  rows?: number;
  columns?: number;
  price?: number;
  vipPrice?: number;
  accessible?: boolean;
  categoryId?: string | null;
  venueId?: string | null;
};

export type VenueQueryParams = {
  city?: string;
  area?: string;
  search?: string;
  page?: number;
};

// ---------------------------------------------------------------------------
// Phase 6: Bookings, Payments & Tickets (matches backend API contract)
// ---------------------------------------------------------------------------

export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'REFUNDED';

export type TicketStatus = 'VALID' | 'USED' | 'CANCELLED';

export type BookingEventSummary = Pick<
  Event,
  'id' | 'title' | 'slug' | 'coverImageUrl' | 'startsAt' | 'endsAt' | 'category' | 'venue'
>;

export type BookingTicket = {
  id: string;
  qrCode: string;
  status: TicketStatus;
  checkedInAt: string | null;
  seatId: string;
  seatLabel: string;
  tier: string;
  price: number;
};

export type BookingPayment = {
  id: string;
  status: PaymentStatus;
  provider: string;
  amount: number;
  currency: string;
  createdAt: string;
};

export type Booking = {
  id: string;
  eventId: string;
  status: HoldStatus;
  subtotal: number;
  serviceFee: number;
  totalPrice: number;
  currency: string;
  attendeeName: string;
  attendeeEmail: string;
  expiresAt: string;
  createdAt: string;
  event: BookingEventSummary;
  seats: Seat[];
  tickets: BookingTicket[];
  payment: BookingPayment | null;
};

export type CreatePaymentIntentRequest = {
  attendeeName?: string;
  attendeeEmail?: string;
};

export type PaymentIntentResponse = {
  paymentId: string;
  paymentIntentId: string;
  clientSecret: string;
  amount: number;
  currency: string;
};

export type BookingQueryParams = {
  status?: HoldStatus;
  timeframe?: 'upcoming' | 'past';
  page?: number;
  limit?: number;
};

export type OrganizerBookingQueryParams = {
  eventId?: string;
  status?: HoldStatus;
  search?: string;
  page?: number;
  limit?: number;
};

export type CheckInTicketRequest = {
  qrCode: string;
};

export type CheckInTicketResponse = {
  ticketId: string;
  status: 'USED';
  checkedInAt: string;
  bookingId: string;
  attendeeName: string;
  attendeeEmail: string;
  seatId: string;
  seatLabel: string;
  tier: string;
};

export type EventCheckInStats = {
  eventId: string;
  totalIssued: number;
  checkedIn: number;
  remaining: number;
  cancelled: number;
};

// Local demo profile shape (Profile preferences remain local until profile API)
export type User = { name: string; email: string; city: string; notifications: boolean };

// ---------------------------------------------------------------------------
// Phase 3: Auth & API Error Types
// ---------------------------------------------------------------------------

export type Role = 'ATTENDEE' | 'ORGANIZER' | 'ADMIN';
export type RegisterRole = 'ATTENDEE' | 'ORGANIZER';

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  avatarUrl?: string | null;
  city?: string | null;
  notificationsEnabled?: boolean;
  createdAt?: string;
};

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
};

export type AuthResponse = AuthTokens & {
  user: AuthUser;
};

export type LoginRequest = {
  email: string;
  password: string;
};

export type RegisterRequest = {
  name: string;
  email: string;
  password: string;
  role: RegisterRole;
};

export type ApiValidationIssue = {
  path: string;
  message: string;
};

export type ApiErrorResponse = {
  statusCode?: number;
  message?: string | string[];
  error?: string;
  errors?: ApiValidationIssue[];
};

// ---------------------------------------------------------------------------
// Phase 7: Real-Time Seat Updates (matches backend WebSocket contract)
// ---------------------------------------------------------------------------

export type SeatsUpdatedEvent = {
  eventId: string;
  seatIds: string[];
  status: SeatStatus;
  updatedAt: string;
};

export type RoomAck = { ok: true; eventId: string } | { ok: false; error: string };

export type RealtimeConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
