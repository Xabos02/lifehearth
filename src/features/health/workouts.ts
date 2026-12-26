import type { WorkoutType } from '../../db/types';
import { CLASSIC, type Swatch } from '../../lib/colors';
import { EN } from '../../lib/i18n/en';

// Справочник видов тренировок: подпись, есть ли дистанция, минуты по
// умолчанию (чтобы отметить занятие в два касания).
//
// Набор — от занятий владельца (бег, бокс на мешке, гири, отжимания/планка =
// силовая) плюс самое частое у остальных: ходьба, вело, плавание, растяжка.

export interface WorkoutKind {
  value: WorkoutType;
  label: string;
  hasDistance: boolean;
  defaultMinutes: number;
}

/** Цвет отметки тренировки — один на все виды (выбор владельца 16.11.2026,
 *  канва design/sport-color): кружок дня в календаре, точка в строках
 *  тренировок и на «Сегодня», полосы «по видам». До того у каждого вида был
 *  свой цвет. По умолчанию — green.
 *
 *  Эти пять — токены темы: сами меняются вместе с ней, замер кружка (карточка,
 *  вторая поверхность, подложка барабана, обе темы) — не ниже 4.11 при норме
 *  для графики 3. */
const THEME_COLORS = [
  { value: 'green', name: 'Изумрудный', paint: 'var(--app-success)' },
  { value: 'blue', name: 'Небесный', paint: 'var(--app-frost)' },
  { value: 'violet', name: 'Сине-фиолетовый', paint: 'var(--app-accent-2)' },
  { value: 'gold', name: 'Золотой', paint: 'var(--lh-accent)' },
  { value: 'red', name: 'Алый', paint: 'var(--app-danger)' },
];

/** Выбор цвета отметки: классические из общего набора (26.12.2026), за ними
 *  прежние пять. Классические — hex: под тему их подводит toneVars(). */
export const WORKOUT_COLORS: (Swatch & { paint?: string })[] = [...CLASSIC, ...THEME_COLORS];

/** Сохранённое значение, если оно из набора; незнакомое (старая копия) и
 *  пустое — изумрудный, он же цвет по умолчанию. */
export function workoutColorValue(value: string | undefined): string {
  return WORKOUT_COLORS.some((c) => c.value === value) ? value! : THEME_COLORS[0].value;
}

/** Цвет отметки для toneVars(): hex или токен темы. */
export function workoutColor(value: string | undefined): string {
  const known = workoutColorValue(value);
  return THEME_COLORS.find((c) => c.value === known)?.paint ?? known;
}

/** У кого показывать темп мин/км: бег и ходьба. Вело и плавание — другие
 *  единицы (км/ч, мин/100 м), отдельно, если понадобится. */
export const PACE_TYPES: ReadonlySet<WorkoutType> = new Set(['run', 'walk']);

export const WORKOUT_KINDS: WorkoutKind[] = [
  { value: 'run', label: 'Бег', hasDistance: true, defaultMinutes: 30 },
  { value: 'strength', label: 'Силовая', hasDistance: false, defaultMinutes: 45 },
  { value: 'boxing', label: 'Бокс', hasDistance: false, defaultMinutes: 30 },
  { value: 'kettlebell', label: 'Гири', hasDistance: false, defaultMinutes: 30 },
  { value: 'stretch', label: 'Растяжка', hasDistance: false, defaultMinutes: 20 },
  { value: 'walk', label: 'Ходьба', hasDistance: true, defaultMinutes: 40 },
  { value: 'bike', label: 'Вело', hasDistance: true, defaultMinutes: 45 },
  { value: 'swim', label: 'Плавание', hasDistance: true, defaultMinutes: 40 },
  { value: 'other', label: 'Другое', hasDistance: false, defaultMinutes: 30 },
];

export function workoutKind(type: WorkoutType): WorkoutKind {
  return WORKOUT_KINDS.find((k) => k.value === type) ?? WORKOUT_KINDS[WORKOUT_KINDS.length - 1];
}

/** Встроенный вид по названию — на обоих языках, без учёта регистра, и по коду:
 *  «Бег», «running», «run». null — такого среди встроенных нет, вид свой. Второй
 *  «Бег» рядом с встроенным — без дистанции и своей строкой в сводках (H12). */
export function builtinKind(name: string): WorkoutType | null {
  const s = name.trim().toLowerCase();
  return WORKOUT_KINDS.find((k) => [k.value, k.label, EN[k.label]].some((l) => l?.toLowerCase() === s))?.value ?? null;
}

/** Палитра для своих упражнений — по кругу, чтобы у каждого нового имени была
 *  своя точка, а не серая «другое» для всех сразу. С 16.11.2026 точка у всех
 *  видов одного цвета (WORKOUT_COLORS), а этот цвет только пишется в запись и
 *  справочник — экран его не читает. */
const CUSTOM_COLORS = [
  'var(--app-warning)',
  'oklch(0.66 0.19 45)',
  'var(--app-frost)',
  'oklch(0.68 0.13 195)',
  'var(--app-success)',
  'var(--focus-accent)',
];

export function nextCustomColor(existingCount: number): string {
  return CUSTOM_COLORS[existingCount % CUSTOM_COLORS.length];
}

/** Вид тренировки для конкретной записи: у встроенных — из справочника, у
 *  своего упражнения (type='custom') — название, сохранённое прямо в записи
 *  (без похода в exerciseDefs — они нужны только для подсказки при вводе). */
export function resolveKind(w: { type: WorkoutType; customLabel?: string | null }): WorkoutKind {
  if (w.type === 'custom' && w.customLabel) {
    return { value: 'custom', label: w.customLabel, hasDistance: false, defaultMinutes: 30 };
  }
  return workoutKind(w.type);
}

/** «Как прошло» — четыре слова вместо шкалы 1–10: по шкале люди не
 *  запоминают, что значила семёрка, а «тяжело» помнят. */
export const EFFORT_LABELS: { value: 1 | 2 | 3 | 4; label: string }[] = [
  { value: 1, label: 'Легко' },
  { value: 2, label: 'Нормально' },
  { value: 3, label: 'Тяжело' },
  { value: 4, label: 'На пределе' },
];

export const DEFAULT_WEEKLY_GOAL = 3;
