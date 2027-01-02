import { describe, expect, it } from 'vitest';
import type { Habit, HabitLog } from '../db/types';
import { addDaysKey, isoWeekday } from './dates';
import {
  canMark, countDays, dayState, habitSince, habitStats, isActiveOn, isDueOn, isFrozenOn, isLogDone, isQuit, quitView, scheduleLabel, streakDays, todayHabits,
} from './habits';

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

// «Три раза в неделю, когда получится». Недели января 2027: 4–10, 11–17, 18–24,
// 25–31, понедельник — первый день.
describe('привычка «N раз в неделю»', () => {
  const gym = (over: Partial<Habit> = {}) =>
    habit({ createdAt: '2026-12-01T12:00:00', schedule: { type: 'timesPerWeek', times: 3 }, ...over });
  const jan = (...days: number[]) => new Set(days.map((d) => `2027-01-${String(d).padStart(2, '0')}`));
  const week = (monday: string) => Array.from({ length: 7 }, (_, i) => addDaysKey(monday, i));
  const streak = (done: Set<string>, today: string, over: Partial<Habit> = {}) => {
    const { current, best } = habitStats(gym(over), done, today);
    return { current, best };
  };

  it('пн, ср, вс — неделя закрыта, серия плюс одна; серия считается неделями', () => {
    expect(streak(jan(4, 6, 10), '2027-01-10')).toEqual({ current: 1, best: 1 });
    expect(streak(jan(4, 6, 10, 12, 13, 14, 15), '2027-01-17')).toEqual({ current: 2, best: 2 });
  });

  it('две отметки: до конца воскресенья серия цела, в понедельник прервана', () => {
    const done = jan(4, 6, 8, 11, 13);
    expect(streak(done, '2027-01-17')).toEqual({ current: 1, best: 1 });
    expect(streak(done, '2027-01-18')).toEqual({ current: 0, best: 1 });
  });

  it('неделя с заморозкой без нормы серию не рвёт и не прибавляет, с нормой — прибавляет', () => {
    const frozenRanges: Habit['frozenRanges'] = [{ from: '2027-01-12', to: '2027-01-20', origin: 'manual' }];
    const done = jan(4, 5, 6, 11, 21, 22, 23);
    expect(streak(done, '2027-01-25', { frozenRanges })).toEqual({ current: 2, best: 2 });
    expect(habitStats(gym({ frozenRanges }), done, '2027-01-25').frozenInCurrent).toBe(9);
    expect(streak(done, '2027-01-25')).toEqual({ current: 1, best: 1 }); // без заморозки — пропуск
  });

  it('счётчик: в норму идёт только день, где цель добрана', () => {
    const h = gym({ target: 30 });
    const log = (date: string, value: number) => ({ id: date, habitId: h.id, date, value, createdAt: '', updatedAt: '', deletedAt: null }) as HabitLog;
    const [row] = todayHabits([h], [log('2027-01-11', 30), log('2027-01-12', 20), log('2027-01-13', 35)], '2027-01-13');
    expect(row).toMatchObject({ week: 2, done: true });
  });

  it('сегодня просит отметки, пока норма не закрыта прежними днями; своя отметка строку не прячет', () => {
    const today = '2027-01-15';
    expect(isDueOn(gym(), today, jan(11, 13))).toBe(true);
    expect(isDueOn(gym(), today, jan(11, 13, 15))).toBe(true); // закрыли сегодня — снять можно там же
    expect(isDueOn(gym(), today, jan(11, 13, 14))).toBe(false);
    expect(isDueOn(gym(), today, jan(11, 13, 14, 15))).toBe(false);
    expect(isDueOn(gym(), '2027-01-18', jan(11, 13, 14))).toBe(true); // новая неделя
    expect(isDueOn(gym({ frozenRanges: [{ from: today, origin: 'manual' }] }), today, jan())).toBe(false);
  });

  it('обещана неделя, а не день: в долю дня не входит, но отметить можно любой', () => {
    const since = '2026-12-01';
    expect(isActiveOn(gym(), '2027-01-12')).toBe(false);
    expect(canMark(gym(), '2027-01-12', since, '2027-01-15')).toBe(true);
    expect(canMark(gym({ frozenRanges: [{ from: '2027-01-12', to: '2027-01-12', origin: 'manual' }] }), '2027-01-12', since, '2027-01-15')).toBe(false);
    expect(dayState(gym(), '2027-01-12', undefined, since, '2027-01-15')).toBe('miss');
  });

  it('счёт за неделю: пропуск — только то, чего уже не успеть', () => {
    const count = (done: Set<string>, today: string, over: Partial<Habit> = {}) => countDays(gym(over), done, week('2027-01-11'), today);
    expect(count(jan(11, 13), '2027-01-18')).toEqual({ done: 2, planned: 3 });
    expect(count(jan(11, 12, 13, 14), '2027-01-18')).toEqual({ done: 3, planned: 3 }); // сверх нормы — не больше нормы
    expect(count(jan(11), '2027-01-13')).toEqual({ done: 1, planned: 1 });
    expect(count(jan(), '2027-01-15')).toEqual({ done: 0, planned: 0 }); // пт, сб, вс ещё впереди
    expect(count(jan(), '2027-01-16')).toEqual({ done: 0, planned: 1 });
    expect(count(jan(12), '2027-01-18', { createdAt: '2027-01-12T12:00:00' })).toEqual({ done: 1, planned: 1 }); // завели во вторник
    expect(count(jan(11), '2027-01-18', { frozenRanges: [{ from: '2027-01-12', to: '2027-01-14', origin: 'manual' }] })).toEqual({ done: 1, planned: 1 });
    // Неделя, влезшая в окно не целиком, и отдельный день счёта не дают.
    // Отметка с телефона, где уже суббота: в пятницу это не пропуск.
    expect(count(jan(16), '2027-01-15')).toEqual({ done: 0, planned: 0 });
    expect(countDays(gym(), jan(11, 13), ['2027-01-11'], '2027-01-18')).toEqual({ done: 0, planned: 0 });
    expect(countDays(gym(), jan(11, 13), week('2027-01-12'), '2027-01-25')).toEqual({ done: 0, planned: 0 });
  });

  it('при норме 7 счёт и правило «сегодня» те же, что у «каждый день»', () => {
    const all = gym({ schedule: { type: 'timesPerWeek', times: 7 } });
    const daily = gym({ schedule: { type: 'daily' } });
    for (let mask = 0; mask < 128; mask++) {
      const days = week('2027-01-11');
      for (const today of [...days, '2027-01-18']) {
        const done = new Set(days.filter((d, i) => mask & (1 << i) && d <= today));
        expect(countDays(all, done, days, today)).toEqual(countDays(daily, done, days, today));
        expect(isDueOn(all, today, done)).toBe(isDueOn(daily, today, done));
      }
    }
  });

  it('лента месяца — закрытые недели целиком, с понедельника по воскресенье', () => {
    const band = streakDays(gym(), jan(4, 6, 8, 11, 13, 19, 20, 21), '2026-12-01', '2027-01-22');
    expect([...band]).toEqual([...week('2027-01-04'), ...week('2027-01-18')]);
  });

  it('подпись склоняется', () => {
    expect([1, 3, 5].map((times) => scheduleLabel({ type: 'timesPerWeek', times }))).toEqual(['1 раз в неделю', '3 раза в неделю', '5 раз в неделю']);
  });
});

describe('todayHabits — привычки дня', () => {
  it('порядок свой, архив, заморозка и день не по плану не просятся; отметка — за сегодня', () => {
    const today = '2027-01-15'; // пятница
    const list = [
      habit({ id: 'b', sortOrder: 2 }),
      habit({ id: 'a', sortOrder: 1, target: 8 }),
      habit({ id: 'mon', schedule: { type: 'weekdays', weekdays: [1] } }),
      habit({ id: 'arch', archivedAt: '2027-01-01T00:00:00.000Z' }),
      habit({ id: 'ice', frozenRanges: [{ from: today, origin: 'manual' }] }),
    ];
    const log = (habitId: string, date: string, value: number | null) => ({ id: habitId + date, habitId, date, value }) as HabitLog;
    const rows = todayHabits(list, [log('a', today, 5), log('b', today, null), log('a', '2027-01-14', 8)], today);
    expect(rows.map((r) => [r.habit.id, r.value, r.done])).toEqual([['a', 5, false], ['b', null, true]]);
  });
});

// «Бросаю»: отмечаются только срывы (значение 0), дни без срыва считаются сами.
describe('привычка «бросаю»', () => {
  const TODAY = '2027-01-27';
  const smoke = (over: Partial<Habit> = {}) =>
    habit({ createdAt: '2027-01-20T12:00:00', quitSince: '2027-01-10', schedule: { type: 'weekdays', weekdays: [] }, target: 1, ...over });
  const slips = (...days: number[]) => new Map<string, number | null>(days.map((d) => [`2027-01-${d}`, 0]));
  const stats = (slipped: Map<string, number | null>, today = TODAY, over: Partial<Habit> = {}) => {
    const { habit: h, marks, done } = quitView(smoke(over), slipped, today);
    const { current, best } = habitStats(h, done, today, marks.get(today));
    return { current, best };
  };

  it('счётчик растёт сам: прожитые дни с начала, сегодня ещё идёт', () => {
    expect(stats(slips(), '2027-01-10')).toEqual({ current: 0, best: 0 });
    expect(stats(slips(), '2027-01-11')).toEqual({ current: 1, best: 1 });
    expect(stats(slips())).toEqual({ current: 17, best: 17 });
  });

  it('срыв обнуляет счётчик, рекорд остаётся и от отметки не падает', () => {
    expect(stats(slips(27))).toEqual({ current: 0, best: 17 });
    expect(stats(slips(27), '2027-01-28')).toEqual({ current: 0, best: 17 });
    expect(stats(slips(27), '2027-01-29')).toEqual({ current: 1, best: 17 });
    expect(stats(slips(15, 16))).toEqual({ current: 10, best: 10 });
  });

  it('прежние отметки галочкой и заморозка счёт не меняют, срыв до начала — не в счёт', () => {
    const old = new Map<string, number | null>([['2027-01-12', null], ['2027-01-13', 1], ['2027-01-05', 0]]);
    expect(stats(old)).toEqual({ current: 17, best: 17 });
    expect(stats(slips(), TODAY, { frozenRanges: [{ from: '2027-01-15', origin: 'section' }] })).toEqual({ current: 17, best: 17 });
  });

  it('вид дня и нажатие: срыв — только за прошедший день, за сегодня — кнопкой', () => {
    const { habit: h, marks, done } = quitView(smoke(), slips(15), TODAY);
    const since = habitSince(h, done);
    expect(since).toBe('2027-01-10');
    const day = (d: number | string) => [dayState(h, `2027-01-${d}`, marks.get(`2027-01-${d}`), since, TODAY), canMark(h, `2027-01-${d}`, since, TODAY)];
    expect(['09', 10, 15, 26, 27, 28].map(day)).toEqual([
      ['before', false], ['done', true], ['slip', true], ['done', true], ['open', false], ['future', false],
    ]);
    expect(dayState(h, TODAY, 0, since, TODAY)).toBe('slip');
    expect(countDays(h, done, ['2027-01-14', '2027-01-15', '2027-01-16', TODAY], TODAY)).toEqual({ done: 2, planned: 3 });
    // Сорвался сегодня — день решён, он уже в счёте.
    expect(countDays(h, done, ['2027-01-26', TODAY], TODAY, 0)).toEqual({ done: 1, planned: 2 });
  });

  it('в прежней версии её сделали обычной: срывы — не отметки, счёт — с её начала, а не с quitSince', () => {
    const plain = smoke({ schedule: { type: 'daily' }, target: null, quitSince: '2027-01-25' });
    expect(isQuit(plain)).toBe(false);
    expect(isLogDone(plain, 0)).toBe(false);
    const done = new Set(['2027-01-21', '2027-01-26']);
    expect(habitSince(plain, done)).toBe('2027-01-20');
    expect(countDays(plain, done, ['2027-01-20', '2027-01-21', '2027-01-26'], TODAY)).toEqual({ done: 2, planned: 3 });
    // Дни недели выбраны — тоже обычная.
    expect(isQuit(smoke({ schedule: { type: 'weekdays', weekdays: [1, 3] } }))).toBe(false);
    // Раздел показывает её без quitSince: ноль — просто день без отметки, сегодня ещё можно успеть.
    const shown = { ...plain, quitSince: undefined };
    expect(habitStats(shown, done, TODAY, 0).current).toBe(1);
    expect(countDays(shown, done, ['2027-01-26', TODAY], TODAY, 0)).toEqual({ done: 1, planned: 1 });
    expect(dayState(shown, '2027-01-25', 0, '2027-01-20', TODAY)).toBe('miss');
  });

  it('архив останавливает счёт: дни после него не прибавляются', () => {
    const { done } = quitView(smoke({ archivedAt: '2027-01-20T12:00:00' }), slips(15), TODAY);
    expect([...done].sort().at(-1)).toBe('2027-01-19');
  });

  // Прежняя версия знает только эти поля и считает по ним: target и расписание.
  it('в базе срыв не похож на сделанное, сама привычка отметки не просит и в доли дня не входит', () => {
    expect(isLogDone(smoke(), 0)).toBe(false);
    expect(isQuit(smoke())).toBe(true);
    // Год не дописан («27», «202») — счёт от времён Рима повесил бы раздел.
    // Лишняя цифра («20261») роняла его совсем.
    for (const quitSince of ['0027-01-10', '20261-01-15', '2026-02-31', '']) expect(isQuit(smoke({ quitSince }))).toBe(false);
    expect(isActiveOn(smoke(), TODAY)).toBe(false);
    expect(todayHabits([smoke()], [], TODAY)).toEqual([]);
    expect(countDays(smoke(), new Set(), [TODAY, '2027-01-26'], TODAY)).toEqual({ done: 0, planned: 0 });
  });
});
