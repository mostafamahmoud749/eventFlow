import type { ComponentPropsWithoutRef } from 'react';

type ButtonProps = ComponentPropsWithoutRef<'button'> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
};

export default function Button({
  children,
  type = 'button',
  variant = 'primary',
  className = '',
  ...props
}: ButtonProps) {
  const styles = {
    primary: 'bg-brand text-white enabled:hover:bg-brand-hover',
    secondary:
      'border border-line bg-white enabled:hover:border-brand enabled:hover:text-brand',
    ghost: 'text-muted enabled:hover:bg-mint enabled:hover:text-brand',
    danger:
      'border border-danger/40 bg-white text-danger enabled:hover:border-danger enabled:hover:bg-danger/5',
  };
  return (
    <button
      type={type}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${styles[variant]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
