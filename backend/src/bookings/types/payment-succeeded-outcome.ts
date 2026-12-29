export type PaymentSucceededOutcome =
  | { action: 'ignored' }
  | { action: 'confirmed'; bookingId: string }
  | {
      action: 'refund';
      bookingId: string;
      paymentId: string;
      amount: string;
      reason: string;
    };
