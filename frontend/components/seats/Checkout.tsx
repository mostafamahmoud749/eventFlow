'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock3,
  Info,
  Lock,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { Event, SeatHold } from '@/types';
import { getEventApi } from '@/lib/api/events';
import { deleteHoldApi, getHoldApi, getHoldsApi } from '@/lib/api/holds';
import { parseApiError } from '@/lib/api/auth';
import { useAuth } from '@/components/auth/AuthProvider';
import Button from '@/components/common/Button';
import Input from '@/components/common/Input';
import EmptyState from '@/components/common/EmptyState';
import BookingSummary from '@/components/seats/BookingSummary';
import { getPublicEventHref } from '@/lib/events';
import { formatPrice } from '@/lib/format';

type CheckoutProps = { id?: string };

function CheckoutSkeleton() {
  return (
    <div className="page-container max-w-[1050px] pt-8 pb-16 sm:pt-12" aria-busy="true">
      <div className="bg-line/50 mb-7 h-5 w-28 animate-pulse rounded" />
      <div className="bg-line/60 h-10 w-72 animate-pulse rounded" />
      <div className="bg-line/40 mt-3 mb-8 h-5 w-80 animate-pulse rounded" />
      <div className="grid items-start gap-6 lg:grid-cols-[1fr_330px]">
        <div className="border-line space-y-5 rounded-xl border bg-white p-6 sm:p-8">
          <div className="bg-line/40 h-14 animate-pulse rounded-lg" />
          <div className="bg-line/50 h-6 w-40 animate-pulse rounded" />
          <div className="bg-line/40 h-12 animate-pulse rounded-lg" />
          <div className="bg-line/40 h-12 animate-pulse rounded-lg" />
        </div>
        <div className="border-line space-y-4 rounded-xl border bg-white p-6">
          <div className="bg-line/50 h-36 animate-pulse rounded-lg" />
          <div className="bg-line/40 h-24 animate-pulse rounded-lg" />
          <div className="bg-line/60 h-12 animate-pulse rounded-lg" />
        </div>
      </div>
    </div>
  );
}

export default function Checkout({ id: propId }: CheckoutProps) {
  const routeParams = useParams<{ id?: string | string[] }>();
  const rawRouteId = Array.isArray(routeParams.id) ? routeParams.id[0] : routeParams.id;
  const eventIdOrSlug = propId || (rawRouteId ? decodeURIComponent(rawRouteId) : '');

  const params = useSearchParams();
  const holdIdParam = params.get('holdId');
  const router = useRouter();
  const { isAuthenticated, isLoading: authLoading } = useAuth();

  const [event, setEvent] = useState<Event | null>(null);
  const [hold, setHold] = useState<SeatHold | null>(null);
  const [contact, setContact] = useState({ name: '', email: '' });
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [releasing, setReleasing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (authLoading) return;

    if (!eventIdOrSlug) {
      setLoading(false);
      setNotFound(true);
      return;
    }

    if (!isAuthenticated) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError(null);

    async function loadCheckout() {
      try {
        const eventData = await getEventApi(eventIdOrSlug);
        if (cancelled) return;
        setEvent(eventData);

        let loadedHold: SeatHold | null = null;
        if (holdIdParam) {
          try {
            const single = await getHoldApi(holdIdParam);
            if (single.eventId === eventData.id) {
              loadedHold = single;
            }
          } catch (holdErr: unknown) {
            const parsedHoldErr = parseApiError(holdErr);
            if (parsedHoldErr.statusCode !== 404 && parsedHoldErr.statusCode !== 400) {
              throw holdErr;
            }
          }
        } else {
          const holds = await getHoldsApi(eventData.id);
          loadedHold = holds[0] ?? null;
        }

        if (cancelled) return;
        setHold(loadedHold);
        setNow(Date.now());
        if (loadedHold) {
          setContact({
            name: loadedHold.attendeeName,
            email: loadedHold.attendeeEmail,
          });
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const parsed = parseApiError(err);
        if (parsed.statusCode === 404 || parsed.statusCode === 400) {
          setNotFound(true);
        } else {
          setError(parsed.message);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadCheckout();

    return () => {
      cancelled = true;
    };
  }, [authLoading, isAuthenticated, eventIdOrSlug, holdIdParam, reloadKey]);

  useEffect(() => {
    if (!hold || hold.status !== 'PENDING') return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hold]);

  async function handleReleaseHold() {
    if (!hold || !event || releasing) return;
    setReleasing(true);
    setError(null);

    try {
      await deleteHoldApi(hold.id);
      router.replace(getPublicEventHref(event, '/seats'));
    } catch (err: unknown) {
      setError(parseApiError(err).message);
      setReleasing(false);
    }
  }

  if (authLoading || loading) {
    return <CheckoutSkeleton />;
  }

  if (!isAuthenticated) {
    const query = holdIdParam ? `?holdId=${encodeURIComponent(holdIdParam)}` : '';
    const nextUrl = `/events/${encodeURIComponent(eventIdOrSlug)}/checkout${query}`;
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Sign in to view your hold"
          description="Your reserved seats are tied to your account. Sign in to continue to checkout."
          href={`/login?next=${encodeURIComponent(nextUrl)}`}
          label="Sign in"
        />
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Event not found"
          description="This event may have been unpublished or removed."
          href="/events"
          label="Explore events"
        />
      </div>
    );
  }

  if (error && !event) {
    return (
      <div className="page-container py-16">
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 mx-auto flex max-w-lg flex-col items-center rounded-xl border p-8 text-center"
        >
          <AlertCircle className="text-danger mb-3 size-8" />
          <h1 className="text-2xl">Could not load checkout</h1>
          <p className="text-muted mt-2 text-sm">{error}</p>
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

  if (!event || !hold) {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Let’s find your seats first"
          description="You don’t have an active seat hold for this event yet. Choose your seats to start checkout."
          href={event ? getPublicEventHref(event, '/seats') : '/events'}
          label="Choose seats"
        />
      </div>
    );
  }

  if (hold.status === 'CONFIRMED') {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="This booking is already confirmed"
          description="Your tickets for these seats have already been issued."
          href="/tickets"
          label="View my tickets"
        />
      </div>
    );
  }

  if (hold.status === 'CANCELLED') {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="This seat hold was released"
          description="Those seats are back on the seat map. Choose your seats again to start a new hold."
          href={getPublicEventHref(event, '/seats')}
          label="Return to seat map"
        />
      </div>
    );
  }

  const secondsLeft = Math.max(0, Math.ceil((Date.parse(hold.expiresAt) - now) / 1000));

  if (hold.status === 'EXPIRED' || secondsLeft === 0) {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Your seat hold has expired"
          description="Your reservation timer ran out and those seats were released. Choose your seats again to start a fresh checkout."
          href={getPublicEventHref(event, '/seats')}
          label="Return to available seats"
        />
      </div>
    );
  }

  const isLowTime = secondsLeft <= 60;

  return (
    <div className="page-container max-w-[1050px] pt-8 pb-32 sm:pt-12 lg:pb-12">
      <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
        <Link
          href={getPublicEventHref(event, '/seats')}
          className="text-muted hover:text-brand inline-flex items-center gap-2 text-sm"
        >
          <ArrowLeft className="size-4" />
          Back to seats
        </Link>
        <Button
          variant="secondary"
          onClick={() => void handleReleaseHold()}
          disabled={releasing}
          className="py-2 text-xs"
        >
          <Trash2 className="size-3.5" />
          {releasing ? 'Releasing hold…' : 'Release hold & pick new seats'}
        </Button>
      </div>

      <div className="text-muted mb-7 flex items-center gap-3 text-xs">
        <CheckCircle2 className="text-brand size-5" />
        Seats
        <span className="bg-line h-px w-8" />
        <span className="text-brand font-semibold">2 · Checkout</span>
        <span className="bg-line h-px w-8" />
        <span>3 · Ticket</span>
      </div>

      <h1 className="text-4xl">You’re almost there.</h1>
      <p className="text-muted mt-3 mb-8">
        Your seats are reserved in real time. Complete checkout before the timer runs out.
      </p>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_330px]">
        <div className="border-line rounded-xl border bg-white p-6 sm:p-8">
          <div
            className={`mb-7 flex items-center justify-between gap-3 rounded-lg p-4 text-sm ${
              isLowTime ? 'bg-danger/10 text-danger' : 'text-amber bg-amber-50'
            }`}
          >
            <span className="flex items-center gap-2">
              <Clock3 className="size-5 shrink-0" />
              Seats held for
            </span>
            <span
              role="timer"
              aria-label="Time remaining"
              className="font-mono text-base font-bold"
            >
              {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}
            </span>
          </div>

          <h2 className="mb-5 text-xl">Who’s coming?</h2>
          <div className="space-y-5">
            <Input
              label="Full name"
              name="name"
              autoComplete="name"
              value={contact.name}
              onChange={(e) => setContact((prev) => ({ ...prev, name: e.target.value }))}
              required
            />
            <Input
              label="Email address"
              name="email"
              type="email"
              autoComplete="email"
              value={contact.email}
              onChange={(e) => setContact((prev) => ({ ...prev, email: e.target.value }))}
              required
            />
          </div>

          <div className="border-line my-7 border-t pt-6">
            <h2 className="mb-4 text-xl">Payment confirmation</h2>
            <div className="bg-mint text-brand flex gap-3 rounded-lg p-4 text-sm leading-6">
              <Info className="mt-1 size-5 shrink-0" />
              <p>
                Your seats are actively held on the backend and will automatically release when the
                timer expires (or right away if you click <strong>Release hold</strong>). Online
                payment confirmation and ticket issuance arrive in Phase 6.
              </p>
            </div>
          </div>

          {error && (
            <p role="alert" className="text-danger mt-4 text-sm">
              {error}
            </p>
          )}
        </div>

        <aside className="border-line rounded-xl border bg-white p-6 lg:sticky lg:top-6">
          <BookingSummary
            event={event}
            seats={hold.seats}
            totals={{
              subtotal: hold.subtotal,
              serviceFee: hold.serviceFee,
              totalPrice: hold.totalPrice,
            }}
          />
          <Button type="button" disabled className="mt-6 w-full">
            <Lock className="size-4" />
            Payment confirmation (Phase 6)
          </Button>
          <p className="text-muted mt-3 text-center text-xs">
            Hold ID: <span className="font-mono">{hold.id.slice(0, 8)}</span>
          </p>
        </aside>
      </div>

      <div className="border-line shadow-card fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-3 border-t bg-white px-5 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] lg:hidden">
        <div>
          <p className="text-muted text-xs">Held total</p>
          <p className="font-bold">{formatPrice(hold.totalPrice)}</p>
        </div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => void handleReleaseHold()}
          disabled={releasing}
        >
          <Trash2 className="size-4" />
          {releasing ? 'Releasing…' : 'Release hold'}
        </Button>
      </div>
    </div>
  );
}
