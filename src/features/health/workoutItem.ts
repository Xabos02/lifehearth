import type { ExerciseUnit, WorkoutExercise, WorkoutTemplateItem, WorkoutType } from '../../db/types';
import { workoutKind, type WorkoutKind } from './workouts';
import { cleanExercises, planKey } from './exercises';
import { decimal } from './workoutText';

// Строки формы одного вида — общие для тренировки и шаблона (ItemFields.tsx).

export interface ExerciseRow {
  key: string;
  name: string;
  sets: string;
  reps: string;
  /** Верхняя граница диапазона «6–8»; пусто — одно число. */
  repsTo: string;
  /** null — повторы. */
  unit: ExerciseUnit | null;
  weight: string;
  rest: string;
  note: string;
  /** Метка плана — слепок полей (planKey); нет поля — метки нет. */
  plan?: string;
  /** Раскрыто для правки. Сохранённое упражнение читается строкой, новое
   *  пустое открыто сразу — в него сейчас будут писать. */
  open: boolean;
}

export interface Item {
  key: string;
  type: WorkoutType;
  customLabel: string | null;
  customColor: string | null;
  minutes: string;
  distance: string;
  minutesTouched: boolean;
  exercises: ExerciseRow[];
  /** Вид свёрнут до заголовка: чипы видов и минуты спрятаны. Так приходят
   *  виды из шаблона — их читают, а не выбирают; новый вид раскрыт. */
  collapsed: boolean;
  /** У записи есть километры, хотя у её вида дистанции нет: так приходит
   *  импорт («Другое» — лыжи 12,5 км). Поле показываем и км сохраняем, пока
   *  вид не сменили: иначе правка «как прошло» молча стирала дистанцию. */
  keepsDistance: boolean;
  /** Набрано в «+ Своё», но ещё не добавлено; null — поле закрыто. Живёт в
   *  строке, а не внутри поля: сохранение должно его видеть. */
  newKind: string | null;
}

/** Название своего вида набрано, а «Добавить» не нажата — сохранять нельзя:
 *  иначе запись молча уходила с прежним видом, а название пропадало. */
export const kindPending = (items: Item[]) => items.some((it) => !!it.newKind?.trim());

let keySeq = 0;
const nextKey = (prefix: string) => `${prefix}${++keySeq}`;

/** Новый вид. Без `minutes` — минуты по виду (тренировка в два касания) и
 *  подменяются при смене вида; с `minutes` — ровно они, и смена вида их не
 *  трогает (шаблон стартует с пустых минут). */
export function newItem(type: WorkoutType = 'run', minutes?: string): Item {
  return {
    key: nextKey('i'),
    type,
    customLabel: null,
    customColor: null,
    minutes: minutes ?? String(workoutKind(type).defaultMinutes),
    distance: '',
    minutesTouched: minutes !== undefined,
    exercises: [],
    collapsed: false,
    keepsDistance: false,
    newKind: null,
  };
}

/** Новый вид того же рода, что прошлая запись: новая тренировка начинается с
 *  последнего вида, а не всегда с бега (аудит 1.64.0, H19). Минуты — по виду,
 *  км не переносятся. */
export function newItemLike(last: Pick<WorkoutTemplateItem, 'type' | 'customLabel' | 'customColor'> | null): Item {
  if (!last) return newItem();
  const custom = last.type === 'custom';
  return { ...newItem(last.type), customLabel: custom ? last.customLabel : null, customColor: custom ? last.customColor : null };
}

/** Вид шаблона ложится в запись: упражнения с диапазоном («6–8», «+10–15 кг»)
 *  получают метку плана — столько человек собирался, а не сделал. Одно число с
 *  отмеченным подходом — уже факт, метки нет. */
export function planned(it: WorkoutTemplateItem): WorkoutTemplateItem {
  return Array.isArray(it.exercises) ? { ...it, exercises: it.exercises.map(plannedExercise) } : it;
}

/** Диапазон в весе: «+10–15 кг», «10 кг – 15 кг», «от 10 до 15 кг». */
const WEIGHT_RANGE = /\d\s*(?:(?:кг|kg)\.?\s*)?(?:[-–—]|до|to)\s*\+?\d/i;

/** То же для одного упражнения — взятого подсказкой по «+ Упражнение». */
export const plannedExercise = (e: WorkoutExercise): WorkoutExercise =>
  e?.repsTo || WEIGHT_RANGE.test(e?.weight ?? '') ? { ...e, plan: true } : e;

/** Обратно: в шаблон метка не попадает — ни из набора, ни подсказкой с
 *  прошлой тренировки. */
export function unplanned(it: WorkoutTemplateItem): WorkoutTemplateItem {
  if (!Array.isArray(it.exercises)) return it;
  return {
    ...it,
    exercises: it.exercises.map((e) => {
      if (!e?.plan) return e;
      const rest = { ...e };
      delete rest.plan;
      return rest;
    }),
  };
}

/** Сохранённый вид (запись или строка шаблона) → строки формы. Минуты 0 —
 *  «не указано», в поле — пусто, а не «0». `collapsed` — вид из шаблона. */
export function itemFromSaved(src: WorkoutTemplateItem, collapsed = false): Item {
  return {
    key: nextKey('t'),
    type: src.type,
    customLabel: src.customLabel,
    customColor: src.customColor,
    minutes: src.minutes > 0 ? String(src.minutes) : '',
    distance: src.distanceKm != null ? decimal(src.distanceKm) : '',
    minutesTouched: true,
    exercises: (Array.isArray(src.exercises) ? src.exercises : []).map((e) => exerciseRow(e)),
    collapsed,
    keepsDistance: src.distanceKm != null && !kindOfItem(src).hasDistance,
    newKind: null,
  };
}

/** Упражнение → строка формы. Без аргумента — пустая новая строка, сразу
 *  раскрытая; сохранённое и взятое подсказкой — свёрнуто, читается строкой. */
export function exerciseRow(e?: WorkoutExercise): ExerciseRow {
  // Запись могла прийти синком от другой версии или с правкой руками:
  // число на месте текста роняло редактор на .trim(), неизвестная единица
  // уходила обратно в запись. Берём только то, что форма умеет показать.
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const count = (v: unknown) => (typeof v === 'number' && v > 0 ? String(v) : '');
  const row: ExerciseRow = {
    key: nextKey('e'),
    name: text(e?.name),
    sets: count(e?.sets),
    reps: count(e?.reps),
    repsTo: count(e?.repsTo),
    unit: e?.unit === 'sec' || e?.unit === 'min' || e?.unit === 'm' ? e.unit : null,
    weight: text(e?.weight),
    rest: text(e?.rest),
    note: text(e?.note),
    open: !e,
  };
  return e?.plan === true ? { ...row, plan: planKey(row) } : row;
}

export function kindOfItem(it: Pick<Item, 'type' | 'customLabel'>): WorkoutKind {
  if (it.type === 'custom') {
    return { value: 'custom', label: it.customLabel ?? '', hasDistance: false, defaultMinutes: 30 };
  }
  return workoutKind(it.type);
}

/** Строки формы → поля записи; общий кусок тренировки и шаблона. */
export function savedFromItem(it: Item): WorkoutTemplateItem {
  const hasDistance = kindOfItem(it).hasDistance || it.keepsDistance;
  const dist = hasDistance ? Number(it.distance.replace(',', '.')) : 0;
  return {
    type: it.type,
    customLabel: it.type === 'custom' ? it.customLabel : null,
    customColor: it.type === 'custom' ? it.customColor : null,
    minutes: Math.round(Number(it.minutes.replace(',', '.')) || 0),
    distanceKm: hasDistance && dist > 0 ? Math.round(dist * 100) / 100 : null,
    exercises: cleanExercises(it.exercises),
  };
}
