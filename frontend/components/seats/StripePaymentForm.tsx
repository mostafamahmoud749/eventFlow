'use client';

import { useState, type FormEvent } from 'react';
import { PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { AlertCircle, CreditCard } from 'lucide-react';

type StripePaymentFormProps = {
  bookingId: string;
  onSuccess: () => void;
  onSubmittingChange: (submitting: boolean) => void;
};

export default function StripePaymentForm({
  bookingId,
  onSuccess,
  onSubmittingChange,
}: StripePaymentFormProps) {
  const stripe = useStripe();
  const elements = useElements();
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!stripe || !elements) return;

    setError(null);
    onSubmittingChange(true);

    try {
      const returnUrl = `${window.location.origin}/booking/confirmed?booking=${encodeURIComponent(bookingId)}`;
      const result = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: returnUrl },
        redirect: 'if_required',
      });

      if (result.error) {
        setError(
          result.error.message ?? 'Payment could not be completed. Please try another card.',
        );
        onSubmittingChange(false);
        return;
      }

      const status = result.paymentIntent?.status;
      if (status === 'succeeded' || status === 'processing') {
        onSuccess();
        return;
      }

      setError('Payment requires additional confirmation. Please try again.');
      onSubmittingChange(false);
    } catch {
      setError('Unexpected error while confirming payment. Please try again.');
      onSubmittingChange(false);
    }
  }

  return (
    <form id="stripe-payment-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      <div className="border-brand/15 bg-mint/40 rounded-lg border p-3.5 text-xs leading-5">
        <p className="text-brand flex items-center gap-1.5 font-semibold">
          <CreditCard className="size-3.5 shrink-0" />
          Stripe Sandbox test cards
        </p>
        <p className="text-muted mt-1">
          Success: <code className="text-ink font-mono font-semibold">4242 4242 4242 4242</code> ·
          Declined: <code className="text-ink font-mono font-semibold">4000 0000 0000 0002</code>{' '}
          (any future date &amp; 3-digit CVC)
        </p>
      </div>

      <div className={ready ? '' : 'min-h-[180px]'}>
        <PaymentElement options={{ layout: 'tabs' }} onReady={() => setReady(true)} />
      </div>

      {error && (
        <p
          role="alert"
          className="border-danger/30 bg-danger/5 text-danger flex items-start gap-2 rounded-lg border p-3 text-sm"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </p>
      )}
    </form>
  );
}
