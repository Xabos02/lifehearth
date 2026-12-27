import { describe, expect, it } from 'vitest';
import type { EnergyLevel, EnergyLog, Workout } from '../db/types';
import { addDaysKey } from './dates';
import {
  afterSleep,
  afterWorkout,
  aroundWorkout,
  byWeekday,
  dailyPoints,
  hasEnoughMarks,
  levelByDate,
  splitByLevel,
  weekTrend,
  windowDates,
} from './energy';

// Конструктор минимальной отметки: тестам важны date/level/updatedAt,
// остальные поля BaseEntity — шум (как в habits.test.ts).
let seq = 0;
function log(date: string, level: EnergyLevel, updatedAt = '2026-01-01T00:00:00.000Z'): EnergyLog {
  seq += 1;
  return {
    id: `e${seq}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
    deletedAt: null,
    date,
    level,
  };
}

/** Карта из пар [дата, уровень] — короче, чем городить логи в каждом тесте. */
function marks(pairs: [string, EnergyLevel][]): Map<string, EnergyLevel> {
  return new Map(pairs);
}

describe('levelByDate', () => {
  it('складывает отметки в карту по датам', () => {
    const m = levelByDate([log('2026-03-02', 4), log('2026-03-01', 2)]);
    expect(m.get('2026-03-01')).toBe(2);
    expect(m.get('2026-03-02')).toBe(4);
    expect(m.size).toBe(2);
  });

  it('при дубле на одну дату побеждает более поздняя по updatedAt, а не порядок в массиве', () => {
    const late = log('2026-03-01', 5, '2026-03-01T20:00:00.000Z');
    const early = log('2026-03-01', 1, '2026-03-01T08:00:00.000Z');
    expect(levelByDate([late, early]).get('2026-03-01')).toBe(5);
    expect(levelByDate([early, late]).get('2026-03-01')).toBe(5);
  });
});

describe('windowDates', () => {
  it('отдаёт окно от старых к свежим, последний день — сегодня', () => {
    expect(windowDates('2026-03-10', 3)).toEqual(['2026-03-08', '2026-03-09', '2026-03-10']);
  });

  it('переходит через границу месяца', () => {
    expect(windowDates('2026-03-01', 2)).toEqual(['2026-02-28', '2026-03-01']);
  });
});

describe('weekTrend', () => {
  it('считает средние по двум окнам и разницу между ними', () => {
    const m = marks([
      // текущая неделя: 04-04 … 04-10
      ['2026-04-10', 4],
      ['2026-04-09', 4],
      // предыдущая: 03-28 … 04-03
      ['2026-04-03', 2],
      ['2026-04-02', 2],
    ]);
    const t = weekTrend(m, '2026-04-10');
    expect(t.current).toEqual({ avg: 4, n: 2 });
    expect(t.previous).toEqual({ avg: 2, n: 2 });
    expect(t.delta).toBe(2);
  });

  it('пропущенный день не считается нулём и не тянет среднюю вниз', () => {
    const t = weekTrend(marks([['2026-04-10', 5]]), '2026-04-10');
    expect(t.current).toEqual({ avg: 5, n: 1 });
  });

  it('без отметок в одном из окон разница не выдумывается', () => {
    const t = weekTrend(marks([['2026-04-10', 5]]), '2026-04-10');
    expect(t.previous).toEqual({ avg: null, n: 0 });
    expect(t.delta).toBeNull();
  });

  it('окна стыкуются без нахлёста: каждый день считается ровно один раз', () => {
    // Границы относительно today=2026-04-10: 04-04 — первый день текущего окна,
    // 04-03 — последний день предыдущего, 03-28 — первый день предыдущего.
    const first = weekTrend(marks([['2026-04-04', 1]]), '2026-04-10');
    expect(first.current.n).toBe(1);
    expect(first.previous.n).toBe(0); // иначе день учтён дважды

    const last = weekTrend(marks([['2026-04-03', 1]]), '2026-04-10');
    expect(last.current.n).toBe(0);
    expect(last.previous.n).toBe(1);

    const oldest = weekTrend(marks([['2026-03-28', 1]]), '2026-04-10');
    expect(oldest.previous.n).toBe(1);

    // За краем обоих окон — не считается вовсе.
    const outside = weekTrend(marks([['2026-03-27', 1]]), '2026-04-10');
    expect(outside.current.n).toBe(0);
    expect(outside.previous.n).toBe(0);
  });
});

describe('dailyPoints', () => {
  it('отдаёт день за днём, пропуски — null, а не ноль', () => {
    const pts = dailyPoints(marks([['2026-04-10', 3]]), '2026-04-10', 3);
    expect(pts).toEqual([
      { date: '2026-04-08', level: null },
      { date: '2026-04-09', level: null },
      { date: '2026-04-10', level: 3 },
    ]);
  });

  it('по умолчанию окно в 28 дней', () => {
    expect(dailyPoints(new Map(), '2026-04-10')).toHaveLength(28);
  });
});

describe('byWeekday', () => {
  it('усредняет по дню недели: два понедельника дают среднее из двух отметок', () => {
    // 2026-04-06 и 2026-04-13 — понедельники, 2026-04-11 — суббота.
    const m = marks([
      ['2026-04-06', 2],
      ['2026-04-13', 4],
      ['2026-04-11', 5],
    ]);
    const rows = byWeekday(m, '2026-04-13', 14);
    expect(rows.find((r) => r.weekday === 1)).toEqual({ weekday: 1, avg: 3, n: 2 });
    expect(rows.find((r) => r.weekday === 6)).toEqual({ weekday: 6, avg: 5, n: 1 });
  });

  it('день недели без отметок отдаёт null, а не ноль', () => {
    const rows = byWeekday(marks([['2026-04-13', 4]]), '2026-04-13', 7);
    expect(rows.find((r) => r.weekday === 2)).toEqual({ weekday: 2, avg: null, n: 0 });
  });

  it('всегда семь строк, по одной на день недели', () => {
    expect(byWeekday(new Map(), '2026-04-13')).toHaveLength(7);
  });
});

describe('splitByLevel', () => {
  it('делит метрику на полюса энергии и усредняет каждую группу', () => {
    const m = marks([
      ['2026-05-01', 1],
      ['2026-05-02', 2],
      ['2026-05-03', 5],
      ['2026-05-04', 4],
    ]);
    const samples = new Map([
      ['2026-05-01', 0.2],
      ['2026-05-02', 0.4],
      ['2026-05-03', 1],
      ['2026-05-04', 0.8],
    ]);
    const s = splitByLevel(m, samples);
    expect(s.low).toEqual({ avg: 0.30000000000000004, n: 2 });
    expect(s.high).toEqual({ avg: 0.9, n: 2 });
  });

  it('средние дни (3) не попадают ни в одну группу', () => {
    const s = splitByLevel(marks([['2026-05-01', 3]]), new Map([['2026-05-01', 1]]));
    expect(s.low.n).toBe(0);
    expect(s.high.n).toBe(0);
  });

  it('день метрики без отметки энергии в связку не идёт', () => {
    const s = splitByLevel(marks([['2026-05-01', 1]]), new Map([['2026-05-09', 1]]));
    expect(s.low).toEqual({ avg: null, n: 0 });
  });
});

describe('hasEnoughMarks', () => {
  it('шесть отметок — мало, семь — достаточно', () => {
    const six = marks(
      ['01', '02', '03', '04', '05', '06'].map((d) => [`2026-06-${d}`, 3] as [string, EnergyLevel]),
    );
    expect(hasEnoughMarks(six)).toBe(false);
    six.set('2026-06-07', 3);
    expect(hasEnoughMarks(six)).toBe(true);
  });
});

// Сон и тренировки рядом с силами. Дни идут подряд от START; в каждом тесте
// видно, какому дню принадлежит отметка: сдвиг на день здесь — главная ошибка.
const START = '2026-05-01';
const day = (i: number) => addDaysKey(START, i);
const WINDOW = windowDates(day(29), 30);
/** Отметки в дни с такими номерами. */
const markDays = (days: number[], level: EnergyLevel) => days.map((i) => [day(i), level] as [string, EnergyLevel]);
const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);
const nights = (days: number[], hours: number) => days.map((i) => [day(i), hours] as [string, number]);

describe('afterSleep', () => {
  it('шесть дней в группе — молчим, семь — показываем', () => {
    const sleep = new Map([...nights(range(0, 7), 8), ...nights(range(7, 7), 6)]);
    const long = markDays(range(0, 7), 4);
    expect(afterSleep(marks([...long, ...markDays(range(7, 6), 2)]), sleep, WINDOW)).toBeNull();
    expect(afterSleep(marks([...markDays(range(0, 6), 4), ...markDays(range(7, 7), 2)]), sleep, WINDOW)).toBeNull();
    expect(afterSleep(marks([...long, ...markDays(range(7, 7), 2)]), sleep, WINDOW)).toEqual([
      { avg: 4, n: 7 },
      { avg: 2, n: 7 },
    ]);
  });

  it('ровно 7 часов — «от 7», без минуты — «меньше»', () => {
    const sleep = new Map([...nights(range(0, 7), 7), ...nights(range(7, 7), 6.98)]);
    const m = marks([...markDays(range(0, 7), 5), ...markDays(range(7, 7), 1)]);
    expect(afterSleep(m, sleep, WINDOW)).toEqual([{ avg: 5, n: 7 }, { avg: 1, n: 7 }]);
  });

  it('ночь относится к дню, которым записана, а не к следующему', () => {
    // Длинные ночи — по чётным дням, и силы в эти же дни 5. Сдвиг на день
    // поменял бы группы местами.
    const even = range(0, 14).filter((i) => i % 2 === 0);
    const odd = range(0, 14).filter((i) => i % 2 === 1);
    const sleep = new Map([...nights(even, 8), ...nights(odd, 5)]);
    const m = marks([...markDays(even, 5), ...markDays(odd, 1)]);
    expect(afterSleep(m, sleep, WINDOW)).toEqual([{ avg: 5, n: 7 }, { avg: 1, n: 7 }]);
  });

  it('день без записи сна или без отметки сил не считается никуда', () => {
    const sleep = new Map([...nights(range(0, 9), 8), ...nights(range(9, 7), 5)]);
    // Дни 7 и 8 — сон есть, сил нет; дни 16–20 — силы есть, сна нет.
    const m = marks([...markDays(range(0, 7), 4), ...markDays(range(9, 7), 2), ...markDays(range(16, 5), 1)]);
    expect(afterSleep(m, sleep, WINDOW)).toEqual([{ avg: 4, n: 7 }, { avg: 2, n: 7 }]);
  });

  it('дни вне окна не считаются', () => {
    const sleep = new Map([...nights(range(0, 7), 8), ...nights(range(7, 7), 6)]);
    const m = marks([...markDays(range(0, 7), 4), ...markDays(range(7, 7), 2)]);
    expect(afterSleep(m, sleep, WINDOW.slice(1))).toBeNull();
  });
});

const workout = (date: string, live?: { feelBefore?: EnergyLevel; feelAfter?: EnergyLevel }): Workout =>
  ({ id: `w${(seq += 1)}`, date, type: 'strength', minutes: 30, ...(live ? { live } : {}) }) as Workout;

describe('afterWorkout', () => {
  const train = range(0, 14).filter((i) => i % 2 === 0);
  const next = train.map((i) => i + 1);
  const rest = range(2, 13).filter((i) => i % 2 === 0);

  it('силы берутся на следующий день, остальные дни — вторая группа', () => {
    const m = marks([...markDays(next, 5), ...markDays(rest, 2)]);
    expect(afterWorkout(m, train.map((i) => workout(day(i))), WINDOW)).toEqual([{ avg: 5, n: 7 }, { avg: 2, n: 7 }]);
  });

  it('шесть дней после тренировки — молчим', () => {
    const m = marks([...markDays(next.slice(1), 5), ...markDays(rest, 2)]);
    expect(afterWorkout(m, train.map((i) => workout(day(i))), WINDOW)).toBeNull();
  });

  it('две записи за день — один день', () => {
    const m = marks([...markDays(next, 5), ...markDays(rest, 2)]);
    const twice = [...train, ...train].map((i) => workout(day(i)));
    expect(afterWorkout(m, twice, WINDOW)![0]).toEqual({ avg: 5, n: 7 });
  });

  it('до первой записанной тренировки дни «без тренировки» не выдумываются', () => {
    // Дневник тренировок начат на десятый день: про дни до него неизвестно
    // ничего, и единицы оттуда не тянут вторую группу вниз.
    const from = train.map((i) => i + 10);
    const m = marks([
      ...markDays(range(0, 11), 1),
      ...markDays(from.map((i) => i + 1), 5),
      ...markDays(rest.map((i) => i + 10), 2),
    ]);
    expect(afterWorkout(m, from.map((i) => workout(day(i))), WINDOW)).toEqual([{ avg: 5, n: 7 }, { avg: 2, n: 7 }]);
  });

  it('тренировка накануне первого дня окна считается', () => {
    const m = marks([...markDays(next, 5), ...markDays(rest, 2)]);
    const list = train.map((i) => workout(day(i)));
    expect(afterWorkout(m, list, WINDOW.slice(1))![0]).toEqual({ avg: 5, n: 7 });
  });

  it('тренировок нет — нечего сравнивать', () => {
    expect(afterWorkout(marks(markDays(range(0, 20), 3)), [], WINDOW)).toBeNull();
  });
});

describe('aroundWorkout', () => {
  const felt = (days: number[]) => days.map((i) => workout(day(i), { feelBefore: 2, feelAfter: 4 }));

  it('шесть дней — молчим, семь — показываем', () => {
    expect(aroundWorkout(felt(range(0, 6)), WINDOW)).toBeNull();
    expect(aroundWorkout(felt(range(0, 7)), WINDOW)).toEqual([{ avg: 2, n: 7 }, { avg: 4, n: 7 }]);
  });

  it('две тренировки за день — один день: дней шесть, хотя тренировок семь', () => {
    expect(aroundWorkout([...felt(range(0, 6)), ...felt([5])], WINDOW)).toBeNull();
  });

  it('средняя — по тренировкам, число — по дням', () => {
    // В день с двумя тренировками обе отметки на равных, а дней по-прежнему семь.
    const twice = [...felt(range(0, 7)), workout(day(6), { feelBefore: 4, feelAfter: 4 })];
    expect(aroundWorkout(twice, WINDOW)).toEqual([{ avg: 18 / 8, n: 7 }, { avg: 4, n: 7 }]);
  });

  it('отмечено только до или только после — не пара', () => {
    const half = [workout(day(6), { feelBefore: 1 }), workout(day(7), { feelAfter: 1 }), workout(day(8))];
    expect(aroundWorkout([...felt(range(0, 6)), ...half], WINDOW)).toBeNull();
    expect(aroundWorkout([...felt(range(9, 7)), ...half], WINDOW)).toEqual([{ avg: 2, n: 7 }, { avg: 4, n: 7 }]);
  });

  it('вне окна не считается', () => {
    expect(aroundWorkout(felt(range(0, 7)), WINDOW.slice(1))).toBeNull();
    expect(aroundWorkout(felt(range(24, 7)), WINDOW)).toBeNull();
  });
});
