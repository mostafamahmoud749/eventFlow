import Image from 'next/image';
import Link from 'next/link';
import { CalendarDays, MapPin, X } from 'lucide-react';
import type { Event, Seat } from '@/types';
import { getEventCoverImage, getPublicEventHref } from '@/lib/events';
import { formatDate, formatPrice } from '@/lib/format';
import { getTotals } from '@/lib/seats';

type BookingSummaryProps = {
  event: Pick<Event, 'id' | 'slug' | 'title' | 'startsAt' | 'coverImageUrl' | 'category' | 'venue'>;
  seats: Seat[];
  totals?: {
    subtotal: number;
    serviceFee: number;
    totalPrice: number;
  };
  onRemove?: (seat: Seat) => void;
};

export default function BookingSummary({ event, seats, totals, onRemove }: BookingSummaryProps) {
  const computed = getTotals(seats);
  const subtotal = totals ? totals.subtotal : computed.subtotal;
  const fee = totals ? totals.serviceFee : computed.fee;
  const total = totals ? totals.totalPrice : computed.total;
  const coverImage = getEventCoverImage(event);
  const eventHref = getPublicEventHref(event);

  return (
    <>
      <h2 className="mb-5 text-xl">Your {onRemove ? 'seats' : 'order summary'}</h2>
      <Link
        href={eventHref}
        aria-label={`View ${event.title}`}
        className="group relative mb-4 block h-36 overflow-hidden rounded-lg"
      >
        <Image
          src={coverImage}
          alt=""
          fill
          sizes="340px"
          className="object-cover transition-transform duration-500 group-hover:scale-105"
        />
      </Link>
      <h3 className="text-lg">
        <Link href={eventHref} className="hover:text-brand transition-colors">
          {event.title}
        </Link>
      </h3>
      <p className="text-muted mt-3 mb-2 flex items-center gap-2 text-xs">
        <CalendarDays className="size-3.5 shrink-0" />
        {formatDate(event.startsAt, true)}
      </p>
      <p className="text-muted flex items-center gap-2 text-xs">
        <MapPin className="size-3.5 shrink-0" />
        {event.venue?.name ?? 'Venue TBA'}
      </p>
      <div aria-live="polite" className="border-line mt-5 border-y py-4">
        {!seats.length ? (
          <p className="text-muted py-3 text-center text-sm leading-6">
            Your perfect seat is waiting.
            <br />
            Choose one on the map to get started.
          </p>
        ) : (
          <ul className="max-h-60 space-y-3 overflow-auto">
            {seats.map((seat) => {
              const isVip = seat.tier.trim().toLowerCase() === 'vip';
              return (
                <li key={seat.id} className="flex items-center gap-2 text-xs">
                  <span
                    className={`rounded px-2 py-1 font-medium ${
                      isVip ? 'bg-coral/15 text-[#8f3926]' : 'bg-mint text-brand'
                    }`}
                  >
                    {seat.tier}
                  </span>
                  <strong>{seat.label}</strong>
                  <span className="ml-auto">{formatPrice(seat.price)}</span>
                  {onRemove && (
                    <button
                      type="button"
                      aria-label={`Remove seat ${seat.label}`}
                      onClick={() => onRemove(seat)}
                      className="text-muted hover:bg-mint hover:text-brand flex size-8 items-center justify-center rounded transition-colors"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <dl className="mt-4 space-y-3 text-sm">
        <div className="flex justify-between">
          <dt className="text-muted">
            Subtotal ({seats.length} {seats.length === 1 ? 'seat' : 'seats'})
          </dt>
          <dd>{formatPrice(subtotal)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-muted">Service fee (5%)</dt>
          <dd>{formatPrice(fee)}</dd>
        </div>
        <div className="border-line flex justify-between border-t pt-4 text-lg font-bold">
          <dt>Total</dt>
          <dd>{formatPrice(total)}</dd>
        </div>
      </dl>
    </>
  );
}
