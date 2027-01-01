'use client';

import Image from 'next/image';
import Link from 'next/link';
import { ArrowUpRight, CalendarDays, MapPin, Send } from 'lucide-react';
import type { Event, EventStatus } from '@/types';
import { getEventCoverImage } from '@/lib/events';
import { formatDate, formatPrice } from '@/lib/format';

type EventListProps = {
  events: Event[];
  onPublish?: (event: Event) => void;
  publishingId?: string | null;
};

const STATUS_BADGE: Record<EventStatus, { label: string; className: string }> = {
  PUBLISHED: { label: 'Published', className: 'bg-mint text-brand' },
  DRAFT: { label: 'Draft', className: 'text-amber bg-amber-50' },
  CANCELLED: { label: 'Cancelled', className: 'bg-danger/10 text-danger' },
};

export default function EventList({ events, onPublish, publishingId }: EventListProps) {
  return (
    <div className="border-line overflow-hidden rounded-xl border bg-white">
      <div className="border-line bg-canvas text-muted hidden grid-cols-[2fr_1fr_1fr_1fr_180px] gap-4 border-b px-5 py-4 text-xs font-medium xl:grid">
        <span>Event</span>
        <span>Date</span>
        <span>Status</span>
        <span>Starting price</span>
        <span className="text-right">Actions</span>
      </div>
      {events.map((event) => {
        const badge = STATUS_BADGE[event.status];
        const isPublishing = publishingId === event.id;
        const manageHref = `/dashboard/events/manage?id=${encodeURIComponent(event.id)}`;
        return (
          <article
            key={event.id}
            className="border-line grid items-center gap-4 border-b p-5 last:border-b-0 md:grid-cols-[1fr_auto] xl:grid-cols-[2fr_1fr_1fr_1fr_180px]"
          >
            <div className="flex min-w-0 items-center gap-3">
              <Link
                href={manageHref}
                aria-label={`Manage ${event.title}`}
                className="group relative block size-16 shrink-0 overflow-hidden rounded-lg"
              >
                <Image
                  src={getEventCoverImage(event)}
                  alt=""
                  width={64}
                  height={64}
                  className="size-16 object-cover transition-transform duration-500 group-hover:scale-105"
                />
              </Link>
              <div className="min-w-0">
                <h3 className="truncate text-sm leading-5 font-semibold">
                  <Link href={manageHref} className="hover:text-brand transition-colors">
                    {event.title}
                  </Link>
                </h3>
                <p className="text-muted mt-2 flex items-center gap-1 text-xs">
                  <MapPin className="size-3 shrink-0" />
                  <span className="truncate">{event.venue?.name || 'Venue to be added'}</span>
                </p>
              </div>
            </div>
            <p className="text-muted flex items-center gap-1.5 text-xs">
              <CalendarDays className="size-3 xl:hidden" />
              {formatDate(event.startsAt, true)}
            </p>
            <div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${badge.className}`}>
                {badge.label}
              </span>
            </div>
            <p className="text-sm font-medium">{formatPrice(event.minPrice)}</p>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {event.status === 'DRAFT' && onPublish && (
                <button
                  type="button"
                  disabled={isPublishing}
                  onClick={() => onPublish(event)}
                  className="bg-brand enabled:hover:bg-brand-hover inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-white transition-colors disabled:opacity-50"
                >
                  <Send className="size-3.5" />
                  {isPublishing ? 'Publishing…' : 'Publish'}
                </button>
              )}
              <Link
                href={manageHref}
                className="border-line hover:border-brand hover:text-brand inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border px-3 text-xs font-semibold transition-colors"
              >
                Manage <ArrowUpRight className="size-3.5" />
              </Link>
            </div>
          </article>
        );
      })}
    </div>
  );
}
