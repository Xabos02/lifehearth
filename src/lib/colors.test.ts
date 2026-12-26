import { describe, expect, it } from 'vitest';
import { EN } from './i18n/en';
import { CLASSIC, ON_COLOR_DARK, PRESET_COLORS, SWATCHES, isLightColor, sameColor, toneFill, toneOnDark, toneOnLight } from './colors';

const COLORS = SWATCHES.map((s) => s.value);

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

// Набор для выбора (просьба Влада, 26.12.2026): классические — первыми и под
// своими именами, прежние цвета на месте.
describe('SWATCHES', () => {
  it('начинается с классических', () => {
    expect(SWATCHES.slice(0, CLASSIC.length)).toEqual(CLASSIC);
    expect(CLASSIC.map((s) => s.name)).toEqual([
      'Красный', 'Оранжевый', 'Жёлтый', 'Зелёный', 'Голубой', 'Синий', 'Фиолетовый', 'Розовый', 'Коричневый', 'Чёрный', 'Серый', 'Белый',
    ]);
  });

  it('жёлтый — жёлтый, зелёный — зелёный: тон классических не уплывает к соседям', () => {
    const hue = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      const max = Math.max(r, g, b);
      const d = max - Math.min(r, g, b);
      const h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return Math.round((h * 60 + 360) % 360);
    };
    const of = (name: string) => hue(SWATCHES.find((s) => s.name === name)!.value);
    expect(of('Красный')).toBe(0);
    expect(of('Оранжевый')).toBe(30);
    expect(of('Жёлтый')).toBeGreaterThanOrEqual(52); // янтарный — 43, золотой — 45
    expect(of('Жёлтый')).toBeLessThanOrEqual(60);
    expect(of('Зелёный')).toBe(120); // «зелёные» прежнего набора — 142 и 160
    expect(of('Синий')).toBeGreaterThanOrEqual(220);
    expect(of('Синий')).toBeLessThanOrEqual(240);
    expect(of('Розовый')).toBe(330);
  });

  it('ни один прежний цвет не пропал, повторов нет', () => {
    expect(PRESET_COLORS.filter((c) => !COLORS.includes(c))).toEqual([]);
    // Своя палитра копилок до 1.111.0.
    const savings = ['#7c9cff', '#a78bfa', '#f472b6', '#fb923c', '#facc15', '#4ade80', '#22d3ee', '#f87171'];
    expect(savings.filter((c) => !COLORS.some((s) => sameColor(c, s)))).toEqual([]);
    expect(new Set(COLORS).size).toBe(COLORS.length);
  });

  it('у каждого цвета своё имя на обоих языках', () => {
    const ru = SWATCHES.map((s) => s.name);
    const en = ru.map((n) => EN[n]);
    expect(ru.filter((n) => !EN[n])).toEqual([]);
    expect(new Set(ru).size).toBe(ru.length);
    expect(en.filter((n, i) => en.indexOf(n) !== i)).toEqual([]);
  });

  it('цвет участника семьи считается по прежним 27: ни порядок, ни число не меняются', () => {
    // familyRepo: PRESET_COLORS[хеш % длина]. Вставка сменила бы цвет людям.
    expect(PRESET_COLORS.join(' ')).toBe(
      '#7c9aff #5b8def #22d3ee #2dd4bf #4ade80 #a3e635 #fbbf24 #fb923c #f87171 #fb7185 #f472b6 #e879f9 #c084fc #a78bfa ' +
        '#94a3b8 #d4a373 #6063ed #0ea5e9 #14b8a6 #10b981 #eab308 #ef4444 #ec4899 #8e5ffa #0891b2 #78716c #ffffff',
    );
  });
});

describe('isLightColor', () => {
  it('глиф, который она выбирает, держит 4.5 на каждом цвете палитры', () => {
    const bad = COLORS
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
    const bad = COLORS
      .flatMap((c) => [WORST, '#ffffff'].map((bg) => ({ c, bg, r: ratio(toneOnLight(c), bg) })))
      .filter(({ r }) => r < 3)
      .map(({ c, bg, r }) => `${c} на ${bg} ${r.toFixed(2)}`);
    expect(bad).toEqual([]);
  });

  it('цвет, который и так виден, не меняется', () => {
    const same = COLORS.filter((c) => ratio(c, WORST) >= 3.1);
    expect(same.length).toBeGreaterThan(0);
    expect(same.map((c) => toneOnLight(c))).toEqual(same);
  });

  it('короткий hex разворачивается, токен темы проходит как есть', () => {
    expect(toneOnLight('#fff')).toBe(toneOnLight('#ffffff'));
    expect(toneOnLight('var(--lh-accent)')).toBe('var(--lh-accent)');
  });
});

// То же в тёмной теме: чёрный на чёрном — 1.05.
describe('toneOnDark', () => {
  const WORST = '#22222d'; // --lh-surface-2

  it('каждый цвет набора держит 3 на тёмных поверхностях', () => {
    const bad = COLORS
      .flatMap((c) => [WORST, '#18181f', '#111118', '#08080f'].map((bg) => ({ c, bg, r: ratio(toneOnDark(c), bg) })))
      .filter(({ r }) => r < 3)
      .map(({ c, bg, r }) => `${c} на ${bg} ${r.toFixed(2)}`);
    expect(bad).toEqual([]);
  });

  it('светлеет один чёрный: прежние цвета в тёмной теме не меняются', () => {
    expect(COLORS.filter((c) => toneOnDark(c) !== c)).toEqual(['#000000']);
  });

  it('токен темы проходит как есть', () => {
    expect(toneOnDark('var(--lh-accent)')).toBe('var(--lh-accent)');
  });
});

// Влад, 26.12.2026: «классические цвета должны быть классическими» — жёлтый,
// затемнённый до 3:1, в списке на светлой теме читался горчичным.
describe('toneFill', () => {
  it('классический цвет залит собой, видимость держит кромка', () => {
    for (const { value } of CLASSIC) {
      const s = toneFill(value) as Record<string, string>;
      expect(s.background).toBe(value);
      expect(s.boxShadow).toBe('inset 0 0 0 1px var(--tone)');
      expect(ratio(s['--tone-light'], '#eff0f4')).toBeGreaterThanOrEqual(3);
      expect(ratio(s['--tone-dark'], '#22222d')).toBeGreaterThanOrEqual(3);
    }
  });

  it('остальные 36 цветов и токены темы — как были, без кромки', () => {
    for (const c of [...COLORS.slice(CLASSIC.length), 'var(--lh-accent)']) {
      expect(toneFill(c)).toMatchObject({ background: 'var(--tone)', boxShadow: undefined });
    }
  });
});
