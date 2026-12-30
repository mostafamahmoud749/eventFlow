export type PaymentSucceededOutcome =
  | { action: 'ignored' }
  | {
      action: 'confirmed';
      bookingId: string;
      eventId: string;
      seatIds: string[];
    }
  | {
      action: 'refund';
      bookingId: string;
      paymentId: string;
      amount: string;
      reason: string;
    };
