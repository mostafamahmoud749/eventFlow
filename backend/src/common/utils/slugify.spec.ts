import { slugify } from './slugify.js';

describe('slugify', () => {
  it('lowercases words and replaces spaces with hyphens', () => {
    expect(slugify('Live Music Night')).toBe('live-music-night');
  });

  it('trims whitespace and strips leading or trailing punctuation', () => {
    expect(slugify('  !!!Cairo Jazz Fest 2026!!!  ')).toBe(
      'cairo-jazz-fest-2026',
    );
  });

  it('collapses repeated special characters into a single hyphen', () => {
    expect(slugify('Rock & Roll --- Live / VIP')).toBe('rock-roll-live-vip');
  });

  it('returns an empty string for whitespace or symbol-only input', () => {
    expect(slugify('   ')).toBe('');
    expect(slugify('***---!!!')).toBe('');
  });
});
