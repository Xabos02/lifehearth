import type { Task } from '../../db/types';
import { addDaysKey, fromKey } from '../../lib/dates';
import { share } from '../../lib/progress';

/** Окно «Эффективности», дней вместе с сегодняшним. */
const WINDOW_DAYS = 30;

export interface Efficiency {
  done: number;
  /** Сделанные плюс открытые, чей срок подошёл в окне. */
  total: number;
  /** Процент; null — считать нечего. */
  rate: number | null;
  // Открытые вне процента: видны отдельными числами, чтобы дело не пропадало молча.
  noDate: number; // без срока
  later: number; // срок ещё впереди
  older: number; // срок прошёл раньше окна
  frozen: number; // на паузе
}

/** Доля сделанного за 30 дней. Раньше в знаменателе стояли все открытые за всё
 *  время: два дела на завтра давали «0 из 3», а дела без срока навсегда тянули
 *  процент вниз. Теперь в счёте сделанное в окне и то, чей срок в окне подошёл.
 *  tasks — живые (без удалённых). */
export function efficiency(tasks: Task[], today: string): Efficiency {
  const from = addDaysKey(today, 1 - WINDOW_DAYS);
  // Местная полночь первого дня окна: метки completedAt — ISO в UTC, и сравнение
  // строк с ней точное, без разбора даты у каждой задачи.
  const since = fromKey(from).toISOString();
  const r = { done: 0, noDate: 0, later: 0, older: 0, frozen: 0 };
  let missed = 0;
  for (const t of tasks) {
    if (t.completedAt) {
      // Сделанное заранее идёт в счёт и по сроку: иначе оно пропало бы совсем.
      if (t.completedAt >= since || (t.dueDate && t.dueDate >= from && t.dueDate <= today)) r.done += 1;
    } else if (t.frozenAt) r.frozen += 1;
    else if (!t.dueDate) r.noDate += 1;
    else if (t.dueDate > today) r.later += 1;
    else if (t.dueDate < from) r.older += 1;
    else missed += 1;
  }
  const total = r.done + missed;
  return { ...r, total, rate: total === 0 ? null : share(r.done, total) };
}
