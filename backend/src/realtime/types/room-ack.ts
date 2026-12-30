export type RoomAck =
  { ok: true; eventId: string } | { ok: false; error: string };
