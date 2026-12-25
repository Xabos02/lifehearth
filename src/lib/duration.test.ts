import { afterEach, describe, expect, it } from 'vitest';
import { compactDuration } from './duration';
import { setLang } from './i18n';

afterEach(() => setLang('ru'));

describe('compactDuration', () => {
  it('дробные часы — по языку: запятая в русском, точка в английском', () => {
    expect(compactDuration(90)).toBe('1,5ч');
    setLang('en');
    expect(compactDuration(90)).toBe('1.5h');
  });

  it('целые часы и минуты — без дроби, ноль — пусто', () => {
    expect(compactDuration(0)).toBe('');
    expect(compactDuration(45)).toBe('45\u00A0мин');
    expect(compactDuration(120)).toBe('2ч');
  });
});
