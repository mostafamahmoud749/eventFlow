import type { EventSeatsResponse } from '@/types';
import { apiClient } from '@/lib/api/client';

export async function getEventSeatsApi(eventIdOrSlug: string): Promise<EventSeatsResponse> {
  const { data } = await apiClient.get<EventSeatsResponse>(
    `/events/${encodeURIComponent(eventIdOrSlug)}/seats`,
  );
  return data;
}
