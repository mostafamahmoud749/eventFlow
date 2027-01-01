'use client';

import { useState } from 'react';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  ArrowLeft,
  AudioLines,
  CalendarDays,
  ChevronRight,
  House,
  Lock,
  Menu,
  Plus,
  Settings,
  ShieldAlert,
  Ticket,
  X,
} from 'lucide-react';
import Logo from '@/components/common/Logo';
import { useAuth } from '@/components/auth/AuthProvider';

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname().replace(/\/$/, '');
  const { user, isAuthenticated, isLoading } = useAuth();
  const [open, setOpen] = useState(false);

  const links = [
    { label: 'Overview', href: '/dashboard', icon: House },
    { label: 'My events', href: '/dashboard/events', icon: CalendarDays },
    { label: 'Reservations', href: '/dashboard/reservations', icon: Ticket },
    { label: 'Organization settings', href: '/dashboard/settings', icon: Settings },
  ];

  const active = links.find(
    (link) =>
      pathname === link.href ||
      (link.href !== '/dashboard' && pathname.startsWith(`${link.href}/`)),
  );

  const hasOrganizerAccess =
    isAuthenticated && (user?.role === 'ORGANIZER' || user?.role === 'ADMIN');

  const displayName = user?.name || 'Organizer';
  const initials = displayName
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .slice(0, 2)
    .join('');
  const workspaceLabel = user?.role === 'ADMIN' ? 'Admin workspace' : 'Organizer workspace';

  if (isLoading) {
    return (
      <div className="page-container flex min-h-screen items-center justify-center py-16">
        <p className="text-muted text-sm">Checking your organizer session…</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    const nextPath = pathname || '/dashboard';
    return (
      <div className="page-container flex min-h-screen items-center justify-center py-16">
        <div className="border-line max-w-md rounded-xl border bg-white p-8 text-center">
          <span className="bg-mint text-brand mx-auto mb-4 flex size-12 items-center justify-center rounded-full">
            <Lock className="size-5" />
          </span>
          <h1 className="text-2xl">Sign in to your organizer workspace</h1>
          <p className="text-muted mt-3 text-sm leading-6">
            Create events, manage ticket pricing, and publish live seat maps from your organizer
            account.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href={`/login?next=${encodeURIComponent(nextPath)}`} className="primary-link">
              Sign in
            </Link>
            <Link href="/register" className="secondary-link">
              Create organizer account
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!hasOrganizerAccess) {
    return (
      <div className="page-container flex min-h-screen items-center justify-center py-16">
        <div className="border-line max-w-md rounded-xl border bg-white p-8 text-center">
          <span className="text-amber mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-amber-50">
            <ShieldAlert className="size-5" />
          </span>
          <h1 className="text-2xl">Organizer access required</h1>
          <p className="text-muted mt-3 text-sm leading-6">
            You are signed in as <strong>{user?.email}</strong> ({user?.role}). Switch to an
            Organizer or Admin account to create and manage events.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href="/events" className="primary-link">
              Explore events
            </Link>
            <Link href="/profile" className="secondary-link">
              View profile
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen lg:pl-64">
      {open && (
        <button
          aria-label="Close organizer menu"
          className="bg-ink/30 fixed inset-0 z-40 lg:hidden"
          onClick={() => setOpen(false)}
        />
      )}
      <aside
        className={`border-line fixed inset-y-0 left-0 z-50 flex w-64 flex-col overflow-y-auto border-r bg-white p-5 transition-transform lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className="flex h-12 items-center justify-between">
          <Logo />
          <button
            className="text-muted hover:bg-mint hover:text-brand flex size-9 items-center justify-center rounded-lg transition-colors lg:hidden"
            aria-label="Close organizer menu"
            onClick={() => setOpen(false)}
          >
            <X className="size-5" />
          </button>
        </div>
        <div className="border-line mt-8 mb-6 flex items-center gap-3 rounded-lg border p-3">
          <div className="bg-ink flex size-9 shrink-0 items-center justify-center rounded-lg text-white">
            <AudioLines className="size-5" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{displayName}</p>
            <p className="text-muted mt-0.5 text-xs">{workspaceLabel}</p>
          </div>
        </div>
        <Link
          href="/dashboard/events/new"
          onClick={() => setOpen(false)}
          className="primary-link mb-5 w-full"
        >
          <Plus className="size-4" />
          Create an event
        </Link>
        <nav aria-label="Organizer navigation" className="space-y-1">
          {links.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              onClick={() => setOpen(false)}
              aria-current={active?.href === href ? 'page' : undefined}
              className={`flex min-h-12 items-center gap-3 rounded-lg px-3 py-3 text-sm transition-colors ${active?.href === href ? 'bg-mint text-brand font-semibold' : 'text-muted hover:bg-mint/60 hover:text-brand'}`}
            >
              <Icon className="size-5 shrink-0" />
              {label}
            </Link>
          ))}
        </nav>
        <div className="mt-auto pt-10">
          <Link
            href="/"
            className="text-muted hover:text-brand mb-5 flex items-center gap-2 text-sm transition-colors"
          >
            <ArrowLeft className="size-4" />
            Back to exploring
          </Link>
          <div className="border-line border-t pt-3">
            <Link
              href="/profile"
              className="group hover:bg-mint/60 hover:text-brand -mx-2 flex items-center gap-3 rounded-lg p-2 transition-colors"
            >
              <span className="bg-mint text-brand flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                {initials || 'OR'}
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold">{displayName}</p>
                <p className="text-muted mt-1 truncate text-[11px]">{user?.email}</p>
              </div>
            </Link>
          </div>
        </div>
      </aside>
      <header className="border-line flex h-20 items-center justify-between gap-4 border-b bg-white px-5 lg:px-10">
        <div className="flex items-center gap-3">
          <button
            aria-label="Open organizer menu"
            onClick={() => setOpen(true)}
            className="border-line hover:border-brand hover:text-brand flex size-11 items-center justify-center rounded-lg border bg-white transition-colors lg:hidden"
          >
            <Menu className="size-5" />
          </button>
          <p className="text-muted flex items-center gap-2 text-sm">
            <span className="hidden sm:inline">{displayName}</span>
            <ChevronRight className="hidden size-3 sm:inline" />
            <span className="text-ink font-medium">{active?.label || 'Overview'}</span>
          </p>
        </div>
        <span className="bg-mint text-brand rounded-full px-3 py-1.5 text-xs font-medium">
          {workspaceLabel}
        </span>
      </header>
      <div className="mx-auto max-w-[1380px] p-5 py-8 lg:p-10">{children}</div>
    </div>
  );
}
