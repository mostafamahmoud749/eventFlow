const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_ONLY_REGEX = /^\d{1,2}:\d{2}$/;

function parseDateValue(value: string): Date {
  if (DATE_ONLY_REGEX.test(value)) {
    return new Date(`${value}T12:00:00+02:00`);
  }
  return new Date(value);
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
