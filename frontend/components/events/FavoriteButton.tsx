'use client';

import { useContext } from 'react';
import { Heart } from 'lucide-react';
import { PreferencesContext } from '@/components/common/PreferencesProvider';

type FavoriteButtonProps = { id: string; title: string };

export default function FavoriteButton({ id, title }: FavoriteButtonProps) {
  const { preferences, setPreferences } = useContext(PreferencesContext);
  const selected = preferences.favorites.includes(id);
  function toggleFavorite() {
    setPreferences((prev) => ({
      ...prev,
      favorites: selected ? prev.favorites.filter((item) => item !== id) : [...prev.favorites, id],
    }));
  }
  return (
    <button
      aria-label={`${selected ? 'Unsave' : 'Save'} ${title}`}
      aria-pressed={selected}
      onClick={toggleFavorite}
      className="text-ink hover:text-coral flex size-11 items-center justify-center rounded-full bg-white/95 shadow-sm transition hover:scale-105 hover:bg-white"
    >
      <Heart className={`size-5 ${selected ? 'fill-coral text-coral' : ''}`} />
    </button>
  );
}
