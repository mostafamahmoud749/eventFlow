import Image from 'next/image';
import type { Dispatch, SetStateAction } from 'react';
import { CheckCircle2, Info, Users } from 'lucide-react';
import Input from '@/components/common/Input';
import Select from '@/components/common/Select';
import type { Category, Venue } from '@/types';
import { formatDate, formatPrice, formatTime } from '@/lib/format';

export type EventFormValues = {
  title: string;
  description: string;
  coverImageUrl: string;
  categoryId: string;
  venueId: string;
  date: string;
  doors: string;
  time: string;
  endTime: string;
  rows: number;
  columns: number;
  price: number;
  vipPrice: number;
  accessible: boolean;
};

export const COVER_IMAGE_PRESETS = [
  { label: 'Jazz', url: '/images/jazz.jpg' },
  { label: 'Music', url: '/images/music.jpg' },
  { label: 'Sports', url: '/images/sports.jpg' },
  { label: 'Arts', url: '/images/art.jpg' },
  { label: 'Theatre', url: '/images/theatre.jpg' },
  { label: 'Workshop', url: '/images/pottery.jpg' },
];

type EventFormFieldsProps = {
  step: number;
  form: EventFormValues;
  setForm: Dispatch<SetStateAction<EventFormValues>>;
  errors: Record<string, string>;
  categories: Category[];
  venues: Venue[];
  catalogLoading: boolean;
  seatingLocked: boolean;
  organizerName: string;
  onClearFieldError: (field: string) => void;
};

export default function EventFormFields({
  step,
  form,
  setForm,
  errors,
  categories,
  venues,
  catalogLoading,
  seatingLocked,
  organizerName,
  onClearFieldError,
}: EventFormFieldsProps) {
  function updateField<K extends keyof EventFormValues>(field: K, value: EventFormValues[K]) {
    onClearFieldError(field);
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  const selectedVenue = venues.find((venue) => venue.id === form.venueId) ?? null;
  const rawCover = form.coverImageUrl.trim();
  const previewImage =
    rawCover.startsWith('/') || /^https?:\/\/.+/.test(rawCover) ? rawCover : '/images/jazz.jpg';

  if (step === 0)
    return (
      <div className="space-y-5">
        <h2 className="mb-6 text-2xl">Start with the good stuff.</h2>
        <Input
          label="Event name"
          name="title"
          placeholder="Give your event a memorable name"
          value={form.title}
          error={errors.title}
          onChange={(e) => updateField('title', e.target.value)}
          required
        />
        <div>
          <label htmlFor="categoryId" className="mb-2 block text-sm font-medium">
            Category
          </label>
          <Select
            id="categoryId"
            name="categoryId"
            disabled={catalogLoading}
            value={form.categoryId}
            ariaInvalid={!!errors.categoryId}
            ariaDescribedBy={errors.categoryId ? 'categoryId-error' : undefined}
            onChange={(value) => updateField('categoryId', value)}
            options={[
              {
                value: '',
                label: catalogLoading ? 'Loading categories…' : 'Select a category (optional)',
              },
              ...categories.map((category) => ({
                value: category.id,
                label: category.name,
              })),
            ]}
          />
          {errors.categoryId && (
            <p id="categoryId-error" role="alert" className="text-danger mt-1 text-sm">
              {errors.categoryId}
            </p>
          )}
        </div>
        <div>
          <label htmlFor="description" className="mb-2 block text-sm font-medium">
            Tell people what to expect
          </label>
          <textarea
            id="description"
            name="description"
            rows={5}
            placeholder="The atmosphere, the experience, the reason they’ll want to be there… (at least 20 characters to publish)"
            className="field resize-y"
            value={form.description}
            onChange={(e) => updateField('description', e.target.value)}
            aria-invalid={!!errors.description}
            aria-describedby={errors.description ? 'description-error' : undefined}
          />
          {errors.description && (
            <p id="description-error" role="alert" className="text-danger mt-1 text-sm">
              {errors.description}
            </p>
          )}
        </div>
        <div className="space-y-3">
          <Input
            label="Cover image URL"
            name="coverImageUrl"
            placeholder="https://example.com/cover.jpg or /images/jazz.jpg"
            value={form.coverImageUrl}
            error={errors.coverImageUrl}
            onChange={(e) => updateField('coverImageUrl', e.target.value)}
          />
          <div>
            <p className="text-muted mb-2 text-xs">Or choose a preset cover:</p>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {COVER_IMAGE_PRESETS.map((preset) => {
                const active = form.coverImageUrl === preset.url;
                return (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => updateField('coverImageUrl', preset.url)}
                    className={`group relative overflow-hidden rounded-lg border text-left transition ${
                      active
                        ? 'border-brand ring-brand/25 ring-2'
                        : 'border-line hover:border-brand'
                    }`}
                  >
                    <div className="relative h-14 w-full overflow-hidden">
                      <Image
                        src={preset.url}
                        alt={preset.label}
                        fill
                        sizes="120px"
                        className="object-cover transition-transform duration-300 group-hover:scale-105"
                      />
                    </div>
                    <span className="group-hover:text-brand block truncate bg-white px-1.5 py-1 text-center text-[11px] font-medium transition-colors">
                      {preset.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );

  if (step === 1)
    return (
      <div className="space-y-5">
        <h2 className="mb-6 text-2xl">A time and a place.</h2>
        <Input
          label="Event date"
          name="date"
          type="date"
          value={form.date}
          error={errors.date}
          onChange={(e) => updateField('date', e.target.value)}
          required
        />
        <div className="grid gap-4 sm:grid-cols-3">
          <Input
            label="Doors open (optional)"
            name="doors"
            type="time"
            value={form.doors}
            error={errors.doors}
            onChange={(e) => updateField('doors', e.target.value)}
          />
          <Input
            label="Starts at"
            name="time"
            type="time"
            value={form.time}
            error={errors.time}
            onChange={(e) => updateField('time', e.target.value)}
            required
          />
          <Input
            label="Ends at (optional)"
            name="endTime"
            type="time"
            value={form.endTime}
            error={errors.endTime}
            onChange={(e) => updateField('endTime', e.target.value)}
          />
        </div>
        <p className="text-muted flex items-center gap-2 text-xs">
          <Info className="size-4 shrink-0" />
          All times are converted to ISO 8601 timestamps in Africa/Cairo timezone.
        </p>
        <div>
          <label htmlFor="venueId" className="mb-2 block text-sm font-medium">
            Venue
          </label>
          <Select
            id="venueId"
            name="venueId"
            disabled={catalogLoading}
            value={form.venueId}
            ariaInvalid={!!errors.venueId}
            ariaDescribedBy={errors.venueId ? 'venueId-error' : undefined}
            onChange={(value) => updateField('venueId', value)}
            options={[
              {
                value: '',
                label: catalogLoading ? 'Loading venues…' : 'Select a venue (required to publish)',
              },
              ...venues.map((venue) => ({
                value: venue.id,
                label: `${venue.name}${venue.area ? ` — ${venue.area}, ${venue.city}` : ` — ${venue.city}`}`,
              })),
            ]}
          />
          {errors.venueId && (
            <p id="venueId-error" role="alert" className="text-danger mt-1 text-sm">
              {errors.venueId}
            </p>
          )}
          {!catalogLoading && venues.length === 0 && (
            <p className="text-muted mt-1 text-xs">
              No venues found yet. You can save as a draft now and assign a venue before publishing.
            </p>
          )}
        </div>
        <label className="flex items-center gap-3 pt-2 text-sm">
          <input
            type="checkbox"
            checked={form.accessible}
            onChange={(e) => updateField('accessible', e.target.checked)}
            className="size-4"
          />
          This venue is wheelchair accessible
        </label>
      </div>
    );

  if (step === 2)
    return (
      <div className="space-y-6">
        <div>
          <h2 className="text-2xl">A seat for everyone.</h2>
          <p className="text-muted mt-3 text-sm leading-6">
            A theatre layout with a center aisle. Rows A and B are VIP; all remaining rows are
            Standard. Your venue seat grid is automatically generated from these dimensions.
          </p>
        </div>
        {seatingLocked && (
          <p className="text-amber rounded-lg bg-amber-50 p-3 text-xs leading-5">
            This event is already published, so its seating layout and ticket prices cannot be
            changed.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label="Number of rows (3–26)"
            name="rows"
            type="number"
            min="3"
            max="26"
            step="1"
            value={Number.isNaN(form.rows) ? '' : form.rows}
            error={errors.rows}
            disabled={seatingLocked}
            onChange={(e) =>
              updateField('rows', e.target.value === '' ? Number.NaN : Number(e.target.value))
            }
          />
          <Input
            label="Seats per row (2–20)"
            name="columns"
            type="number"
            min="2"
            max="20"
            step="1"
            value={Number.isNaN(form.columns) ? '' : form.columns}
            error={errors.columns}
            disabled={seatingLocked}
            onChange={(e) =>
              updateField('columns', e.target.value === '' ? Number.NaN : Number(e.target.value))
            }
          />
          <Input
            label="Standard ticket (EGP)"
            name="price"
            type="number"
            min="1"
            max="10000"
            step="0.01"
            value={Number.isNaN(form.price) ? '' : form.price}
            error={errors.price}
            disabled={seatingLocked}
            onChange={(e) =>
              updateField('price', e.target.value === '' ? Number.NaN : Number(e.target.value))
            }
          />
          <Input
            label="VIP ticket (EGP)"
            name="vipPrice"
            type="number"
            min="1"
            max="10000"
            step="0.01"
            value={Number.isNaN(form.vipPrice) ? '' : form.vipPrice}
            error={errors.vipPrice}
            disabled={seatingLocked}
            onChange={(e) =>
              updateField('vipPrice', e.target.value === '' ? Number.NaN : Number(e.target.value))
            }
          />
        </div>
        <div className="bg-canvas overflow-x-auto rounded-xl p-5">
          <div className="mx-auto w-max">
            <div className="bg-brand/15 text-brand mb-5 rounded-t-[50%] py-2 text-center text-[10px] font-semibold tracking-widest">
              STAGE
            </div>
            {Array.from(
              { length: Math.min(26, Math.max(0, Number.isFinite(form.rows) ? form.rows : 0)) },
              (_, row) => (
                <div key={row} className="mb-1.5 flex items-center gap-1">
                  <span className="text-muted mr-1 w-4 text-[10px]">
                    {String.fromCharCode(65 + row)}
                  </span>
                  {Array.from(
                    {
                      length: Math.min(
                        20,
                        Math.max(0, Number.isFinite(form.columns) ? form.columns : 0),
                      ),
                    },
                    (_, column) => (
                      <span
                        key={column}
                        className={`flex size-5 items-center justify-center rounded text-[9px] ${row < 2 ? 'bg-coral/25 text-[#8f3926]' : 'bg-brand/15 text-brand'} ${column === Math.ceil(form.columns / 2) ? 'ml-3' : ''}`}
                      >
                        {column + 1}
                      </span>
                    ),
                  )}
                </div>
              ),
            )}
          </div>
        </div>
        <div className="bg-mint text-brand flex items-center justify-between rounded-lg p-4 text-sm">
          <span className="flex items-center gap-2">
            <Users className="size-4" />
            Total capacity
          </span>
          <strong>
            {Number.isFinite(form.rows) && Number.isFinite(form.columns)
              ? Math.max(0, form.rows * form.columns)
              : 0}{' '}
            seats
          </strong>
        </div>
        <p className="text-muted text-xs">
          VIP: {Number.isFinite(form.columns) ? Math.max(0, 2 * form.columns) : 0} seats · Standard:{' '}
          {Number.isFinite(form.rows) && Number.isFinite(form.columns)
            ? Math.max(0, (form.rows - 2) * form.columns)
            : 0}{' '}
          seats
        </p>
      </div>
    );

  return (
    <div>
      <h2 className="mb-3 text-2xl">Ready for your big moment?</h2>
      <p className="text-muted mb-6 text-sm leading-6">
        Review your event details below. Saving keeps your progress as a draft, and publishing
        makes it live to attendees immediately.
      </p>
      <div className="relative mb-5 h-52 overflow-hidden rounded-xl">
        <Image
          src={previewImage}
          alt="Your event cover preview"
          fill
          sizes="600px"
          className="object-cover"
        />
      </div>
      <h3 className="text-2xl">{form.title || 'Untitled event'}</h3>
      <p className="text-muted mt-3 mb-5 text-sm leading-6 whitespace-pre-line">
        {form.description || 'No description added yet.'}
      </p>
      <div className="border-line space-y-4 border-t pt-5">
        {[
          {
            label: 'Date & time',
            value:
              form.date && form.time
                ? `${formatDate(form.date, true)} · ${formatTime(form.time)} (Africa/Cairo)`
                : 'Not set',
          },
          {
            label: 'Venue',
            value: selectedVenue
              ? `${selectedVenue.name}${selectedVenue.area ? `, ${selectedVenue.area}` : ''}, ${selectedVenue.city}`
              : 'No venue selected (required to publish)',
          },
          {
            label: 'Standard seats',
            value: `${Math.max(0, form.rows - 2) * form.columns} × ${formatPrice(Number.isFinite(form.price) ? form.price : 0)}`,
          },
          {
            label: 'VIP seats',
            value: `${Math.max(0, 2 * form.columns)} × ${formatPrice(Number.isFinite(form.vipPrice) ? form.vipPrice : 0)}`,
          },
          { label: 'Organizer', value: organizerName },
        ].map((item) => (
          <div key={item.label} className="flex items-start gap-3">
            <CheckCircle2 className="text-brand mt-0.5 size-4 shrink-0" />
            <div>
              <p className="text-sm font-semibold">{item.label}</p>
              <p className="text-muted mt-1 text-xs leading-5">{item.value}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
