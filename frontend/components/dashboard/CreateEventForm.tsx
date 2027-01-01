'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  MapPin,
  Save,
} from 'lucide-react';
import type {
  Category,
  CreateEventRequest,
  Event,
  EventStatus,
  UpdateEventRequest,
  Venue,
} from '@/types';
import { createEventApi, publishEventApi, updateEventApi } from '@/lib/api/events';
import { getCategoriesApi, getVenuesApi } from '@/lib/api/catalog';
import { parseApiError } from '@/lib/api/auth';
import { useAuth } from '@/components/auth/AuthProvider';
import Button from '@/components/common/Button';
import CategoryBadge from '@/components/events/CategoryBadge';
import EventFormFields from '@/components/dashboard/EventFormFields';
import type { EventFormValues } from '@/components/dashboard/EventFormFields';
import {
  combineCairoDateTime,
  extractCairoDateAndTime,
  formatDate,
  formatPrice,
} from '@/lib/format';

const STEPS = ['Details', 'Date & venue', 'Seating', 'Review'];

const FIELD_STEP_MAP: Record<string, number> = {
  title: 0,
  categoryId: 0,
  description: 0,
  coverImageUrl: 0,
  date: 1,
  doors: 1,
  time: 1,
  endTime: 1,
  venueId: 1,
  accessible: 1,
  rows: 2,
  columns: 2,
  price: 2,
  vipPrice: 2,
};

function buildInitialValues(initialEvent?: Event): EventFormValues {
  if (!initialEvent) {
    return {
      title: '',
      description: '',
      coverImageUrl: '/images/jazz.jpg',
      categoryId: '',
      venueId: '',
      date: '',
      doors: '19:00',
      time: '19:30',
      endTime: '22:00',
      rows: 8,
      columns: 12,
      price: 450,
      vipPrice: 750,
      accessible: true,
    };
  }

  const start = extractCairoDateAndTime(initialEvent.startsAt);
  const doors = extractCairoDateAndTime(initialEvent.doorsAt);
  const end = extractCairoDateAndTime(initialEvent.endsAt);

  const standardTc = initialEvent.ticketClasses.find(
    (tc) => tc.name.trim().toLowerCase() === 'standard',
  );
  const vipTc = initialEvent.ticketClasses.find((tc) => tc.name.trim().toLowerCase() === 'vip');
  const standardPrice = standardTc?.price ?? initialEvent.minPrice;
  const vipPrice =
    vipTc?.price ??
    initialEvent.ticketClasses[initialEvent.ticketClasses.length - 1]?.price ??
    standardPrice;

  return {
    title: initialEvent.title,
    description: initialEvent.description ?? '',
    coverImageUrl: initialEvent.coverImageUrl ?? '',
    categoryId: initialEvent.categoryId ?? '',
    venueId: initialEvent.venueId ?? '',
    date: start.date,
    doors: doors.time,
    time: start.time,
    endTime: end.time,
    rows: initialEvent.rows,
    columns: initialEvent.columns,
    price: standardPrice,
    vipPrice,
    accessible: initialEvent.accessible,
  };
}

function getSafePreviewImage(url: string): string {
  const trimmed = url.trim();
  if (trimmed.startsWith('/') || /^https?:\/\/.+/.test(trimmed)) {
    return trimmed;
  }
  return '/images/jazz.jpg';
}

type CreateEventFormProps = { initialEvent?: Event };

export default function CreateEventForm({ initialEvent }: CreateEventFormProps) {
  const router = useRouter();
  const { user } = useAuth();

  const [step, setStep] = useState(0);
  const [form, setForm] = useState<EventFormValues>(() => buildInitialValues(initialEvent));
  const [eventId, setEventId] = useState<string | null>(initialEvent?.id ?? null);
  const [eventStatus, setEventStatus] = useState<EventStatus>(initialEvent?.status ?? 'DRAFT');
  const [categories, setCategories] = useState<Category[]>([]);
  const [venues, setVenues] = useState<Venue[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(false);

  const seatingLocked = eventStatus === 'PUBLISHED';

  useEffect(() => {
    let cancelled = false;
    setCatalogLoading(true);

    Promise.allSettled([getCategoriesApi(), getVenuesApi()])
      .then(([categoriesResult, venuesResult]) => {
        if (cancelled) return;
        if (categoriesResult.status === 'fulfilled') {
          setCategories(categoriesResult.value);
        }
        if (venuesResult.status === 'fulfilled') {
          setVenues(venuesResult.value);
        }
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  function clearFieldError(field: string) {
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }

  function applyApiError(error: unknown) {
    const parsed = parseApiError(error);
    const mappedFields: Record<string, string> = {};

    for (const [path, message] of Object.entries(parsed.fieldErrors)) {
      if (path === 'startsAt') {
        mappedFields[form.date ? 'time' : 'date'] = message;
      } else if (path === 'doorsAt') {
        mappedFields.doors = message;
      } else if (path === 'endsAt') {
        mappedFields.endTime = message;
      } else {
        mappedFields[path] = message;
      }
    }

    // Also map single-message business-rule 400 errors from publish/update endpoints.
    if (Object.keys(mappedFields).length === 0) {
      const lower = parsed.message.toLowerCase();
      if (lower.includes('vip price')) mappedFields.vipPrice = parsed.message;
      else if (lower.includes('venue')) mappedFields.venueId = parsed.message;
      else if (lower.includes('description')) mappedFields.description = parsed.message;
      else if (lower.includes('doors')) mappedFields.doors = parsed.message;
      else if (lower.includes('end time')) mappedFields.endTime = parsed.message;
      else if (lower.includes('start time')) mappedFields.date = parsed.message;
    }

    setErrors(mappedFields);
    setSubmitError(parsed.message);

    const earliestStep = Object.keys(mappedFields).reduce<number | null>((min, key) => {
      const fieldStep = FIELD_STEP_MAP[key];
      if (fieldStep === undefined) return min;
      return min === null ? fieldStep : Math.min(min, fieldStep);
    }, null);

    if (earliestStep !== null) {
      setStep(earliestStep);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function buildCreatePayload(): CreateEventRequest | null {
    if (!form.date || !form.time) {
      setErrors({
        ...(!form.date ? { date: 'Choose an event date.' } : {}),
        ...(!form.time ? { time: 'Choose a start time.' } : {}),
      });
      setStep(1);
      return null;
    }

    const description = form.description.trim();
    const coverImageUrl = form.coverImageUrl.trim();

    return {
      title: form.title.trim(),
      ...(description && { description }),
      ...(coverImageUrl && { coverImageUrl }),
      ...(form.doors && { doorsAt: combineCairoDateTime(form.date, form.doors) }),
      startsAt: combineCairoDateTime(form.date, form.time),
      ...(form.endTime && { endsAt: combineCairoDateTime(form.date, form.endTime) }),
      rows: Number.isFinite(form.rows) ? form.rows : 0,
      columns: Number.isFinite(form.columns) ? form.columns : 0,
      price: Number.isFinite(form.price) ? form.price : 0,
      vipPrice: Number.isFinite(form.vipPrice) ? form.vipPrice : 0,
      accessible: form.accessible,
      ...(form.categoryId && { categoryId: form.categoryId }),
      ...(form.venueId && { venueId: form.venueId }),
    };
  }

  function buildUpdatePayload(): UpdateEventRequest | null {
    if (!form.date || !form.time) {
      setErrors({
        ...(!form.date ? { date: 'Choose an event date.' } : {}),
        ...(!form.time ? { time: 'Choose a start time.' } : {}),
      });
      setStep(1);
      return null;
    }

    const description = form.description.trim();
    const coverImageUrl = form.coverImageUrl.trim();

    return {
      title: form.title.trim(),
      description: description || null,
      coverImageUrl: coverImageUrl || null,
      doorsAt: form.doors ? combineCairoDateTime(form.date, form.doors) : null,
      startsAt: combineCairoDateTime(form.date, form.time),
      endsAt: form.endTime ? combineCairoDateTime(form.date, form.endTime) : null,
      accessible: form.accessible,
      categoryId: form.categoryId || null,
      venueId: form.venueId || null,
      ...(!seatingLocked && {
        rows: Number.isFinite(form.rows) ? form.rows : 0,
        columns: Number.isFinite(form.columns) ? form.columns : 0,
        price: Number.isFinite(form.price) ? form.price : 0,
        vipPrice: Number.isFinite(form.vipPrice) ? form.vipPrice : 0,
      }),
    };
  }

  async function persistEvent(): Promise<Event | null> {
    if (eventId) {
      const payload = buildUpdatePayload();
      if (!payload) return null;
      const updated = await updateEventApi(eventId, payload);
      setEventStatus(updated.status);
      return updated;
    }

    const payload = buildCreatePayload();
    if (!payload) return null;
    const created = await createEventApi(payload);
    setEventId(created.id);
    setEventStatus(created.status);
    return created;
  }

  async function handleSave(redirectAfter = false) {
    if (submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    setSavedMessage(null);
    setErrors({});

    try {
      const saved = await persistEvent();
      if (!saved) return;

      if (redirectAfter) {
        router.push('/dashboard/events');
        return;
      }
      setSavedMessage(saved.status === 'PUBLISHED' ? 'Changes saved.' : 'Draft saved.');
    } catch (err: unknown) {
      applyApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleContinue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);

    if (step < 3) {
      if (step === 0 && form.title.trim().length < 3) {
        setErrors({ title: 'Event title must be at least 3 characters.' });
        return;
      }
      if (step === 1 && (!form.date || !form.time)) {
        setErrors({
          ...(!form.date ? { date: 'Choose an event date.' } : {}),
          ...(!form.time ? { time: 'Choose a start time.' } : {}),
        });
        return;
      }
      setErrors({});
      setStep(step + 1);
      setReviewed(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (!reviewed) {
      setErrors({ reviewed: 'Please confirm that you have reviewed the event details.' });
      return;
    }

    if (submitting) return;
    setSubmitting(true);
    setSavedMessage(null);
    setErrors({});

    try {
      const saved = await persistEvent();
      if (!saved) return;

      let finalEvent = saved;
      if (saved.status === 'DRAFT') {
        finalEvent = await publishEventApi(saved.id);
        setEventStatus(finalEvent.status);
      }

      router.push(`/dashboard/events/manage?id=${encodeURIComponent(finalEvent.id)}&created=true`);
    } catch (err: unknown) {
      applyApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  const selectedCategory = categories.find((item) => item.id === form.categoryId) ?? null;
  const selectedVenue = venues.find((item) => item.id === form.venueId) ?? null;
  const previewImage = getSafePreviewImage(form.coverImageUrl);
  const organizerName = user?.name || 'Organizer';

  return (
    <>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl">{initialEvent ? 'Edit your event' : 'Create an event'}</h1>
          <p className="text-muted mt-3 text-sm">A few details. A whole lot of possibility.</p>
        </div>
        <Button
          variant="secondary"
          disabled={submitting}
          onClick={() => {
            void handleSave(true);
          }}
        >
          <Save className="size-4" />
          Save and exit
        </Button>
      </div>

      <ol className="border-line mb-8 flex justify-between gap-2 rounded-xl border bg-white p-4 sm:p-5">
        {STEPS.map((label, index) => (
          <li
            key={label}
            className="flex items-center"
            aria-current={index === step ? 'step' : undefined}
          >
            <button
              type="button"
              onClick={() => {
                setStep(index);
                setSubmitError(null);
              }}
              className={`group flex items-center gap-2 rounded-lg px-2 py-1 text-xs font-medium transition-colors sm:gap-3 sm:text-sm ${index <= step ? 'text-brand hover:text-brand-hover' : 'text-muted hover:text-brand'}`}
            >
              <span
                className={`flex size-8 shrink-0 items-center justify-center rounded-full transition-colors ${index <= step ? 'bg-brand group-hover:bg-brand-hover text-white' : 'border-line bg-canvas group-hover:border-brand border'}`}
              >
                {index < step ? <Check className="size-4" /> : index + 1}
              </span>
              <span className="hidden sm:block">{label}</span>
            </button>
          </li>
        ))}
      </ol>

      {submitError && (
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 text-danger mb-6 rounded-xl border p-4 text-sm"
        >
          <p className="flex items-center gap-2 font-semibold">
            <AlertCircle className="size-4 shrink-0" />
            {submitError}
          </p>
          {Object.values(errors).length > 0 && (
            <ul className="mt-2 list-disc space-y-1 pl-6 text-xs">
              {Object.entries(errors).map(([field, message]) => (
                <li key={field}>{message}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <form
        noValidate
        onSubmit={handleContinue}
        onChange={() => {
          setSavedMessage(null);
        }}
      >
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
          <div className="border-line min-w-0 rounded-xl border bg-white p-6 sm:p-8">
            <EventFormFields
              step={step}
              form={form}
              setForm={setForm}
              errors={errors}
              categories={categories}
              venues={venues}
              catalogLoading={catalogLoading}
              seatingLocked={seatingLocked}
              organizerName={organizerName}
              onClearFieldError={clearFieldError}
            />
            {step === 3 && (
              <div className="border-line mt-7 border-t pt-5">
                <label className="flex items-start gap-3 text-sm leading-6">
                  <input
                    type="checkbox"
                    checked={reviewed}
                    onChange={(e) => {
                      setReviewed(e.target.checked);
                      clearFieldError('reviewed');
                    }}
                    className="mt-1 size-4 shrink-0"
                  />
                  {eventStatus === 'PUBLISHED'
                    ? 'I’ve reviewed my updates and want to save them to this live event.'
                    : 'I’ve reviewed the details and ticket prices. Publish this event live on EventFlow.'}
                </label>
                {errors.reviewed && (
                  <p role="alert" className="text-danger mt-2 text-sm">
                    {errors.reviewed}
                  </p>
                )}
              </div>
            )}
          </div>

          <aside className="border-line min-w-0 rounded-xl border bg-white p-5 xl:sticky xl:top-6">
            <p className="mb-4 text-sm font-semibold">Your event, at a glance</p>
            <div className="relative mb-4 h-40 overflow-hidden rounded-lg">
              <Image
                src={previewImage}
                alt="Cover image preview"
                fill
                sizes="400px"
                className="object-cover"
              />
            </div>
            <CategoryBadge category={selectedCategory} />
            <h2 className="mt-3 mb-4 text-xl">{form.title || 'Your next great event'}</h2>
            <p className="text-muted mb-3 flex items-center gap-2 text-xs">
              <CalendarDays className="size-4 shrink-0" />
              {form.date ? formatDate(form.date, true) : 'Pick the perfect day'}
            </p>
            <p className="text-muted flex items-center gap-2 text-xs">
              <MapPin className="size-4 shrink-0" />
              {selectedVenue?.name || 'Find the right place'}
            </p>
            <div className="border-line mt-5 flex flex-wrap gap-2 border-t pt-4">
              <span className="bg-mint text-brand rounded px-2 py-1 text-xs font-medium">
                Standard {formatPrice(Number.isFinite(form.price) ? form.price : 0)}
              </span>
              <span className="bg-coral/15 rounded px-2 py-1 text-xs font-medium text-[#8f3926]">
                VIP {formatPrice(Number.isFinite(form.vipPrice) ? form.vipPrice : 0)}
              </span>
            </div>
            <p className="text-muted mt-5 text-xs leading-5">
              This preview updates live as you fill in your event details.
            </p>
          </aside>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <Button
            variant="secondary"
            disabled={step === 0 || submitting}
            onClick={() => {
              setStep(step - 1);
              setSubmitError(null);
            }}
          >
            <ArrowLeft className="size-4" />
            Back
          </Button>
          <div className="flex flex-wrap items-center gap-3">
            {savedMessage && (
              <span role="status" className="text-brand flex items-center gap-1 text-xs">
                <CheckCircle2 className="size-4" />
                {savedMessage}
              </span>
            )}
            <Button
              variant="secondary"
              disabled={submitting}
              onClick={() => {
                void handleSave(false);
              }}
            >
              <Save className="size-4" />
              {submitting ? 'Saving…' : eventStatus === 'PUBLISHED' ? 'Save changes' : 'Save draft'}
            </Button>
            <Button type="submit" disabled={submitting}>
              {step === 3
                ? submitting
                  ? 'Publishing…'
                  : eventStatus === 'PUBLISHED'
                    ? 'Save changes'
                    : 'Publish event'
                : 'Continue'}
              {step === 3 ? <Check className="size-4" /> : <ArrowRight className="size-4" />}
            </Button>
          </div>
        </div>
      </form>
    </>
  );
}
