'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  Armchair,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  FileEdit,
  Plus,
  RefreshCw,
} from 'lucide-react';
import type { Event } from '@/types';
import { getMyEventsApi, publishEventApi } from '@/lib/api/events';
import { parseApiError } from '@/lib/api/auth';
import { useAuth } from '@/components/auth/AuthProvider';
import EventList from '@/components/dashboard/EventList';
import EmptyState from '@/components/common/EmptyState';
import Button from '@/components/common/Button';

export default function Overview() {
  const { user } = useAuth();
  const [events, setEvents] = useState<Event[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{
    type: 'success' | 'error';
    text: string;
    eventId?: string;
  } | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    getMyEventsApi({ limit: 50 })
      .then((data) => {
        if (!cancelled) setEvents(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(parseApiError(err).message);
          setEvents([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  async function handlePublish(event: Event) {
    if (publishingId) return;
    setPublishingId(event.id);
    setActionMessage(null);

    try {
      const published = await publishEventApi(event.id);
      setEvents((prev) => prev.map((item) => (item.id === published.id ? published : item)));
      setActionMessage({
        type: 'success',
        text: `“${published.title}” is now published and live.`,
      });
    } catch (err: unknown) {
      setActionMessage({
        type: 'error',
        text: parseApiError(err).message,
        eventId: event.id,
      });
    } finally {
      setPublishingId(null);
    }
  }

  const publishedCount = events.filter((event) => event.status === 'PUBLISHED').length;
  const draftCount = events.filter((event) => event.status === 'DRAFT').length;
  const totalCapacity = events.reduce((sum, event) => sum + event.rows * event.columns, 0);
  const firstName = user?.name?.split(' ')[0] || 'Organizer';

  const stats = [
    { label: 'Your events', value: events.length, icon: CalendarDays },
    { label: 'Published', value: publishedCount, icon: CheckCircle2 },
    { label: 'Drafts', value: draftCount, icon: FileEdit },
    { label: 'Total seat capacity', value: totalCapacity, icon: Armchair },
  ];

  return (
    <>
      <div className="mb-8 flex flex-wrap items-start justify-between gap-5">
        <div>
          <p className="text-brand mb-2 text-xs font-semibold tracking-[2px]">
            GOOD THINGS START WITH YOU
          </p>
          <h1 className="text-3xl lg:text-4xl">Welcome back, {firstName}.</h1>
          <p className="text-muted mt-3 text-sm">
            Here’s what’s happening in your corner of EventFlow.
          </p>
        </div>
        <Link href="/dashboard/events/new" className="primary-link">
          <Plus className="size-4" />
          Create event
        </Link>
      </div>

      <div className="mb-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map(({ label, value, icon: Icon }) => (
          <div key={label} className="border-line rounded-xl border bg-white p-6">
            <span className="bg-mint text-brand mb-4 flex size-10 items-center justify-center rounded-lg">
              <Icon className="size-5" />
            </span>
            <p className="text-muted text-xs">{label}</p>
            <p className="font-heading mt-2 text-2xl font-bold">
              {loading ? '—' : value.toLocaleString()}
            </p>
          </div>
        ))}
      </div>

      {actionMessage && (
        <div
          role={actionMessage.type === 'error' ? 'alert' : 'status'}
          className={`mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg p-4 text-sm ${
            actionMessage.type === 'success'
              ? 'bg-mint text-brand'
              : 'border-danger/30 bg-danger/5 text-danger border'
          }`}
        >
          <span className="flex items-center gap-2">
            {actionMessage.type === 'success' ? (
              <CheckCircle2 className="size-5 shrink-0" />
            ) : (
              <AlertCircle className="size-5 shrink-0" />
            )}
            {actionMessage.text}
          </span>
          {actionMessage.eventId && (
            <Link
              href={`/dashboard/events/new?edit=${encodeURIComponent(actionMessage.eventId)}`}
              className="font-semibold underline underline-offset-4 transition-opacity hover:opacity-80"
            >
              Edit draft
            </Link>
          )}
        </div>
      )}

      <div className="mb-6 flex items-center justify-between">
        <h2 className="text-xl">Your recent events</h2>
        <Link
          href="/dashboard/events"
          className="group text-brand hover:text-brand-hover flex items-center gap-2 text-sm font-semibold transition-colors"
        >
          All events{' '}
          <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>

      {loading ? (
        <div className="border-line space-y-4 rounded-xl border bg-white p-5" aria-busy="true">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="flex items-center gap-4">
              <div className="bg-line/50 size-16 shrink-0 animate-pulse rounded-lg" />
              <div className="flex-1 space-y-2">
                <div className="bg-line/60 h-4 w-1/3 animate-pulse rounded" />
                <div className="bg-line/40 h-3 w-1/4 animate-pulse rounded" />
              </div>
              <div className="bg-line/50 h-8 w-24 animate-pulse rounded-lg" />
            </div>
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 flex flex-col items-center rounded-xl border p-8 text-center"
        >
          <AlertCircle className="text-danger mb-3 size-8" />
          <h3 className="text-lg font-semibold">Could not load your events</h3>
          <p className="text-muted mt-1 max-w-md text-sm">{error}</p>
          <Button
            variant="secondary"
            onClick={() => setReloadKey((prev) => prev + 1)}
            className="mt-5"
          >
            <RefreshCw className="size-4" />
            Try again
          </Button>
        </div>
      ) : events.length > 0 ? (
        <EventList
          events={events.slice(0, 5)}
          onPublish={handlePublish}
          publishingId={publishingId}
        />
      ) : (
        <EmptyState
          title="No events yet"
          description="Create your first event to generate a live seat map and start welcoming attendees."
          href="/dashboard/events/new"
          label="Create your first event"
        />
      )}

      <div className="bg-mint relative mt-8 overflow-hidden rounded-xl p-7">
        <span className="border-brand/5 absolute -top-10 -right-10 size-40 rounded-full border-[24px]" />
        <p className="text-brand text-xs font-semibold tracking-wider">
          MAKE YOUR NEXT IDEA HAPPEN
        </p>
        <h2 className="mt-4 mb-3 max-w-sm text-2xl">
          Small gatherings.
          <br />
          Big memories.
        </h2>
        <p className="text-muted max-w-sm text-sm leading-6">
          From the first detail to the very last seat, your next event starts right here.
        </p>
        <Link
          href="/dashboard/events/new"
          className="group text-brand hover:text-brand-hover mt-5 inline-flex items-center gap-2 text-sm font-semibold transition-colors"
        >
          Create something great{' '}
          <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>
    </>
  );
}
