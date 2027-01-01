import { CalendarDays, MapPin, Search } from 'lucide-react';
import Button from '@/components/common/Button';
import Select from '@/components/common/Select';

const CITY_OPTIONS = [
  { value: '', label: 'All cities' },
  { value: 'Cairo', label: 'Cairo' },
  { value: 'Giza', label: 'Giza' },
  { value: 'Alexandria', label: 'Alexandria' },
];

const DATE_OPTIONS = [
  { value: 'all', label: 'Any date' },
  { value: 'weekend', label: 'This weekend' },
  { value: 'week', label: 'Next 7 days' },
  { value: 'month', label: 'This month' },
];

export default function SearchBar() {
  return (
    <form
      action="/events"
      className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] lg:grid-cols-[minmax(0,1fr)_160px_170px_auto]"
    >
      <label className="border-line bg-canvas/55 not-focus-within:hover:border-brand not-focus-within:hover:bg-canvas focus-within:border-brand focus-within:ring-brand/15 flex min-h-12 min-w-0 items-center gap-3 rounded-lg border px-4 transition-colors focus-within:bg-white focus-within:ring-2 sm:col-span-3 lg:col-span-1">
        <Search className="text-muted size-5 shrink-0" />
        <input
          name="search"
          aria-label="Search events, artists, or organizers"
          placeholder="Events, artists, or organizers"
          className="w-full min-w-0 bg-transparent py-3 text-sm outline-none focus-visible:outline-none"
        />
      </label>
      <Select
        name="city"
        ariaLabel="City"
        defaultValue=""
        options={CITY_OPTIONS}
        icon={<MapPin className="size-4" />}
        triggerClassName="min-h-12"
      />
      <Select
        name="date"
        ariaLabel="Event date"
        defaultValue="all"
        options={DATE_OPTIONS}
        icon={<CalendarDays className="size-4" />}
        triggerClassName="min-h-12"
      />
      <Button type="submit" className="min-h-12">
        <Search className="size-4" />
        Find events
      </Button>
    </form>
  );
}
