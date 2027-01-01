import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MetricLog } from '../../db/types';
import {
  MEASURES,
  dayText,
  formatMeasure,
  goalLeft,
  goalOf,
  lineRuns,
  logMeasure,
  measureAverage,
  measureDef,
  measureLogId,
  measureOn,
  measureText,
  measureTrend,
  ownMeasures,
  removeMeasure,
  removeOwnMeasure,
  saveOwnMeasure,
  setMeasureGoal,
} from './measures';
import { db } from '../../db/db';
import { setLang } from '../../lib/i18n';

function log(date: string, value: number, deletedAt: string | null = null, updatedAt = date): MetricLog {
  return { id: date + value, createdAt: date, updatedAt, deletedAt, metricId: 'health:weight', date, value };
}

describe('тренд замера', () => {
  it('без замеров — всё пусто', () => {
    expect(measureTrend([], '2026-09-12')).toEqual({ last: null, delta30: null, deltaPrev: null, avg7: null, series: [] });
  });

  it('последний, разница за 30 дней, среднее за неделю; удалённые и будущие не считаются', () => {
    const logs = [
      log('2026-08-01', 80), // вне окна 30 дней
      log('2026-08-20', 79.6),
      log('2026-09-06', 79),
      log('2026-09-10', 78.6),
      log('2026-09-12', 78.4),
      log('2026-09-11', 70, '2026-09-11T10:00:00Z'), // удалён
      log('2026-09-20', 60), // будущее
    ];
    const t = measureTrend(logs, '2026-09-12');
    expect(t.last?.value).toBe(78.4);
    expect(t.delta30).toBe(-1.2); // 78.4 − 79.6
    expect(t.avg7).toBeCloseTo(78.6667, 3); // (79 + 78.6 + 78.4) / 3 — без округления
    expect(t.deltaPrev).toBe(-0.2); // 78.4 − 78.6
    expect(t.series.map((p) => p.value)).toEqual([79.6, 79, 78.6, 78.4]);
  });

  it('один замер — разницы нет, среднее есть', () => {
    const t = measureTrend([log('2026-09-12', 78.4)], '2026-09-12');
    expect(t.delta30).toBeNull();
    expect(t.avg7).toBe(78.4);
  });

  it('два лога на одну дату (синк с двух устройств) — побеждает правленный позже', () => {
    const logs = [
      log('2026-09-12', 80, null, '2026-09-12T08:00:00Z'),
      { ...log('2026-09-12', 78.4, null, '2026-09-12T20:00:00Z'), id: 'other-device' },
      log('2026-09-10', 79),
    ];
    const t = measureTrend(logs, '2026-09-12');
    expect(t.last?.value).toBe(78.4);
    expect(t.series).toHaveLength(2);
    expect(t.avg7).toBeCloseTo((79 + 78.4) / 2, 6);
  });

  it('среднее сна не теряет минуты: 7, 7,5, 7,5 → ровно 7 ч 20 м', () => {
    const t = measureTrend([log('2026-09-10', 7), log('2026-09-11', 7.5), log('2026-09-12', 7.5)], '2026-09-12');
    expect(Math.round((t.avg7! % 1) * 60)).toBe(20);
  });

  it('формат: запятая и знаки по определению', () => {
    expect(formatMeasure(78.44, measureDef('weight'))).toBe('78,4');
    expect(formatMeasure(58, measureDef('pulse'))).toBe('58');
  });

  it('формат в английском интерфейсе — с точкой', () => {
    setLang('en');
    try {
      expect(formatMeasure(78.44, measureDef('weight'))).toBe('78.4');
    } finally {
      setLang('ru');
    }
  });

  it('запись без дня или с днём, которого нет, в тренд не попадает', () => {
    // Такие записи успела сохранить форма, пока не проверяла день: стёртое
    // поле даты давало ''. Последней она роняла вкладку в format().
    expect(measureTrend([log('', 7)], '2026-09-12').last).toBeNull();
    const t = measureTrend([log('', 130), log('2026-09-20', 125), log('2026-09-31', 120)], '2026-10-01');
    expect(t.last?.date).toBe('2026-09-20');
    expect(t.deltaPrev).toBeNull();
  });
});

describe('запись замера', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });

  it('без дня или с днём, которого нет, не записывается', async () => {
    await logMeasure('ferritin', '', 50);
    await logMeasure('ferritin', '2026-02-31', 50);
    expect(await db.metricLogs.count()).toBe(0);
  });
});

// Замеры и сервер (задача 35): id на проводе непрозрачные, но время правки
// видно. Замер не должен по времени связываться со строкой своего вида.
describe('замер не выдаёт по времени, какой это анализ', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });

  it('первый замер заводит все виды разом — по времени создания вид не отличить', async () => {
    await logMeasure('ferritin', '2026-09-25', 42);
    const metrics = await db.metrics.toArray();
    expect(metrics.map((m) => m.id).sort()).toEqual(MEASURES.map((m) => m.id).sort());
  });

  it('следующие замеры строку вида не трогают', async () => {
    await logMeasure('ferritin', '2026-09-25', 42);
    const before = (await db.metrics.get('health:ferritin'))!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    await logMeasure('ferritin', '2026-09-26', 45);
    expect((await db.metrics.get('health:ferritin'))!.updatedAt).toBe(before);
  });
});

const profileWeight = async () => (await db.settings.get('app'))?.profile?.weightKg;

describe('правка и удаление старого замера', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    await db.settings.put({ id: 'app' } as never);
    await logMeasure('weight', '2026-09-01', 784); // выше предела — не запишется
    await logMeasure('weight', '2026-09-01', 87);
    await logMeasure('weight', '2026-09-20', 78.4);
  });

  it('опечатка месячной давности исправляется, профиль остаётся на последнем весе', async () => {
    await logMeasure('weight', '2026-09-01', 78);
    expect((await measureOn('health:weight', '2026-09-01'))?.value).toBe(78);
    expect(await profileWeight()).toBe(78.4);
  });

  it('правка последнего веса доходит до профиля', async () => {
    await logMeasure('weight', '2026-09-20', 77.9);
    expect(await profileWeight()).toBe(77.9);
  });

  it('удалённый старый замер профиль не меняет, удалённый последний — отдаёт место прежнему', async () => {
    await removeMeasure('health:weight', '2026-09-01');
    expect(await profileWeight()).toBe(78.4);
    await logMeasure('weight', '2026-09-10', 79);
    await removeMeasure('health:weight', '2026-09-20');
    expect(await profileWeight()).toBe(79);
  });

  it('двойник за тот же день со случайным id удаляется вместе с замером, а не всплывает на его месте', async () => {
    // Так записывали версии до id «метрика + день»; синк привозит их до сих пор.
    await db.metricLogs.put({ ...log('2026-09-20', 90, null, '2026-09-20T00:00:00Z'), id: 'random' });
    await removeMeasure('health:weight', '2026-09-20');
    expect(await measureOn('health:weight', '2026-09-20')).toBeNull();
    expect(await profileWeight()).toBe(87);
  });

  it('из двойников за день виден изменённый позже, и правка становится последней', async () => {
    await db.metricLogs.put({ ...log('2026-09-20', 90, null, '2099-01-01T00:00:00Z'), id: 'random' });
    expect((await measureOn('health:weight', '2026-09-20'))?.value).toBe(90);
    await db.metricLogs.update('random', { updatedAt: '2026-09-20T00:00:00Z' });
    await logMeasure('weight', '2026-09-20', 77);
    expect((await measureOn('health:weight', '2026-09-20'))?.value).toBe(77);
  });
});

describe('цель', () => {
  const weight = measureDef('weight');

  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });

  it('осталось 2,4 кг; дошли или перешли — ноль, откатились — снова осталось', () => {
    const most = { target: 76, atLeast: false };
    expect(measureText(goalLeft(weight, most, 78.4), weight)).toBe('2,4\u00A0кг');
    expect(goalLeft(weight, most, 76)).toBe(0);
    expect(goalLeft(weight, most, 75.2)).toBe(0);
    expect(goalLeft(weight, most, 76.3)).toBeCloseTo(0.3, 6);
    // Набирающему вес — в другую сторону.
    expect(goalLeft(weight, { target: 80, atLeast: true }, 78)).toBe(2);
    expect(goalLeft(weight, { target: 80, atLeast: true }, 81)).toBe(0);
  });

  it('меньше половины шага показа — уже дошли: «осталось 0 мин» сна не бывает', () => {
    const sleep = measureDef('sleep');
    expect(goalLeft(sleep, { target: 8, atLeast: true }, 7.995)).toBe(0);
    expect(measureText(goalLeft(sleep, { target: 8, atLeast: true }, 7.2), sleep)).toBe('48\u00A0мин');
  });

  it('ставится, меняется и снимается', async () => {
    const goal = async () => goalOf(await db.metrics.toArray(), 'health:weight');
    for (const g of [{ target: 76, atLeast: false }, { target: 80, atLeast: true }]) {
      await setMeasureGoal('health:weight', g);
      expect(await goal()).toEqual(g);
    }
    await setMeasureGoal('health:weight', null);
    expect(await goal()).toBeNull();
  });

  it('строка замера, заведённая позже другим устройством, цель не стирает', async () => {
    await setMeasureGoal('health:weight', { target: 76, atLeast: false });
    // Новый телефон до подключения: своя строка «Вес» с пустой целью и более
    // поздней меткой. При обмене побеждает она — и прежде уносила бы цель.
    await logMeasure('weight', '2026-09-20', 78);
    expect((await db.metrics.get('health:weight'))?.targetValue).toBeNull();
    expect(goalOf(await db.metrics.toArray(), 'health:weight')).toEqual({ target: 76, atLeast: false });
  });
});

describe('свой показатель', () => {
  const own = async () => ownMeasures(await db.metrics.toArray());

  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    await db.settings.put({ id: 'app' } as never);
  });

  it('заводится, принимает замеры и переименовывается, не теряя их', async () => {
    await saveOwnMeasure(null, 'Талия', 'см');
    const [waist] = await own();
    expect(waist).toMatchObject({ title: 'Талия', unit: 'см', own: true });
    await logMeasure(waist, '2026-09-20', 82.5);
    await saveOwnMeasure(waist.id, 'Обхват талии', 'см');
    const [renamed] = await own();
    expect(renamed).toMatchObject({ id: waist.id, title: 'Обхват талии' });
    expect((await measureOn(waist.id, '2026-09-20'))?.value).toBe(82.5);
    // Вес профиля — только из веса.
    expect(await profileWeight()).toBeUndefined();
  });

  it('число — как ввели, без хвоста нулей; тысячи — по языку; единицы может не быть', async () => {
    await saveOwnMeasure(null, 'Сахар', 'ммоль/л');
    await saveOwnMeasure(null, 'Шаги', '');
    const [sugar, steps] = await own();
    expect(measureText(5.45, sugar)).toBe('5,45\u00A0ммоль/л');
    expect(measureText(82.5, sugar)).toBe('82,5\u00A0ммоль/л');
    expect(measureText(12500, steps)).toBe('12\u00A0500');
  });

  it('разница показателя с двумя знаками не округляется до десятых', () => {
    expect(measureTrend([log('2026-09-10', 5.45), log('2026-09-12', 5.5)], '2026-09-12').deltaPrev).toBe(0.05);
  });

  it('удалённый не показывается, а встроенные и цели своими не считаются', async () => {
    await saveOwnMeasure(null, 'Талия', 'см');
    const [waist] = await own();
    await logMeasure('weight', '2026-09-20', 78);
    await setMeasureGoal(waist.id, { target: 80, atLeast: false });
    await setMeasureGoal('health:weight', { target: 76, atLeast: false });
    expect((await own()).map((d) => d.title)).toEqual(['Талия']);
    await logMeasure(waist, '2026-01-10', 85);
    await logMeasure('weight', '2026-01-10', 78);
    const logOf = (id: string) => db.metricLogs.get(measureLogId(id, '2026-01-10'));

    // Приложение закрыли посреди удаления: показатель ещё на экране — можно
    // удалить снова. Наоборот замеры остались бы в базе, и убрать их было бы нечем.
    vi.spyOn(db.metrics, 'bulkUpdate').mockRejectedValueOnce(new Error('закрыли'));
    await expect(removeOwnMeasure(waist.id)).rejects.toThrow('закрыли');
    expect(await own()).toHaveLength(1);
    expect((await logOf(waist.id))?.deletedAt).toBeTruthy();

    // Удалённые строки остаются в базе и в копии файлом — но без содержимого.
    await removeOwnMeasure(waist.id);
    expect(await own()).toEqual([]);
    const gone = (await db.metrics.toArray()).filter((m) => m.id.includes(waist.id));
    expect(gone).toHaveLength(2);
    for (const m of gone) expect(m).toMatchObject({ deletedAt: expect.any(String), title: '', unit: '', currentValue: 0, targetValue: null });
    expect(await logOf(waist.id)).toMatchObject({ deletedAt: expect.any(String), value: 0 });
    expect(await logOf('health:weight')).toMatchObject({ deletedAt: null, value: 78 });

    // Форма была открыта, а показатель удалили на другом устройстве: запись
    // возвращает его с именем.
    await logMeasure(waist, '2026-01-11', 84);
    expect((await own()).map((d) => d.title)).toEqual(['Талия']);
  });

  it('хранит три знака после запятой: анализы бывают и 0,004', async () => {
    await saveOwnMeasure(null, 'ТТГ', '');
    const [tsh] = await own();
    await logMeasure(tsh, '2026-01-10', 0.004);
    await logMeasure(tsh, '2026-01-11', 1.015);
    const logs = await db.metricLogs.toArray();
    expect(logs.map((l) => formatMeasure(l.value, tsh)).sort()).toEqual(['0,004', '1,015']);
    expect(measureTrend(logs, '2026-01-11').deltaPrev).toBe(1.011);
  });
});

describe('день замера', () => {
  it('1 января вчерашний — «Вчера», а не дата с прошлым годом', () => {
    vi.useFakeTimers({ now: new Date(2027, 0, 1, 12), toFake: ['Date'] });
    try {
      expect(['2027-01-01', '2026-12-31', '2026-12-30'].map(dayText)).toEqual(['Сегодня', 'Вчера', '30\u00A0декабря\u00A02026']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('среднее', () => {
  const series = (...values: number[]) => values.map((value) => ({ value }));
  const own = { ...measureDef('weight'), own: true as const, decimals: 3 };

  it('своего показателя — не точнее замеров больше чем на знак; встроенных — без округления', () => {
    expect(measureAverage(series(12_500, 10_333, 9_001), own)).toBe(10_611.3);
    expect(measureAverage(series(82, 83), own)).toBe(82.5);
    expect(measureAverage(series(0.004, 0.005), own)).toBe(0.005);
    expect(measureAverage([], own)).toBeNaN();
    expect(measureAverage(series(7, 7.5, 7.5), measureDef('sleep'))).toBeCloseTo(22 / 3, 10);
  });
});

describe('линия графика', () => {
  it('рвётся там, где замеров не было дольше просвета; одиночный замер — свой кусок', () => {
    const p = (date: string) => ({ date, value: 1 });
    const runs = lineRuns([p('2026-01-01'), p('2026-01-08'), p('2026-01-15'), p('2026-03-01'), p('2026-05-01'), p('2026-05-02')], 14);
    expect(runs.map((r) => r.map((x) => x.date))).toEqual([
      ['2026-01-01', '2026-01-08', '2026-01-15'],
      ['2026-03-01'],
      ['2026-05-01', '2026-05-02'],
    ]);
    expect(lineRuns([], 14)).toEqual([]);
  });
});
