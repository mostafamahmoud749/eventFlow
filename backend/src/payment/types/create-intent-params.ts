export type CreateIntentParams = {
  amountCents: number;
  currency: string;
  bookingId: string;
  userId: string;
  eventId: string;
  receiptEmail?: string;
  key: string;
};
