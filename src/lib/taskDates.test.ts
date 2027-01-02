import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatDueRange, nextWindowStart, taskOnDay, withMove } from './taskDates';
import { setLang } from './i18n';
import { addDaysKey, todayKey } from './dates';

// «_» — неразрывный пробел (formatDayRange рвёт строку только после тире).
const nb = (s: string) => s.replace(/_/g, '\u00A0');

describe('срок-период задачи', () => {
  // «Сегодня», «Завтра», «Вчера» подставляются относительно текущей даты, поэтому
  // календарь фиксируем. Иначе тест с захардкоженными датами краснеет ровно в те
  // дни, когда один из концов диапазона попадает в окно относительных слов —
  // «28 августа — 3 сентября» превращается в «28 августа — Вчера» 4 сентября.
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00'));
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it('точечный срок актуален ровно в свой день', () => {
    const t = { dueDate: '2026-08-25', startDate: null };
    expect(taskOnDay(t, '2026-08-25')).toBe(true);
    expect(taskOnDay(t, '2026-08-24')).toBe(false);
  });

  it('период актуален каждый день окна, включая края', () => {
    const t = { dueDate: '2026-08-25', startDate: '2026-08-10' };
    expect(taskOnDay(t, '2026-08-10')).toBe(true);
    expect(taskOnDay(t, '2026-08-17')).toBe(true);
    expect(taskOnDay(t, '2026-08-25')).toBe(true);
    expect(taskOnDay(t, '2026-08-09')).toBe(false);
    expect(taskOnDay(t, '2026-08-26')).toBe(false);
  });

  it('без срока задача не занимает ни одного дня', () => {
    expect(taskOnDay({ dueDate: null, startDate: null }, todayKey())).toBe(false);
  });

  it('диапазон в одном месяце сжимается: «10–25 августа»', () => {
    expect(formatDueRange('2026-08-10', '2026-08-25')).toBe(nb('10–25_августа'));
  });

  it('в английском порядок «месяц день»: August 10–25, August 28–September 3', () => {
    setLang('en');
    try {
      expect(formatDueRange('2026-08-10', '2026-08-25')).toBe(nb('August_10–25'));
      expect(formatDueRange('2026-08-28', '2026-09-03')).toBe(nb('August_28–September_3'));
    } finally {
      setLang('ru');
    }
  });

  it('диапазон через месяц — оба конца целиком', () => {
    expect(formatDueRange('2026-08-28', '2026-09-03')).toBe(nb('28_августа_— 3_сентября'));
  });

  it('дедлайн-слово остаётся словом', () => {
    const today = todayKey();
    const start = addDaysKey(today, -5);
    expect(formatDueRange(start, today).endsWith('Сегодня')).toBe(true);
  });

  it('вырожденный период схлопывается в обычную дату', () => {
    expect(formatDueRange('2026-08-25', '2026-08-25')).toBe('25 августа');
  });

  it('окно повторения сохраняет длину', () => {
    // «с 10 по 25 августа», следующий дедлайн 25 сентября → старт 10 сентября.
    expect(nextWindowStart('2026-08-10', '2026-08-25', '2026-09-25')).toBe('2026-09-10');
  });

  it('кривое окно (start после due) не уводит старт за дедлайн', () => {
    expect(nextWindowStart('2026-08-30', '2026-08-25', '2026-09-25')).toBe('2026-09-25');
  });
});

// «Итог недели» показывает, что переехало: срок ушёл на более позднюю неделю.
// Записывается, в каких неделях дело стояло незакрытым, — с какой по какую.
describe('withMove: недели, с которых уехало дело', () => {
  // Сегодня среда, 13 января 2027; недели начинаются 4, 11, 18, 25 января.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-13T12:00:00'));
  });
  afterAll(() => {
    vi.useRealTimers();
  });
  const move = (from: string | null, to: string | null, over = {}) =>
    withMove({ dueDate: from, completedAt: null, ...over }, { dueDate: to });
  const weeks = (from: string, to: string) => [{ from, to }];

  it('своя неделя → следующая и через одну: уехало только со своей', () => {
    expect(move('2027-01-12', '2027-01-18')).toEqual({ dueDate: '2027-01-18', movedWeeks: weeks('2027-01-11', '2027-01-11') });
    expect(move('2027-01-12', '2027-01-27').movedWeeks).toEqual(weeks('2027-01-11', '2027-01-11'));
  });

  it('просроченное с прошлых недель стояло в каждой из них', () => {
    expect(move('2026-12-22', '2027-01-13').movedWeeks).toEqual(weeks('2026-12-21', '2027-01-04'));
    expect(move('2026-12-22', '2027-01-20').movedWeeks).toEqual(weeks('2026-12-21', '2027-01-11'));
  });

  it('будущее дело отложили ещё дальше — уехало со своей недели', () => {
    expect(move('2027-01-19', '2027-01-26').movedWeeks).toEqual(weeks('2027-01-18', '2027-01-18'));
  });

  it('второй переезд прежний не стирает', () => {
    const first = weeks('2027-01-04', '2027-01-04');
    expect(move('2027-01-12', '2027-01-18', { movedWeeks: first }).movedWeeks).toEqual([...first, ...weeks('2027-01-11', '2027-01-11')]);
  });

  it('внутри недели, назад, без срока и у сделанного — не переезд', () => {
    for (const [from, to, over] of [
      ['2027-01-12', '2027-01-17', {}], ['2027-01-19', '2027-01-13', {}], ['2027-01-12', null, {}], [null, '2027-01-20', {}],
      ['2027-01-12', '2027-01-20', { completedAt: '2027-01-12T09:00:00.000Z' }],
    ] as const) expect(move(from, to, over)).toEqual({ dueDate: to });
  });

  it('правка без срока не трогается', () => {
    const changes: { dueDate?: string; title: string } = { title: 'x' };
    expect(withMove({ dueDate: '2027-01-05', completedAt: null }, changes)).toBe(changes);
  });
});
