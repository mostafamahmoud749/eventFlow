import type {
  CreateEventRequest,
  Event,
  EventQueryParams,
  OrganizerEventDetail,
  OrganizerEventQueryParams,
  UpdateEventRequest,
} from '@/types';
import { apiClient } from '@/lib/api/client';

function buildQueryParams<T extends Record<string, string | number | boolean | undefined>>(
  params?: T,
): Record<string, string | number | boolean> | undefined {
  if (!params) return undefined;

  const cleaned: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) continue;
      cleaned[key] = trimmed;
      continue;
    }
    cleaned[key] = value;
  }

  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

export async function getEventsApi(params?: EventQueryParams): Promise<Event[]> {
  const { data } = await apiClient.get<Event[]>('/events', {
    params: buildQueryParams(params),
  });
  return data;
}

export async function getEventApi(idOrSlug: string): Promise<Event> {
  const { data } = await apiClient.get<Event>(`/events/${encodeURIComponent(idOrSlug)}`);
  return data;
}

export async function getMyEventsApi(params?: OrganizerEventQueryParams): Promise<Event[]> {
  const { data } = await apiClient.get<Event[]>('/events/manage', {
    params: buildQueryParams(params),
  });
  return data;
}

export async function getMyEventApi(id: string): Promise<OrganizerEventDetail> {
  const { data } = await apiClient.get<OrganizerEventDetail>(
    `/events/manage/${encodeURIComponent(id)}`,
  );
  return data;
}

export async function createEventApi(payload: CreateEventRequest): Promise<Event> {
  const { data } = await apiClient.post<Event>('/events', payload);
  return data;
}

export async function updateEventApi(id: string, payload: UpdateEventRequest): Promise<Event> {
  const { data } = await apiClient.patch<Event>(`/events/${encodeURIComponent(id)}`, payload);
  return data;
}

export async function publishEventApi(id: string): Promise<Event> {
  const { data } = await apiClient.patch<Event>(`/events/${encodeURIComponent(id)}/publish`);
  return data;
}

export async function cancelEventApi(id: string): Promise<Event> {
  const { data } = await apiClient.patch<Event>(`/events/${encodeURIComponent(id)}/cancel`);
  return data;
}

export async function deleteEventApi(id: string): Promise<void> {
  await apiClient.delete(`/events/${encodeURIComponent(id)}`);
}
