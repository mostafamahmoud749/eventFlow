import axios from 'axios';
import type { AxiosError, InternalAxiosRequestConfig } from 'axios';
import type { AuthTokens } from '@/types';
import {
  clearTokens,
  getAccessToken,
  getRefreshToken,
  notifyAuthCleared,
  setTokens,
} from '@/lib/auth/tokens';

declare module 'axios' {
  export interface AxiosRequestConfig {
    _retry?: boolean;
    _skipAuthRefresh?: boolean;
  }
}

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, '') || 'http://localhost:3001';

const AUTH_ENDPOINTS_WITHOUT_REFRESH = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
];

const refreshClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

let refreshPromise: Promise<string> | null = null;

function shouldSkipAuthRefresh(config: InternalAxiosRequestConfig): boolean {
  if (config._skipAuthRefresh || config._retry) {
    return true;
  }

  const rawUrl = config.url ?? '';
  const normalizedPath = rawUrl.replace(/^https?:\/\/[^/]+/, '').split('?')[0];

  return AUTH_ENDPOINTS_WITHOUT_REFRESH.some(
    (endpoint) => normalizedPath === endpoint || normalizedPath.endsWith(endpoint),
  );
}

function getRequestBearerToken(config: InternalAxiosRequestConfig): string | null {
  const header = config.headers.get('Authorization');
  if (typeof header !== 'string') return null;

  const [scheme, token] = header.split(' ');
  return scheme === 'Bearer' && token ? token : null;
}

function redirectToLogin(): void {
  if (typeof window === 'undefined') return;

  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/login' || path === '/register') return;

  const currentLocation = `${window.location.pathname}${window.location.search}`;
  const nextParam =
    currentLocation && currentLocation !== '/'
      ? `?next=${encodeURIComponent(currentLocation)}`
      : '';

  window.location.assign(`/login${nextParam}`);
}

function handleAuthFailure(): void {
  clearTokens();
  notifyAuthCleared();
  redirectToLogin();
}

/**
 * Refreshes the access token using the stored refresh token.
 * Concurrent calls share a single in-flight request so atomic refresh-token
 * rotation on the backend never races across parallel 401s or mounts.
 */
export async function refreshAccessToken(): Promise<string> {
  if (refreshPromise) {
    return refreshPromise;
  }

  const currentRefreshToken = getRefreshToken();
  if (!currentRefreshToken) {
    throw new Error('No refresh token available');
  }

  refreshPromise = refreshClient
    .post<AuthTokens>('/auth/refresh', { refreshToken: currentRefreshToken })
    .then(({ data }) => {
      setTokens(data);
      return data.accessToken;
    })
    .finally(() => {
      refreshPromise = null;
    });

  return refreshPromise;
}

apiClient.interceptors.request.use((config) => {
  const token = getAccessToken();
  if (token) {
    config.headers.set('Authorization', `Bearer ${token}`);
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error: unknown) => {
    if (!axios.isAxiosError(error)) {
      return Promise.reject(error);
    }

    const axiosError: AxiosError = error;
    const originalRequest = axiosError.config;

    if (
      axiosError.response?.status !== 401 ||
      !originalRequest ||
      shouldSkipAuthRefresh(originalRequest)
    ) {
      return Promise.reject(error);
    }

    // If another request already rotated the access token while this one was in flight,
    // retry immediately with the newer token instead of rotating a second time.
    const sentToken = getRequestBearerToken(originalRequest);
    const currentAccessToken = getAccessToken();
    if (currentAccessToken && sentToken !== currentAccessToken) {
      originalRequest._retry = true;
      originalRequest.headers.set('Authorization', `Bearer ${currentAccessToken}`);
      return apiClient(originalRequest);
    }

    if (!getRefreshToken()) {
      handleAuthFailure();
      return Promise.reject(error);
    }

    try {
      const newAccessToken = await refreshAccessToken();
      originalRequest._retry = true;
      originalRequest.headers.set('Authorization', `Bearer ${newAccessToken}`);
      return apiClient(originalRequest);
    } catch (refreshError) {
      handleAuthFailure();
      return Promise.reject(refreshError);
    }
  },
);
