'use client';

import { createContext, useEffect, useState } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';

export type ProfilePreferences = {
  name: string;
  email: string;
  city: string;
  notifications: boolean;
};

export type OrganizationPreferences = {
  name: string;
  email: string;
  description: string;
};

export type UserPreferences = {
  favorites: string[];
  profile: ProfilePreferences;
  organization: OrganizationPreferences;
};

type PreferencesContextValue = {
  preferences: UserPreferences;
  setPreferences: Dispatch<SetStateAction<UserPreferences>>;
  ready: boolean;
};

const STORAGE_KEY = 'eventflow-preferences-v1';

const initialPreferences: UserPreferences = {
  favorites: [],
  profile: { name: '', email: '', city: '', notifications: true },
  organization: { name: '', email: '', description: '' },
};

export const PreferencesContext = createContext<PreferencesContextValue>({
  preferences: initialPreferences,
  setPreferences: () => {},
  ready: false,
});

export default function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<UserPreferences>(initialPreferences);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<UserPreferences>;
        setPreferences({
          favorites: Array.isArray(parsed.favorites)
            ? parsed.favorites.filter((item): item is string => typeof item === 'string')
            : [],
          profile: {
            ...initialPreferences.profile,
            ...(parsed.profile && typeof parsed.profile === 'object' ? parsed.profile : {}),
          },
          organization: {
            ...initialPreferences.organization,
            ...(parsed.organization && typeof parsed.organization === 'object'
              ? parsed.organization
              : {}),
          },
        });
      }
    } catch {
      // Ignore storage read errors when browser storage is unavailable.
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // Ignore storage write errors when browser storage is unavailable.
    }
  }, [preferences, ready]);

  return (
    <PreferencesContext.Provider value={{ preferences, setPreferences, ready }}>
      {children}
    </PreferencesContext.Provider>
  );
}
