// Срок-период задачи («сдать с 10 по 25»): попадание дня в окно, подпись
// диапазона и перенос окна при повторении. Чистые функции над строками дат.

import { differenceInCalendarDays } from 'date-fns';
import type { Task } from '../db/types';
import { addDaysKey, formatDayRange, formatDueDate, formatRangeToWord, formatRu, fromKey, todayKey, weekStartKey } from './dates';

/** Актуальна ли задача в этот день: точечный срок — ровно в свой день,
 *  период — каждый день окна включительно. Этим предикатом живут «Сегодня»
 *  и список дня в календаре. */
export function taskOnDay(
  t: Pick<Task, 'dueDate' | 'startDate'>,
  dayKey: string,
): boolean {
  if (!t.dueDate) return false;
  if (!t.startDate) return t.dueDate === dayKey;
  return t.startDate <= dayKey && dayKey <= t.dueDate;
}

/** Подпись срока-периода: диапазон дат — formatDayRange («10–25 августа»,
 *  «28 августа — 3 сентября»). Дедлайн со словом («Сегодня», «Завтра»)
 *  оставляем словом — «10 августа — Завтра» читается лучше даты, до которой
 *  ещё надо посчитать дни. */
export function formatDueRange(startKey: string, dueKey: string): string {
  if (startKey === dueKey) return formatDueDate(dueKey);
  const due = formatDueDate(dueKey);
  // Дедлайн словом («Сегодня», «Tomorrow»), а не датой: сравниваем с тем,
  // что дала бы просто дата. Проверка «начинается с буквы» тут не годится —
  // по-английски и дата начинается с буквы («August 25»).
  if (due === formatRu(dueKey)) return formatDayRange(startKey, dueKey);
  return formatRangeToWord(startKey, due);
}

/** Окно следующего повторения: дедлайн считает nextOccurrence, начало едет
 *  за ним на ту же длину окна. «Каждый месяц с 10 по 25»: длина 15 дней
 *  сохраняется, старт в коротком феврале сползёт на день-два — честная цена
 *  простоты против собственного календаря окон. */
export function nextWindowStart(
  startKey: string,
  dueKey: string,
  nextDueKey: string,
): string {
  const span = differenceInCalendarDays(fromKey(dueKey), fromKey(startKey));
  return addDaysKey(nextDueKey, -Math.max(0, span));
}

/** «Завтра»: новый срок. Начало окна не может оказаться позже нового дедлайна:
 *  окно из будущего схлопывается в завтрашний день. */
export function toTomorrow(t: Pick<Task, 'startDate'>): { dueDate: string; startDate: string | null } {
  const dueDate = addDaysKey(todayKey(), 1);
  return { dueDate, startDate: t.startDate && t.startDate > dueDate ? dueDate : (t.startDate ?? null) };
}

/** Правка срока вместе с памятью о неделях, с которых дело уехало (Task.movedWeeks).
 *  Уехало — срок ушёл на более позднюю неделю. Просроченное записывается за
 *  всеми неделями, где оно стояло незакрытым: от своей до последней перед новой. */
export function withMove<C extends { dueDate?: string | null }>(
  task: Pick<Task, 'dueDate' | 'completedAt' | 'frozenAt' | 'movedWeeks'>,
  changes: C,
): C & Pick<Task, 'movedWeeks'> {
  if (!changes.dueDate || !task.dueDate || task.completedAt || task.frozenAt) return changes;
  const from = weekStartKey(task.dueDate);
  const last = addDaysKey(weekStartKey(changes.dueDate), -7);
  if (last < from) return changes;
  const now = weekStartKey(todayKey());
  const stood = last < now ? last : now;
  return { ...changes, movedWeeks: [...(task.movedWeeks ?? []), { from, to: stood > from ? stood : from }] };
}

/** Прибавляет минуты к 'HH:mm', сворачивая в пределах суток — для конца интервала. */
export function addMinutesToTime(hhmm: string, add: number): string {
  const [h, m] = hhmm.split(':').map(Number);
  const total = (((h * 60 + m + add) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
