'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export type SelectOption = {
  value: string;
  label: string;
};

type SelectProps = {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  id?: string;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
  disabled?: boolean;
  icon?: ReactNode;
  className?: string;
  triggerClassName?: string;
  align?: 'left' | 'right';
};

export default function Select({
  options,
  value,
  defaultValue,
  onChange,
  name,
  id,
  ariaLabel,
  ariaInvalid = false,
  ariaDescribedBy,
  disabled = false,
  icon,
  className = '',
  triggerClassName = '',
  align = 'left',
}: SelectProps) {
  const generatedId = useId();
  const listboxId = `${generatedId}-listbox`;
  const isControlled = value !== undefined;

  const [internalValue, setInternalValue] = useState(
    () => defaultValue ?? options[0]?.value ?? '',
  );
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const selectedValue = isControlled ? value : internalValue;
  const selectedIndex = options.findIndex((option) => option.value === selectedValue);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : options[0];

  useEffect(() => {
    if (!open) return;

    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  function openMenu() {
    if (disabled || options.length === 0) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function closeMenu() {
    setOpen(false);
    setActiveIndex(-1);
  }

  function selectOption(option: SelectOption) {
    if (!isControlled) {
      setInternalValue(option.value);
    }
    onChange?.(option.value);
    closeMenu();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled || options.length === 0) return;

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (!open) {
          openMenu();
        } else {
          setActiveIndex((prev) => (prev + 1) % options.length);
        }
        break;
      case 'ArrowUp':
        event.preventDefault();
        if (!open) {
          openMenu();
        } else {
          setActiveIndex((prev) => (prev <= 0 ? options.length - 1 : prev - 1));
        }
        break;
      case 'Home':
        if (open) {
          event.preventDefault();
          setActiveIndex(0);
        }
        break;
      case 'End':
        if (open) {
          event.preventDefault();
          setActiveIndex(options.length - 1);
        }
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (open) {
          const targetOption = options[activeIndex >= 0 ? activeIndex : 0];
          if (targetOption) selectOption(targetOption);
        } else {
          openMenu();
        }
        break;
      case 'Escape':
        if (open) {
          event.preventDefault();
          closeMenu();
        }
        break;
      case 'Tab':
        if (open) {
          closeMenu();
        }
        break;
      default:
        break;
    }
  }

  const triggerStateClass = ariaInvalid
    ? open
      ? 'border-danger bg-white text-ink ring-2 ring-danger/15'
      : 'border-danger bg-white text-ink'
    : open
      ? 'border-brand bg-white text-ink ring-2 ring-brand/15'
      : 'border-line bg-canvas/55 text-ink enabled:hover:border-brand enabled:hover:bg-canvas';

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      {name && <input type="hidden" name={name} value={selectedValue} />}
      <button
        type="button"
        id={id}
        role="combobox"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-invalid={ariaInvalid || undefined}
        aria-describedby={ariaDescribedBy}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={handleKeyDown}
        className={`flex min-h-11 w-full items-center gap-2 rounded-lg border px-3 text-left text-sm transition-colors focus:outline-none focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${triggerStateClass} ${triggerClassName}`}
      >
        {icon && <span className="text-muted shrink-0">{icon}</span>}
        <span className="min-w-0 flex-1 truncate">{selectedOption?.label ?? ''}</span>
        <ChevronDown
          className={`text-muted ml-auto size-4 shrink-0 transition-transform duration-150 ${open ? 'text-brand rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className={`border-line shadow-card absolute top-[calc(100%+6px)] z-50 w-full overflow-hidden rounded-xl border bg-white p-1.5 ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <div className="max-h-60 overflow-y-auto">
            {options.map((option, index) => {
              const selected = option.value === selectedValue;
              const active = index === activeIndex;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => selectOption(option)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                    selected
                      ? 'bg-mint text-brand font-semibold'
                      : active
                        ? 'bg-mint/60 text-brand'
                        : 'text-ink hover:bg-mint/60 hover:text-brand'
                  }`}
                >
                  <span className="truncate">{option.label}</span>
                  {selected && <Check className="size-4 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
