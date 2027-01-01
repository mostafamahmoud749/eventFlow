'use client';

import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertCircle, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import type { Category, Event, EventQueryParams, EventSort, Venue } from '@/types';
import { getEventsApi } from '@/lib/api/events';
import { getCategoriesApi, getVenuesApi } from '@/lib/api/catalog';
import { parseApiError } from '@/lib/api/auth';
import { getCategoryIcon } from '@/components/events/CategoryBadge';
import { PreferencesContext } from '@/components/common/PreferencesProvider';
import EventGrid from '@/components/events/EventGrid';
import Button from '@/components/common/Button';
import EmptyState from '@/components/common/EmptyState';
import Select from '@/components/common/Select';
import { getCairoDateBounds } from '@/lib/events';
import { formatPrice } from '@/lib/format';

const PAGE_SIZE = 12;
const MAX_PRICE_CEILING = 10_000;
const VALID_SORTS: readonly EventSort[] = ['recommended', 'date', 'price-low', 'price-high'];
const DEFAULT_CITIES = ['Cairo', 'Giza', 'Alexandria'];
const DEFAULT_AREAS = ['Downtown', 'Zamalek', 'Maadi', 'Nasr City', 'New Cairo'];

function isValidSort(value: string): value is EventSort {
  return (VALID_SORTS as readonly string[]).includes(value);
}

function ResultsSkeleton() {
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

export default function ExploreEvents() {
  const params = useSearchParams();
  const router = useRouter();
  const { preferences } = useContext(PreferencesContext);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [venues, setVenues] = useState<Venue[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const search = params.get('search') || '';
  const category = params.get('category') || 'All';
  const date = params.get('date') || 'all';
  const city = params.get('city') || '';
  const area = params.get('area') || 'all';
  const rawSort = params.get('sort') || 'recommended';
  const sort: EventSort = isValidSort(rawSort) ? rawSort : 'recommended';
  const rawPrice = params.get('price');
  const parsedPrice = rawPrice !== null && rawPrice !== '' ? Number(rawPrice) : MAX_PRICE_CEILING;
  const maxPrice = Number.isFinite(parsedPrice)
    ? Math.min(MAX_PRICE_CEILING, Math.max(0, parsedPrice))
    : MAX_PRICE_CEILING;
  const accessible = params.get('accessible') === 'true';
  const savedOnly = params.get('saved') === 'true';

  const [searchInput, setSearchInput] = useState(search);
  const [priceInput, setPriceInput] = useState(maxPrice);

  useEffect(() => {
    setSearchInput(search);
  }, [search]);

  useEffect(() => {
    setPriceInput(maxPrice);
  }, [maxPrice]);

  const updateFilter = useCallback(
    (key: string, value: string) => {
      const next = new URLSearchParams(params.toString());
      if (value && value !== 'all' && value !== 'All' && value !== 'false') {
        next.set(key, value);
      } else {
        next.delete(key);
      }
      const queryString = next.toString();
      router.replace(queryString ? `/events?${queryString}` : '/events', { scroll: false });
    },
    [params, router],
  );

  // Debounce search query updates to avoid firing an API call on every keystroke.
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === search.trim()) return;

    const timer = window.setTimeout(() => {
      updateFilter('search', trimmed);
    }, 250);

    return () => window.clearTimeout(timer);
  }, [searchInput, search, updateFilter]);

  // Debounce price slider changes.
  useEffect(() => {
    if (priceInput === maxPrice) return;

    const timer = window.setTimeout(() => {
      updateFilter('price', priceInput >= MAX_PRICE_CEILING ? '' : String(priceInput));
    }, 150);

    return () => window.clearTimeout(timer);
  }, [priceInput, maxPrice, updateFilter]);

  // Load categories and venues once for dynamic filter options.
  useEffect(() => {
    let cancelled = false;

    getCategoriesApi()
      .then((list) => {
        if (!cancelled) setCategories(list);
      })
      .catch(() => {});

    getVenuesApi()
      .then((list) => {
        if (!cancelled) setVenues(list);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  const cityOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_CITIES);
    for (const venue of venues) {
      if (venue.city?.trim()) set.add(venue.city.trim());
    }
    if (city.trim()) set.add(city.trim());
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [venues, city]);

  const areaOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_AREAS);
    for (const venue of venues) {
      if (venue.area?.trim()) set.add(venue.area.trim());
    }
    if (area && area !== 'all') set.add(area);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [venues, area]);

  const queryParams = useMemo<EventQueryParams>(() => {
    const { from, to } = getCairoDateBounds(date);
    return {
      ...(search.trim() && { search: search.trim() }),
      ...(category !== 'All' && { category }),
      ...(from && { from }),
      ...(to && { to }),
      ...(maxPrice < MAX_PRICE_CEILING && { maxPrice }),
      ...(city.trim() && { city: city.trim() }),
      ...(area !== 'all' && { area }),
      ...(accessible && { accessible: true }),
      sort,
      limit: PAGE_SIZE,
    };
  }, [search, category, date, maxPrice, city, area, accessible, sort]);

  // Fetch page 1 whenever filters change or retry is triggered.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPage(1);

    getEventsApi({ ...queryParams, page: 1 })
      .then((result) => {
        if (!cancelled) {
          setEvents(result);
          setHasMore(result.length === PAGE_SIZE);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(parseApiError(err).message);
          setEvents([]);
          setHasMore(false);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [queryParams, reloadKey]);

  async function handleLoadMore() {
    if (loadingMore || !hasMore) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    setError(null);

    try {
      const more = await getEventsApi({ ...queryParams, page: nextPage });
      setEvents((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const unique = more.filter((item) => !seen.has(item.id));
        return [...prev, ...unique];
      });
      setPage(nextPage);
      setHasMore(more.length === PAGE_SIZE);
    } catch (err: unknown) {
      setError(parseApiError(err).message);
    } finally {
      setLoadingMore(false);
    }
  }

  const displayedEvents = useMemo(
    () =>
      savedOnly ? events.filter((event) => preferences.favorites.includes(event.id)) : events,
    [events, savedOnly, preferences.favorites],
  );

  function isCategorySelected(item: Category): boolean {
    const normalized = category.trim().toLowerCase();
    return normalized === item.slug.toLowerCase() || normalized === item.name.toLowerCase();
  }

  return (
    <div className="page-container py-10 lg:py-14">
      <p className="text-brand mb-3 text-xs font-semibold tracking-[2px]">GO OUT. GET INSPIRED.</p>
      <h1 className="text-4xl leading-tight lg:text-5xl">Find your next experience.</h1>
      <p className="text-muted mt-4">
        The best live experiences, all in one place. What will you do next?
      </p>

      <div className="border-line mt-8 grid gap-3 rounded-xl border bg-white p-3 sm:grid-cols-[1fr_auto] lg:grid-cols-[minmax(0,1fr)_176px_auto]">
        <label className="border-line bg-canvas/55 not-focus-within:hover:border-brand not-focus-within:hover:bg-canvas focus-within:border-brand focus-within:ring-brand/15 flex min-h-12 min-w-0 items-center gap-3 rounded-lg border px-3 transition-colors focus-within:bg-white focus-within:ring-2 sm:col-span-2 lg:col-span-1">
          <Search className="text-muted size-5 shrink-0" />
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label="Search events"
            placeholder="Search events, artists, or organizers"
            className="w-full min-w-0 bg-transparent py-3 text-sm outline-none focus-visible:outline-none"
          />
        </label>
        <Select
          ariaLabel="Event city"
          value={city}
          onChange={(val) => updateFilter('city', val)}
          triggerClassName="min-h-12"
          options={[
            { value: '', label: 'All cities' },
            ...cityOptions.map((item) => ({ value: item, label: item })),
          ]}
        />
        <Button
          onClick={() =>
            document
              .getElementById('event-results')
              ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }
        >
          <Search className="size-4" />
          Explore events
        </Button>
      </div>

      <div className="mt-6 mb-8 flex flex-wrap gap-2">
        <button
          aria-pressed={category === 'All'}
          onClick={() => updateFilter('category', 'All')}
          className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-5 py-2.5 text-sm font-medium transition ${category === 'All' ? 'border-brand bg-brand hover:bg-brand-hover text-white' : 'border-line hover:border-brand hover:text-brand bg-white'}`}
        >
          All
        </button>
        {categories.map((item) => {
          const Icon = getCategoryIcon(item);
          const active = isCategorySelected(item);
          return (
            <button
              key={item.id}
              aria-pressed={active}
              onClick={() => updateFilter('category', item.slug)}
              className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-5 py-2.5 text-sm font-medium transition ${active ? 'border-brand bg-brand hover:bg-brand-hover text-white' : 'border-line hover:border-brand hover:text-brand bg-white'}`}
            >
              <Icon className="size-4" />
              {item.name}
            </button>
          );
        })}
      </div>

      <div className="border-line border-t pt-8 lg:grid lg:grid-cols-[220px_1fr] lg:gap-8">
        <button
          onClick={() => setFiltersOpen(!filtersOpen)}
          aria-expanded={filtersOpen}
          className="secondary-link mb-5 w-full lg:hidden"
        >
          <SlidersHorizontal className="size-4" />
          {filtersOpen ? 'Hide filters' : 'Show filters'}
        </button>
        <aside
          aria-label="Event filters"
          className={`${filtersOpen ? 'block' : 'hidden'} border-line mb-6 self-start rounded-xl border bg-white p-5 lg:sticky lg:top-6 lg:block`}
        >
          <div className="mb-5 flex items-center justify-between">
            <h2 className="text-base">Filters</h2>
            <button
              onClick={() => router.replace('/events', { scroll: false })}
              className="text-brand hover:text-brand-hover text-xs font-medium underline underline-offset-4 transition-colors"
            >
              Clear all
            </button>
          </div>
          <div className="border-line border-t py-5">
            <fieldset className="min-w-0">
              <legend className="mb-3 text-sm font-semibold">When</legend>
              <div className="space-y-1">
                {[
                  { value: 'all', label: 'Any date' },
                  { value: 'weekend', label: 'This weekend' },
                  { value: 'week', label: 'Next 7 days' },
                  { value: 'month', label: 'This month' },
                ].map((option) => (
                  <label
                    key={option.value}
                    className="text-muted hover:text-ink flex min-h-9 cursor-pointer items-center gap-2.5 text-sm transition-colors"
                  >
                    <input
                      type="radio"
                      name="date"
                      value={option.value}
                      checked={date === option.value}
                      onChange={(e) => updateFilter('date', e.target.value)}
                      className="size-4 shrink-0"
                    />
                    {option.label}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
          <div className="border-line border-t py-5">
            <label htmlFor="max-price" className="mb-4 block text-sm font-semibold">
              {priceInput >= MAX_PRICE_CEILING
                ? 'Any price'
                : `Price up to ${formatPrice(priceInput)}`}
            </label>
            <input
              id="max-price"
              type="range"
              min="0"
              max={MAX_PRICE_CEILING}
              step="100"
              value={priceInput}
              onChange={(e) => setPriceInput(Number(e.target.value))}
              className="w-full"
            />
            <div className="text-muted mt-2 flex justify-between text-xs">
              <span>EGP 0</span>
              <span>Any</span>
            </div>
          </div>
          <div className="border-line border-t py-5">
            <label htmlFor="area" className="mb-3 block text-sm font-semibold">
              Neighborhood
            </label>
            <Select
              id="area"
              value={area}
              onChange={(val) => updateFilter('area', val)}
              options={[
                { value: 'all', label: 'All areas' },
                ...areaOptions.map((item) => ({ value: item, label: item })),
              ]}
            />
          </div>
          <div className="border-line space-y-4 border-t pt-5">
            <label className="text-muted hover:text-ink flex cursor-pointer items-center gap-2 text-sm transition-colors">
              <input
                type="checkbox"
                checked={accessible}
                onChange={(e) => updateFilter('accessible', String(e.target.checked))}
                className="size-4"
              />
              Wheelchair accessible
            </label>
            <label className="text-muted hover:text-ink flex cursor-pointer items-center gap-2 text-sm transition-colors">
              <input
                type="checkbox"
                checked={savedOnly}
                onChange={(e) => updateFilter('saved', String(e.target.checked))}
                className="size-4"
              />
              My saved events
            </label>
          </div>
        </aside>

        <section id="event-results" className="min-w-0 scroll-mt-5">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <p aria-live="polite" className="text-sm font-semibold">
              {loading
                ? 'Loading events…'
                : `${displayedEvents.length} ${displayedEvents.length === 1 ? 'event' : 'events'}${city ? ` in ${city}` : ''}`}
            </p>
            <div className="text-muted flex items-center gap-2 text-xs">
              <span>Sort by</span>
              <Select
                ariaLabel="Sort events by"
                value={sort}
                onChange={(val) => updateFilter('sort', val)}
                className="w-44"
                align="right"
                options={[
                  { value: 'recommended', label: 'Recommended' },
                  { value: 'date', label: 'Soonest first' },
                  { value: 'price-low', label: 'Price: low to high' },
                  { value: 'price-high', label: 'Price: high to low' },
                ]}
              />
            </div>
          </div>

          {loading ? (
            <ResultsSkeleton />
          ) : error && displayedEvents.length === 0 ? (
            <div
              role="alert"
              className="border-danger/30 bg-danger/5 flex flex-col items-center rounded-xl border p-8 text-center"
            >
              <AlertCircle className="text-danger mb-3 size-8" />
              <h2 className="text-lg font-semibold">Could not load events</h2>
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
          ) : displayedEvents.length > 0 ? (
            <>
              <EventGrid events={displayedEvents} />
              {error && (
                <p role="alert" className="text-danger mt-5 text-center text-sm">
                  {error}
                </p>
              )}
              {hasMore && !savedOnly && (
                <div className="mt-8 flex justify-center">
                  <Button variant="secondary" onClick={handleLoadMore} disabled={loadingMore}>
                    {loadingMore ? 'Loading more…' : 'Load more events'}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <EmptyState
                title="Your next plan is still out there"
                description="Try a different search, date, or category to find something you’ll love."
              />
              <Button
                variant="secondary"
                onClick={() => router.replace('/events')}
                className="mx-auto mt-5 flex"
              >
                <X className="size-4" />
                Clear filters
              </Button>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
