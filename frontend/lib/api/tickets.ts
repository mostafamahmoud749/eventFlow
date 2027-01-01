import axios from 'axios';
import type {
  CheckInTicketRequest,
  CheckInTicketResponse,
  EventCheckInStats,
} from '@/types';
import { parseApiError } from '@/lib/api/auth';
import { apiClient } from '@/lib/api/client';

export type CheckInErrorInfo = {
  message: string;
  statusCode?: number;
  checkedInAt?: string | null;
  seatLabel?: string;
  attendeeName?: string;
};

export async function checkInTicketApi(
  eventId: string,
  payload: CheckInTicketRequest,
  idempotencyKey: string,
): Promise<CheckInTicketResponse> {
  const { data } = await apiClient.post<CheckInTicketResponse>(
    `/events/${encodeURIComponent(eventId)}/check-in`,
    payload,
    {
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
    },
  );
  return data;
}

export async function getCheckInStatsApi(eventId: string): Promise<EventCheckInStats> {
  const { data } = await apiClient.get<EventCheckInStats>(
    `/events/${encodeURIComponent(eventId)}/check-in/stats`,
  );
  return data;
}

export function parseCheckInError(error: unknown): CheckInErrorInfo {
  const base = parseApiError(error);

  if (axios.isAxiosError(error)) {
    const data = error.response?.data as
      | {
          checkedInAt?: unknown;
          seatLabel?: unknown;
          attendeeName?: unknown;
        }
      | undefined;

    if (data && typeof data === 'object') {
      return {
        ...base,
        checkedInAt:
          typeof data.checkedInAt === 'string' || data.checkedInAt === null
            ? data.checkedInAt
            : undefined,
        seatLabel: typeof data.seatLabel === 'string' ? data.seatLabel : undefined,
        attendeeName: typeof data.attendeeName === 'string' ? data.attendeeName : undefined,
      };
    }
  }

  return base;
}
