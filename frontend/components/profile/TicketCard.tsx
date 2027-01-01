'use client';

import { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { CalendarDays, ChevronDown, Download, MapPin, Ticket } from 'lucide-react';
import type { Booking, HoldStatus, TicketStatus } from '@/types';
import Button from '@/components/common/Button';
import QrCodeSvg from '@/components/common/QrCodeSvg';
import { getEventCoverImage, getPublicEventHref } from '@/lib/events';
import { formatDate, formatPrice, formatTime } from '@/lib/format';
import { downloadTicketPassPng } from '@/lib/ticket-pass';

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

const TICKET_STATUS_BADGE: Record<TicketStatus, string> = {
  VALID: 'bg-mint text-brand',
  USED: 'bg-line/60 text-muted',
  CANCELLED: 'bg-danger/10 text-danger',
};

export default function TicketCard({ booking, expanded = false }: TicketCardProps) {
  const [open, setOpen] = useState(expanded);
  const { event } = booking;
  const eventHref = getPublicEventHref(event);
  const badge = STATUS_BADGE[booking.status];
  const shortRef = booking.id.slice(0, 8).toUpperCase();
  const venueLabel = event.venue
    ? [event.venue.name, event.venue.city].filter(Boolean).join(', ')
    : 'Venue TBA';

  function downloadTicket() {
    if (booking.tickets.length > 0) {
      downloadTicketPassPng(booking);
      return;
    }

    const seatLines = booking.seats.map((seat) => `- Seat ${seat.label} (${seat.tier})`).join('\n');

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
      'Seats:',
      seatLines,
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
        <Link
          href={eventHref}
          aria-label={`View ${event.title}`}
          className="group relative block h-40 overflow-hidden rounded-lg sm:h-28 sm:w-40 sm:shrink-0"
        >
          <Image
            src={getEventCoverImage(event)}
            alt=""
            fill
            sizes="400px"
            className="object-cover transition-transform duration-500 group-hover:scale-105"
          />
        </Link>
        <div className="flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.className}`}>
              {badge.label}
            </span>
            <span className="text-muted font-mono text-xs">#{shortRef}</span>
          </div>
          <h2 className="mt-1.5 mb-3 text-xl">
            <Link href={eventHref} className="hover:text-brand transition-colors">
              {event.title}
            </Link>
          </h2>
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
                      <div className="flex min-w-0 items-center gap-3">
                        <QrCodeSvg
                          value={ticket.qrCode}
                          size={96}
                          className="border-line shrink-0 rounded border bg-white p-1"
                        />
                        <div className="min-w-0">
                          <span className="text-brand font-semibold">
                            {ticket.tier} · {ticket.seatLabel}
                          </span>
                          <p className="text-muted mt-0.5 truncate font-mono text-[11px]">
                            {ticket.qrCode}
                          </p>
                          {ticket.checkedInAt && (
                            <p className="text-muted mt-0.5 text-[11px]">
                              Checked in {formatTime(ticket.checkedInAt)}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${TICKET_STATUS_BADGE[ticket.status]}`}
                        >
                          {ticket.status}
                        </span>
                        <button
                          type="button"
                          onClick={() => downloadTicketPassPng(booking, ticket)}
                          aria-label={`Download ticket for seat ${ticket.seatLabel}`}
                          className="border-line text-muted hover:border-brand hover:text-brand inline-flex items-center gap-1 rounded border bg-white px-2 py-1 text-[11px] font-medium transition-colors"
                        >
                          <Download className="size-3" />
                          PNG
                        </button>
                      </div>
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
