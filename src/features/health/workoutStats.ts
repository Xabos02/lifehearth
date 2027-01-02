import { addDaysKey, weekStartKey } from '../../lib/dates';
import type { Workout, WorkoutType } from '../../db/types';
import { decimal } from './workoutText';

// Чистые расчёты раздела «Спорт» — без React и без базы, чтобы гонять юнитами.
// На входе всегда список живых тренировок (deletedAt уже отфильтрован).

/** Сколько дней прошло с последней тренировки; null — тренировок нет. */
export function daysSinceLast(workouts: Workout[], today: string): number | null {
  const last = lastWorkout(workouts, today);
  if (!last) return null;
  return diffDays(last.date, today);
}

/** Последняя тренировка не позже сегодня (записи «на будущее» не считаются). */
export function lastWorkout(workouts: Workout[], today: string): Workout | null {
  let best: Workout | null = null;
  for (const w of workouts) {
    if (w.date > today) continue;
    if (!best || w.date > best.date || (w.date === best.date && w.createdAt > best.createdAt)) best = w;
  }
  return best;
}

/** С какого вида начинать новую запись: первый вид последнего занятия — у
 *  «силовая + растяжка» это силовая, а не растяжка, введённая последней. */
export function lastSessionLead(workouts: Workout[], today: string): Workout | null {
  const last = lastWorkout(workouts, today);
  if (!last?.groupId) return last;
  return workouts.filter((w) => w.groupId === last.groupId).reduce((a, b) => (b.createdAt < a.createdAt ? b : a), last);
}

/** Тренировки на неделе (понедельник — воскресенье), к которой относится день. */
export function weekWorkouts(workouts: Workout[], day: string): Workout[] {
  const start = weekStartKey(day);
  const end = addDaysKey(start, 6);
  return workouts.filter((w) => w.date >= start && w.date <= end);
}

/** Сделано дней с тренировками на неделе против цели. Считаются ДНИ, а не
 *  записи: две тренировки в один день — один день к цели, как в Apple Fitness
 *  («workout days»). Иначе цель «три в неделю» закрывалась бы одним днём с
 *  тремя короткими записями. */
export function weekProgress(workouts: Workout[], day: string, goal: number): { done: number; goal: number } {
  const days = new Set(weekWorkouts(workouts, day).map((w) => w.date));
  return { done: days.size, goal: Math.max(1, goal) };
}

export type TodayAdvice = 'done' | 'rest' | 'train' | 'start';

/** Что сегодня по ритму «через день».
 *
 *  Владелец: «стараюсь тренироваться через день, три раза в неделю». Значит:
 *  сегодня уже была — done; вчера была — rest; два дня и больше — train.
 *  Ни одной записи — start. Отдых после вчерашней предлагается только при
 *  цели до четырёх дней: «через день» физически даёт максимум четыре, и при
 *  цели 5–7 совет «отдыхайте» уводил бы от собственной цели. */
export function todayAdvice(workouts: Workout[], today: string, goal = 3): TodayAdvice {
  const since = daysSinceLast(workouts, today);
  if (since === null) return 'start';
  if (since === 0) return 'done';
  if (since === 1 && goal <= 4 && !lastChance(workouts, today, goal)) return 'rest';
  return 'train';
}

/** Без тренировки сегодня цель недели уже не закрыть: недостающих дней
 *  ровно столько, сколько осталось до воскресенья включая сегодня. В конце
 *  недели «отдых» по ритму молча жертвовал целью, которую карточка показывает
 *  тут же (аудит 1.64.0, H7). Цель, которую не закрыть ничем, совет не трогает. */
function lastChance(workouts: Workout[], today: string, goal: number): boolean {
  const missing = Math.max(1, goal) - weekProgress(workouts, today, goal).done;
  const daysLeft = diffDays(today, addDaysKey(weekStartKey(today), 6)) + 1;
  return missing === daysLeft;
}

/** Средний интервал между тренировочными днями за период, в днях; null —
 *  меньше двух дней с тренировками. Считается по уникальным дням. */
export function avgIntervalDays(workouts: Workout[], from: string, to: string): number | null {
  const days = [...new Set(workouts.filter((w) => w.date >= from && w.date <= to).map((w) => w.date))].sort();
  if (days.length < 2) return null;
  return diffDays(days[0], days[days.length - 1]) / (days.length - 1);
}

/** История цели недели: с какой недели (её понедельник) действовала какая
 *  цель. Первая запись — `from: ''`, цель до первой правки. */
export type GoalHistory = { from: string; goal: number }[];

/** Правка цели на неделе weekStart: заменяет правку той же недели. Без
 *  истории сначала запоминает прежнюю цель — по ней считаются прошлые недели. */
export function withGoalChange(history: GoalHistory | undefined, weekStart: string, prev: number, next: number): GoalHistory {
  const base = history?.length ? history : [{ from: '', goal: prev }];
  return [...base.filter((h) => h.from !== weekStart), { from: weekStart, goal: next }].sort((a, b) => a.from.localeCompare(b.from));
}

/** Цель, действовавшая на неделе weekStart; без истории — нынешняя. */
export function goalOn(history: GoalHistory | undefined, weekStart: string, current: number): number {
  let goal = current;
  for (const h of history ?? []) if (h.from <= weekStart) goal = h.goal;
  return goal;
}

/** Серия недель подряд (включая текущую, если цель уже выполнена; иначе —
 *  начиная с прошлой), в которых цель по дням выполнена. Терпима к отдыху:
 *  считаются недели, а не дни, — пропущенный день серию не рвёт. Прошлые
 *  недели сверяются с целью, что действовала тогда: поднятая цель обнуляла
 *  серию задним числом, сниженная — раздувала (аудит 1.64.0, H8). */
export function weekStreak(workouts: Workout[], today: string, goal: number, history?: GoalHistory): number {
  let streak = 0;
  let cursor = weekStartKey(today);
  const current = weekProgress(workouts, today, goal);
  if (current.done < current.goal) cursor = addDaysKey(cursor, -7);
  for (let i = 0; i < 520; i++) {
    const p = weekProgress(workouts, cursor, cursor === weekStartKey(today) ? goal : goalOn(history, cursor, goal));
    if (p.done < p.goal) break;
    streak++;
    cursor = addDaysKey(cursor, -7);
  }
  return streak;
}

/** Сводка по видам за период: минуты и число записей, по убыванию минут.
 *
 *  Свои упражнения (type='custom') не сливаются в одну строку «своё»: ключ
 *  берёт ещё и название, иначе «йога» и «плавание в бассейне» встали бы одной
 *  безымянной строкой. customLabel/customColor — только у своих, чтобы
 *  отрисовать точку и подпись без похода в exerciseDefs. */
export function byType(
  workouts: Workout[],
  from: string,
  to: string,
): {
  type: WorkoutType;
  minutes: number;
  count: number;
  distanceKm: number;
  customLabel?: string;
  customColor?: string;
}[] {
  const acc = new Map<
    string,
    { type: WorkoutType; minutes: number; count: number; distanceKm: number; customLabel?: string; customColor?: string }
  >();
  for (const w of workouts) {
    if (w.date < from || w.date > to) continue;
    const key = w.type === 'custom' ? `custom:${w.customLabel ?? ''}` : w.type;
    const cur = acc.get(key) ?? {
      type: w.type,
      minutes: 0,
      count: 0,
      distanceKm: 0,
      customLabel: w.type === 'custom' ? (w.customLabel ?? undefined) : undefined,
      customColor: w.type === 'custom' ? (w.customColor ?? undefined) : undefined,
    };
    cur.minutes += w.minutes;
    cur.count += 1;
    cur.distanceKm += w.distanceKm ?? 0;
    acc.set(key, cur);
  }
  return [...acc.values()].sort((a, b) => b.minutes - a.minutes);
}

/** Сумма минут и число записей за период. */
export function totals(workouts: Workout[], from: string, to: string): { minutes: number; count: number } {
  let minutes = 0;
  let count = 0;
  for (const w of workouts) {
    if (w.date < from || w.date > to) continue;
    minutes += w.minutes;
    count += 1;
  }
  return { minutes, count };
}

/** Число ЗАНЯТИЙ за период, а не отдельных видов внутри них: несколько видов
 *  «в одно целое» (общий groupId) — одно занятие, как и было бы одной
 *  записью раньше. Для «тренировок за месяц» это честнее totals().count,
 *  который посчитал бы силовую и растяжку одного дня за два. */
export function sessionCount(workouts: Workout[], from: string, to: string): number {
  const keys = new Set<string>();
  for (const w of workouts) {
    if (w.date < from || w.date > to) continue;
    keys.add(w.groupId ?? w.id);
  }
  return keys.size;
}

/** «1 ч 25 м» / «45 мин» — короткая длительность для карточек. */
export function formatMinutes(min: number, t: (s: string) => string): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (h === 0) return `${m} ${t('мин')}`;
  return m === 0 ? `${h} ${t('ч')}` : `${h} ${t('ч')} ${m} ${t('м')}`;
}

/** «3,3 ч» / «0 ч» — часы одним числом для плиток, где «3 ч 20 м» не влезает. */
export function formatHours(min: number, t: (s: string) => string): string {
  return `${decimal(min / 60, 1)} ${t('ч')}`;
}

/** Темп «5:45» (мин/км) для бега и ходьбы; null — нет дистанции. Прогресс в
 *  беге на 3–5 км — это темп на той же дистанции, а не минуты. */
export function paceMinPerKm(minutes: number, distanceKm: number | null): string | null {
  if (!distanceKm || distanceKm <= 0 || minutes <= 0) return null;
  const pace = minutes / distanceKm;
  const m = Math.floor(pace);
  const sec = Math.round((pace - m) * 60);
  return sec === 60 ? `${m + 1}:00` : `${m}:${String(sec).padStart(2, '0')}`;
}

function diffDays(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}
