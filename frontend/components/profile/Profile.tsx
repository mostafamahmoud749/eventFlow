'use client';

import { useContext, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { UserRound, Bell, Heart, ArrowRight, CheckCircle2, LayoutDashboard } from 'lucide-react';
import type { Booking } from '@/types';
import { getBookingsApi } from '@/lib/api/bookings';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  PreferencesContext,
  type ProfilePreferences,
} from '@/components/common/PreferencesProvider';
import EmptyState from '@/components/common/EmptyState';
import Input from '@/components/common/Input';
import Button from '@/components/common/Button';
import TicketCard from '@/components/profile/TicketCard';

export default function Profile() {
  const { preferences, setPreferences, ready } = useContext(PreferencesContext);
  const { user: authUser, isAuthenticated, isLoading: authLoading } = useAuth();
  const [form, setForm] = useState<ProfilePreferences>({
    name: '',
    email: '',
    city: '',
    notifications: true,
  });
  const [saved, setSaved] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [latestBooking, setLatestBooking] = useState<Booking | null>(null);

  useEffect(() => {
    if (!ready || !authUser) return;
    const savedProfile =
      preferences.profile.email.toLowerCase() === authUser.email.toLowerCase()
        ? preferences.profile
        : null;
    setForm({
      name: savedProfile?.name || authUser.name,
      email: savedProfile?.email || authUser.email,
      city: savedProfile?.city || authUser.city || '',
      notifications: savedProfile?.notifications ?? authUser.notificationsEnabled ?? true,
    });
  }, [ready, authUser, preferences.profile]);

  useEffect(() => {
    if (!isAuthenticated) {
      setLatestBooking(null);
      return;
    }

    let cancelled = false;
    getBookingsApi({ status: 'CONFIRMED', limit: 1 })
      .then((items) => {
        if (!cancelled) setLatestBooking(items[0] ?? null);
      })
      .catch(() => {
        if (!cancelled) setLatestBooking(null);
      });

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fieldErrors: Record<string, string> = {};
    if (form.name.trim().length < 2) fieldErrors.name = 'Please enter your full name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email))
      fieldErrors.email = 'Enter a valid email address.';
    if (!form.city.trim()) fieldErrors.city = 'Enter your city.';
    setErrors(fieldErrors);
    if (Object.keys(fieldErrors).length) return;
    setPreferences((prev) => ({
      ...prev,
      profile: { ...form, name: form.name.trim(), email: form.email.trim(), city: form.city.trim() },
    }));
    setSaved(true);
  }

  function toggleNotifications() {
    const nextValue = !form.notifications;
    setForm((prev) => ({ ...prev, notifications: nextValue }));
    setPreferences((prev) => ({
      ...prev,
      profile: {
        ...prev.profile,
        name: prev.profile.name || form.name,
        email: prev.profile.email || form.email,
        city: prev.profile.city || form.city,
        notifications: nextValue,
      },
    }));
  }

  if (authLoading) {
    return (
      <div className="page-container py-10 lg:py-14" aria-busy="true">
        <div className="bg-line/50 mb-4 h-4 w-36 animate-pulse rounded" />
        <div className="bg-line/60 mb-8 h-10 w-48 animate-pulse rounded" />
        <div className="border-line h-80 animate-pulse rounded-xl border bg-white" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="page-container py-16">
        <EmptyState
          title="Sign in to view your profile"
          description="Manage your personal details, notification preferences, and tickets from your account."
          href="/login?next=%2Fprofile"
          label="Sign in"
        />
      </div>
    );
  }

  return (
    <div className="page-container py-10 lg:py-14">
      <div className="mb-8">
        <p className="text-brand mb-3 text-xs font-semibold tracking-[2px]">A LITTLE ABOUT YOU</p>
        <h1 className="text-4xl">My profile</h1>
        <p className="text-muted mt-3">Your details, your preferences, your next good plan.</p>
      </div>
      <div className="grid items-start gap-8 lg:grid-cols-[220px_1fr]">
        <aside className="flex flex-wrap gap-2 lg:flex-col">
          <a
            href="#personal"
            className="bg-mint text-brand flex items-center gap-3 rounded-lg p-3 text-sm font-semibold transition-colors"
          >
            <UserRound className="size-4" />
            Personal information
          </a>
          <a
            href="#preferences"
            className="text-muted hover:bg-mint hover:text-brand flex items-center gap-3 rounded-lg p-3 text-sm transition-colors"
          >
            <Bell className="size-4" />
            Preferences
          </a>
          <Link
            href="/events?saved=true"
            className="text-muted hover:bg-mint hover:text-brand flex items-center gap-3 rounded-lg p-3 text-sm transition-colors"
          >
            <Heart className="size-4" />
            Saved events ({preferences.favorites.length})
          </Link>
          <Link
            href="/dashboard"
            className="text-muted hover:bg-mint hover:text-brand flex items-center gap-3 rounded-lg p-3 text-sm transition-colors"
          >
            <LayoutDashboard className="size-4" />
            Organizer workspace
          </Link>
        </aside>
        <div className="space-y-6">
          <section id="personal" className="border-line rounded-xl border bg-white p-6 sm:p-8">
            <h2 className="mb-6 flex items-center gap-2 text-xl">
              <UserRound className="text-brand size-5" />
              Personal information
            </h2>
            <form
              noValidate
              onSubmit={saveProfile}
              onChange={() => setSaved(false)}
              className="grid items-start gap-6 sm:grid-cols-[120px_1fr]"
            >
              <div className="text-center">
                <div className="bg-mint font-heading text-brand mx-auto flex size-24 items-center justify-center rounded-full text-3xl font-bold">
                  {form.name
                    .trim()
                    .split(/\s+/)
                    .filter(Boolean)
                    .map((part) => part[0]?.toUpperCase() ?? '')
                    .slice(0, 2)
                    .join('') || 'U'}
                </div>
                <p className="text-muted mt-3 text-xs">Your EventFlow profile</p>
              </div>
              <div className="space-y-5">
                <Input
                  label="Full name"
                  name="name"
                  autoComplete="name"
                  value={form.name}
                  error={errors.name}
                  onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                />
                <Input
                  label="Email address"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={form.email}
                  error={errors.email}
                  onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))}
                />
                <Input
                  label="City"
                  name="city"
                  autoComplete="address-level2"
                  value={form.city}
                  error={errors.city}
                  onChange={(e) => setForm((prev) => ({ ...prev, city: e.target.value }))}
                />
                <div className="flex flex-wrap items-center justify-end gap-4">
                  {saved && (
                    <p role="status" className="text-brand flex items-center gap-1.5 text-sm">
                      <CheckCircle2 className="size-4" />
                      Changes saved
                    </p>
                  )}
                  <Button type="submit">Save changes</Button>
                </div>
              </div>
            </form>
          </section>
          <section id="preferences" className="border-line rounded-xl border bg-white p-6">
            <div className="flex items-center justify-between gap-6">
              <div className="flex items-start gap-3">
                <Bell className="text-brand mt-1 size-5 shrink-0" />
                <div>
                  <h2 className="text-base">Event updates</h2>
                  <p className="text-muted mt-1 text-sm leading-6">
                    Receive updates about your upcoming bookings and events you follow.
                  </p>
                </div>
              </div>
              <button
                role="switch"
                aria-checked={form.notifications}
                aria-label="Event update notifications"
                onClick={toggleNotifications}
                className={`flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors ${form.notifications ? 'bg-brand hover:bg-brand-hover' : 'bg-line hover:bg-muted/35'}`}
              >
                <span
                  className={`size-5 rounded-full bg-white shadow-sm transition-transform ${form.notifications ? 'translate-x-5' : ''}`}
                />
              </button>
            </div>
          </section>
          <section>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-xl">Your latest good plan</h2>
              <Link
                href="/tickets"
                className="group text-brand hover:text-brand-hover flex items-center gap-2 text-sm font-semibold transition-colors"
              >
                All tickets{' '}
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </div>
            {latestBooking ? (
              <TicketCard booking={latestBooking} />
            ) : (
              <p className="border-line text-muted rounded-xl border bg-white p-6 text-sm">
                No confirmed bookings yet. Explore events to book your seats.
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
