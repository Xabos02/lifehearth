import type { CSSProperties } from 'react';

/** Прежний набор. Список закреплён: по нему считается цвет участника семьи
 *  (familyRepo — хеш по длине), и вставка сменила бы цвет людям, а первый —
 *  цвет по умолчанию. Новые цвета — в SWATCHES. */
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

export interface Swatch {
  value: string;
  /** Имя для чтеца — русское, оно же ключ перевода. */
  name: string;
}

/** Набор для выбора цвета — один на всё приложение (просьба Влада, 26.12.2026:
 *  «именно самого классического зелёного нету»). Классические первыми, дальше
 *  по тону: прежние 27 и десяток новых оттенков. Всего 48 — ровные ряды по
 *  восемь на экране 390–402px.
 *  Синий, красный и коричневый чуть светлее или темнее «чистых»: #0000ff на
 *  тёмной теме — 1.83:1, а на #f50000 ни белая, ни тёмная галочка не держит 4.5. */
export const CLASSIC: Swatch[] = [
  { value: '#eb0000', name: 'Красный' },
  { value: '#ff8000', name: 'Оранжевый' },
  { value: '#ffe600', name: 'Жёлтый' },
  { value: '#00a800', name: 'Зелёный' },
  { value: '#4fc3ff', name: 'Голубой' },
  { value: '#2563ff', name: 'Синий' },
  { value: '#a42bf2', name: 'Фиолетовый' },
  { value: '#ff5cad', name: 'Розовый' },
  { value: '#a85f24', name: 'Коричневый' },
  { value: '#000000', name: 'Чёрный' },
  { value: '#808080', name: 'Серый' },
  { value: '#ffffff', name: 'Белый' },
];

export const SWATCHES: Swatch[] = [
  ...CLASSIC,
  { value: '#ef4444', name: 'Алый' },
  { value: '#f87171', name: 'Светло-красный' },
  { value: '#fb7185', name: 'Коралловый' },
  { value: '#cc5c3a', name: 'Терракотовый' },
  { value: '#c77b30', name: 'Медный' },
  { value: '#d4a373', name: 'Песочный' },
  { value: '#fb923c', name: 'Светло-оранжевый' },
  { value: '#ffc48c', name: 'Персиковый' },
  { value: '#ead9b8', name: 'Бежевый' },
  { value: '#fbbf24', name: 'Янтарный' },
  { value: '#eab308', name: 'Золотой' },
  { value: '#facc15', name: 'Солнечный' },
  { value: '#8c8c23', name: 'Оливковый' },
  { value: '#a3e635', name: 'Лаймовый' },
  { value: '#9caf88', name: 'Шалфейный' },
  { value: '#4ade80', name: 'Светло-зелёный' },
  { value: '#1e8549', name: 'Хвойный' },
  { value: '#98f5c8', name: 'Мятный' },
  { value: '#10b981', name: 'Изумрудный' },
  { value: '#2dd4bf', name: 'Бирюзовый' },
  { value: '#14b8a6', name: 'Сине-зелёный' },
  { value: '#22d3ee', name: 'Циан' },
  { value: '#0891b2', name: 'Тёмный циан' },
  { value: '#0ea5e9', name: 'Небесный' },
  { value: '#007fff', name: 'Лазурный' },
  { value: '#94a3b8', name: 'Серо-голубой' },
  { value: '#5b8def', name: 'Джинсовый' },
  { value: '#7c9aff', name: 'Васильковый' },
  { value: '#6063ed', name: 'Индиго' },
  { value: '#a78bfa', name: 'Лавандовый' },
  { value: '#8e5ffa', name: 'Сине-фиолетовый' },
  { value: '#c084fc', name: 'Сиреневый' },
  { value: '#e879f9', name: 'Фуксия' },
  { value: '#f472b6', name: 'Светло-розовый' },
  { value: '#ec4899', name: 'Маджента' },
  { value: '#78716c', name: 'Каменный' },
];

/** Записи хранят и цвета, которых в наборе уже нет: они сдвинуты на глаз
 *  незаметно (копилки начинали с #7c9cff). В выборе отмечен их преемник. */
const MOVED: Record<string, string> = { '#7c9cff': '#7c9aff', '#6366f1': '#6063ed', '#8b5cf6': '#8e5ffa' };

export function sameColor(a: string | null, b: string): boolean {
  return a !== null && (MOVED[a] ?? a) === b;
}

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

function toHex(channels: number[]): string {
  const channel = (v: number) => {
    const s = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(s * 255).toString(16).padStart(2, '0');
  };
  return `#${channels.map(channel).join('')}`;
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
export function toneOnLight(color: string, ratio = 3.1): string {
  const h = hex6(color);
  if (!/^[\da-f]{6}$/i.test(h)) return color; // токен темы уже подобран под неё
  const k = ((luminance('eff0f4') + 0.05) / ratio - 0.05) / luminance(h);
  if (!(k < 1)) return color;
  return toHex(linear(h).map((c) => c * k));
}

/** То же для тёмной темы — нужно одному чёрному (на поверхности — 1.05:1):
 *  метка становится серой, как белая в светлой. Умножать ноль бесполезно,
 *  поэтому подмешиваем белый в линейном свете. ratio — к --lh-surface-2
 *  (#22222d), худшей из тёмных поверхностей. 3.1 — метке; 3.6 — цифре у имени
 *  проекта: она стоит на --lh-bg, и там это 4.5; 4.2 — значку открытой папки. */
export function toneOnDark(color: string, ratio = 3.1): string {
  const h = hex6(color);
  if (!/^[\da-f]{6}$/i.test(h)) return color;
  const l = luminance(h);
  const white = ((luminance('22222d') + 0.05) * ratio - 0.05 - l) / (1 - l);
  if (!(white > 0)) return color;
  return toHex(linear(h).map((c) => c + (1 - c) * white));
}

/** Пользовательский цвет метки. Ставится вместе с классом user-tone (index.css):
 *  он выбирает нужную из двух переменных по теме, а красит элемент var(--tone). */
export function toneVars(color: string, ratio?: number): Record<`--tone-${'dark' | 'light'}`, string> {
  return { '--tone-dark': toneOnDark(color, ratio), '--tone-light': toneOnLight(color, ratio) };
}

/** Чем залить метку: классический цвет остаётся собой в обеих темах (Влад,
 *  26.12.2026: «классические цвета должны быть классическими» — жёлтый,
 *  затемнённый до 3:1, читался горчичным), остальные — прежним var(--tone). */
export function toneBody(color: string): string {
  return CLASSIC.some((c) => c.value === color) ? color : 'var(--tone)';
}

/** Метка целиком — точка или полоса. Видимость классическому держит кромка в
 *  пиксель тем же цветом, доведённым до 3:1: внутри метки, размер прежний.
 *  ratio — запас для цветной подложки: у выбранного дня в барабане 3.6. */
export function toneFill(color: string, ratio?: number): CSSProperties {
  const background = toneBody(color);
  return { ...toneVars(color, ratio), background, boxShadow: background === color ? 'inset 0 0 0 1px var(--tone)' : undefined };
}

/** Кружок выбора цвета показывает сам цвет, поэтому белому на белой шторке и
 *  чёрному на чёрной нужна граница — как белому аватару (MemberAvatar). Тенью,
 *  а не обводкой: ею размечен выбранный. */
export function swatchEdge(color: string): string {
  return color === '#ffffff' || color === '#000000' ? 'shadow-[inset_0_0_0_1px_var(--lh-text-secondary)]' : '';
}
