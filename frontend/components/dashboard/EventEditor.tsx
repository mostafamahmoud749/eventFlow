'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type { OrganizerEventDetail } from '@/types';
import { getMyEventApi } from '@/lib/api/events';
import { parseApiError } from '@/lib/api/auth';
import CreateEventForm from '@/components/dashboard/CreateEventForm';
import EmptyState from '@/components/common/EmptyState';
import Button from '@/components/common/Button';

export default function EventEditor() {
  const params = useSearchParams();
  const id = params.get('edit');

  const [event, setEvent] = useState<OrganizerEventDetail | null>(null);
  const [loading, setLoading] = useState(Boolean(id));
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!id) {
      setEvent(null);
      setLoading(false);
      setNotFound(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError(null);

    getMyEventApi(id)
      .then((data) => {
        if (!cancelled) setEvent(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const parsed = parseApiError(err);
          setEvent(null);
          if (parsed.statusCode === 404 || parsed.statusCode === 400) {
            setNotFound(true);
          } else {
            setError(parsed.message);
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  if (!id) {
    return <CreateEventForm key="new" />;
  }

  if (loading) {
    return <p className="text-muted text-sm">Loading event details…</p>;
  }

  if (notFound) {
    return (
      <EmptyState
        title="We couldn’t find that event"
        description="It may have been deleted or belongs to a different organizer account."
        href="/dashboard/events"
        label="Back to my events"
      />
    );
  }

  if (error || !event) {
    return (
      <div
        role="alert"
        className="border-danger/30 bg-danger/5 mx-auto flex max-w-lg flex-col items-center rounded-xl border p-8 text-center"
      >
        <AlertCircle className="text-danger mb-3 size-8" />
        <h1 className="text-2xl">Could not load event for editing</h1>
        <p className="text-muted mt-2 text-sm">{error || 'Please try again in a moment.'}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Button variant="secondary" onClick={() => setReloadKey((prev) => prev + 1)}>
            <RefreshCw className="size-4" />
            Try again
          </Button>
          <Link href="/dashboard/events" className="primary-link">
            Back to my events
          </Link>
        </div>
      </div>
    );
  }

  if (event.status === 'CANCELLED') {
    return (
      <EmptyState
        title="Cancelled events cannot be edited"
        description="This event has been cancelled and is now read-only."
        href={`/dashboard/events/manage?id=${encodeURIComponent(event.id)}`}
        label="Back to event"
      />
    );
  }

  return <CreateEventForm key={event.id} initialEvent={event} />;
}
