'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type { Booking } from '@/types';
import { getBookingsApi } from '@/lib/api/bookings';
import { parseApiError } from '@/lib/api/auth';
import { useAuth } from '@/components/auth/AuthProvider';
import Button from '@/components/common/Button';
import TicketCard from '@/components/profile/TicketCard';
import EmptyState from '@/components/common/EmptyState';

type TicketTab = 'upcoming' | 'past';

export default function MyTickets() {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [tab, setTab] = useState<TicketTab>('upcoming');
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (authLoading) return;

    if (!isAuthenticated) {
      setLoading(false);
      setBookings([]);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    getBookingsApi({ status: 'CONFIRMED', timeframe: tab, limit: 50 })
      .then((data) => {
        if (!cancelled) setBookings(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(parseApiError(err).message);
          setBookings([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [authLoading, isAuthenticated, tab, reloadKey]);

  if (!authLoading && !isAuthenticated) {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Sign in to view your tickets"
          description="Your confirmed bookings and QR admission passes are saved to your account."
          href="/login?next=%2Ftickets"
          label="Sign in"
        />
      </div>
    );
  }

  return (
    <div className="page-container max-w-[1050px] py-10 lg:py-14">
      <p className="text-brand mb-3 text-xs font-semibold tracking-[2px]">YOUR NEXT GREAT MEMORY</p>
      <h1 className="text-4xl">My tickets</h1>
      <p className="text-muted mt-3">Good plans deserve a place of their own.</p>

      <div className="bg-line/50 mt-8 mb-7 inline-flex gap-1 rounded-lg p-1">
        {(['upcoming', 'past'] as const).map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={tab === item}
            onClick={() => setTab(item)}
            className={`min-h-11 rounded-md px-7 text-sm font-semibold capitalize transition-colors ${
              tab === item
                ? 'text-brand bg-white shadow-sm'
                : 'text-muted hover:text-brand hover:bg-white/60'
            }`}
          >
            {item}
          </button>
        ))}
      </div>

      {authLoading || loading ? (
        <div className="space-y-5" aria-busy="true">
          {Array.from({ length: 2 }).map((_, index) => (
            <div
              key={index}
              className="border-line h-40 animate-pulse rounded-xl border bg-white p-6"
            />
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 flex flex-col items-center rounded-xl border p-8 text-center"
        >
          <AlertCircle className="text-danger mb-3 size-7" />
          <p className="text-sm font-medium">Could not load your tickets</p>
          <p className="text-muted mt-1 text-xs">{error}</p>
          <Button
            variant="secondary"
            onClick={() => setReloadKey((prev) => prev + 1)}
            className="mt-4"
          >
            <RefreshCw className="size-4" />
            Try again
          </Button>
        </div>
      ) : bookings.length > 0 ? (
        <div className="space-y-5">
          {bookings.map((booking) => (
            <TicketCard key={booking.id} booking={booking} />
          ))}
        </div>
      ) : (
        <EmptyState
          title={
            tab === 'past'
              ? 'The best stories are still ahead'
              : 'Your calendar has room for something good'
          }
          description={
            tab === 'past'
              ? 'Your past experiences will appear here after their event date.'
              : 'Find an experience you love, pick your seats, and your tickets will appear right here.'
          }
          href="/events"
          label="Explore events"
        />
      )}
    </div>
  );
}
