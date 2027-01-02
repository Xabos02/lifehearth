import { db } from '../db/db';
import { alive } from '../db/repo';
import type { Task } from '../db/types';
import { shownWorkouts } from '../features/health/workoutRepo';
import { DEFAULT_WEEKLY_GOAL } from '../features/health/workouts';
import { goalOn, weekProgress } from '../features/health/workoutStats';
import { addDaysKey, isoWeekday, toKey, weekStartKey } from './dates';
import { averageOver, levelByDate } from './energy';
import { countDays, doneDates } from './habits';
import { share } from './progress';
import type { SectionId } from './sections';

// «Итог недели» (канва design/week-review, вариант Б). Своего счёта здесь нет:
// привычки, спорт, силы и цели считают те же функции, что и их разделы, —
// иначе числа разошлись бы. Неделя — с понедельника по воскресенье по местному дню.

/** Неделя, которую открывает «Итог недели»: в понедельник — прошедшая. */
export function reviewWeek(today: string): string {
  const start = weekStartKey(today);
  return today === start ? addDaysKey(start, -7) : start;
}

/** Неделя, о которой пора напомнить строкой на «Сегодня»: с 18:00 воскресенья
 *  до конца понедельника; в остальное время — null. */
export function dueWeek(now = new Date()): string | null {
  const today = toKey(now);
  const day = isoWeekday(today);
  return day === 1 || (day === 7 && now.getHours() >= 18) ? reviewWeek(today) : null;
}

/** Дело человека. Дела, которые завели «Женские дни», не считаем, как и в отчёте;
 *  только процент цели — по всем её делам, как на карточке цели. */
const isOwn = (t: Task) => !t.deletedAt && t.origin !== 'cycle';

export async function loadWeek() {
  const [tasks, habits, habitLogs, workouts, energyLogs, learningItems, learningLogs, deposits, goals, familyTasks, family, settings] =
    await Promise.all([
      db.tasks.toArray(),
      db.habits.toArray(),
      db.habitLogs.toArray(),
      db.workouts.toArray(),
      db.energyLogs.toArray(),
      db.learningItems.toArray(),
      db.learningLogs.toArray(),
      db.savingsDeposits.toArray(),
      db.goals.toArray(),
      db.familyTasks.toArray(),
      db.family.toArray(),
      db.settings.get('app'),
    ]);
  const items = new Set(alive(learningItems).map((i) => i.id));
  const me = new Set(family.map((f) => f.selfMemberId));
  const logs = alive(habitLogs);
  // Скрытый раздел молчит целиком: и в плитках, и в «записей нет», и в строке на «Сегодня».
  const shown = <T>(id: SectionId, rows: T[]): T[] => (settings?.navConfig?.hidden?.includes(id) ? [] : rows);
  return {
    /** Все живые: из них списки внизу и проценты целей. */
    tasks: alive(tasks),
    closed: shown('tasks', tasks.filter((t) => isOwn(t) && t.completedAt)),
    familyTasks: shown('family', familyTasks.filter((t) => !t.deletedAt && t.completedBy && me.has(t.completedBy))),
    habits: shown('habits', alive(habits).filter((h) => !h.archivedAt))
      .map((habit) => ({ habit, done: doneDates(habit, logs.filter((l) => l.habitId === habit.id)) })),
    workouts: shown('health', shownWorkouts(workouts)),
    levels: levelByDate(shown('energy', alive(energyLogs))),
    learning: shown('learning', alive(learningLogs).filter((l) => items.has(l.itemId))),
    deposits: shown('finance', alive(deposits)),
    goals: shown('goals', alive(goals).filter((g) => g.progressMode === 'tasks')),
    sportGoal: settings?.workoutWeeklyGoal ?? DEFAULT_WEEKLY_GOAL,
    sportGoals: settings?.workoutGoalHistory,
  };
}
export type WeekData = Awaited<ReturnType<typeof loadWeek>>;
export type WeekFacts = ReturnType<typeof weekFacts>;

const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);
const doneDay = (t: { completedAt: string | null }) => (t.completedAt ? toKey(new Date(t.completedAt)) : '');

/** Числа недели, которая начинается в понедельник start. */
export function weekFacts(d: WeekData, start: string, today: string) {
  const days = Array.from({ length: 7 }, (_, i) => addDaysKey(start, i));
  const end = days[6];
  const inWeek = (day: string) => day >= start && day <= end;
  const closed = d.closed.map(doneDay).filter(inWeek);
  const deposits = d.deposits.filter((x) => inWeek(x.date));
  const learning = d.learning.filter((l) => inWeek(l.date));
  // Неделя — одним вызовом: «N раз в неделю» по дням не складывается.
  const habits = d.habits.map(({ habit, done }) => countDays(habit, done, days, today));
  return {
    days,
    /** Закрытые дела по дням. */
    tasks: days.map((day) => closed.filter((x) => x === day).length),
    family: d.familyTasks.map(doneDay).filter(inWeek).length,
    habits: { done: sum(habits.map((h) => h.done)), planned: sum(habits.map((h) => h.planned)) },
    sport: weekProgress(d.workouts, start, start === weekStartKey(today) ? d.sportGoal : goalOn(d.sportGoals, start, d.sportGoal)),
    energy: averageOver(d.levels, days),
    /** Дни — для тех, кто листает страницы счётчиком: времени в таких записях нет. */
    learning: { minutes: sum(learning.map((l) => l.minutes ?? 0)), days: new Set(learning.map((l) => l.date)).size },
    saved: { sum: sum(deposits.map((x) => x.amount)), n: deposits.length },
    /** Цели, у которых за неделю сдвинулся процент. Прежний состав дел не
     *  хранится, поэтому обе доли — от нынешнего списка. */
    goals: d.goals
      .map((g) => {
        const own = d.tasks.filter((t) => t.goalId === g.id);
        const upTo = (day: string) => share(own.filter((t) => t.completedAt && doneDay(t) <= day).length, own.length);
        return { id: g.id, title: g.title, from: upTo(addDaysKey(start, -1)), to: upTo(end) };
      })
      .filter((g) => g.from !== g.to),
  };
}

/** За неделю не записано ничего. */
export const weekEmpty = (f: WeekFacts): boolean =>
  !sum(f.tasks) && !f.family && !f.habits.done && !f.sport.done && !f.energy.n && !f.learning.days && !f.saved.n;

/** «Не закрыто»: открытые дела со сроком не позже конца недели, и прежние тоже. */
export const leftOpen = (tasks: Task[], start: string): Task[] => {
  const end = addDaysKey(start, 6);
  return tasks
    .filter((t) => isOwn(t) && !t.completedAt && !t.frozenAt && t.dueDate && t.dueDate <= end)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!) || a.sortOrder - b.sortOrder);
};

/** «Переехало»: были в этой неделе незакрытыми или назначены на неё, и срок ушёл на более позднюю
 *  (withMove). Сделанное до конца недели и вернувшееся в неё — уже не переехало. */
export const movedOn = (tasks: Task[], start: string): Task[] => {
  const end = addDaysKey(start, 6);
  return tasks
    .filter(
      (t) =>
        isOwn(t) &&
        t.movedWeeks?.some((w) => w.from <= start && start <= w.to) &&
        (!t.dueDate || t.dueDate > end) &&
        (!t.completedAt || doneDay(t) > end),
    )
    .sort((a, b) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9') || a.sortOrder - b.sortOrder);
};
