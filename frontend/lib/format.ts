const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_ONLY_REGEX = /^\d{1,2}:\d{2}$/;

function parseDateValue(value: string): Date {
  if (DATE_ONLY_REGEX.test(value)) {
    return new Date(`${value}T12:00:00+02:00`);
  }
  return new Date(value);
}

function getCairoUtcOffset(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    timeZoneName: 'longOffset',
  }).formatToParts(date);
  const offsetPart = parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT+02:00';
  const match = offsetPart.match(/GMT([+-]\d{2}:\d{2})/);
  return match ? match[1] : '+02:00';
}

export function combineCairoDateTime(date: string, time: string): string {
  const normalizedTime = time.length === 5 ? `${time}:00` : time;
  const probe = new Date(`${date}T12:00:00Z`);
  const offset = Number.isNaN(probe.getTime()) ? '+02:00' : getCairoUtcOffset(probe);
  return `${date}T${normalizedTime}${offset}`;
}

export function extractCairoDateAndTime(value: string | null | undefined): {
  date: string;
  time: string;
} {
  if (!value) return { date: '', time: '' };
  const parsed = parseDateValue(value);
  if (Number.isNaN(parsed.getTime())) return { date: '', time: '' };

  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(parsed);

  const timeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(parsed);

  const hour = timeParts.find((part) => part.type === 'hour')?.value ?? '00';
  const minute = timeParts.find((part) => part.type === 'minute')?.value ?? '00';
  return { date, time: `${hour}:${minute}` };
}

export function formatPrice(value: number) {
  return `EGP ${new Intl.NumberFormat('en-EG', { maximumFractionDigits: 2 }).format(value)}`;
}

export function formatDate(value: string, short = false) {
  const date = parseDateValue(value);
  if (Number.isNaN(date.getTime())) return value;

  return new Intl.DateTimeFormat('en-GB', {
    weekday: short ? 'short' : 'long',
    day: 'numeric',
    month: short ? 'short' : 'long',
    year: 'numeric',
    timeZone: 'Africa/Cairo',
  }).format(date);
}

export function formatDayMonth(value: string, short = false) {
  const date = parseDateValue(value);
  if (Number.isNaN(date.getTime())) return value;

  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: short ? 'short' : 'long',
    timeZone: 'Africa/Cairo',
  }).format(date);
}

export function formatTime(value: string) {
  if (TIME_ONLY_REGEX.test(value)) {
    const [hours, minutes] = value.split(':').map(Number);
    return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`;
  }

  const date = parseDateValue(value);
  if (Number.isNaN(date.getTime())) return value;

  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Africa/Cairo',
  }).format(date);
}
