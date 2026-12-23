import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../../db/db';
import type { EnergyLevel, Workout, WorkoutTemplateItem } from '../../../db/types';
import { amountAndWeight } from '../exercises';
import { exerciseHistory } from '../sessions';
import { shownWorkouts } from '../workoutRepo';
import type { ExercisePatch, LiveSet } from './liveProgram';
import type { LiveNote, LiveState, LiveView } from './liveState';

// Контексты и хуки живой тренировки — отдельно от провайдера: файл с
// компонентом экспортирует только компоненты (react-refresh).

export interface LiveStart {
  items: WorkoutTemplateItem[];
  title: string | null;
  date: string;
  note: string;
  effort: Workout['effort'];
  feelBefore: EnergyLevel | null;
  waterMl: number | null;
}

export interface LiveActions {
  /** Идущая тренировка; null — не идёт. */
  live: LiveState | null;
  /** Подходы программы по порядку (пусто, если не идёт). */
  sets: LiveSet[];
  /** Текущий подход — первый неотмеченный; −1 — отмечено всё. */
  cur: number;
  start: (p: LiveStart) => void;
  /** Отметить текущий подход; дальше — отдых, если он есть. */
  check: () => void;
  /** «Вся программа»: поставить или снять отметку. Отдых не трогает. */
  toggleSet: (key: string) => void;
  /** «Вес и повторы»: правит упражнение идущей тренировки, шаблон не трогает. */
  editExercise: (ki: number, ei: number, patch: ExercisePatch) => void;
  skipRest: () => void;
  /** +30 секунд к отдыху. */
  addRest: () => void;
  /** when — метка, которую показывал чип шторки, мс. */
  addNote: (text: string, when: number) => void;
  /** Исправить, убрать или вернуть записанное по ходу. */
  setNotes: (change: (notes: LiveNote[]) => LiveNote[]) => void;
  setView: (v: LiveView) => void;
  /** Выбор на итоге — в состояние: переживает «К тренировке» и перезагрузку. */
  setFinish: (p: Partial<Pick<LiveState, 'feelAfter' | 'effort' | 'minutes' | 'km'>>) => void;
  /** В базу — самочувствие после и «Как прошло» из состояния. */
  save: () => Promise<void>;
  discard: () => void;
}

export const LiveCtx = createContext<LiveActions | null>(null);
/** Только «сейчас», раз в секунду, пока тренировка идёт. */
export const LiveNowCtx = createContext<number>(0);

/** Состояние и действия, без тика: форма, шторки, «+» на него не подписаны. */
export function useLiveWorkout(): LiveActions {
  const c = useContext(LiveCtx);
  if (!c) throw new Error('useLiveWorkout must be used within LiveWorkoutProvider');
  return c;
}

/** Тик — только для тех, кто показывает часы. */
export function useLiveNow(): number {
  return useContext(LiveNowCtx);
}

/** «В прошлый раз» упражнения и записи для его истории. Звать там, где нет
 *  тика: список перебирается только на новом имени или записи. */
export function useLastTime(name: string | null) {
  const rows = useLiveQuery(() => db.workouts.toArray(), []);
  const workouts = useMemo(() => shownWorkouts(rows ?? []), [rows]);
  const last = useMemo(
    () => (name ? (exerciseHistory(workouts, name).find((p) => amountAndWeight(p.exercise)) ?? null) : null),
    [workouts, name],
  );
  return { workouts, last };
}

/** Сколько главная кнопка не принимает нажатий после смены роли. */
export const GUARD_MS = 600;

/** Защита от двойного тапа: после нажатия и после смены роли кнопки («готово»
 *  → «Пропустить отдых») GUARD_MS нажатия не проходят. В обработчике, а не
 *  через disabled — иначе кнопка мигала бы бледной на каждой отметке. */
export function useTapGuard(role: string): () => boolean {
  const prev = useRef(role);
  const until = useRef(0);
  useEffect(() => {
    if (prev.current === role) return;
    prev.current = role;
    until.current = Date.now() + GUARD_MS;
  }, [role]);
  return useCallback(() => {
    const now = Date.now();
    if (now < until.current) return false;
    until.current = now + GUARD_MS;
    return true;
  }, []);
}
