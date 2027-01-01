import { Check, Clock3, X } from 'lucide-react';
import type { Seat as SeatType } from '@/types';
import { formatPrice } from '@/lib/format';

type SeatProps = {
  seat: SeatType;
  selected: boolean;
  size: number;
  index: number;
  readOnly?: boolean;
  onSelect: (seat: SeatType) => void;
};

const STATUS_LABELS: Record<SeatType['status'], string> = {
  AVAILABLE: 'available',
  HELD: 'held',
  BOOKED: 'booked',
};

export default function Seat({
  seat,
  selected,
  size,
  index,
  onSelect,
  readOnly = false,
}: SeatProps) {
  const unavailable = seat.status !== 'AVAILABLE';
  const isVip = seat.tier.trim().toLowerCase() === 'vip';

  const statusClasses = selected
    ? 'border-brand bg-brand text-white shadow-sm enabled:hover:bg-brand-hover'
    : seat.status === 'BOOKED'
      ? 'border-line bg-line text-muted'
      : seat.status === 'HELD'
        ? 'border-amber/40 text-amber bg-amber-50'
        : isVip
          ? 'border-coral/45 text-ink enabled:hover:bg-coral/15 bg-white'
          : 'border-brand/30 text-ink enabled:hover:bg-mint bg-white';

  return (
    <button
      type="button"
      data-seat-index={index}
      disabled={unavailable || readOnly}
      aria-pressed={selected}
      aria-label={`${seat.label}, ${seat.tier}, ${formatPrice(seat.price)}, ${selected ? 'selected' : STATUS_LABELS[seat.status]}`}
      onClick={() => onSelect(seat)}
      style={{ width: size, height: size }}
      className={`flex shrink-0 items-center justify-center rounded-lg border text-xs font-semibold transition ${statusClasses} disabled:cursor-not-allowed`}
    >
      {selected ? (
        <Check className="size-4" />
      ) : seat.status === 'BOOKED' ? (
        <X className="size-4" />
      ) : seat.status === 'HELD' ? (
        <Clock3 className="size-4" />
      ) : (
        seat.number
      )}
    </button>
  );
}
