'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { AlertCircle, ArrowRight, Check, Clock3, Loader2, RefreshCw } from 'lucide-react';
import type { Booking } from '@/types';
import { getBookingApi } from '@/lib/api/bookings';
import { parseApiError } from '@/lib/api/auth';
import { useAuth } from '@/components/auth/AuthProvider';
import Button from '@/components/common/Button';
import EmptyState from '@/components/common/EmptyState';
import TicketCard from '@/components/profile/TicketCard';
import { getPublicEventHref } from '@/lib/events';

const MAX_POLL_ATTEMPTS = 15;
const POLL_INTERVAL_MS = 1500;

export default function BookingConfirmation() {
  const params = useSearchParams();
  const bookingId = params.get('booking') || '';
  const { isAuthenticated, isLoading: authLoading } = useAuth();

  const [booking, setBooking] = useState<Booking | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (authLoading) return;

    if (!bookingId || !isAuthenticated) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;

    setLoading(true);
    setError(null);
    setPollTimedOut(false);

    async function fetchBooking() {
      try {
        const data = await getBookingApi(bookingId);
        if (cancelled) return;
        setBooking(data);
        setLoading(false);

        if (data.status === 'PENDING') {
          attempts += 1;
          if (attempts < MAX_POLL_ATTEMPTS) {
            pollTimer = setTimeout(() => {
              void fetchBooking();
            }, POLL_INTERVAL_MS);
          } else {
            setPollTimedOut(true);
          }
        }
      } catch (err: unknown) {
        if (cancelled) return;
        setError(parseApiError(err).message);
        setLoading(false);
      }
    }

    void fetchBooking();

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [authLoading, isAuthenticated, bookingId, reloadKey]);

  if (authLoading || loading) {
    return (
      <div className="page-container max-w-[900px] py-16 text-center" aria-busy="true">
        <Loader2 className="text-brand mx-auto mb-4 size-10 animate-spin" />
        <h1 className="text-2xl">Loading your booking…</h1>
      </div>
    );
  }

  if (!isAuthenticated) {
    const nextUrl = bookingId
      ? `/booking/confirmed?booking=${encodeURIComponent(bookingId)}`
      : '/tickets';
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Sign in to view your tickets"
          description="Your confirmed tickets are tied to your account."
          href={`/login?next=${encodeURIComponent(nextUrl)}`}
          label="Sign in"
        />
      </div>
    );
  }

  if (error) {
    return (
      <div className="page-container py-16">
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 mx-auto flex max-w-lg flex-col items-center rounded-xl border p-8 text-center"
        >
          <AlertCircle className="text-danger mb-3 size-8" />
          <h1 className="text-2xl">Could not load booking</h1>
          <p className="text-muted mt-2 text-sm">{error}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Button variant="secondary" onClick={() => setReloadKey((prev) => prev + 1)}>
              <RefreshCw className="size-4" />
              Try again
            </Button>
            <Link href="/tickets" className="primary-link">
              My tickets
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!booking) {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Find your next great night"
          description="Your confirmed tickets are always available in My tickets."
          href="/tickets"
          label="My tickets"
        />
      </div>
    );
  }

  if (booking.status === 'PENDING') {
    return (
      <div className="page-container max-w-[680px] py-16 text-center">
        <span className="bg-mint text-brand mx-auto mb-6 flex size-20 items-center justify-center rounded-full">
          {pollTimedOut ? (
            <Clock3 className="size-10" />
          ) : (
            <Loader2 className="size-10 animate-spin" />
          )}
        </span>
        <h1 className="text-3xl">
          {pollTimedOut ? 'Still waiting for confirmation' : 'Confirming your payment…'}
        </h1>
        <p className="text-muted mt-3 text-sm leading-6">
          {pollTimedOut
            ? 'Your payment was submitted, and we are waiting for Stripe’s webhook to finalize your tickets. Click Refresh status in a moment or check My tickets.'
            : 'Stripe is finalizing your payment and issuing your QR tickets. This usually takes a second.'}
        </p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <Button onClick={() => setReloadKey((prev) => prev + 1)}>
            <RefreshCw className="size-4" />
            Refresh status
          </Button>
          <Link href="/tickets" className="secondary-link">
            Go to My tickets
          </Link>
        </div>
      </div>
    );
  }

  if (booking.status !== 'CONFIRMED') {
    const refunded = booking.payment?.status === 'REFUNDED';
    return (
      <div className="page-container py-16">
        <EmptyState
          title={
            refunded
              ? 'Hold expired — payment automatically refunded'
              : `This booking was ${booking.status.toLowerCase()}`
          }
          description={
            refunded
              ? 'Your seat hold expired right before payment settled, so we automatically issued a full refund via Stripe. You can pick fresh seats below.'
              : 'Those seats were released back to the seat map. Choose new seats whenever you are ready.'
          }
          href={getPublicEventHref(booking.event, '/seats')}
          label="Return to seat map"
        />
      </div>
    );
  }

  return (
    <div className="page-container max-w-[900px] py-12">
      <div className="mb-9 text-center">
        <span className="bg-mint text-brand mx-auto mb-6 flex size-20 items-center justify-center rounded-full">
          <Check className="size-10" />
        </span>
        <p className="text-brand mb-3 text-xs font-semibold tracking-[2px]">
          GOOD PLANS, CONFIRMED
        </p>
        <h1 className="text-3xl leading-tight sm:text-4xl">
          You’re going to {booking.event.title}!
        </h1>
        <p className="text-muted mt-4">
          Booking reference{' '}
          <strong className="text-brand font-mono">{booking.id.slice(0, 8).toUpperCase()}</strong> ·{' '}
          {booking.tickets.length} {booking.tickets.length === 1 ? 'ticket' : 'tickets'} issued
        </p>
      </div>
      <TicketCard booking={booking} expanded />
      <div className="mt-7 flex flex-wrap justify-center gap-3">
        <Link href={`/tickets#${booking.id}`} className="primary-link">
          View my tickets <ArrowRight className="size-4" />
        </Link>
        <Link href="/events" className="secondary-link">
          Explore more events
        </Link>
      </div>
    </div>
  );
}
