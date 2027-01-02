import { describe, expect, it } from 'vitest';
import type { Habit } from '../db/types';
import { addDaysKey, isoWeekday } from './dates';
import { canMark, countDays, dayState, habitSince, habitStats, isFrozenOn, streakDays } from './habits';

// Конструктор минимальной привычки: тестам важны schedule и frozenRanges,
// остальные поля BaseEntity — шум, заполняем один раз здесь (как в
// src/lib/cycle/habitsByCycle.test.ts).
let seq = 0;
function habit(over: Partial<Habit> = {}): Habit {
  seq += 1;
  return {
    id: `h${seq}`,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    deletedAt: null,
    name: 'Привычка',
    emoji: '✅',
    color: '#000',
    schedule: { type: 'daily' },
    target: null,
    unit: '',
    goalId: null,
    archivedAt: null,
    sortOrder: 0,
    ...over,
  };
}

describe('isFrozenOn', () => {
  it('границы закрытого интервала: день from и день to внутри, соседние дни снаружи', () => {
    const h = habit({ frozenRanges: [{ from: '2026-01-10', to: '2026-01-15', origin: 'manual' }] });
    expect(isFrozenOn(h, '2026-01-09')).toBe(false);
    expect(isFrozenOn(h, '2026-01-10')).toBe(true);
    expect(isFrozenOn(h, '2026-01-15')).toBe(true);
    expect(isFrozenOn(h, '2026-01-16')).toBe(false);
  });

  it('открытый интервал (без to) заморожен и сегодня, и сколь угодно далеко в будущем', () => {
    const h = habit({ frozenRanges: [{ from: '2026-02-01', origin: 'manual' }] });
    expect(isFrozenOn(h, '2026-01-31')).toBe(false);
    expect(isFrozenOn(h, '2026-02-01')).toBe(true);
    expect(isFrozenOn(h, '2026-06-01')).toBe(true);
  });

  it('два интервала — заморожен только внутри каждого из них, а не между', () => {
    const h = habit({
      frozenRanges: [
        { from: '2026-01-05', to: '2026-01-07', origin: 'manual' },
        { from: '2026-01-20', to: '2026-01-22', origin: 'section' },
      ],
    });
    expect(isFrozenOn(h, '2026-01-06')).toBe(true);
    expect(isFrozenOn(h, '2026-01-10')).toBe(false); // между интервалами
    expect(isFrozenOn(h, '2026-01-21')).toBe(true);
  });

  it('manual и section — просто данные, оба замораживают день одинаково', () => {
    const manual = habit({ frozenRanges: [{ from: '2026-01-01', origin: 'manual' }] });
    const section = habit({ frozenRanges: [{ from: '2026-01-01', origin: 'section' }] });
    expect(isFrozenOn(manual, '2026-01-05')).toBe(true);
    expect(isFrozenOn(section, '2026-01-05')).toBe(true);
    expect(manual.frozenRanges![0].origin).toBe('manual');
    expect(section.frozenRanges![0].origin).toBe('section');
  });
});

describe('habitStats — серия через заморозку', () => {
  it('заморозка внутри серии не рвёт её и честно считается в frozenInCurrent', () => {
    // Ежедневная привычка: выполнена 01–02 января, заморожена 03–05, снова
    // выполнена 06 (сегодня). Серия должна перешагнуть заморозку.
    const h = habit({
      schedule: { type: 'daily' },
      frozenRanges: [{ from: '2026-01-03', to: '2026-01-05', origin: 'manual' }],
    });
    const done = new Set(['2026-01-01', '2026-01-02', '2026-01-06']);
    const stats = habitStats(h, done, '2026-01-06');
    expect(stats.current).toBe(3);
    expect(stats.frozenInCurrent).toBe(3);
  });

  it('frozenInCurrent считает только дни, запланированные по расписанию', () => {
    // Привычка по понедельникам. Заморозка 06–12 января (вт–пн) захватывает
    // будни, которые и так не запланированы, и один понедельник (12-е).
    // В счёт идёт только он, а не шесть незапланированных дней.
    const h = habit({
      schedule: { type: 'weekdays', weekdays: [1] },
      frozenRanges: [{ from: '2026-01-06', to: '2026-01-12', origin: 'manual' }],
    });
    const done = new Set(['2026-01-05', '2026-01-19']); // оба — понедельники
    const stats = habitStats(h, done, '2026-01-19');
    expect(stats.current).toBe(2);
    expect(stats.frozenInCurrent).toBe(1);
  });

  it('заморозка до первой отметки текущей серии в неё не входит', () => {
    // Отметка 1-го, пропуск, заморозка 4–11, серия 12–13: заморозка кончилась до
    // её начала. Было «в серии заморозка 8 дней» при серии из двух.
    const h = habit({ frozenRanges: [{ from: '2026-01-04', to: '2026-01-11', origin: 'manual' }] });
    const stats = habitStats(h, new Set(['2026-01-01', '2026-01-12', '2026-01-13']), '2026-01-13');
    expect(stats.current).toBe(2);
    expect(stats.frozenInCurrent).toBe(0);
  });

  it('серия 0 или заморозок в ней нет — frozenInCurrent = 0', () => {
    const h = habit({ schedule: { type: 'daily' } });
    expect(habitStats(h, new Set(), '2026-01-06').frozenInCurrent).toBe(0);
    const done = new Set(['2026-01-05', '2026-01-06']);
    expect(habitStats(h, done, '2026-01-06').frozenInCurrent).toBe(0);
  });
});

// Отметка задним числом и месяц привычки. Зарядка по будням и субботам, заведена
// 1 декабря, заморозка 13–16 января, пропуск 8-го, вчерашний 26-й забыт.
describe('прошлые дни привычки', () => {
  const TODAY = '2027-01-27';
  const h = habit({
    createdAt: '2026-12-01T12:00:00', // местное: день не зависит от пояса
    schedule: { type: 'weekdays', weekdays: [1, 2, 3, 4, 5, 6] },
    frozenRanges: [{ from: '2027-01-13', to: '2027-01-16', origin: 'manual' }],
  });
  const range = (from: string, to: string) => {
    const days: string[] = [];
    for (let d = from; d <= to; d = addDaysKey(d, 1)) days.push(d);
    return days;
  };
  const january = range('2027-01-01', TODAY);
  const done = new Set(
    january.filter((d) => isoWeekday(d) !== 7 && (d < '2027-01-13' || d > '2027-01-16') && !['2027-01-08', '2027-01-26', TODAY].includes(d)),
  );
  const marked = new Set([...done, '2027-01-26']);
  const since = habitSince(h, done);

  it('забытый вчера день: отметили — серия вернулась, месяц прибавился', () => {
    expect(habitStats(h, done, TODAY).current).toBe(0);
    expect(countDays(h, done, january, TODAY)).toEqual({ done: 16, planned: 18 });
    expect(habitStats(h, marked, TODAY).current).toBe(11);
    expect(countDays(h, marked, january, TODAY)).toEqual({ done: 17, planned: 18 });
  });

  it('сегодня входит в счёт, только когда отмечено', () => {
    expect(countDays(h, new Set([...marked, TODAY]), january, TODAY)).toEqual({ done: 18, planned: 19 });
  });

  it('отметить можно только день по плану, без заморозки, от начала привычки до сегодня', () => {
    const can = (d: string, over: Partial<Habit> = {}) => canMark({ ...h, ...over }, d, since, TODAY);
    expect(can('2027-01-26')).toBe(true);
    expect(can(TODAY)).toBe(true);
    expect(can('2026-12-01')).toBe(true);
    expect(can('2027-01-28')).toBe(false); // завтра
    expect(can('2027-01-24')).toBe(false); // воскресенье
    expect(can('2027-01-14')).toBe(false); // заморозка
    expect(can('2026-11-30')).toBe(false); // привычки ещё не было
    expect(can('2027-01-26', { archivedAt: '2027-01-27T09:00:00.000Z' })).toBe(false);
  });

  it('начало — день, когда завели, а отметка раньше сдвигает его назад', () => {
    expect(since).toBe('2026-12-01');
    expect(habitSince(h, new Set(['2026-11-20']))).toBe('2026-11-20');
  });

  it('вид дня: заморозка, не по плану и «ещё не было» — не пропуск', () => {
    const state = (d: string, value?: number | null, over: Partial<Habit> = {}) => dayState({ ...h, ...over }, d, value, since, TODAY);
    expect(state('2027-01-25', null)).toBe('done');
    expect(state('2027-01-26')).toBe('miss');
    expect(state(TODAY)).toBe('open');
    expect(state(TODAY, undefined, { archivedAt: '2027-01-27T09:00:00.000Z' })).toBe('future'); // в архиве отметить уже нельзя
    expect(state('2027-01-24')).toBe('off');
    expect(state('2027-01-14')).toBe('frozen');
    expect(state('2027-01-14', null)).toBe('done'); // отметили, а потом заморозили
    expect(state('2026-11-30')).toBe('before');
    expect(state('2027-01-28')).toBe('future');
    expect(state('2027-01-25', 5, { target: 8 })).toBe('part');
    expect(state('2027-01-25', 8, { target: 8 })).toBe('done');
  });

  it('лента серии идёт сквозь заморозку и выходной, рвётся на пропуске', () => {
    const band = streakDays(h, done, since, TODAY);
    expect(range('2027-01-01', '2027-01-07').every((d) => band.has(d))).toBe(true);
    expect(band.has('2027-01-08')).toBe(false);
    expect(range('2027-01-09', '2027-01-25').every((d) => band.has(d))).toBe(true);
    expect(band.has('2027-01-26')).toBe(false);
    // Пропуск между отметками рвёт ленту, а не достраивается, как выходной.
    expect([...streakDays(h, new Set(['2027-01-21', '2027-01-22', '2027-01-25']), since, TODAY)]).toEqual(['2027-01-21', '2027-01-22']);
    // Одинокий день — не серия, а выходной после последней отметки ленту не тянет.
    expect(streakDays(h, new Set(['2027-01-23']), since, TODAY).size).toBe(0);
    expect(streakDays(h, new Set(['2027-01-22', '2027-01-23']), since, '2027-01-24').has('2027-01-24')).toBe(false);
  });
});
