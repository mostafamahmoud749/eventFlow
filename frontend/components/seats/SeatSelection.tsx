'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Clock3,
  Info,
  MapPin,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type {
  Event,
  EventSeatsResponse,
  RealtimeConnectionStatus,
  Seat,
  SeatHold,
  SeatsUpdatedEvent,
} from '@/types';
import { getEventApi } from '@/lib/api/events';
import { getEventSeatsApi } from '@/lib/api/seats';
import {
  createHoldApi,
  deleteHoldApi,
  generateIdempotencyKey,
  getHoldsApi,
  MAX_SEATS_PER_HOLD,
} from '@/lib/api/holds';
import { parseApiError } from '@/lib/api/auth';
import { useAuth } from '@/components/auth/AuthProvider';
import Button from '@/components/common/Button';
import EmptyState from '@/components/common/EmptyState';
import SeatGrid from '@/components/seats/SeatGrid';
import BookingSummary from '@/components/seats/BookingSummary';
import { getPublicEventHref } from '@/lib/events';
import { applySeatsUpdate, getTotals } from '@/lib/seats';
import { useEventSeatsSocket } from '@/lib/socket/useEventSeatsSocket';
import { formatDate, formatPrice } from '@/lib/format';

type SeatSelectionProps = { id?: string };

const CONNECTION_STATUS_META: Record<
  RealtimeConnectionStatus,
  { label: string; dotClass: string; badgeClass: string }
> = {
  connected: {
    label: 'Live updates',
    dotClass: 'bg-brand',
    badgeClass: 'border-brand/20 bg-mint text-brand',
  },
  connecting: {
    label: 'Connecting…',
    dotClass: 'bg-muted animate-pulse',
    badgeClass: 'border-line bg-white text-muted',
  },
  reconnecting: {
    label: 'Reconnecting…',
    dotClass: 'bg-amber animate-pulse',
    badgeClass: 'border-amber/30 bg-amber-50 text-amber',
  },
  disconnected: {
    label: 'Live updates off',
    dotClass: 'bg-muted/50',
    badgeClass: 'border-line bg-white text-muted',
  },
};

function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, seconds);
  return `${Math.floor(clamped / 60)}:${String(clamped % 60).padStart(2, '0')}`;
}

function SeatSelectionSkeleton() {
  return (
    <div className="page-container pt-7 pb-16" aria-busy="true" aria-label="Loading seat map">
      <div className="border-line mb-7 flex items-center justify-between border-b pb-6">
        <div className="bg-line/50 h-5 w-28 animate-pulse rounded" />
        <div className="bg-line/50 h-5 w-52 animate-pulse rounded" />
      </div>
      <div className="bg-line/60 h-10 w-80 max-w-full animate-pulse rounded" />
      <div className="bg-line/40 mt-4 mb-8 h-5 w-96 max-w-full animate-pulse rounded" />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_310px]">
        <div className="border-line space-y-5 rounded-xl border bg-white p-6">
          <div className="flex items-center justify-between">
            <div className="bg-line/60 h-7 w-48 animate-pulse rounded" />
            <div className="bg-line/40 h-11 w-36 animate-pulse rounded-lg" />
          </div>
          <div className="bg-line/40 h-[420px] animate-pulse rounded-xl" />
        </div>
        <div className="border-line space-y-4 rounded-xl border bg-white p-5">
          <div className="bg-line/60 h-6 w-32 animate-pulse rounded" />
          <div className="bg-line/50 h-36 animate-pulse rounded-lg" />
          <div className="bg-line/40 h-24 animate-pulse rounded" />
          <div className="bg-line/60 h-12 animate-pulse rounded-lg" />
        </div>
      </div>
    </div>
  );
}

export default function SeatSelection({ id: propId }: SeatSelectionProps) {
  const routeParams = useParams<{ id?: string | string[] }>();
  const rawRouteId = Array.isArray(routeParams.id) ? routeParams.id[0] : routeParams.id;
  const eventIdOrSlug = propId || (rawRouteId ? decodeURIComponent(rawRouteId) : '');

  const router = useRouter();
  const params = useSearchParams();
  const preferredTier = params.get('tier');
  const { isAuthenticated, isLoading: authLoading } = useAuth();

  const [event, setEvent] = useState<Event | null>(null);
  const [seatMap, setSeatMap] = useState<EventSeatsResponse | null>(null);
  const [activeHolds, setActiveHolds] = useState<SeatHold[]>([]);
  const [selected, setSelected] = useState<Seat[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creatingHold, setCreatingHold] = useState(false);
  const [releasingHoldId, setReleasingHoldId] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const pendingHoldRef = useRef<{ signature: string; key: string } | null>(null);
  const expiredRefreshTriggeredRef = useRef(false);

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
    setNotice(null);
    pendingHoldRef.current = null;

    Promise.all([getEventApi(eventIdOrSlug), getEventSeatsApi(eventIdOrSlug)])
      .then(([eventData, seatsData]) => {
        if (!cancelled) {
          setEvent(eventData);
          setSeatMap(seatsData);
          setSelected([]);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const parsed = parseApiError(err);
          setEvent(null);
          setSeatMap(null);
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
  }, [eventIdOrSlug, reloadKey]);

  const loadActiveHolds = useCallback(async (eventId: string) => {
    try {
      const holds = await getHoldsApi(eventId);
      setActiveHolds(holds);
      setNow(Date.now());
      expiredRefreshTriggeredRef.current = false;
    } catch {
      // Non-blocking: seat selection still works even if active-hold lookup fails.
    }
  }, []);

  useEffect(() => {
    if (authLoading || !event) return;
    if (!isAuthenticated) {
      setActiveHolds([]);
      return;
    }
    void loadActiveHolds(event.id);
  }, [authLoading, isAuthenticated, event, loadActiveHolds]);

  const visibleActiveHolds = useMemo(
    () =>
      activeHolds.filter((hold) => hold.status === 'PENDING' && Date.parse(hold.expiresAt) > now),
    [activeHolds, now],
  );

  const refreshSeats = useCallback(
    async (options?: { preserveError?: boolean }) => {
      if (!eventIdOrSlug || refreshing) return;
      setRefreshing(true);
      if (!options?.preserveError) {
        setError(null);
      }

      try {
        const updatedMap = await getEventSeatsApi(eventIdOrSlug);
        setSeatMap(updatedMap);

        const availableById = new Map(
          updatedMap.seats
            .filter((seat) => seat.status === 'AVAILABLE')
            .map((seat) => [seat.id, seat]),
        );

        setSelected((prev) => {
          const stillAvailable = prev
            .map((seat) => availableById.get(seat.id))
            .filter((seat): seat is Seat => Boolean(seat));

          if (stillAvailable.length < prev.length) {
            pendingHoldRef.current = null;
            setNotice('Some previously selected seats are no longer available and were removed.');
          }
          return stillAvailable;
        });

        if (isAuthenticated && event) {
          await loadActiveHolds(event.id);
        }
      } catch (err: unknown) {
        setError(parseApiError(err).message);
      } finally {
        setRefreshing(false);
      }
    },
    [eventIdOrSlug, refreshing, isAuthenticated, event, loadActiveHolds],
  );

  const handleSeatsUpdated = useCallback(
    (update: SeatsUpdatedEvent) => {
      setSeatMap((prev) => (prev ? applySeatsUpdate(prev, update) : prev));

      const updatedSeatIds = new Set(update.seatIds);

      if (update.status !== 'AVAILABLE' && !creatingHold) {
        const evictedSeats = selected.filter((seat) => updatedSeatIds.has(seat.id));
        if (evictedSeats.length > 0) {
          pendingHoldRef.current = null;
          setSelected((prev) => prev.filter((seat) => !updatedSeatIds.has(seat.id)));
          const labels = evictedSeats.map((seat) => seat.label).join(', ');
          const statusPhrase = update.status === 'BOOKED' ? 'booked' : 'held';
          setNotice(
            evictedSeats.length === 1
              ? `Seat ${labels} was just ${statusPhrase} and removed from your selection.`
              : `Seats ${labels} were just ${statusPhrase} and removed from your selection.`,
          );
        }
      }

      if (isAuthenticated && event) {
        const affectsActiveHold = activeHolds.some((hold) =>
          hold.seats.some((seat) => updatedSeatIds.has(seat.id)),
        );
        if (affectsActiveHold) {
          void loadActiveHolds(event.id);
        }
      }
    },
    [creatingHold, selected, isAuthenticated, event, activeHolds, loadActiveHolds],
  );

  const handleSocketReconnect = useCallback(() => {
    void refreshSeats({ preserveError: true });
  }, [refreshSeats]);

  const { connectionStatus } = useEventSeatsSocket({
    eventId: loading ? null : event?.id,
    onSeatsUpdated: handleSeatsUpdated,
    onReconnect: handleSocketReconnect,
  });

  const connectionMeta = CONNECTION_STATUS_META[connectionStatus];

  useEffect(() => {
    if (!activeHolds.length) return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      const anyExpired = activeHolds.some((hold) => Date.parse(hold.expiresAt) <= tick);
      if (anyExpired && !expiredRefreshTriggeredRef.current) {
        expiredRefreshTriggeredRef.current = true;
        void refreshSeats({ preserveError: true });
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [activeHolds, refreshSeats]);

  function toggleSeat(seat: Seat) {
    if (seat.status !== 'AVAILABLE' || creatingHold) return;
    setNotice(null);
    setError(null);

    setSelected((prev) => {
      const exists = prev.some((item) => item.id === seat.id);
      if (exists) {
        pendingHoldRef.current = null;
        return prev.filter((item) => item.id !== seat.id);
      }
      if (prev.length >= MAX_SEATS_PER_HOLD) {
        setNotice(`You can select up to ${MAX_SEATS_PER_HOLD} seats per hold.`);
        return prev;
      }
      pendingHoldRef.current = null;
      return [...prev, seat];
    });
  }

  async function handleReleaseHold(holdId: string) {
    if (releasingHoldId) return;
    setReleasingHoldId(holdId);
    setError(null);
    setNotice(null);

    try {
      await deleteHoldApi(holdId);
      setActiveHolds((prev) => prev.filter((hold) => hold.id !== holdId));
      setNotice('Your held seats were released and are available again.');
      await refreshSeats({ preserveError: true });
    } catch (err: unknown) {
      setError(parseApiError(err).message);
    } finally {
      setReleasingHoldId(null);
    }
  }

  async function handleContinueCheckout() {
    if (!event || !selected.length || creatingHold || authLoading) return;

    if (!isAuthenticated) {
      const query = preferredTier ? `?tier=${encodeURIComponent(preferredTier)}` : '';
      const nextUrl = `${getPublicEventHref(event, '/seats')}${query}`;
      router.push(`/login?next=${encodeURIComponent(nextUrl)}`);
      return;
    }

    const sortedSeatIds = [...selected.map((seat) => seat.id)].sort();
    const signature = `${event.id}:${sortedSeatIds.join(',')}`;
    if (!pendingHoldRef.current || pendingHoldRef.current.signature !== signature) {
      pendingHoldRef.current = {
        signature,
        key: generateIdempotencyKey(),
      };
    }

    setCreatingHold(true);
    setError(null);
    setNotice(null);

    try {
      const hold = await createHoldApi(
        { eventId: event.id, seatIds: sortedSeatIds },
        pendingHoldRef.current.key,
      );
      pendingHoldRef.current = null;
      router.push(
        `${getPublicEventHref(event, '/checkout')}?holdId=${encodeURIComponent(hold.id)}`,
      );
    } catch (err: unknown) {
      const parsed = parseApiError(err);
      setError(parsed.message);

      if (parsed.statusCode === 409) {
        pendingHoldRef.current = null;
        await refreshSeats({ preserveError: true });
      } else if (parsed.statusCode && parsed.statusCode >= 400 && parsed.statusCode < 500) {
        pendingHoldRef.current = null;
      }
    } finally {
      setCreatingHold(false);
    }
  }

  if (loading) {
    return <SeatSelectionSkeleton />;
  }

  if (notFound) {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Event not found"
          description="This event may have been unpublished or removed. Find an event to choose your seats."
          href="/events"
          label="Explore events"
        />
      </div>
    );
  }

  if ((error && !seatMap) || !event || !seatMap) {
    return (
      <div className="page-container py-16">
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 mx-auto flex max-w-lg flex-col items-center rounded-xl border p-8 text-center"
        >
          <AlertCircle className="text-danger mb-3 size-8" />
          <h1 className="text-2xl">Could not load seat map</h1>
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

  return (
    <div className="page-container pt-7 pb-36 lg:pb-16">
      <div className="border-line mb-7 flex flex-wrap items-center justify-between gap-4 border-b pb-6">
        <Link
          href={getPublicEventHref(event)}
          className="text-muted hover:text-brand flex items-center gap-2 text-sm"
        >
          <ArrowLeft className="size-4" />
          Event details
        </Link>
        <div className="flex items-center gap-3 text-xs font-medium">
          <span className="text-brand flex items-center gap-2">
            <span className="bg-brand flex size-6 items-center justify-center rounded-full text-white">
              1
            </span>
            Seats
          </span>
          <span className="bg-line h-px w-6" />
          <span className="text-muted">2 · Checkout</span>
          <span className="bg-line h-px w-6" />
          <span className="text-muted">3 · Ticket</span>
        </div>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl sm:text-4xl">A great night. Your favorite seats.</h1>
          {preferredTier && (
            <p className="text-brand mt-3 text-sm">
              Looking for {preferredTier}? Choose a seat in the {preferredTier} section below.
            </p>
          )}
          <div className="text-muted mt-4 mb-8 flex flex-wrap items-center gap-3 text-sm">
            <span className="text-ink font-semibold">{event.title}</span>
            <span className="hidden sm:inline">·</span>
            <span className="flex items-center gap-2">
              <CalendarDays className="size-4" />
              {formatDate(event.startsAt, true)}
            </span>
            <span className="flex items-center gap-2">
              <MapPin className="size-4" />
              {event.venue?.name ?? 'Venue TBA'}
            </span>
          </div>
        </div>
        <div className="mb-6 flex flex-wrap items-center gap-3 sm:mb-0">
          <span
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${connectionMeta.badgeClass}`}
          >
            <span
              className={`size-2 shrink-0 rounded-full ${connectionMeta.dotClass}`}
              aria-hidden="true"
            />
            {connectionMeta.label}
          </span>
          <Button variant="secondary" onClick={() => void refreshSeats()} disabled={refreshing}>
            <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Refreshing…' : 'Refresh seats'}
          </Button>
        </div>
      </div>

      {visibleActiveHolds.length > 0 && (
        <div className="border-amber/30 mb-6 space-y-3 rounded-xl border bg-amber-50 p-4">
          {visibleActiveHolds.map((hold) => {
            const secondsLeft = Math.max(0, Math.ceil((Date.parse(hold.expiresAt) - now) / 1000));
            const labels = hold.seats.map((seat) => seat.label).join(', ');
            const isReleasing = releasingHoldId === hold.id;

            return (
              <div
                key={hold.id}
                className="flex flex-wrap items-center justify-between gap-3 text-sm"
              >
                <div className="text-amber flex flex-wrap items-center gap-2">
                  <Clock3 className="size-4 shrink-0" />
                  <span>
                    You have an active hold on <strong>{labels}</strong> (
                    {formatPrice(hold.totalPrice)}) — expires in{' '}
                    <span className="font-mono font-bold">{formatCountdown(secondsLeft)}</span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`${getPublicEventHref(event, '/checkout')}?holdId=${encodeURIComponent(hold.id)}`}
                    className="primary-link py-2 text-xs"
                  >
                    Resume checkout
                    <ArrowRight className="size-3.5" />
                  </Link>
                  <Button
                    variant="secondary"
                    onClick={() => void handleReleaseHold(hold.id)}
                    disabled={isReleasing}
                    className="py-2 text-xs"
                  >
                    <Trash2 className="size-3.5" />
                    {isReleasing ? 'Releasing…' : 'Release hold'}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="border-danger/30 bg-danger/5 text-danger mb-6 rounded-lg border px-4 py-3 text-sm"
        >
          {error}
        </p>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_310px]">
        <SeatGrid
          seats={seatMap.seats}
          selected={selected}
          rows={seatMap.rows}
          columns={seatMap.columns}
          ticketClasses={seatMap.ticketClasses}
          seatSummary={seatMap.seatSummary}
          onSelect={toggleSeat}
        />
        <aside className="border-line rounded-xl border bg-white p-5 lg:sticky lg:top-6">
          <BookingSummary event={event} seats={selected} onRemove={toggleSeat} />
          <Button
            onClick={() => void handleContinueCheckout()}
            disabled={!selected.length || creatingHold || authLoading}
            className="mt-6 w-full"
          >
            {creatingHold ? 'Holding seats…' : 'Continue to checkout'}
            <ArrowRight className="size-4" />
          </Button>
          {notice && (
            <p
              role="status"
              className="border-brand/20 bg-mint text-brand mt-4 rounded-lg border p-3 text-xs leading-5"
            >
              {notice}
            </p>
          )}
          <p className="text-muted mt-4 flex items-start gap-2 text-xs leading-5">
            <Info className="mt-0.5 size-4 shrink-0" />
            {isAuthenticated
              ? 'Continuing reserves your selected seats for 10 minutes while you complete checkout.'
              : 'You’ll be asked to sign in to reserve your selected seats for 10 minutes.'}
          </p>
        </aside>
      </div>

      <div className="border-line shadow-card fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-3 border-t bg-white px-5 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] lg:hidden">
        <div>
          <p className="text-muted text-xs">
            {selected.length} {selected.length === 1 ? 'seat' : 'seats'} selected
          </p>
          <p aria-live="polite" className="mt-1 font-bold">
            {formatPrice(getTotals(selected).total)}
          </p>
        </div>
        <Button
          disabled={!selected.length || creatingHold || authLoading}
          onClick={() => void handleContinueCheckout()}
        >
          {creatingHold ? 'Holding…' : 'Continue'} <ArrowRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}
