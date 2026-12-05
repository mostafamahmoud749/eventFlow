import { CircleDot, Drama, Layers, Music2, Palette, Sparkles } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Category } from '@/types';

export const categoryIcons: Record<string, LucideIcon> = {
  Music: Music2,
  Sports: CircleDot,
  Arts: Palette,
  Theatre: Drama,
  Workshops: Layers,
};

const normalizedCategoryIcons: Record<string, LucideIcon> = {
  music: Music2,
  sports: CircleDot,
  arts: Palette,
  theatre: Drama,
  workshops: Layers,
};

export function getCategoryIcon(category: Category | string | null | undefined): LucideIcon {
  if (!category) return Sparkles;
  const key =
    typeof category === 'string'
      ? category.trim().toLowerCase()
      : (category.slug || category.name).trim().toLowerCase();
  return normalizedCategoryIcons[key] ?? Sparkles;
}

type CategoryBadgeProps = {
  category: Category | string | null | undefined;
};

export default function CategoryBadge({ category }: CategoryBadgeProps) {
  if (!category) return null;

  const label = typeof category === 'string' ? category : category.name;
  const Icon = getCategoryIcon(category);

  return (
    <span className="bg-mint text-brand inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold">
      <Icon className="size-3.5" />
      {label}
    </span>
  );
}
