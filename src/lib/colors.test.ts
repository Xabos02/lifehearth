import { describe, expect, it } from 'vitest';
import { ON_COLOR_DARK, PRESET_COLORS, isLightColor, toneOnLight } from './colors';

// Глиф на заливке цветом палитры — инициал участника, галочка задачи —
// обязан держать 4.5 (CLAUDE.md). Считаем контраст независимо от функции.
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe('isLightColor', () => {
  it('глиф, который она выбирает, держит 4.5 на каждом цвете палитры', () => {
    const bad = PRESET_COLORS
      .map((c) => ({ c, r: ratio(isLightColor(c) ? ON_COLOR_DARK : '#ffffff', c) }))
      .filter(({ r }) => r < 4.5)
      .map(({ c, r }) => `${c} ${r.toFixed(2)}`);
    expect(bad).toEqual([]);
  });

  it('короткий hex разворачивается: на #fff — тёмный глиф', () => {
    expect(isLightColor('#fff')).toBe(true);
    expect(isLightColor('#ffffff')).toBe(true);
  });
});

// Точка, полоса, рамка галочки цветом проекта — графика: 3:1 (WCAG 1.4.11).
// Белый на белой карточке давал 1.00, янтарный 1.67 (канва design/visible-details).
describe('toneOnLight', () => {
  // Худшая из светлых поверхностей — --lh-surface-2.
  const WORST = '#eff0f4';

  it('каждый цвет палитры держит 3 на светлых поверхностях', () => {
    const bad = PRESET_COLORS
      .flatMap((c) => [WORST, '#ffffff'].map((bg) => ({ c, bg, r: ratio(toneOnLight(c), bg) })))
      .filter(({ r }) => r < 3)
      .map(({ c, bg, r }) => `${c} на ${bg} ${r.toFixed(2)}`);
    expect(bad).toEqual([]);
  });

  it('цвет, который и так виден, не меняется', () => {
    const same = PRESET_COLORS.filter((c) => ratio(c, WORST) >= 3.1);
    expect(same.length).toBeGreaterThan(0);
    expect(same.map(toneOnLight)).toEqual(same);
  });

  it('короткий hex разворачивается, токен темы проходит как есть', () => {
    expect(toneOnLight('#fff')).toBe(toneOnLight('#ffffff'));
    expect(toneOnLight('var(--lh-accent)')).toBe('var(--lh-accent)');
  });
});
