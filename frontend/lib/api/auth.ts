import axios from 'axios';
import type {
  ApiErrorResponse,
  AuthResponse,
  AuthTokens,
  AuthUser,
  LoginRequest,
  RegisterRequest,
} from '@/types';
import { apiClient } from '@/lib/api/client';

export type ParsedApiError = {
  message: string;
  fieldErrors: Record<string, string>;
  statusCode?: number;
};

export async function registerApi(payload: RegisterRequest): Promise<AuthResponse> {
  const { data } = await apiClient.post<AuthResponse>('/auth/register', payload);
  return data;
}

export async function loginApi(payload: LoginRequest): Promise<AuthResponse> {
  const { data } = await apiClient.post<AuthResponse>('/auth/login', payload);
  return data;
}

export async function refreshApi(refreshToken: string): Promise<AuthTokens> {
  const { data } = await apiClient.post<AuthTokens>('/auth/refresh', { refreshToken });
  return data;
}

export async function logoutApi(refreshToken: string): Promise<void> {
  await apiClient.post('/auth/logout', { refreshToken });
}

export async function getMeApi(options?: { skipAuthRefresh?: boolean }): Promise<AuthUser> {
  const { data } = await apiClient.get<AuthUser>('/auth/me', {
    _skipAuthRefresh: options?.skipAuthRefresh,
  });
  return data;
}

export function parseApiError(error: unknown): ParsedApiError {
  if (axios.isAxiosError<ApiErrorResponse>(error)) {
    if (!error.response) {
      return {
        message: 'Unable to reach the server. Please check your connection and try again.',
        fieldErrors: {},
      };
    }

    const { status, data } = error.response;
    const fieldErrors: Record<string, string> = {};

    if (Array.isArray(data?.errors)) {
      for (const issue of data.errors) {
        if (issue.path && !fieldErrors[issue.path]) {
          fieldErrors[issue.path] = issue.message;
        }
      }
    }

    let message = 'Something went wrong. Please try again.';
    if (typeof data?.message === 'string' && data.message.trim()) {
      message = data.message;
    } else if (Array.isArray(data?.message) && data.message.length > 0) {
      message = data.message.join('. ');
    }

    return {
      message,
      fieldErrors,
      statusCode: status,
    };
  }

  if (error instanceof Error && error.message) {
    return {
      message: error.message,
      fieldErrors: {},
    };
  }

  return {
    message: 'Something went wrong. Please try again.',
    fieldErrors: {},
  };
}
