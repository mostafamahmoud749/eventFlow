'use client';

import { useCallback, useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  Clock3,
  MapPin,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type { Category, Event } from '@/types';
import { getEventsApi } from '@/lib/api/events';
import { getCategoriesApi } from '@/lib/api/catalog';
import { parseApiError } from '@/lib/api/auth';
import SearchBar from '@/components/events/SearchBar';
import EventGrid from '@/components/events/EventGrid';
import CategoryBadge, { getCategoryIcon } from '@/components/events/CategoryBadge';
import Button from '@/components/common/Button';
import EmptyState from '@/components/common/EmptyState';
import { formatDayMonth, formatPrice, formatTime } from '@/lib/format';
import { getEventCoverImage, getPublicEventHref } from '@/lib/events';

function EventGridSkeleton() {
  return (
    <div
      className="grid gap-6 md:grid-cols-2 xl:grid-cols-3"
      aria-busy="true"
      aria-label="Loading events"
    >
      {Array.from({ length: 6 }).map((_, index) => (
        <div key={index} className="border-line overflow-hidden rounded-xl border bg-white">
          <div className="bg-line/50 aspect-[1.65] animate-pulse" />
          <div className="space-y-3 p-5">
            <div className="bg-line/50 h-5 w-20 animate-pulse rounded-full" />
            <div className="bg-line/60 h-6 w-3/4 animate-pulse rounded" />
            <div className="bg-line/40 h-4 w-1/2 animate-pulse rounded" />
            <div className="bg-line/40 h-4 w-2/3 animate-pulse rounded" />
            <div className="border-line flex items-center justify-between border-t pt-4">
              <div className="bg-line/50 h-5 w-24 animate-pulse rounded" />
              <div className="bg-line/50 size-9 animate-pulse rounded-full" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function HomeEventsContent() {
  const [events, setEvents] = useState<Event[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [loadingCategories, setLoadingCategories] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const loadData = useCallback(() => {
    setReloadKey((prev) => prev + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadingEvents(true);
    setLoadingCategories(true);
    setEventsError(null);

    getEventsApi({ limit: 6, sort: 'recommended' })
      .then((data) => {
        if (!cancelled) {
          setEvents(data);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setEventsError(parseApiError(error).message);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingEvents(false);
        }
      });

    getCategoriesApi()
      .then((data) => {
        if (!cancelled) {
          setCategories(data);
        }
      })
      .catch(() => {
        // Categories section degrades gracefully if unavailable
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingCategories(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const spotlight = events[0] ?? null;
  const featured = events[1] ?? events[0] ?? null;

  return (
    <>
      <section className="page-container pt-8 lg:pt-12">
        <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-14">
          <div className="py-5 lg:py-12">
            <span className="border-brand/15 bg-mint text-brand mb-6 inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold tracking-wide">
              <span className="bg-brand size-1.5 rounded-full" />A CITY FULL OF POSSIBILITIES
            </span>
            <h1 className="max-w-xl text-[42px] leading-[1.12] font-extrabold tracking-[-2px] sm:text-[56px] lg:text-[64px]">
              Your next great
              <br className="hidden sm:block" /> night starts{' '}
              <span className="text-brand">here.</span>
            </h1>
            <p className="text-muted mt-6 max-w-md text-base leading-7 lg:text-lg">
              Live music. New discoveries. Your kind of people.
              <br className="hidden lg:block" /> Find the experiences that make Cairo yours.
            </p>
            <Link
              href="/events"
              className="group text-brand hover:text-brand-hover mt-7 inline-flex items-center gap-2 text-sm font-semibold transition-colors"
            >
              Find your next experience{' '}
              <ArrowUpRight className="size-5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </Link>
          </div>
          <div className="relative h-72 overflow-hidden rounded-2xl sm:h-96 lg:h-[425px]">
            {loadingEvents ? (
              <div
                className="bg-line/50 h-full w-full animate-pulse"
                aria-label="Loading spotlight event"
              />
            ) : spotlight ? (
              <Link
                href={getPublicEventHref(spotlight)}
                className="group relative block h-full w-full"
              >
                <Image
                  src={getEventCoverImage(spotlight)}
                  alt={`${spotlight.title} cover image`}
                  fill
                  priority
                  sizes="(max-width: 1023px) 100vw, 600px"
                  className="object-cover transition-transform duration-500 group-hover:scale-105"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/10 to-transparent" />
                <span className="absolute top-5 left-5 inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-xs font-semibold">
                  <Sparkles className="text-coral size-3.5" />A night to remember
                </span>
                <div className="absolute right-6 bottom-6 left-6 flex items-end justify-between gap-4 text-white">
                  <div>
                    <p className="mb-2 text-xs font-medium tracking-[2px] text-white/75">
                      IN THE SPOTLIGHT
                    </p>
                    <h2 className="text-3xl">{spotlight.title}</h2>
                    <p className="mt-2 flex items-center gap-2 text-sm text-white/80">
                      <MapPin className="size-4 shrink-0" />
                      {spotlight.venue?.name ?? 'Venue TBA'} ·{' '}
                      {formatDayMonth(spotlight.startsAt, true)}
                    </p>
                  </div>
                  <span
                    aria-hidden="true"
                    className="text-ink group-hover:bg-brand flex size-12 shrink-0 items-center justify-center rounded-full bg-white transition-colors group-hover:text-white"
                  >
                    <ArrowUpRight />
                  </span>
                </div>
              </Link>
            ) : (
              <Link href="/events" className="group relative block h-full w-full">
                <Image
                  src="/images/jazz.jpg"
                  alt="Live event atmosphere"
                  fill
                  priority
                  sizes="(max-width: 1023px) 100vw, 600px"
                  className="object-cover transition-transform duration-500 group-hover:scale-105"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
                <div className="absolute right-6 bottom-6 left-6 flex items-end justify-between gap-4 text-white">
                  <div>
                    <p className="mb-2 text-xs font-medium tracking-[2px] text-white/75">
                      DISCOVER CAIRO
                    </p>
                    <h2 className="text-3xl">Explore upcoming events</h2>
                    <p className="mt-2 text-sm text-white/80">
                      New concerts, workshops, and live nights added regularly.
                    </p>
                  </div>
                  <span
                    aria-hidden="true"
                    className="text-ink group-hover:bg-brand flex size-12 shrink-0 items-center justify-center rounded-full bg-white transition-colors group-hover:text-white"
                  >
                    <ArrowUpRight />
                  </span>
                </div>
              </Link>
            )}
          </div>
        </div>
        <div className="border-line shadow-card relative z-20 mt-7 rounded-xl border bg-white p-5 lg:mt-8 lg:p-6">
          <h2 className="mb-4 text-lg">What are you into?</h2>
          <SearchBar />
        </div>
      </section>

      {(loadingCategories || categories.length > 0) && (
        <section className="page-container py-12 lg:py-16">
          <div className="mb-6 flex items-center justify-between">
            <h2 className="text-2xl sm:text-[28px]">Follow your curiosity</h2>
            <span className="text-muted hidden text-sm sm:block">
              There’s something for everyone.
            </span>
          </div>
          {loadingCategories ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
              {Array.from({ length: 5 }).map((_, index) => (
                <div
                  key={index}
                  className="border-line h-[74px] animate-pulse rounded-xl border bg-white"
                />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
              {categories.map((category) => {
                const Icon = getCategoryIcon(category);
                return (
                  <Link
                    key={category.id}
                    href={`/events?category=${encodeURIComponent(category.slug)}`}
                    className="group border-line hover:border-brand/40 hover:bg-mint flex items-center gap-4 rounded-xl border bg-white px-5 py-6 transition"
                  >
                    <Icon className="text-brand size-6 shrink-0 transition group-hover:-rotate-6" />
                    <span className="truncate text-sm font-semibold">{category.name}</span>
                    <ArrowUpRight className="text-muted group-hover:text-brand ml-auto hidden size-4 shrink-0 transition-colors lg:block" />
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      )}

      {featured && !loadingEvents && (
        <section className="page-container pb-14">
          <div className="border-line overflow-hidden rounded-xl border bg-white p-4 md:p-5">
            <div className="grid items-center gap-6 md:grid-cols-[280px_1fr_auto]">
              <Link
                href={getPublicEventHref(featured)}
                aria-label={`View ${featured.title}`}
                className="group relative block h-52 overflow-hidden rounded-lg"
              >
                <Image
                  src={getEventCoverImage(featured)}
                  alt=""
                  fill
                  sizes="400px"
                  className="object-cover transition-transform duration-500 group-hover:scale-105"
                />
                <span className="text-coral absolute top-3 left-3 rounded-md bg-white px-3 py-1 text-xs font-semibold">
                  Featured pick
                </span>
              </Link>
              <div>
                <CategoryBadge category={featured.category} />
                <h2 className="mt-3 mb-4 text-3xl">
                  <Link
                    href={getPublicEventHref(featured)}
                    className="hover:text-brand transition-colors"
                  >
                    {featured.title}
                  </Link>
                </h2>
                <p className="text-muted mb-3 line-clamp-2 max-w-md text-sm leading-6">
                  {featured.description ||
                    'Reserve your favorite seats early and experience a live night to remember.'}
                </p>
                <div className="text-muted flex flex-wrap gap-4 text-sm">
                  <span className="flex items-center gap-2">
                    <CalendarDays className="size-4" />
                    {formatDayMonth(featured.startsAt)}
                  </span>
                  <span className="flex items-center gap-2">
                    <Clock3 className="size-4" />
                    {formatTime(featured.startsAt)}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-5 md:flex-col md:items-end">
                <p className="text-muted text-sm">
                  From{' '}
                  <strong className="text-ink block text-2xl">
                    {formatPrice(featured.minPrice)}
                  </strong>
                </p>
                <Link href={getPublicEventHref(featured, '/seats')} className="primary-link">
                  Find your seats <ArrowRight className="size-4" />
                </Link>
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="page-container pb-16">
        <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-brand mb-2 text-xs font-semibold tracking-[2px]">
              MAKE SOME MEMORIES
            </p>
            <h2 className="text-3xl">Coming up next</h2>
          </div>
          <Link
            href="/events"
            className="group text-brand hover:text-brand-hover inline-flex items-center gap-2 text-sm font-semibold transition-colors"
          >
            View all events{' '}
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>

        {loadingEvents ? (
          <EventGridSkeleton />
        ) : eventsError ? (
          <div
            role="alert"
            className="border-danger/30 bg-danger/5 flex flex-col items-center rounded-xl border p-8 text-center"
          >
            <AlertCircle className="text-danger mb-3 size-8" />
            <h3 className="text-lg font-semibold">Could not load events</h3>
            <p className="text-muted mt-1 max-w-md text-sm">{eventsError}</p>
            <Button variant="secondary" onClick={loadData} className="mt-5">
              <RefreshCw className="size-4" />
              Try again
            </Button>
          </div>
        ) : events.length > 0 ? (
          <EventGrid events={events} />
        ) : (
          <EmptyState
            title="No published events yet"
            description="Check back soon or create the first event from your organizer dashboard."
            href="/dashboard/events/new"
            label="Create an event"
          />
        )}
      </section>

      <section className="page-container pb-16">
        <div className="bg-brand relative flex flex-col items-start justify-between gap-6 overflow-hidden rounded-xl px-7 py-10 text-white md:flex-row md:items-center md:px-12">
          <div className="pointer-events-none absolute -top-28 -right-14 size-80 rounded-full border-[50px] border-white/5" />
          <div className="relative">
            <p className="mb-3 text-xs font-medium tracking-[2px] text-white/65">
              FOR THE PEOPLE WHO MAKE IT HAPPEN
            </p>
            <h2 className="text-3xl sm:text-4xl">Bring people together.</h2>
            <p className="mt-3 text-sm text-white/75">
              Your idea. Your community. One unforgettable experience.
            </p>
          </div>
          <Link
            href="/dashboard/events/new"
            className="group text-brand hover:bg-mint hover:text-brand-hover relative inline-flex min-h-12 shrink-0 items-center gap-3 rounded-lg bg-white px-6 py-3 text-sm font-semibold transition-colors"
          >
            Create your first event{' '}
            <ArrowUpRight className="text-coral size-5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </Link>
        </div>
      </section>
    </>
  );
}
