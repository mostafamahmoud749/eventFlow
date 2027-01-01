'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, CheckCircle2, Plus, RefreshCw, Search } from 'lucide-react';
import type { Event, EventStatus } from '@/types';
import { getMyEventsApi, publishEventApi } from '@/lib/api/events';
import { parseApiError } from '@/lib/api/auth';
import EventList from '@/components/dashboard/EventList';
import EmptyState from '@/components/common/EmptyState';
import Button from '@/components/common/Button';

type StatusTab = 'ALL' | EventStatus;

const STATUS_TABS: Array<{ value: StatusTab; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'PUBLISHED', label: 'Published' },
  { value: 'DRAFT', label: 'Drafts' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

function EventListSkeleton() {
  return (
    <div
      className="border-line space-y-4 rounded-xl border bg-white p-5"
      aria-busy="true"
      aria-label="Loading your events"
    >
      {Array.from({ length: 4 }).map((_, index) => (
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
  );
}

export default function MyEvents() {
  const [tab, setTab] = useState<StatusTab>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [events, setEvents] = useState<Event[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ message: string; eventId?: string } | null>(
    null,
  );
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    getMyEventsApi({
      ...(tab !== 'ALL' && { status: tab }),
      ...(debouncedSearch && { search: debouncedSearch }),
      limit: 50,
    })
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
  }, [tab, debouncedSearch, reloadKey]);

  async function handlePublish(event: Event) {
    if (publishingId) return;
    setPublishingId(event.id);
    setActionError(null);
    setActionSuccess(null);

    try {
      const published = await publishEventApi(event.id);
      setEvents((prev) =>
        tab === 'DRAFT'
          ? prev.filter((item) => item.id !== published.id)
          : prev.map((item) => (item.id === published.id ? published : item)),
      );
      setActionSuccess(`“${published.title}” is now published and visible to attendees.`);
    } catch (err: unknown) {
      setActionError({ message: parseApiError(err).message, eventId: event.id });
    } finally {
      setPublishingId(null);
    }
  }

  return (
    <>
      <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl">My events</h1>
          <p className="text-muted mt-3 text-sm">Every great experience starts with a good idea.</p>
        </div>
        <Link href="/dashboard/events/new" className="primary-link">
          <Plus className="size-4" />
          Create event
        </Link>
      </div>

      {actionSuccess && (
        <p
          role="status"
          className="bg-mint text-brand mb-6 flex items-center gap-2 rounded-lg p-4 text-sm"
        >
          <CheckCircle2 className="size-5 shrink-0" />
          {actionSuccess}
        </p>
      )}

      {actionError && (
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 text-danger mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 text-sm"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="size-5 shrink-0" />
            {actionError.message}
          </span>
          {actionError.eventId && (
            <Link
              href={`/dashboard/events/new?edit=${encodeURIComponent(actionError.eventId)}`}
              className="font-semibold underline underline-offset-4 transition-opacity hover:opacity-80"
            >
              Edit draft
            </Link>
          )}
        </div>
      )}

      <div className="mb-5 flex flex-wrap gap-2">
        {STATUS_TABS.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={tab === item.value}
            onClick={() => {
              setTab(item.value);
              setActionError(null);
            }}
            className={`min-h-11 rounded-lg border px-5 text-sm font-medium transition-colors ${tab === item.value ? 'border-brand bg-mint text-brand' : 'border-line text-muted hover:border-brand hover:text-brand bg-white'}`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <label className="border-line not-focus-within:hover:border-brand/60 focus-within:border-brand focus-within:ring-brand/15 mb-6 flex max-w-md items-center gap-2 rounded-lg border bg-white px-3 transition-colors focus-within:ring-2">
        <Search className="text-muted size-4" />
        <input
          aria-label="Search your events"
          placeholder="Search your events…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          className="min-h-11 w-full bg-transparent text-sm outline-none focus-visible:outline-none"
        />
      </label>

      {loading ? (
        <EventListSkeleton />
      ) : error ? (
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 flex flex-col items-center rounded-xl border p-8 text-center"
        >
          <AlertCircle className="text-danger mb-3 size-8" />
          <h2 className="text-lg font-semibold">Could not load your events</h2>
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
        <EventList events={events} onPublish={handlePublish} publishingId={publishingId} />
      ) : (
        <EmptyState
          title="A fresh page for your next idea"
          description="No events match this view. Try a different filter or create a new event."
          href="/dashboard/events/new"
          label="Create event"
        />
      )}
    </>
  );
}
