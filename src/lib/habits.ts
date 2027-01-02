import type { Habit, HabitLog, HabitSchedule } from '../db/types';
import { addDaysKey, formatFullDate, fromKey, isDateKey, isoWeekday, todayKey, toKey, WEEKDAY_LABELS, weekStartKey } from './dates';
import { t, tPlur } from './i18n';

// Логика привычек — чистые функции над множеством дат-отметок (ключи 'YYYY-MM-DD').
// Даты-строки сравниваются лексикографически = хронологически (нулевые паддинги).

/** Подходит ли день расписанию. У «N раз в неделю» подходит любой. */
export function isPlannedOn(schedule: HabitSchedule, key: string): boolean {
  switch (schedule.type) {
    case 'daily':
      return true;
    case 'weekdays':
      return schedule.weekdays.includes(isoWeekday(key));
    case 'timesPerWeek':
      return true;
    default:
      return true;
  }
}

/** Заморожена ли привычка в этот конкретный день: date попадает в один из
 *  интервалов frozenRanges (открытый интервал без to считается бесконечным
 *  «сейчас и дальше»). */
export function isFrozenOn(habit: Habit, date: string): boolean {
  const ranges = habit.frozenRanges;
  if (!ranges || ranges.length === 0) return false;
  return ranges.some((r) => r.from <= date && (r.to === undefined || date <= r.to));
}

/** Есть ли у привычки открытая заморозка прямо сейчас (интервал без to). */
export function isFrozenNow(habit: Habit): boolean {
  return (habit.frozenRanges ?? []).some((r) => r.to === undefined);
}

/** Единая точка «этот день считается»: запланирован по расписанию И не
 *  заморожен. Именно на неё опираются серии — заморозка не рвёт стрик,
 *  ровно как непланируемый по расписанию день не рвёт его.
 *
 *  У «N раз в неделю» обещана неделя, а не день: ни один день сам по себе не
 *  считается, иначе день без отметки стал бы пропуском там, где его не было. */
export function isActiveOn(habit: Habit, date: string): boolean {
  return habit.schedule.type !== 'timesPerWeek' && isPlannedOn(habit.schedule, date) && !isFrozenOn(habit, date);
}

/** Раньше «бросаю» не начинают: год, набранный не до конца («27», «202»), — это
 *  счёт по дням за две тысячи лет, раздел виснет на десятки секунд. */
export const QUIT_MIN = '1950-01-01';
export const isQuitDate = (key: string) => isDateKey(key) && key >= QUIT_MIN;

/** «Бросаю»: день начала и пустое расписание вместе. Дни выбрали в прежней
 *  версии, где про «бросаю» не знают, — привычка обычная на всех телефонах. */
export function isQuit(habit: Habit): boolean {
  return isQuitDate(habit.quitSince ?? '') && habit.schedule.type === 'weekdays' && habit.schedule.weekdays.length === 0;
}

/** «Бросаю» глазами серии, недели и месяца: обычная ежедневная галочка, у
 *  которой отмечены все прожитые дни без срыва. Сегодня ещё идёт, поэтому не
 *  отмечено. В marks остаются и срывы — нулём. Заморозка не действует: счётчик
 *  идёт по календарю. createdAt — день начала: от него считает habitSince. */
export function quitView(habit: Habit, marks: Map<string, number | null>, today: string) {
  const end = habit.archivedAt ? toKey(new Date(habit.archivedAt)) : today;
  const days = new Map<string, number | null>();
  const done = new Set<string>();
  for (let d = habit.quitSince!; d <= end; d = addDaysKey(d, 1)) {
    if (marks.get(d) === 0) days.set(d, 0);
    else if (d < end) {
      days.set(d, null);
      done.add(d);
    }
  }
  const createdAt = fromKey(habit.quitSince!).toISOString();
  return { habit: { ...habit, createdAt, schedule: { type: 'daily' }, target: null, frozenRanges: undefined } as Habit, marks: days, done };
}

/** Семь дней недели (пн — вс), в которую входит день. */
function weekOf(key: string): string[] {
  const monday = weekStartKey(key);
  return Array.from({ length: 7 }, (_, i) => addDaysKey(monday, i));
}

/** Отмеченные дни этой недели, не позже today. */
export function weekMarks(done: Set<string>, key: string, today: string): string[] {
  return weekOf(key).filter((d) => d <= today && done.has(d));
}

/** Просит ли привычка отметки в этот день. «N раз в неделю» — пока норму не
 *  закрыли прежние дни недели. Отметка самого дня ответа не меняет: строка не
 *  исчезает из-под пальца, и снять её можно там же. */
export function isDueOn(habit: Habit, key: string, done: Set<string>): boolean {
  if (habit.schedule.type !== 'timesPerWeek') return isActiveOn(habit, key);
  return !isFrozenOn(habit, key) && weekMarks(done, key, key).filter((d) => d !== key).length < habit.schedule.times;
}

/** Человекочитаемая подпись расписания: «Каждый день» / «Пн, Ср, Пт» / «3 раза в неделю». */
export function scheduleLabel(schedule: HabitSchedule): string {
  switch (schedule.type) {
    case 'daily':
      return t('Каждый день');
    case 'weekdays':
      if (schedule.weekdays.length >= 7) return t('Каждый день');
      if (schedule.weekdays.length === 0) return t('Не задано');
      return schedule.weekdays
        .slice()
        .sort((a, b) => a - b)
        .map((d) => t(WEEKDAY_LABELS[d - 1]))
        .join(', ');
    case 'timesPerWeek':
      return t('{times} в неделю', { times: tPlur(schedule.times, ['раз', 'раза', 'раз']) });
    default:
      return '';
  }
}

/** Подпись привычки целиком: «бросаю» — с какого дня, у остальных — расписание. */
export function planLabel(habit: Habit): string {
  return habit.quitSince ? t('Бросаю с {date}', { date: formatFullDate(habit.quitSince) }) : scheduleLabel(habit.schedule);
}

/** Выполнена ли привычка в день с этим значением лога. Для простой (target==null)
 *  сам факт живого лога = выполнено, кроме нуля — это срыв привычки, которая была
 *  «бросаю»; для количественной нужно добрать до цели. */
export function isLogDone(habit: Habit, value: number | null): boolean {
  if (habit.target == null) return value !== 0;
  return (value ?? 0) >= habit.target;
}

/** Множество дат, где привычка считается выполненной (по её типу).
 *  logs — живые логи именно этой привычки. */
export function doneDates(habit: Habit, logs: HabitLog[]): Set<string> {
  const s = new Set<string>();
  for (const l of logs) if (isLogDone(habit, l.value)) s.add(l.date);
  return s;
}

export interface TodayHabit {
  habit: Habit;
  /** Значение отметки за сегодня; undefined — отметки нет. */
  value: number | null | undefined;
  done: boolean;
  /** Сколько дней сделано на этой неделе. */
  week: number;
}

/** Привычки, которые сегодня просят отметки, в своём порядке. Один расчёт на
 *  список «Сегодня», полосу дня и снимок при открытии: разойдись они, человек
 *  увидел бы «2 из 3» при трёх галочках. habits и logs — живые. */
export function todayHabits(habits: Habit[], logs: HabitLog[], today: string): TodayHabit[] {
  const monday = weekStartKey(today);
  const week = logs.filter((l) => l.date >= monday && l.date <= today);
  return habits
    .filter((h) => !h.archivedAt)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .flatMap((habit) => {
      const own = week.filter((l) => l.habitId === habit.id);
      const done = doneDates(habit, own);
      if (!isDueOn(habit, today, done)) return [];
      return [{ habit, value: own.find((l) => l.date === today)?.value, done: done.has(today), week: done.size }];
    });
}

export interface HabitStats {
  /** Текущая серия: последовательные выполненные запланированные дни до сегодня.
   *  У «N раз в неделю» current и best — недели с закрытой нормой. */
  current: number;
  /** Рекордная серия за всю историю. */
  best: number;
  /** Отмечена ли привычка сегодня. */
  doneToday: boolean;
  /** Запланирована ли привычка на сегодня. */
  plannedToday: boolean;
  /** Сколько замороженных, но запланированных по расписанию дней перекрыто
   *  окном текущей серии (от календарного дня её начала до сегодня). Честность
   *  напоказ: «серия 47, в ней заморозка 12 дней» — не значит, что все 47
   *  выполнены руками. 0, если серия нулевая или заморозок в ней не было. */
  frozenInCurrent: number;
}

/**
 * Считает серии по множеству выполненных дат.
 * Незапланированные и замороженные дни (isActiveOn=false) серию не рвут и не
 * наращивают — заморозка живёт по той же логике расписаний, что и обычный
 * непланируемый день. Сегодня без отметки серию НЕ обрывает (день ещё не
 * закончился), но и не засчитывается — кроме срыва у «бросаю»: value — отметка
 * за сегодня, ноль обрывает.
 */
export function habitStats(
  habit: Habit,
  done: Set<string>,
  today: string = todayKey(),
  value?: number | null,
): HabitStats {
  const plannedToday = isPlannedOn(habit.schedule, today);
  const doneToday = done.has(today);

  if (done.size === 0) {
    return { current: 0, best: 0, doneToday: false, plannedToday, frozenInCurrent: 0 };
  }

  // Самая ранняя отметка — граница обхода (раньше неё серий быть не может).
  let earliest = today;
  for (const d of done) if (d < earliest) earliest = d;

  if (habit.schedule.type === 'timesPerWeek') {
    return { ...weekRuns(habit, habit.schedule.times, done, earliest, today), doneToday, plannedToday };
  }

  // Текущая серия — идём назад от сегодня. streakStart — её самая ранняя
  // отметка: по нему считается frozenInCurrent, и заморозка до начала серии в
  // неё не попадает.
  let current = 0;
  let cursor = today;
  let streakStart = today;
  while (cursor >= earliest) {
    if (isActiveOn(habit, cursor)) {
      if (done.has(cursor)) {
        current++;
        streakStart = cursor;
      } else if (cursor !== today || (habit.quitSince && value === 0)) {
        // Пропущенный активный день в прошлом — серия оборвалась.
        break;
      }
      // cursor === today без отметки — просто пропускаем, серию не рвём.
    }
    cursor = addDaysKey(cursor, -1);
  }

  const frozenInCurrent = current > 0 ? frozenDays(habit, streakStart, today) : 0;

  // Рекорд — идём вперёд от первой отметки до сегодня.
  let best = 0;
  let run = 0;
  cursor = earliest;
  while (cursor <= today) {
    if (isActiveOn(habit, cursor)) {
      if (done.has(cursor)) {
        run++;
        if (run > best) best = run;
      } else if (cursor !== today) {
        run = 0;
      }
    }
    cursor = addDaysKey(cursor, 1);
  }

  return { current, best, doneToday, plannedToday, frozenInCurrent };
}

/** Замороженные дни по расписанию от from до to включительно. */
function frozenDays(habit: Habit, from: string, to: string): number {
  let n = 0;
  for (let d = from; d <= to; d = addDaysKey(d, 1)) if (isPlannedOn(habit.schedule, d) && isFrozenOn(habit, d)) n++;
  return n;
}

/** Серии «N раз в неделю» — в неделях. Закрытая неделя прибавляет, текущая
 *  незакрытая ждёт воскресенья. Неделя с заморозкой, где нормы нет, серию не
 *  рвёт и не прибавляет: заморозка — не пропуск, даже если норму можно было
 *  успеть в остальные дни. */
function weekRuns(habit: Habit, times: number, done: Set<string>, earliest: string, today: string) {
  let current = 0;
  let best = 0;
  let start = today;
  for (let monday = weekStartKey(earliest); monday <= today; monday = addDaysKey(monday, 7)) {
    const marks = weekMarks(done, monday, today);
    if (marks.length >= times) {
      if (current === 0) start = marks[0];
      current++;
      best = Math.max(best, current);
    } else if (addDaysKey(monday, 6) < today && !weekOf(monday).some((d) => isFrozenOn(habit, d))) {
      current = 0;
    }
  }
  return { current, best, frozenInCurrent: current > 0 ? frozenDays(habit, start, today) : 0 };
}

/** Начало привычки: день, когда её завели, или самая ранняя отметка до него.
 *  Дни раньше начала — не пропуски. */
export function habitSince(habit: Habit, done: Set<string>): string {
  return [...done, toKey(new Date(habit.createdAt))].reduce((a, b) => (a < b ? a : b));
}

/** Можно ли отметить этот день. Раньше начала — нельзя: одно касание далёкого
 *  дня сдвинуло бы начало, и всё между ними стало бы пропусками. У «бросаю»
 *  нажатие значит срыв, и сегодня его ставят только кнопкой: пустой кружок
 *  сегодняшнего дня у остальных привычек просит отметки. */
export function canMark(habit: Habit, key: string, since: string, today: string): boolean {
  return !habit.archivedAt && key >= since && (key < today || (key === today && !habit.quitSince)) && isPlannedOn(habit.schedule, key) && !isFrozenOn(habit, key);
}

/** Сделано из запланированного: без заморозки, дней не по плану и дней до
 *  начала привычки. Сегодня входит, только когда отмечено: день не кончился.
 *  Срыв «бросаю» сегодня — тоже отметка, value, как в habitStats.
 *
 *  У «N раз в неделю» считаются недели, вошедшие в days целиком: сделано — не
 *  больше нормы, пропуск — только то, чего до воскресенья уже не успеть. Неделя
 *  с заморозкой или началом привычки посередине пропусков не даёт. */
export function countDays(habit: Habit, done: Set<string>, days: string[], today: string, value?: number | null) {
  const since = habitSince(habit, done);
  if (habit.schedule.type === 'timesPerWeek') {
    const count = { planned: 0, done: 0 };
    for (const monday of days.filter((d) => isoWeekday(d) === 1 && days.includes(addDaysKey(d, 6)))) {
      const made = Math.min(habit.schedule.times, weekMarks(done, monday, today).length);
      const week = weekOf(monday);
      const whole = since <= monday && !week.some((d) => isFrozenOn(habit, d));
      const ahead = week.filter((d) => d > today || (d === today && !done.has(d))).length;
      count.done += made;
      count.planned += made + (whole ? Math.max(0, habit.schedule.times - made - ahead) : 0);
    }
    return count;
  }
  const planned = days.filter((d) => d >= since && d <= today && isActiveOn(habit, d) && (d !== today || done.has(d) || (habit.quitSince && value === 0)));
  return { planned: planned.length, done: planned.filter((d) => done.has(d)).length };
}

export type DayState = 'done' | 'slip' | 'part' | 'open' | 'miss' | 'off' | 'frozen' | 'before' | 'future';

/** Как показать день. value — значение живой отметки, undefined — отметки нет.
 *  Отметка главнее плана: сделанное и потом замороженное остаётся сделанным.
 *  due — просит ли сегодняшний день отметки (isDueOn). */
export function dayState(
  habit: Habit,
  key: string,
  value: number | null | undefined,
  since: string,
  today: string,
  due = true,
): DayState {
  if (key > today) return 'future';
  if (habit.quitSince && value === 0) return 'slip';
  if (value !== undefined && isLogDone(habit, value)) return 'done';
  if (isFrozenOn(habit, key)) return 'frozen';
  if (!isPlannedOn(habit.schedule, key)) return 'off';
  if (value) return 'part';
  // День архива не кончился и отметить его уже нельзя — как будущий.
  if (key === today) return habit.archivedAt ? 'future' : due ? 'open' : 'miss';
  return key < since ? 'before' : 'miss';
}

/** Дни всех серий длиннее одного дня — для ленты в месяце. Заморозка и день не
 *  по плану внутри серии в неё входят, после последней отметки — нет. У «N раз
 *  в неделю» лента — закрытые недели целиком: строка месяца и есть неделя. */
export function streakDays(habit: Habit, done: Set<string>, since: string, today: string): Set<string> {
  const band = new Set<string>();
  if (habit.schedule.type === 'timesPerWeek') {
    for (let monday = weekStartKey(since); monday <= today; monday = addDaysKey(monday, 7)) {
      if (weekMarks(done, monday, today).length >= habit.schedule.times) weekOf(monday).forEach((d) => band.add(d));
    }
    return band;
  }
  let run: string[] = [];
  let gap: string[] = [];
  const close = () => {
    if (run.length > 1) run.forEach((d) => band.add(d));
    run = [];
    gap = [];
  };
  for (let d = since; d <= today; d = addDaysKey(d, 1)) {
    // Отметка в день не по плану серию не считает — как и в habitStats.
    if (!isActiveOn(habit, d)) {
      if (run.length > 0) gap.push(d);
    } else if (done.has(d)) {
      run.push(...gap, d);
      gap = [];
    } else close();
  }
  close();
  return band;
}
