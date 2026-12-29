'use client';

import { useState } from 'react';
import Image from 'next/image';
import { CalendarDays, ChevronDown, Download, MapPin, QrCode, Ticket } from 'lucide-react';
import type { Booking, HoldStatus } from '@/types';
import Button from '@/components/common/Button';
import { getEventCoverImage } from '@/lib/events';
import { formatDate, formatPrice, formatTime } from '@/lib/format';

type TicketCardProps = {
  booking: Booking;
  expanded?: boolean;
};

const STATUS_BADGE: Record<HoldStatus, { label: string; className: string }> = {
  CONFIRMED: { label: 'Confirmed', className: 'bg-mint text-brand' },
  PENDING: { label: 'Pending', className: 'text-amber bg-amber-50' },
  CANCELLED: { label: 'Cancelled', className: 'bg-danger/10 text-danger' },
  EXPIRED: { label: 'Expired', className: 'bg-line/60 text-muted' },
};

export default function TicketCard({ booking, expanded = false }: TicketCardProps) {
  const [open, setOpen] = useState(expanded);
  const { event } = booking;
  const badge = STATUS_BADGE[booking.status];
  const shortRef = booking.id.slice(0, 8).toUpperCase();
  const venueLabel = event.venue
    ? [event.venue.name, event.venue.city].filter(Boolean).join(', ')
    : 'Venue TBA';

  function downloadTicket() {
    const ticketLines =
      booking.tickets.length > 0
        ? booking.tickets
            .map(
              (ticket) =>
                `- Seat ${ticket.seatLabel} (${ticket.tier}) | QR: ${ticket.qrCode} | ${ticket.status}`,
            )
            .join('\n')
        : booking.seats.map((seat) => `- Seat ${seat.label} (${seat.tier})`).join('\n');

    const text = [
      'EVENTFLOW — ADMISSION PASS',
      '',
      event.title,
      `${formatDate(event.startsAt)} at ${formatTime(event.startsAt)} (Africa/Cairo)`,
      venueLabel,
      '',
      `Attendee: ${booking.attendeeName}`,
      `Email: ${booking.attendeeEmail}`,
      `Status: ${booking.status}`,
      `Booking ID: ${booking.id}`,
      `Total Paid: ${formatPrice(booking.totalPrice)}`,
      '',
      'Tickets:',
      ticketLines,
      '',
    ].join('\n');

    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `eventflow-tickets-${shortRef}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <article
      id={booking.id}
      className="border-line scroll-mt-6 overflow-hidden rounded-xl border bg-white p-5 sm:p-6"
    >
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <div className="relative h-40 overflow-hidden rounded-lg sm:h-28 sm:w-40 sm:shrink-0">
          <Image
            src={getEventCoverImage(event)}
            alt=""
            fill
            sizes="400px"
            className="object-cover"
          />
        </div>
        <div className="flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.className}`}>
              {badge.label}
            </span>
            <span className="text-muted font-mono text-xs">#{shortRef}</span>
          </div>
          <h2 className="mt-1.5 mb-3 text-xl">{event.title}</h2>
          <p className="text-muted mb-2 flex items-center gap-2 text-xs">
            <CalendarDays className="size-3.5 shrink-0" />
            {formatDate(event.startsAt, true)} · {formatTime(event.startsAt)}
          </p>
          <p className="text-muted flex items-center gap-2 text-xs">
            <MapPin className="size-3.5 shrink-0" />
            {venueLabel}
          </p>
        </div>
        <div className="flex items-center justify-between gap-4 sm:flex-col sm:items-end">
          <span className="text-sm font-semibold">{formatPrice(booking.totalPrice)}</span>
          <Button variant="secondary" onClick={() => setOpen(!open)} aria-expanded={open}>
            <Ticket className="size-4" />
            {open ? 'Hide tickets' : 'View tickets'}
            <ChevronDown className={`size-4 transition ${open ? 'rotate-180' : ''}`} />
          </Button>
        </div>
      </div>

      {open && (
        <div className="border-line mt-6 border-t border-dashed pt-6">
          <div className="border-brand/15 bg-mint/30 grid gap-5 rounded-lg border p-5 sm:grid-cols-2">
            <div>
              <p className="text-brand mb-2 text-xs font-semibold tracking-widest">
                ADMISSION PASS
              </p>
              <h3 className="text-lg">{event.title}</h3>
              <p className="text-ink mt-3 text-sm font-medium">{booking.attendeeName}</p>
              <p className="text-muted mt-1 text-xs">{booking.attendeeEmail}</p>
              <p className="text-muted mt-4 text-xs">
                Booking ID <strong className="text-ink ml-1 font-mono">{booking.id}</strong>
              </p>
            </div>
            <div>
              <p className="text-muted mb-3 text-xs">
                {booking.tickets.length > 0
                  ? `Issued tickets (${booking.tickets.length})`
                  : `Seats (${booking.seats.length})`}
              </p>
              {booking.tickets.length > 0 ? (
                <ul className="space-y-2.5">
                  {booking.tickets.map((ticket) => (
                    <li
                      key={ticket.id}
                      className="border-brand/15 flex items-center justify-between gap-3 rounded-lg border bg-white px-3 py-2.5 text-xs"
                    >
                      <div>
                        <span className="text-brand font-semibold">
                          {ticket.tier} · {ticket.seatLabel}
                        </span>
                        <p className="text-muted mt-0.5 flex items-center gap-1 font-mono text-[11px]">
                          <QrCode className="size-3 shrink-0" />
                          {ticket.qrCode}
                        </p>
                      </div>
                      <span className="bg-mint text-brand rounded-full px-2 py-0.5 text-[11px] font-medium">
                        {ticket.status}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {booking.seats.map((seat) => (
                    <span
                      key={seat.id}
                      className="border-brand/15 text-brand rounded-full border bg-white px-3 py-1 text-xs font-semibold"
                    >
                      {seat.tier} · {seat.label}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-muted text-xs">
              Subtotal {formatPrice(booking.subtotal)} + fee {formatPrice(booking.serviceFee)}
              {booking.payment ? ` · Paid via ${booking.payment.provider}` : ''}
            </p>
            <Button variant="secondary" onClick={downloadTicket}>
              <Download className="size-4" />
              Download tickets
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}
