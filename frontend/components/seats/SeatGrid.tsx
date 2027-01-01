'use client';

import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Check, Clock3, Minus, Plus, RotateCcw, X } from 'lucide-react';
import Seat from '@/components/seats/Seat';
import type { Seat as SeatType, SeatSummary, TicketClass } from '@/types';
import { formatPrice } from '@/lib/format';

type SeatGridProps = {
  seats: SeatType[];
  selected: SeatType[];
  rows?: number;
  columns: number;
  ticketClasses?: TicketClass[];
  seatSummary?: SeatSummary;
  readOnly?: boolean;
  onSelect: (seat: SeatType) => void;
};

type SeatRowGroup = {
  row: string;
  seats: Array<{ seat: SeatType; flatIndex: number }>;
  ticketClassId: string;
  tier: string;
  price: number;
};

export default function SeatGrid({
  seats,
  selected,
  rows: rowCount,
  columns,
  ticketClasses = [],
  seatSummary,
  onSelect,
  readOnly = false,
}: SeatGridProps) {
  const [size, setSize] = useState(44);
  const map = useRef<HTMLDivElement>(null);

  const selectedIds = useMemo(() => new Set(selected.map((item) => item.id)), [selected]);

  const ticketClassById = useMemo(
    () => new Map(ticketClasses.map((tc) => [tc.id, tc])),
    [ticketClasses],
  );

  const rowGroups = useMemo<SeatRowGroup[]>(() => {
    const groups: SeatRowGroup[] = [];
    const indexByRow = new Map<string, number>();

    seats.forEach((seat, flatIndex) => {
      const existingIndex = indexByRow.get(seat.row);
      if (existingIndex === undefined) {
        const tc = ticketClassById.get(seat.ticketClassId);
        indexByRow.set(seat.row, groups.length);
        groups.push({
          row: seat.row,
          seats: [{ seat, flatIndex }],
          ticketClassId: seat.ticketClassId,
          tier: tc?.name ?? seat.tier,
          price: tc?.price ?? seat.price,
        });
      } else {
        groups[existingIndex].seats.push({ seat, flatIndex });
      }
    });

    return groups;
  }, [seats, ticketClassById]);

  const effectiveColumns = columns > 0 ? columns : (rowGroups[0]?.seats.length ?? 1);
  const aisleIndex = Math.ceil(effectiveColumns / 2);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLButtonElement;
    const index = Number(target.dataset.seatIndex);
    if (!target.dataset.seatIndex || Number.isNaN(index)) return;

    const offsets: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: effectiveColumns,
      ArrowUp: -effectiveColumns,
    };
    const offset = offsets[event.key];
    if (!offset) return;

    event.preventDefault();
    let next = index + offset;
    while (next >= 0 && next < seats.length) {
      if (
        Math.abs(offset) === 1 &&
        Math.floor(next / effectiveColumns) !== Math.floor(index / effectiveColumns)
      ) {
        return;
      }
      if (seats[next]?.status === 'AVAILABLE') {
        map.current?.querySelector<HTMLButtonElement>(`[data-seat-index="${next}"]`)?.focus();
        return;
      }
      next += offset;
    }
  }

  return (
    <div className="border-line min-w-0 rounded-xl border bg-white p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl">{readOnly ? 'Seat availability' : 'Find your favorite spot'}</h2>
          {(rowCount || seatSummary) && (
            <p className="text-muted mt-1 text-xs">
              {rowCount ? `${rowCount} rows × ${effectiveColumns} seats` : ''}
              {rowCount && seatSummary ? ' · ' : ''}
              {seatSummary
                ? `${seatSummary.available} available · ${seatSummary.held} held · ${seatSummary.booked} booked`
                : ''}
            </p>
          )}
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            aria-label="Zoom out seating map"
            disabled={size === 44}
            onClick={() => setSize(size - 8)}
            className="border-line enabled:hover:border-brand enabled:hover:bg-mint/40 enabled:hover:text-brand flex size-11 items-center justify-center rounded-lg border bg-white transition-colors disabled:cursor-not-allowed disabled:opacity-30"
          >
            <Minus className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Reset seating map zoom"
            onClick={() => setSize(44)}
            className="border-line enabled:hover:border-brand enabled:hover:bg-mint/40 enabled:hover:text-brand flex size-11 items-center justify-center rounded-lg border bg-white transition-colors disabled:cursor-not-allowed disabled:opacity-30"
          >
            <RotateCcw className="size-4" />
          </button>
          <button
            type="button"
            aria-label="Zoom in seating map"
            disabled={size === 68}
            onClick={() => setSize(size + 8)}
            className="border-line enabled:hover:border-brand enabled:hover:bg-mint/40 enabled:hover:text-brand flex size-11 items-center justify-center rounded-lg border bg-white transition-colors disabled:cursor-not-allowed disabled:opacity-30"
          >
            <Plus className="size-4" />
          </button>
        </div>
      </div>

      {ticketClasses.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {ticketClasses.map((tc) => {
            const isVip = tc.name.trim().toLowerCase() === 'vip';
            return (
              <span
                key={tc.id}
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  isVip ? 'bg-coral/15 text-[#8f3926]' : 'bg-mint text-brand'
                }`}
              >
                {tc.name} · {formatPrice(tc.price)}
              </span>
            );
          })}
        </div>
      )}

      <p id="seat-help" className="text-muted mb-4 text-xs">
        {readOnly
          ? 'Scroll or zoom to inspect the seating layout.'
          : 'Scroll to move around the map. Use arrow keys to move between seats, then Enter or Space to select.'}
      </p>

      <div
        ref={map}
        onKeyDown={handleKeyDown}
        role="group"
        aria-label={readOnly ? 'Seat availability preview' : 'Interactive seating map'}
        aria-describedby="seat-help"
        className="bg-canvas overflow-auto overscroll-x-contain rounded-xl p-4 sm:p-6"
      >
        <div className="mx-auto w-max min-w-full">
          <div className="border-brand/30 bg-brand/10 text-brand mx-auto mb-7 w-4/5 rounded-t-[50%] border-t-4 py-4 text-center text-sm font-semibold tracking-[5px]">
            STAGE
          </div>
          {rowGroups.map((group, rowIndex) => {
            const previousGroup = rowIndex > 0 ? rowGroups[rowIndex - 1] : null;
            const showTierDivider =
              rowIndex === 0 ||
              previousGroup?.ticketClassId !== group.ticketClassId ||
              previousGroup?.tier !== group.tier;
            const isVip = group.tier.trim().toLowerCase() === 'vip';

            return (
              <div key={group.row}>
                {showTierDivider && (
                  <div className="mt-5 mb-4 text-center">
                    <span
                      className={`rounded-full px-4 py-1.5 text-xs font-semibold uppercase ${
                        isVip ? 'bg-coral/15 text-[#8f3926]' : 'bg-brand/10 text-brand'
                      }`}
                    >
                      {group.tier} · {formatPrice(group.price)}
                    </span>
                  </div>
                )}
                <div className="mb-2 flex items-center justify-center gap-1.5">
                  <span className="text-muted w-6 shrink-0 text-xs font-semibold">{group.row}</span>
                  {group.seats.map(({ seat, flatIndex }, column) => (
                    <div key={seat.id} className={column === aisleIndex ? 'ml-4' : ''}>
                      <Seat
                        seat={seat}
                        selected={selectedIds.has(seat.id)}
                        size={size}
                        index={flatIndex}
                        onSelect={onSelect}
                        readOnly={readOnly}
                      />
                    </div>
                  ))}
                  <span className="text-muted ml-1 w-4 shrink-0 text-xs font-semibold">
                    {group.row}
                  </span>
                </div>
              </div>
            );
          })}
          <p className="text-muted mt-5 text-center text-[10px] font-medium tracking-[3px]">
            REAR OF VENUE
          </p>
        </div>
      </div>

      <div className="text-muted mt-5 flex flex-wrap justify-center gap-x-5 gap-y-3 text-xs">
        <span className="inline-flex items-center gap-1.5">
          <span className="border-brand/30 flex size-5 items-center justify-center rounded border bg-white text-[10px]">
            12
          </span>
          Standard available
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="border-coral/45 flex size-5 items-center justify-center rounded border bg-white text-[10px]">
            1
          </span>
          VIP available
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Clock3 className="border-amber/40 text-amber size-5 rounded border bg-amber-50 p-0.5" />
          Held
        </span>
        <span className="inline-flex items-center gap-1.5">
          <X className="bg-line size-5 rounded p-0.5" />
          Booked
        </span>
        {!readOnly && (
          <span className="inline-flex items-center gap-1.5">
            <Check className="bg-brand size-5 rounded p-0.5 text-white" />
            Selected
          </span>
        )}
      </div>
    </div>
  );
}
