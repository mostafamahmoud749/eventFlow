import { createHoldSchema, MAX_SEATS_PER_HOLD } from './create-hold.dto.js';

function makeUuid(index: number) {
  return `550e8400-e29b-41d4-a716-${String(index).padStart(12, '0')}`;
}

describe('createHoldSchema', () => {
  const eventId = makeUuid(0);

  it('normalizes eventId and seatIds to lowercase UUIDs', () => {
    const upperEventId = eventId.toUpperCase();
    const upperSeatId = makeUuid(1).toUpperCase();

    const parsed = createHoldSchema.parse({
      eventId: upperEventId,
      seatIds: [upperSeatId],
    });

    expect(parsed).toEqual({
      eventId,
      seatIds: [makeUuid(1)],
    });
  });

  it('rejects empty seatIds or more than MAX_SEATS_PER_HOLD seats', () => {
    expect(createHoldSchema.safeParse({ eventId, seatIds: [] }).success).toBe(
      false,
    );

    const tooManySeats = Array.from(
      { length: MAX_SEATS_PER_HOLD + 1 },
      (_, i) => makeUuid(i + 1),
    );
    expect(
      createHoldSchema.safeParse({ eventId, seatIds: tooManySeats }).success,
    ).toBe(false);
  });

  it('rejects duplicate seatIds even when casing differs', () => {
    const seatId = makeUuid(1);
    const result = createHoldSchema.safeParse({
      eventId,
      seatIds: [seatId, seatId.toUpperCase()],
    });

    expect(result.success).toBe(false);
  });

  it('rejects invalid UUIDs', () => {
    expect(
      createHoldSchema.safeParse({
        eventId: 'not-a-uuid',
        seatIds: [makeUuid(1)],
      }).success,
    ).toBe(false);

    expect(
      createHoldSchema.safeParse({
        eventId,
        seatIds: ['bad-seat-id'],
      }).success,
    ).toBe(false);
  });
});
