import { events } from '@/data/events';
import type { Event } from '@/types';
// TODO: Remove legacy helpers once Steps 3–4 & Phase 5/6 complete
import type { LegacyEvent } from '@/types/legacy-demo';

const CATEGORY_FALLBACK_IMAGES: Record<string, string> = {
  music: '/images/music.jpg',
  sports: '/images/sports.jpg',
  arts: '/images/art.jpg',
  theatre: '/images/theatre.jpg',
  workshops: '/images/pottery.jpg',
};

const DEFAULT_COVER_IMAGE = '/images/jazz.jpg';

export function getPublicEventHref(event: Pick<Event, 'id' | 'slug'>, step = ''): string {
  const identifier = event.slug || event.id;
  return `/events/${encodeURIComponent(identifier)}${step}`;
}

export function getEventCoverImage(event: Pick<Event, 'coverImageUrl' | 'category'>): string {
  if (event.coverImageUrl?.trim()) {
    return event.coverImageUrl.trim();
  }

  const key = (event.category?.slug || event.category?.name || '').toLowerCase();
  return CATEGORY_FALLBACK_IMAGES[key] ?? DEFAULT_COVER_IMAGE;
}

export function formatVenueAddress(venue: Event['venue']): string {
  if (!venue) return 'Cairo, Egypt';
  const parts = [venue.area, venue.city].filter((part): part is string => Boolean(part?.trim()));
  if (!parts.some((part) => part.toLowerCase() === 'egypt')) {
    parts.push('Egypt');
  }
  return parts.join(', ');
}

function getCairoUtcOffset(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    timeZoneName: 'longOffset',
  }).formatToParts(date);
  const offsetPart = parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT+02:00';
  const match = offsetPart.match(/GMT([+-]\d{2}:\d{2})/);
  return match ? match[1] : '+02:00';
}

function toCairoIsoBoundary(year: number, month: number, day: number, endOfDay = false): string {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  const probe = new Date(`${y}-${m}-${d}T12:00:00Z`);
  const offset = getCairoUtcOffset(probe);
  const time = endOfDay ? '23:59:59.999' : '00:00:00.000';
  return new Date(`${y}-${m}-${d}T${time}${offset}`).toISOString();
}

export function getCairoDateBounds(preset: string): { from?: string; to?: string } {
  if (!preset || preset === 'all') return {};

  const cairoToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(
    new Date(),
  );
  const [year, month, day] = cairoToday.split('-').map(Number);
  const anchor = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));

  if (preset === 'weekend') {
    // Egypt weekend: Friday (5) and Saturday (6)
    const weekday = anchor.getUTCDay();
    const fridayOffset = weekday === 6 ? -1 : (5 - weekday + 7) % 7;
    const friday = new Date(anchor);
    friday.setUTCDate(anchor.getUTCDate() + fridayOffset);
    const saturday = new Date(friday);
    saturday.setUTCDate(friday.getUTCDate() + 1);

    return {
      from: toCairoIsoBoundary(
        friday.getUTCFullYear(),
        friday.getUTCMonth() + 1,
        friday.getUTCDate(),
        false,
      ),
      to: toCairoIsoBoundary(
        saturday.getUTCFullYear(),
        saturday.getUTCMonth() + 1,
        saturday.getUTCDate(),
        true,
      ),
    };
  }

  if (preset === 'week') {
    const end = new Date(anchor);
    end.setUTCDate(anchor.getUTCDate() + 7);
    return {
      from: toCairoIsoBoundary(year, month, day, false),
      to: toCairoIsoBoundary(end.getUTCFullYear(), end.getUTCMonth() + 1, end.getUTCDate(), true),
    };
  }

  if (preset === 'month') {
    const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return {
      from: toCairoIsoBoundary(year, month, day, false),
      to: toCairoIsoBoundary(year, month, lastDayOfMonth, true),
    };
  }

  return {};
}

// Legacy demo helpers (used by unmigrated Steps 3–4 & Phase 5/6 components)
export function getAllEvents(localEvents: LegacyEvent[]) {
  return [
    ...events.map((event) => localEvents.find((item) => item.id === event.id) || event),
    ...localEvents.filter((event) => !events.some((item) => item.id === event.id)),
  ];
}

export function getEventHref(event: LegacyEvent, step = '') {
  const isExample = events.some((item) => item.id === event.id);
  return `/events/${isExample ? event.id : 'local'}${step}${isExample ? '' : `?event=${encodeURIComponent(event.id)}`}`;
}
