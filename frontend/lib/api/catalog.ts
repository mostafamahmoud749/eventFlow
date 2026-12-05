import type { Category, Venue, VenueQueryParams } from '@/types';
import { apiClient } from '@/lib/api/client';

function buildVenueQueryParams(
  params?: VenueQueryParams,
): Record<string, string | number> | undefined {
  if (!params) return undefined;

  const cleaned: Record<string, string | number> = {};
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

export async function getCategoriesApi(): Promise<Category[]> {
  const { data } = await apiClient.get<Category[]>('/categories');
  return data;
}

export async function getVenuesApi(params?: VenueQueryParams): Promise<Venue[]> {
  const { data } = await apiClient.get<Venue[]>('/venues', {
    params: buildVenueQueryParams(params),
  });
  return data;
}

export async function getVenueApi(id: string): Promise<Venue> {
  const { data } = await apiClient.get<Venue>(`/venues/${encodeURIComponent(id)}`);
  return data;
}
