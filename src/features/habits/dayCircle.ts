import type { CSSProperties } from 'react';
import type { Habit } from '../../db/types';
import { isLightColor, ON_COLOR_DARK, toneFill, toneVars } from '../../lib/colors';
import type { DayState } from '../../lib/habits';
import { t } from '../../lib/i18n';
import { decimal } from '../health/workoutText';

/** Дата → значение живой отметки. */
export type Marks = Map<string, number | null>;

const STATE_WORD: Record<DayState, () => string> = {
  done: () => t('Сделано'),
  slip: () => t('Срыв'),
  part: () => t('Меньше цели'),
  open: () => t('Нет отметки'),
  miss: () => t('Нет отметки'),
  off: () => t('Не по плану'),
  frozen: () => t('Заморозка'),
  before: () => t('Привычки ещё не было'),
  future: () => '',
};

/** Подпись дня для диктора: что покажет кружок и что сделает нажатие. */
export function dayLabel(habit: Habit, state: DayState, value: number, can: boolean): string {
  const amount =
    habit.target != null && value > 0
      ? t('{a} из {b}', { a: decimal(value, 3), b: `${decimal(habit.target, 3)} ${habit.unit}`.trim() })
      : '';
  let word = STATE_WORD[state]();
  if (habit.quitSince) {
    if (can) word = state === 'slip' ? t('Убрать срыв') : t('Отметить срыв');
    else if (state === 'done') word = t('Без срыва');
    else if (state === 'open') word = t('День ещё идёт');
  } else if (can) word = habit.target != null ? t('Ввести значение') : state === 'done' ? t('Снять отметку') : t('Выполнить');
  return [amount, word].filter(Boolean).join(', ');
}

/** Серия привычки «N раз в неделю» считается неделями. */
export const WEEKS = ['неделя', 'недели', 'недель'] as const;

/** «2 из 3 на этой неделе» у привычки «N раз в неделю». */
export const weekText = (done: number, times: number) => t('{done} из {n} на этой неделе', { done, n: times });

/** Число в кружок и под день. Вниз, а не по правилам: 7,96 из 8 — ещё не 8.
 *  От ста — целыми, иначе шире ячейки месяца; точное — в подписи и в окне. */
export function shortValue(value: number): string {
  const step = value >= 100 ? 1 : 10;
  const down = Math.floor(value * step + 1e-6) / step;
  return down > 0 ? decimal(down, 1) : '';
}

/** Заливка сделанного дня. Белый на светлом и чёрный на тёмном — серым 3:1
 *  (var(--tone)): своим цветом залитый кружок не отличить от пустого кольца. */
export function doneFill(color: string): CSSProperties {
  const vanishes = color === '#ffffff' || color === '#000000';
  return vanishes ? { ...toneVars(color), background: 'var(--tone)' } : toneFill(color);
}

/** Лента серии — 20% цвета: на 25% снежинка чёрной привычки уже ниже 3:1.
 *  Красный сквозь белое — розовый, а розового в оформлении нет (PROTOCOL.md
 *  §1.3): у красных и розовых, от 325° до 12° по кругу, в светлой она серая. */
export function bandClass(color: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const min = Math.min(g, b);
  const turn = (g - b) / (r - min); // доля от 60°: 0 — чистый красный
  return `bg-(--tone) opacity-20 ${r > min && r >= Math.max(g, b) && turn > -0.58 && turn < 0.2 ? 'light:bg-lh-text-secondary' : ''}`;
}

/** Кружок дня: сделано — заливка цветом привычки, нет отметки — серое кольцо
 *  (сегодня у галочки — цветом привычки), меньше цели — часть кольца. У
 *  «бросаю» сегодня серое: цветное кольцо зовёт нажать, а нажатие — срыв. */
export function dayCircle(habit: Habit, state: DayState): { className: string; style: CSSProperties } {
  const tone = toneVars(habit.color) as CSSProperties;
  const base = 'user-tone flex items-center justify-center rounded-full tabular-nums';
  if (state === 'done') {
    const color = isLightColor(habit.color) ? ON_COLOR_DARK : '#fff';
    return { className: `${base} font-semibold`, style: { ...doneFill(habit.color), color } };
  }
  if (state === 'open' && habit.target == null && !habit.quitSince) return { className: `${base} border-2 font-semibold`, style: { ...tone, borderColor: 'var(--tone)' } };
  if (state === 'miss' || state === 'slip' || state === 'part' || state === 'open') return { className: `${base} border border-lh-text-secondary`, style: tone };
  return { className: base, style: tone };
}
