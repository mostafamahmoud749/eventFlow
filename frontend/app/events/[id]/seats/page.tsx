import { Suspense } from 'react';
import SeatSelection from '@/components/seats/SeatSelection';

export default async function SeatsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense fallback={<div className="page-container py-16">Loading seats…</div>}>
      <SeatSelection id={decodeURIComponent(id)} />
    </Suspense>
  );
}
