'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw, Search } from 'lucide-react';
import type { Booking } from '@/types';
import { getManagedBookingsApi } from '@/lib/api/bookings';
import { parseApiError } from '@/lib/api/auth';
import Button from '@/components/common/Button';
import TicketCard from '@/components/profile/TicketCard';
import EmptyState from '@/components/common/EmptyState';

type ReservationsProps = { eventId?: string };

export default function Reservations({ eventId }: ReservationsProps) {
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    getManagedBookingsApi({
      eventId,
      status: 'CONFIRMED',
      search: debouncedSearch || undefined,
      limit: 50,
    })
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
  }, [eventId, debouncedSearch, reloadKey]);

  return (
    <div>
      {!eventId && (
        <>
          <h1 className="text-3xl">Reservations</h1>
          <p className="text-muted mt-3 mb-7 text-sm">
            Confirmed bookings across your published events.
          </p>
        </>
      )}

      <label className="border-line not-focus-within:hover:border-brand/60 focus-within:border-brand focus-within:ring-brand/15 mb-6 flex max-w-md items-center gap-2 rounded-lg border bg-white px-3 transition-colors focus-within:ring-2">
        <Search className="text-muted size-4" />
        <input
          aria-label="Search reservations"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, email, or booking reference"
          className="min-h-11 w-full bg-transparent text-sm outline-none focus-visible:outline-none"
        />
      </label>

      {loading ? (
        <div className="space-y-4" aria-busy="true">
          {Array.from({ length: 2 }).map((_, index) => (
            <div
              key={index}
              className="border-line h-36 animate-pulse rounded-xl border bg-white p-5"
            />
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 flex flex-col items-center rounded-xl border p-8 text-center"
        >
          <AlertCircle className="text-danger mb-3 size-7" />
          <p className="text-sm font-medium">Could not load reservations</p>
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
        <div className="space-y-4">
          {bookings.map((booking) => (
            <TicketCard key={booking.id} booking={booking} />
          ))}
        </div>
      ) : (
        <EmptyState
          title="No reservations to show"
          description={
            debouncedSearch
              ? 'No confirmed bookings matched your search.'
              : 'Confirmed bookings will appear here once attendees complete checkout.'
          }
        />
      )}
    </div>
  );
}
