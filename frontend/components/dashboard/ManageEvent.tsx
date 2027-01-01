'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import {
  AlertCircle,
  Armchair,
  ArrowLeft,
  ArrowUpRight,
  Ban,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Info,
  MapPin,
  Pencil,
  RefreshCw,
  Send,
  Ticket,
  Trash2,
  Users,
} from 'lucide-react';
import type { EventSeatsResponse, EventStatus, OrganizerEventDetail } from '@/types';
import { cancelEventApi, deleteEventApi, getMyEventApi, publishEventApi } from '@/lib/api/events';
import { getEventSeatsApi } from '@/lib/api/seats';
import { parseApiError } from '@/lib/api/auth';
import Button from '@/components/common/Button';
import EmptyState from '@/components/common/EmptyState';
import EventCheckIn from '@/components/dashboard/EventCheckIn';
import Reservations from '@/components/dashboard/Reservations';
import SeatGrid from '@/components/seats/SeatGrid';
import { getEventCoverImage, getPublicEventHref } from '@/lib/events';
import { formatDate, formatPrice, formatTime } from '@/lib/format';

const STATUS_BADGE: Record<EventStatus, { label: string; className: string }> = {
  PUBLISHED: { label: 'Published', className: 'bg-mint text-brand' },
  DRAFT: { label: 'Draft', className: 'text-amber bg-amber-50' },
  CANCELLED: { label: 'Cancelled', className: 'bg-danger/10 text-danger' },
};

function ManageEventSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading event details">
      <div className="bg-line/50 h-5 w-24 animate-pulse rounded" />
      <div className="border-line flex gap-5 rounded-xl border bg-white p-5">
        <div className="bg-line/50 h-32 w-44 shrink-0 animate-pulse rounded-lg" />
        <div className="flex-1 space-y-3">
          <div className="bg-line/50 h-6 w-20 animate-pulse rounded-full" />
          <div className="bg-line/60 h-8 w-1/2 animate-pulse rounded" />
          <div className="bg-line/40 h-4 w-1/3 animate-pulse rounded" />
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="border-line h-28 animate-pulse rounded-xl border bg-white" />
        ))}
      </div>
    </div>
  );
}

export default function ManageEvent() {
  const params = useSearchParams();
  const router = useRouter();
  const id = params.get('id') || '';
  const tab = params.get('tab') || 'Overview';

  const [event, setEvent] = useState<OrganizerEventDetail | null>(null);
  const [seatMap, setSeatMap] = useState<EventSeatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingSeats, setLoadingSeats] = useState(false);
  const [seatsError, setSeatsError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [submittingAction, setSubmittingAction] = useState<'publish' | 'cancel' | 'delete' | null>(
    null,
  );
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!id) {
      setLoading(false);
      setNotFound(true);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError(null);

    getMyEventApi(id)
      .then((data) => {
        if (!cancelled) {
          setEvent(data);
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
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  // Fetch the live seat map when viewing the Seating tab of a PUBLISHED event.
  useEffect(() => {
    if (tab !== 'Seating' || !event || event.status !== 'PUBLISHED') {
      return;
    }

    let cancelled = false;
    setLoadingSeats(true);
    setSeatsError(null);

    getEventSeatsApi(event.id)
      .then((data) => {
        if (!cancelled) setSeatMap(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSeatsError(parseApiError(err).message);
          setSeatMap(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSeats(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tab, event]);

  function changeTab(value: string) {
    const next = new URLSearchParams(params.toString());
    next.set('tab', value);
    router.replace(`/dashboard/events/manage?${next.toString()}`, { scroll: false });
  }

  async function handlePublish() {
    if (!event || submittingAction) return;
    setSubmittingAction('publish');
    setActionError(null);
    setActionSuccess(null);

    try {
      const published = await publishEventApi(event.id);
      setEvent((prev) => (prev ? { ...prev, ...published } : null));
      setActionSuccess('Your event is now published and visible on Explore events.');
    } catch (err: unknown) {
      setActionError(parseApiError(err).message);
    } finally {
      setSubmittingAction(null);
    }
  }

  async function handleCancel() {
    if (!event || submittingAction) return;
    const confirmed = window.confirm(
      `Cancel “${event.title}”? Cancelled events cannot be republished or edited.`,
    );
    if (!confirmed) return;

    setSubmittingAction('cancel');
    setActionError(null);
    setActionSuccess(null);

    try {
      const cancelledEvent = await cancelEventApi(event.id);
      setEvent((prev) => (prev ? { ...prev, ...cancelledEvent } : null));
      setSeatMap(null);
      setActionSuccess('This event has been cancelled.');
    } catch (err: unknown) {
      setActionError(parseApiError(err).message);
    } finally {
      setSubmittingAction(null);
    }
  }

  async function handleDelete() {
    if (!event || submittingAction) return;
    const confirmed = window.confirm(
      `Delete draft “${event.title}”? This action cannot be undone.`,
    );
    if (!confirmed) return;

    setSubmittingAction('delete');
    setActionError(null);
    setActionSuccess(null);

    try {
      await deleteEventApi(event.id);
      router.replace('/dashboard/events');
    } catch (err: unknown) {
      setActionError(parseApiError(err).message);
      setSubmittingAction(null);
    }
  }

  if (loading) {
    return <ManageEventSkeleton />;
  }

  if (notFound) {
    return (
      <EmptyState
        title="Event not found"
        description="Pick an event from your organizer workspace to manage its details."
        href="/dashboard/events"
        label="My events"
      />
    );
  }

  if (error || !event) {
    return (
      <div
        role="alert"
        className="border-danger/30 bg-danger/5 mx-auto flex max-w-lg flex-col items-center rounded-xl border p-8 text-center"
      >
        <AlertCircle className="text-danger mb-3 size-8" />
        <h1 className="text-2xl">Could not load event</h1>
        <p className="text-muted mt-2 text-sm">{error || 'Please try again in a moment.'}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Button variant="secondary" onClick={() => setReloadKey((prev) => prev + 1)}>
            <RefreshCw className="size-4" />
            Try again
          </Button>
          <Link href="/dashboard/events" className="primary-link">
            My events
          </Link>
        </div>
      </div>
    );
  }

  const badge = STATUS_BADGE[event.status];
  const { seatSummary } = event;

  return (
    <>
      <Link
        href="/dashboard/events"
        className="text-muted hover:text-brand mb-6 inline-flex items-center gap-2 text-sm transition-colors"
      >
        <ArrowLeft className="size-4" />
        My events
      </Link>

      {params.get('created') === 'true' && !actionSuccess && (
        <p
          role="status"
          className="bg-mint text-brand mb-6 flex items-center gap-2 rounded-lg p-4 text-sm"
        >
          <CheckCircle2 className="size-5 shrink-0" />
          {event.status === 'PUBLISHED'
            ? 'Your event is published and live on Explore events.'
            : 'Your draft event has been saved. Publish it whenever you are ready.'}
        </p>
      )}

      {actionSuccess && (
        <p
          role="status"
          className="bg-mint text-brand mb-6 flex items-center gap-2 rounded-lg p-4 text-sm"
        >
          <CheckCircle2 className="size-5 shrink-0" />
          {actionSuccess}
        </p>
      )}

      {actionError && (
        <p
          role="alert"
          className="border-danger/30 bg-danger/5 text-danger mb-6 flex items-center gap-2 rounded-lg border p-4 text-sm"
        >
          <AlertCircle className="size-5 shrink-0" />
          {actionError}
        </p>
      )}

      <div className="border-line flex flex-col gap-5 rounded-xl border bg-white p-5 md:flex-row md:items-center">
        {event.status === 'PUBLISHED' ? (
          <Link
            href={getPublicEventHref(event)}
            aria-label={`View ${event.title}`}
            className="group relative block h-44 overflow-hidden rounded-lg md:h-32 md:w-44 md:shrink-0"
          >
            <Image
              src={getEventCoverImage(event)}
              alt=""
              fill
              sizes="400px"
              className="object-cover transition-transform duration-500 group-hover:scale-105"
            />
          </Link>
        ) : event.status === 'DRAFT' ? (
          <Link
            href={`/dashboard/events/new?edit=${encodeURIComponent(event.id)}`}
            aria-label={`Edit ${event.title}`}
            className="group relative block h-44 overflow-hidden rounded-lg md:h-32 md:w-44 md:shrink-0"
          >
            <Image
              src={getEventCoverImage(event)}
              alt=""
              fill
              sizes="400px"
              className="object-cover transition-transform duration-500 group-hover:scale-105"
            />
          </Link>
        ) : (
          <div className="relative h-44 overflow-hidden rounded-lg md:h-32 md:w-44 md:shrink-0">
            <Image
              src={getEventCoverImage(event)}
              alt=""
              fill
              sizes="400px"
              className="object-cover"
            />
          </div>
        )}
        <div className="flex-1">
          <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${badge.className}`}>
            {badge.label}
          </span>
          <h1 className="mt-3 mb-3 text-2xl lg:text-3xl">{event.title}</h1>
          <p className="text-muted mb-2 flex items-center gap-2 text-xs">
            <CalendarDays className="size-4 shrink-0" />
            {formatDate(event.startsAt)} · {formatTime(event.startsAt)}
          </p>
          <p className="text-muted flex items-center gap-2 text-xs">
            <MapPin className="size-4 shrink-0" />
            {event.venue?.name || 'Venue to be added'}
          </p>
        </div>
        <div className="flex flex-wrap gap-3 md:flex-col">
          {event.status === 'DRAFT' && (
            <Button onClick={handlePublish} disabled={submittingAction !== null}>
              <Send className="size-4" />
              {submittingAction === 'publish' ? 'Publishing…' : 'Publish event'}
            </Button>
          )}
          {event.status === 'PUBLISHED' && (
            <Link href={getPublicEventHref(event)} className="secondary-link">
              View event <ArrowUpRight className="size-4" />
            </Link>
          )}
          {event.status !== 'CANCELLED' && (
            <Link
              href={`/dashboard/events/new?edit=${encodeURIComponent(event.id)}`}
              className={event.status === 'DRAFT' ? 'secondary-link' : 'primary-link'}
            >
              <Pencil className="size-4" />
              Edit event
            </Link>
          )}
        </div>
      </div>

      <nav
        aria-label="Event management sections"
        className="border-line mt-7 mb-7 flex gap-1 overflow-auto border-b"
      >
        {['Overview', 'Reservations', 'Seating', 'Check-in', 'Settings'].map((item) => (
          <button
            key={item}
            type="button"
            aria-current={tab === item ? 'page' : undefined}
            onClick={() => changeTab(item)}
            className={`min-h-12 shrink-0 border-b-2 px-5 text-sm font-semibold transition-colors ${tab === item ? 'border-brand text-brand' : 'text-muted hover:text-brand border-transparent'}`}
          >
            {item}
          </button>
        ))}
      </nav>

      {tab === 'Overview' && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { label: 'Capacity', value: seatSummary.total, icon: Users },
              { label: 'Booked seats', value: seatSummary.booked, icon: Ticket },
              { label: 'Held seats', value: seatSummary.held, icon: Clock3 },
              { label: 'Available', value: seatSummary.available, icon: Armchair },
            ].map(({ label, value, icon: Icon }) => (
              <div key={label} className="border-line rounded-xl border bg-white p-5">
                <Icon className="text-brand mb-3 size-5" />
                <p className="text-muted text-xs">{label}</p>
                <p className="mt-2 text-2xl font-bold">{value}</p>
              </div>
            ))}
          </div>

          <div className="border-line mt-6 rounded-xl border bg-white p-6">
            <h2 className="mb-5 text-xl">Ticket tiers</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-line text-muted border-b text-xs">
                  <tr>
                    <th className="pb-3 font-medium">Tier</th>
                    <th className="pb-3 font-medium">Capacity</th>
                    <th className="pb-3 text-right font-medium">Price per seat</th>
                  </tr>
                </thead>
                <tbody>
                  {event.ticketClasses.map((tc) => {
                    const isVip = tc.name.trim().toLowerCase() === 'vip';
                    const tierCapacity = isVip
                      ? Math.min(2, event.rows) * event.columns
                      : Math.max(0, event.rows - 2) * event.columns;
                    return (
                      <tr key={tc.id} className="border-line border-b last:border-0">
                        <td className="py-4 font-medium">{tc.name}</td>
                        <td>{tierCapacity} seats</td>
                        <td className="text-right">{formatPrice(tc.price)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-muted mt-4 text-xs">
              {event.rows} rows × {event.columns} seats ({seatSummary.total} total). Prices exclude
              the 5% service fee.
            </p>
          </div>
        </>
      )}

      {tab === 'Reservations' && <Reservations eventId={event.id} />}

      {tab === 'Check-in' && <EventCheckIn event={event} />}

      {tab === 'Seating' && (
        <>
          {event.status === 'PUBLISHED' ? (
            <>
              <p className="text-muted mb-5 text-sm">
                Live read-only preview of your event’s seat availability.
              </p>
              {loadingSeats ? (
                <div
                  className="border-line h-96 animate-pulse rounded-xl border bg-white"
                  aria-busy="true"
                />
              ) : seatsError ? (
                <div
                  role="alert"
                  className="border-danger/30 bg-danger/5 rounded-xl border p-6 text-center text-sm"
                >
                  <p className="text-danger">{seatsError}</p>
                  <Button
                    variant="secondary"
                    onClick={() => setReloadKey((prev) => prev + 1)}
                    className="mt-4"
                  >
                    <RefreshCw className="size-4" />
                    Retry
                  </Button>
                </div>
              ) : seatMap ? (
                <SeatGrid
                  seats={seatMap.seats}
                  selected={[]}
                  rows={seatMap.rows}
                  columns={seatMap.columns}
                  ticketClasses={seatMap.ticketClasses}
                  seatSummary={seatMap.seatSummary}
                  readOnly
                  onSelect={() => {}}
                />
              ) : null}
            </>
          ) : (
            <div className="border-line rounded-xl border bg-white p-8 text-center">
              <Info className="text-brand mx-auto mb-3 size-7" />
              <h2 className="text-xl">
                {event.status === 'DRAFT'
                  ? 'Seat map ready for publishing'
                  : 'Seat map unavailable for cancelled events'}
              </h2>
              <p className="text-muted mx-auto mt-2 max-w-md text-sm leading-6">
                {event.status === 'DRAFT'
                  ? `Your ${event.rows} × ${event.columns} layout (${seatSummary.total} seats) is ready. Publish this event to view the live interactive seat map.`
                  : 'This event has been cancelled, so its public seat map is closed.'}
              </p>
              {event.status === 'DRAFT' && (
                <Button
                  onClick={handlePublish}
                  disabled={submittingAction !== null}
                  className="mt-5"
                >
                  <Send className="size-4" />
                  {submittingAction === 'publish' ? 'Publishing…' : 'Publish event'}
                </Button>
              )}
            </div>
          )}
        </>
      )}

      {tab === 'Settings' && (
        <div className="border-line max-w-2xl rounded-xl border bg-white p-6">
          <h2 className="text-xl">Event settings</h2>
          <p className="text-muted mt-3 mb-6 text-sm leading-6">
            Edit the event’s description, cover image, schedule, or venue. Seating layout and ticket
            prices are locked once the event is published.
          </p>
          <dl className="mb-6 space-y-4 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Status</dt>
              <dd className="font-medium">{badge.label}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Slug</dt>
              <dd className="font-mono text-xs">{event.slug}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Category</dt>
              <dd>{event.category?.name ?? 'Uncategorized'}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Timezone</dt>
              <dd>Africa/Cairo</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Accessibility</dt>
              <dd>{event.accessible ? 'Wheelchair accessible' : 'Not specified'}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-3">
            {event.status !== 'CANCELLED' && (
              <Link
                href={`/dashboard/events/new?edit=${encodeURIComponent(event.id)}`}
                className="primary-link"
              >
                <Pencil className="size-4" />
                Edit event details
              </Link>
            )}
            {event.status === 'DRAFT' && (
              <Button
                variant="danger"
                disabled={submittingAction !== null}
                onClick={handleDelete}
              >
                <Trash2 className="size-4" />
                {submittingAction === 'delete' ? 'Deleting…' : 'Delete draft'}
              </Button>
            )}
            {event.status === 'PUBLISHED' && (
              <Button
                variant="danger"
                disabled={submittingAction !== null}
                onClick={handleCancel}
              >
                <Ban className="size-4" />
                {submittingAction === 'cancel' ? 'Cancelling…' : 'Cancel event'}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
