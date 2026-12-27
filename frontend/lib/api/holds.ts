import type { CreateHoldRequest, SeatHold } from '@/types';
import { apiClient } from '@/lib/api/client';

export const MAX_SEATS_PER_HOLD = 10;

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `hold-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function createHoldApi(
  payload: CreateHoldRequest,
  idempotencyKey: string,
): Promise<SeatHold> {
  const { data } = await apiClient.post<SeatHold>('/holds', payload, {
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
  });
  return data;
}

export async function getHoldsApi(eventId?: string): Promise<SeatHold[]> {
  const { data } = await apiClient.get<SeatHold[]>('/holds', {
    params: eventId ? { eventId } : undefined,
  });
  return data;
}

export async function getHoldApi(holdId: string): Promise<SeatHold> {
  const { data } = await apiClient.get<SeatHold>(`/holds/${encodeURIComponent(holdId)}`);
  return data;
}

export async function deleteHoldApi(holdId: string): Promise<void> {
  await apiClient.delete(`/holds/${encodeURIComponent(holdId)}`);
}
