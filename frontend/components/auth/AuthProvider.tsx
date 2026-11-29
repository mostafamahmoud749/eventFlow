'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import axios from 'axios';
import type { AuthUser, LoginRequest, RegisterRequest } from '@/types';
import { getMeApi, loginApi, logoutApi, registerApi } from '@/lib/api/auth';
import { refreshAccessToken } from '@/lib/api/client';
import {
  clearTokens,
  getAccessToken,
  getRefreshToken,
  REFRESH_TOKEN_STORAGE_KEY,
  setAccessToken,
  setTokens,
  subscribeAuthCleared,
} from '@/lib/auth/tokens';

export type AuthContextValue = {
  user: AuthUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (payload: LoginRequest) => Promise<AuthUser>;
  register: (payload: RegisterRequest) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<AuthUser | null>;
};

export const AuthContext = createContext<AuthContextValue | null>(null);

async function resolveProfileOrFallback(fallbackUser: AuthUser): Promise<AuthUser> {
  try {
    return await getMeApi({ skipAuthRefresh: true });
  } catch {
    return fallbackUser;
  }
}

export default function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const unsubscribe = subscribeAuthCleared(() => {
      setUser(null);
    });

    function handleStorageChange(event: StorageEvent) {
      if ((event.key === REFRESH_TOKEN_STORAGE_KEY && !event.newValue) || event.key === null) {
        setAccessToken(null);
        setUser(null);
      }
    }

    window.addEventListener('storage', handleStorageChange);

    return () => {
      unsubscribe();
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function hydrateSession() {
      const hasAccessToken = Boolean(getAccessToken());
      const hasRefreshToken = Boolean(getRefreshToken());

      if (!hasAccessToken && !hasRefreshToken) {
        if (!cancelled) {
          setIsLoading(false);
        }
        return;
      }

      try {
        if (!hasAccessToken) {
          await refreshAccessToken();
        }
        const currentUser = await getMeApi({ skipAuthRefresh: true });
        if (!cancelled) {
          setUser(currentUser);
        }
      } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        if (status === 400 || status === 401) {
          clearTokens();
        }
        if (!cancelled) {
          setUser(null);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void hydrateSession();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (payload: LoginRequest): Promise<AuthUser> => {
    const response = await loginApi(payload);
    setTokens({
      accessToken: response.accessToken,
      refreshToken: response.refreshToken,
    });
    const resolvedUser = await resolveProfileOrFallback(response.user);
    setUser(resolvedUser);
    return resolvedUser;
  }, []);

  const register = useCallback(async (payload: RegisterRequest): Promise<AuthUser> => {
    const response = await registerApi(payload);
    setTokens({
      accessToken: response.accessToken,
      refreshToken: response.refreshToken,
    });
    const resolvedUser = await resolveProfileOrFallback(response.user);
    setUser(resolvedUser);
    return resolvedUser;
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    const currentRefreshToken = getRefreshToken();
    clearTokens();
    setUser(null);

    if (currentRefreshToken) {
      try {
        await logoutApi(currentRefreshToken);
      } catch {
        // Local auth state is already cleared even if backend revocation fails.
      }
    }
  }, []);

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    if (!getAccessToken() && !getRefreshToken()) {
      setUser(null);
      return null;
    }

    const currentUser = await getMeApi();
    setUser(currentUser);
    return currentUser;
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isAuthenticated: Boolean(user),
      isLoading,
      login,
      register,
      logout,
      refreshUser,
    }),
    [user, isLoading, login, register, logout, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
