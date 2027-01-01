'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  CalendarPlus,
  Check,
  Eye,
  EyeOff,
  Loader2,
  Ticket,
} from 'lucide-react';
import Button from '@/components/common/Button';
import Input from '@/components/common/Input';
import { useAuth } from '@/components/auth/AuthProvider';
import { parseApiError } from '@/lib/api/auth';
import type { RegisterRole } from '@/types';

type AuthFormProps = { register?: boolean };

export default function AuthForm({ register = false }: AuthFormProps) {
  const { login, register: registerAccount } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<RegisterRole>('ATTENDEE');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const next = params.get('next') || '';
  const safeNext =
    next.startsWith('/') && !next.startsWith('//') && !next.includes('\\') ? next : '/profile';

  function updateField(field: keyof typeof form, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors((prev) => {
        const updated = { ...prev };
        delete updated[field];
        return updated;
      });
    }
    if (formError) {
      setFormError(null);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const fieldErrors: Record<string, string> = {};
    if (register && form.confirm !== form.password) {
      fieldErrors.confirm = 'The passwords don’t match.';
    }

    if (Object.keys(fieldErrors).length) {
      setErrors(fieldErrors);
      return;
    }

    setErrors({});
    setIsSubmitting(true);

    try {
      const authenticatedUser = register
        ? await registerAccount({
            name: form.name.trim(),
            email: form.email.trim(),
            password: form.password,
            role,
          })
        : await login({
            email: form.email.trim(),
            password: form.password,
          });

      router.push(
        register && authenticatedUser.role === 'ORGANIZER' && !next ? '/dashboard' : safeNext,
      );
    } catch (error) {
      const parsed = parseApiError(error);
      const knownFields = register ? ['name', 'email', 'password', 'role'] : ['email', 'password'];
      const mappedFieldErrors: Record<string, string> = {};

      for (const [key, value] of Object.entries(parsed.fieldErrors)) {
        if (knownFields.includes(key)) {
          mappedFieldErrors[key] = value;
        }
      }

      setErrors(mappedFieldErrors);

      if (Object.keys(mappedFieldErrors).length === 0) {
        setFormError(parsed.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md">
      <span className="text-brand text-xs font-semibold tracking-[2px]">
        {register ? 'MORE GOOD PLANS AHEAD' : 'GOOD TO SEE YOU AGAIN'}
      </span>
      <h1 className="mt-3 text-3xl leading-tight lg:text-4xl">
        {register ? 'Make room for great experiences.' : 'Welcome back.'}
      </h1>
      <p className="text-muted mt-4 mb-7 text-sm leading-6">
        {register
          ? 'Discover your next favorite thing. Create your EventFlow account.'
          : 'Your tickets, saved events, and next great night are waiting.'}
      </p>
      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        {formError && (
          <div
            role="alert"
            className="border-danger/30 bg-danger/5 text-danger flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}
        {register && (
          <div>
            <fieldset className="grid grid-cols-2 gap-3" disabled={isSubmitting}>
              <legend className="sr-only">Account interest</legend>
              {[
                { value: 'ATTENDEE' as const, label: 'Book events', icon: Ticket },
                { value: 'ORGANIZER' as const, label: 'Organize events', icon: CalendarPlus },
              ].map(({ value, label, icon: Icon }) => (
                <label
                  key={value}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border p-3 text-xs font-semibold transition-colors ${role === value ? 'border-brand bg-mint text-brand' : 'border-line hover:border-brand hover:text-brand'}`}
                >
                  <input
                    type="radio"
                    name="role"
                    checked={role === value}
                    onChange={() => {
                      setRole(value);
                      if (errors.role) {
                        setErrors((prev) => {
                          const updated = { ...prev };
                          delete updated.role;
                          return updated;
                        });
                      }
                    }}
                    className="sr-only"
                  />
                  <Icon className="size-5" />
                  {label}
                  {role === value && <Check className="ml-auto size-4" />}
                </label>
              ))}
            </fieldset>
            {errors.role && (
              <p role="alert" className="text-danger mt-1.5 text-sm">
                {errors.role}
              </p>
            )}
          </div>
        )}
        {register && (
          <Input
            label="Full name"
            name="name"
            autoComplete="name"
            placeholder="Your full name"
            value={form.name}
            error={errors.name}
            disabled={isSubmitting}
            onChange={(e) => updateField('name', e.target.value)}
          />
        )}
        <Input
          label="Email address"
          name="email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={form.email}
          error={errors.email}
          disabled={isSubmitting}
          onChange={(e) => updateField('email', e.target.value)}
        />
        <div className="relative">
          <Input
            label="Password"
            name="password"
            type={showPassword ? 'text' : 'password'}
            autoComplete={register ? 'new-password' : 'current-password'}
            placeholder={
              register
                ? 'At least 8 characters with letter, number & symbol'
                : 'Enter your password'
            }
            value={form.password}
            error={errors.password}
            disabled={isSubmitting}
            onChange={(e) => updateField('password', e.target.value)}
          />
          <button
            type="button"
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            onClick={() => setShowPassword(!showPassword)}
            disabled={isSubmitting}
            className="text-muted hover:text-brand hover:bg-mint/60 absolute top-8 right-2 flex size-10 items-center justify-center rounded-md transition-colors disabled:opacity-45"
          >
            {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </div>
        {register && (
          <Input
            label="Confirm password"
            name="confirm"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="Enter your password again"
            value={form.confirm}
            error={errors.confirm}
            disabled={isSubmitting}
            onChange={(e) => updateField('confirm', e.target.value)}
          />
        )}
        <Button type="submit" disabled={isSubmitting} className="w-full">
          {isSubmitting ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              {register ? 'Creating account…' : 'Logging in…'}
            </>
          ) : (
            <>
              {register ? 'Create account' : 'Log in'}
              <ArrowRight className="size-4" />
            </>
          )}
        </Button>
      </form>
      <p className="text-muted mt-6 text-center text-sm">
        {register ? 'Already part of the good times?' : 'New to EventFlow?'}{' '}
        <Link
          href={`${register ? '/login' : '/register'}${next ? `?next=${encodeURIComponent(safeNext)}` : ''}`}
          className="text-brand hover:text-brand-hover font-semibold underline-offset-4 transition-colors hover:underline"
        >
          {register ? 'Log in' : 'Create an account'}
        </Link>
      </p>
    </div>
  );
}
