import type { EventSeatsResponse, SeatsUpdatedEvent } from '@/types';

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
