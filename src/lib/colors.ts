/** Пресеты цветов для проектов, целей, задач и метрик. */
export const PRESET_COLORS = [
  '#7c9aff', // синий
  '#5b8def', // индиго
  '#22d3ee', // циан
  '#2dd4bf', // бирюзовый
  '#4ade80', // зелёный
  '#a3e635', // лаймовый
  '#fbbf24', // янтарный
  '#fb923c', // оранжевый
  '#f87171', // красный
  '#fb7185', // коралловый
  '#f472b6', // розовый
  '#e879f9', // фуксия
  '#c084fc', // фиолетовый
  '#a78bfa', // лавандовый
  '#94a3b8', // серый
  '#d4a373', // песочный
  // Электрик-индиго и фиолет сдвинуты на 0.01 по L (hue и хрома прежние):
  // #6366f1 и #8b5cf6 не держали 4.5 ни с белым глифом, ни с тёмным (4.47 /
  // 4.44). Записи, где старый hex уже сохранён, на нём и остаются.
  '#6063ed', // электрик-индиго
  '#0ea5e9', // небесный
  '#14b8a6', // тил
  '#10b981', // изумруд
  '#eab308', // золото
  '#ef4444', // алый
  '#ec4899', // маджента
  '#8e5ffa', // фиолет
  '#0891b2', // глубокий циан
  '#78716c', // камень
  '#ffffff', // белый
];

/** Тёмный глиф поверх заливок пользовательским цветом — то же значение, что
 *  --app-on-light (oklch(0.18 0.015 285)) в index.css. */
export const ON_COLOR_DARK = '#111118';

/** Шесть цифр без решётки. Цвет участника с сервера бывает и коротким (#fff):
 *  без разворота белый участник получал белый инициал. */
function hex6(hex: string): string {
  const h = hex.replace('#', '');
  return h.length === 3 ? [...h].map((c) => c + c).join('') : h;
}

/** Каналы в линейном свете — в нём считают яркость по WCAG. */
function linear(h: string): number[] {
  return [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
}

function luminance(h: string): number {
  const [r, g, b] = linear(h);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Нужен ли поверх этого цвета тёмный глиф, а не белый: какой из двух
 *  контрастнее по WCAG. Прежний порог яркости (186) оставлял белый на 23
 *  цветах палитры из 27 — 1.74–4.47 при норме 4.5 (канва design/contrast). */
export function isLightColor(hex: string): boolean {
  const h = hex6(hex);
  if (h.length < 6) return false;
  const l = luminance(h);
  return (l + 0.05) / (luminance(ON_COLOR_DARK.slice(1)) + 0.05) > 1.05 / (l + 0.05);
}

/** Тот же цвет для светлой темы: темнее ровно настолько, чтобы точка, рамка
 *  или полоса держали 3:1 (WCAG 1.4.11). 21 цвет палитры из 27 там бледнее:
 *  белый на белой карточке — 1.00, янтарный 1.67 (канва design/visible-details,
 *  выбор владельца 23.12.2026). Каналы умножаются на одно число в линейном
 *  свете — оттенок остаётся, меняется яркость. Меряем по худшей светлой
 *  поверхности (--lh-surface-2 = #eff0f4), цель 3.1 — запас на округление. */
export function toneOnLight(color: string): string {
  const h = hex6(color);
  if (!/^[\da-f]{6}$/i.test(h)) return color; // токен темы уже подобран под неё
  const k = ((luminance('eff0f4') + 0.05) / 3.1 - 0.05) / luminance(h);
  if (!(k < 1)) return color;
  const channel = (c: number) => {
    const v = c * k;
    const s = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(s * 255).toString(16).padStart(2, '0');
  };
  return `#${linear(h).map(channel).join('')}`;
}

/** Пользовательский цвет метки. Ставится вместе с классом user-tone (index.css):
 *  он выбирает нужную из двух переменных по теме, а красит элемент var(--tone). */
export function toneVars(color: string): Record<`--tone-${'dark' | 'light'}`, string> {
  return { '--tone-dark': color, '--tone-light': toneOnLight(color) };
}

/** Кружок выбора цвета показывает сам цвет, поэтому белому на белой шторке
 *  светлой темы нужна граница — как белому аватару (MemberAvatar). Тенью, а не
 *  ring: кольцом размечен выбранный. */
export function swatchEdge(color: string): string {
  return color === '#ffffff' ? 'shadow-[inset_0_0_0_1px_var(--lh-text-secondary)]' : '';
}
