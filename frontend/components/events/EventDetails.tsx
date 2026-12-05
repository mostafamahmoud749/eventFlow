'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import {
  Accessibility,
  AlertCircle,
  ArrowRight,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Clock3,
  MapPin,
  Music2,
  RefreshCw,
} from 'lucide-react';
import type { Event } from '@/types';
import { getEventApi } from '@/lib/api/events';
import { parseApiError } from '@/lib/api/auth';
import CategoryBadge from '@/components/events/CategoryBadge';
import FavoriteButton from '@/components/events/FavoriteButton';
import EmptyState from '@/components/common/EmptyState';
import Button from '@/components/common/Button';
import { formatVenueAddress, getEventCoverImage, getPublicEventHref } from '@/lib/events';
import { formatDate, formatPrice, formatTime } from '@/lib/format';

type EventDetailsProps = { id?: string };

function EventDetailsSkeleton() {
  return (
    <div className="page-container pt-7 pb-16" aria-busy="true" aria-label="Loading event details">
      <div className="bg-line/50 mb-6 h-4 w-56 animate-pulse rounded" />
      <div className="bg-line/50 h-64 animate-pulse rounded-xl sm:h-80 lg:h-[410px]" />
      <div className="mt-8 grid items-start gap-8 lg:grid-cols-[1fr_340px] lg:gap-14">
        <div className="space-y-4">
          <div className="bg-line/50 h-6 w-24 animate-pulse rounded-full" />
          <div className="bg-line/60 h-11 w-3/4 animate-pulse rounded" />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="bg-line/40 h-5 w-48 animate-pulse rounded" />
            <div className="bg-line/40 h-5 w-40 animate-pulse rounded" />
            <div className="bg-line/40 h-5 w-52 animate-pulse rounded" />
            <div className="bg-line/40 h-5 w-44 animate-pulse rounded" />
          </div>
          <div className="border-line space-y-3 border-t pt-7">
            <div className="bg-line/60 h-7 w-44 animate-pulse rounded" />
            <div className="bg-line/40 h-4 w-full animate-pulse rounded" />
            <div className="bg-line/40 h-4 w-5/6 animate-pulse rounded" />
            <div className="bg-line/40 h-4 w-2/3 animate-pulse rounded" />
          </div>
        </div>
        <div className="border-line space-y-4 rounded-xl border bg-white p-6">
          <div className="bg-line/50 h-6 w-32 animate-pulse rounded-full" />
          <div className="bg-line/60 h-7 w-48 animate-pulse rounded" />
          <div className="bg-line/40 h-14 animate-pulse rounded-lg" />
          <div className="bg-line/40 h-14 animate-pulse rounded-lg" />
          <div className="bg-line/60 h-12 animate-pulse rounded-lg" />
        </div>
      </div>
    </div>
  );
}

export default function EventDetails({ id: propId }: EventDetailsProps) {
  const routeParams = useParams<{ id?: string | string[] }>();
  const rawRouteId = Array.isArray(routeParams.id) ? routeParams.id[0] : routeParams.id;
  const eventIdOrSlug = propId || (rawRouteId ? decodeURIComponent(rawRouteId) : '');

  const [event, setEvent] = useState<Event | null>(null);
  const [selectedTier, setSelectedTier] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!eventIdOrSlug) {
      setLoading(false);
      setNotFound(true);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError(null);

    getEventApi(eventIdOrSlug)
      .then((data) => {
        if (!cancelled) {
          setEvent(data);
          setSelectedTier(data.ticketClasses[0]?.name ?? 'Standard');
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const parsed = parseApiError(err);
          setEvent(null);
          if (parsed.statusCode === 404 || parsed.statusCode === 400) {
            setNotFound(true);
          } else {
            setError(parsed.message);
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [eventIdOrSlug, reloadKey]);

  if (loading) {
    return <EventDetailsSkeleton />;
  }

  if (notFound) {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Event not found"
          description="This event may have been unpublished, moved, or removed. Explore what’s coming up next."
          href="/events"
          label="Explore events"
        />
      </div>
    );
  }

  if (error || !event) {
    return (
      <div className="page-container py-16">
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 mx-auto flex max-w-lg flex-col items-center rounded-xl border p-8 text-center"
        >
          <AlertCircle className="text-danger mb-3 size-8" />
          <h1 className="text-2xl">Could not load this event</h1>
          <p className="text-muted mt-2 text-sm">{error || 'Please try again in a moment.'}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Button variant="secondary" onClick={() => setReloadKey((prev) => prev + 1)}>
              <RefreshCw className="size-4" />
              Try again
            </Button>
            <Link href="/events" className="primary-link">
              Explore events
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const coverImage = getEventCoverImage(event);
  const seatsHref = `${getPublicEventHref(event, '/seats')}${selectedTier ? `?tier=${encodeURIComponent(selectedTier)}` : ''}`;
  const timeline = [
    ...(event.doorsAt
      ? [
          {
            time: event.doorsAt,
            label: 'Doors open',
            description: 'Arrive, settle in, and find your seats.',
            highlight: false,
          },
        ]
      : []),
    {
      time: event.startsAt,
      label: 'The experience begins',
      description: 'Let the good times start.',
      highlight: true,
    },
    ...(event.endsAt
      ? [
          {
            time: event.endsAt,
            label: 'Until next time',
            description: 'Head home with a story to tell.',
            highlight: false,
          },
        ]
      : []),
  ];

  return (
    <div className="page-container pt-7 pb-32 lg:pb-16">
      <nav
        aria-label="Breadcrumb"
        className="text-muted mb-6 flex flex-wrap items-center gap-2 text-xs"
      >
        <Link href="/events" className="hover:text-brand">
          Explore events
        </Link>
        {event.category && (
          <>
            <ChevronRight className="size-3" />
            <Link
              href={`/events?category=${encodeURIComponent(event.category.slug)}`}
              className="hover:text-brand"
            >
              {event.category.name}
            </Link>
          </>
        )}
        <ChevronRight className="size-3" />
        <span className="text-ink font-medium">{event.title}</span>
      </nav>

      <div className="relative h-64 overflow-hidden rounded-xl sm:h-80 lg:h-[410px]">
        <Image
          src={coverImage}
          alt={`${event.title} event atmosphere`}
          fill
          priority
          sizes="1200px"
          className="object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/30 to-transparent" />
        <div className="absolute top-5 right-5">
          <FavoriteButton id={event.id} title={event.title} />
        </div>
      </div>

      <div className="mt-8 grid items-start gap-8 lg:grid-cols-[1fr_340px] lg:gap-14">
        <div>
          <CategoryBadge category={event.category} />
          <h1 className="mt-4 mb-5 text-4xl lg:text-5xl">{event.title}</h1>
          <div className="text-muted grid gap-3 text-sm sm:grid-cols-2">
            <p className="flex items-center gap-2.5">
              <CalendarDays className="text-brand size-4 shrink-0" />
              {formatDate(event.startsAt)}
            </p>
            <p className="flex items-center gap-2.5">
              <Clock3 className="text-brand size-4 shrink-0" />
              {formatTime(event.startsAt)} · Africa/Cairo
            </p>
            <p className="flex items-center gap-2.5">
              <MapPin className="text-brand size-4 shrink-0" />
              {event.venue?.name ?? 'Venue TBA'}
            </p>
            <p className="flex items-center gap-2.5">
              <Building2 className="text-brand size-4 shrink-0" />
              Organized by {event.organizer.name}
            </p>
          </div>

          <section className="border-line mt-8 border-t pt-7">
            <h2 className="mb-4 text-2xl">About this event</h2>
            <p className="text-muted leading-7 whitespace-pre-line">
              {event.description ||
                'Come for the experience. Stay for the memories. Choose your seats in advance and enjoy an evening made just for you.'}
            </p>
          </section>

          <section className="border-line mt-8 border-t pt-7">
            <h2 className="mb-5 text-2xl">The evening, at a glance</h2>
            <div className="space-y-0">
              {timeline.map((item, index) => (
                <div key={item.label} className="flex gap-4">
                  <div className="flex flex-col items-center">
                    <span
                      className={`mt-1 size-3 rounded-full ${item.highlight ? 'bg-coral' : 'bg-brand/20'}`}
                    />
                    {index < timeline.length - 1 && <div className="bg-line my-1 w-px flex-1" />}
                  </div>
                  <div className="grid flex-1 grid-cols-[90px_1fr] gap-3 pb-6 text-sm">
                    <p className="font-semibold">{formatTime(item.time)}</p>
                    <div>
                      <p className="font-semibold">{item.label}</p>
                      <p className="text-muted mt-1">{item.description}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="border-line mt-3 border-t pt-7">
            <h2 className="mb-4 text-2xl">The venue</h2>
            <div className="border-line flex gap-3 rounded-xl border bg-white p-5">
              <div className="bg-mint text-brand flex size-12 shrink-0 items-center justify-center rounded-lg">
                <MapPin />
              </div>
              <div>
                <h3 className="font-semibold">{event.venue?.name ?? 'Venue TBA'}</h3>
                <p className="text-muted mt-1 text-sm">{formatVenueAddress(event.venue)}</p>
                {event.accessible && (
                  <p className="text-brand mt-3 flex items-center gap-1.5 text-xs">
                    <Accessibility className="size-4" />
                    Wheelchair-accessible venue
                  </p>
                )}
              </div>
            </div>
          </section>

          <section className="border-line mt-8 border-t pt-7">
            <h2 className="mb-5 text-2xl">Meet your organizer</h2>
            <div className="flex items-center gap-4">
              <div className="bg-ink flex size-14 shrink-0 items-center justify-center rounded-xl text-white">
                <Music2 className="size-7" />
              </div>
              <div>
                <h3 className="text-lg">{event.organizer.name}</h3>
                <p className="text-muted mt-1 text-sm">Creating moments. Connecting people.</p>
              </div>
              <Link
                href={`/events?search=${encodeURIComponent(event.organizer.name)}`}
                className="text-brand ml-auto text-sm font-semibold"
              >
                More events <ArrowRight className="ml-1 inline size-4" />
              </Link>
            </div>
          </section>
        </div>

        <aside className="border-line shadow-card rounded-xl border bg-white p-6 lg:sticky lg:top-6">
          <span className="bg-mint text-brand inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold">
            <CheckCircle2 className="size-3.5" />
            Tickets available
          </span>
          <h2 className="mt-5 mb-1 text-xl">Your night starts here</h2>
          <p className="text-muted mb-6 text-sm">
            A great experience. A seat with your name on it.
          </p>
          {event.ticketClasses.length > 0 ? (
            <fieldset>
              <legend className="sr-only">Ticket category</legend>
              {event.ticketClasses.map((tc) => (
                <label
                  key={tc.id}
                  className={`mb-3 flex cursor-pointer items-center gap-3 rounded-lg border p-4 text-sm ${selectedTier === tc.name ? 'border-brand bg-mint/40' : 'border-line'}`}
                >
                  <input
                    type="radio"
                    name="tier"
                    value={tc.name}
                    checked={selectedTier === tc.name}
                    onChange={() => setSelectedTier(tc.name)}
                  />
                  <span className="font-medium">{tc.name}</span>
                  <strong className="ml-auto">{formatPrice(tc.price)}</strong>
                </label>
              ))}
            </fieldset>
          ) : (
            <p className="text-muted mb-4 text-sm">
              Starting from <strong className="text-ink">{formatPrice(event.minPrice)}</strong>
            </p>
          )}
          <Link href={seatsHref} className="primary-link mt-3 w-full">
            Select seats <ArrowRight className="size-4" />
          </Link>
          <p className="text-muted mt-4 text-center text-xs">
            Choose your favorite spot before checkout.
          </p>
          <div className="border-line text-muted mt-6 border-t pt-4 text-xs leading-5">
            Prices are per seat. A 5% service fee is shown in your booking summary.
          </div>
        </aside>
      </div>

      <div className="border-line shadow-card fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-4 border-t bg-white px-5 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] lg:hidden">
        <div>
          <p className="text-muted text-xs">From</p>
          <p className="font-bold">{formatPrice(event.minPrice)}</p>
        </div>
        <Link href={seatsHref} className="primary-link">
          Select seats <ArrowRight className="size-4" />
        </Link>
      </div>
    </div>
  );
}
