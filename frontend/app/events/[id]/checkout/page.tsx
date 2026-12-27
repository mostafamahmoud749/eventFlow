import { Suspense } from 'react';
import Checkout from '@/components/seats/Checkout';

export default async function CheckoutPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense fallback={<div className="page-container py-16">Loading checkout…</div>}>
      <Checkout id={decodeURIComponent(id)} />
    </Suspense>
  );
}
