// TODO: Remove this file once Steps 2–4 (Events, Seats, Dashboard) and Phase 5/6 (DemoProvider, Checkout, Tickets) are migrated to the backend types in `@/types`.

export type LegacyCategory = 'Music' | 'Sports' | 'Arts' | 'Theatre' | 'Workshops';

export type LegacyEvent = {
  id: string;
  title: string;
  description: string;
  category: LegacyCategory;
  date: string;
  doors: string;
  time: string;
  endTime: string;
  venue: string;
  area: string;
  city: string;
  image: string;
  organizer: string;
  price: number;
  vipPrice: number;
  rows: number;
  columns: number;
  status: 'Published' | 'Draft';
  accessible: boolean;
};

export type LegacySeat = {
  id: string;
  row: string;
  number: number;
  tier: 'VIP' | 'Standard';
  price: number;
  status: 'available' | 'sold' | 'held';
};

export type LegacyBooking = {
  id: string;
  eventId: string;
  seats: LegacySeat[];
  total: number;
  name: string;
  email: string;
};

export type LegacySeatHold = {
  eventId: string;
  seats: LegacySeat[];
  expiresAt: number;
};
