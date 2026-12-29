import type {
  Booking,
  BookingQueryParams,
  CreatePaymentIntentRequest,
  OrganizerBookingQueryParams,
  PaymentIntentResponse,
} from '@/types';
import { apiClient } from '@/lib/api/client';

export async function createPaymentIntentApi(
  bookingId: string,
  payload: CreatePaymentIntentRequest,
  idempotencyKey: string,
): Promise<PaymentIntentResponse> {
  const { data } = await apiClient.post<PaymentIntentResponse>(
    `/bookings/${encodeURIComponent(bookingId)}/payment-intent`,
    payload,
    {
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
    },
  );
  return data;
}

export async function getBookingsApi(params?: BookingQueryParams): Promise<Booking[]> {
  const { data } = await apiClient.get<Booking[]>('/bookings', { params });
  return data;
}

export async function getManagedBookingsApi(
  params?: OrganizerBookingQueryParams,
): Promise<Booking[]> {
  const { data } = await apiClient.get<Booking[]>('/bookings/manage', { params });
  return data;
}

export async function getBookingApi(bookingId: string): Promise<Booking> {
  const { data } = await apiClient.get<Booking>(`/bookings/${encodeURIComponent(bookingId)}`);
  return data;
}
