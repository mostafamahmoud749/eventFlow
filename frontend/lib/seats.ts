// TODO: Remove legacy createSeats once Step 4 (ManageEvent) & Phase 5/6 (DemoProvider) complete
import type { EventSeatsResponse, SeatsUpdatedEvent } from '@/types';
import type { LegacyEvent as Event, LegacySeat as Seat } from '@/types/legacy-demo';

export function createSeats(event: Event): Seat[] {
  const seats: Seat[] = [];
  // Drafts may be incomplete; keep their preview within the simple editor's limits.
  const rows = Math.min(26, Math.max(0, Math.floor(event.rows)));
  const columns = Math.min(20, Math.max(0, Math.floor(event.columns)));
  for (let row = 0; row < rows; row++) {
    for (let number = 1; number <= columns; number++) {
      const label = String.fromCharCode(65 + row);
      const id = `${label}${number}`;
      seats.push({
        id,
        row: label,
        number,
        tier: row < 2 ? 'VIP' : 'Standard',
        price: row < 2 ? event.vipPrice : event.price,
        status: ['C6', 'E8', 'E9', 'F4'].includes(id)
          ? 'sold'
          : ['D5', 'G7'].includes(id)
            ? 'held'
            : 'available',
      });
    }
  }
  return seats;
}

export function getTotals(seats: ReadonlyArray<{ price: number }>) {
  const subtotal = seats.reduce((sum, seat) => sum + seat.price, 0);
  const fee = Math.round(subtotal * 0.05 * 100) / 100;
  return { subtotal, fee, total: subtotal + fee };
}

export function applySeatsUpdate(
  seatMap: EventSeatsResponse,
  update: SeatsUpdatedEvent,
): EventSeatsResponse {
  if (update.eventId !== seatMap.eventId || update.seatIds.length === 0) {
    return seatMap;
  }

  const updatedIds = new Set(update.seatIds);
  let changed = false;
  let available = 0;
  let held = 0;
  let booked = 0;

  const seats = seatMap.seats.map((seat) => {
    const nextSeat =
      updatedIds.has(seat.id) && seat.status !== update.status
        ? { ...seat, status: update.status }
        : seat;

    if (nextSeat !== seat) {
      changed = true;
    }

    if (nextSeat.status === 'AVAILABLE') {
      available += 1;
    } else if (nextSeat.status === 'HELD') {
      held += 1;
    } else {
      booked += 1;
    }

    return nextSeat;
  });

  if (!changed) {
    return seatMap;
  }

  return {
    ...seatMap,
    seats,
    seatSummary: {
      total: seats.length,
      available,
      held,
      booked,
    },
  };
}
