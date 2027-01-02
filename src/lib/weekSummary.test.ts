import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import type { Task } from '../db/types';
import { goalProgress } from './progress';
import { dueWeek, leftOpen, loadWeek, movedOn, reviewWeek, weekEmpty, weekFacts } from './weekSummary';

// Неделя Пн 11 — Вс 17 января 2027; прошлая — 4–10.
const WEEK = '2027-01-11';
const PREV = '2027-01-04';
const SUN = '2027-01-17';
const MON = '2027-01-18';
/** Местное время, как его пишет телефон. */
const at = (day: string, time = '12:00') => new Date(`${day}T${time}:00`).toISOString();
const base = (id: string, createdAt = '2026-01-01T09:00:00.000Z') => ({ id, createdAt, updatedAt: createdAt, deletedAt: null });
const task = (id: string, over: Partial<Task> = {}): Task => ({
  ...base(id), title: id, notes: '', projectId: null, goalId: null, priority: 0, dueDate: null, dueTime: null, duration: null,
  remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 0, ...over,
});
const habit = (id: string, over: object = {}) => ({
  ...base(id), name: id, emoji: '', color: '#fff', schedule: { type: 'daily' }, target: null, unit: '', goalId: null,
  archivedAt: null, sortOrder: 0, ...over,
});
const workout = (id: string, date: string) => ({
  ...base(id), date, type: 'run', minutes: 30, distanceKm: null, effort: null, note: '', source: 'manual', groupId: null,
  customLabel: null, customColor: null,
});
const facts = async (start = WEEK, today = SUN) => weekFacts(await loadWeek(), start, today);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${SUN}T18:20:00`));
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.settings.put({ id: 'app', theme: 'dark', weekStart: 1, lastBackupAt: null, schemaVersion: 25, updatedAt: '' });
});
afterEach(() => vi.useRealTimers());

describe('неделя для итога', () => {
  it('в понедельник открывается прошедшая, с вторника — нынешняя', () => {
    expect(reviewWeek(SUN)).toBe(WEEK);
    expect(reviewWeek(MON)).toBe(WEEK);
    expect(reviewWeek('2027-01-19')).toBe(MON);
  });

  it('строка на «Сегодня» — с 18:00 воскресенья до конца понедельника', () => {
    const due = (d: string) => dueWeek(new Date(d));
    expect(due(`${SUN}T17:59:59`)).toBeNull();
    expect(due(`${SUN}T18:00:00`)).toBe(WEEK);
    expect(due(`${MON}T00:00:00`)).toBe(WEEK);
    expect(due(`${MON}T23:59:59`)).toBe(WEEK);
    expect(due('2027-01-19T00:00:00')).toBeNull();
  });
});

describe('числа недели', () => {
  it('закрытое в понедельник в 00:30 — в новой неделе, в воскресенье в 23:50 — в прежней', async () => {
    await db.tasks.bulkPut([
      task('вс', { completedAt: at(SUN, '23:50') }),
      task('пн', { completedAt: at(MON, '00:30') }),
      task('начало', { completedAt: at(WEEK, '00:30') }),
      task('до начала', { completedAt: at('2027-01-10', '23:50') }),
      task('открыта', { dueDate: WEEK }),
      task('удалена', { completedAt: at(WEEK), deletedAt: at(WEEK) }),
      // Дела «Женских дней» в итог не идут, как и в отчёт.
      task('из цикла', { completedAt: at(WEEK), origin: 'cycle' }),
    ]);
    expect((await facts()).tasks).toEqual([1, 0, 0, 0, 0, 0, 1]);
    expect((await facts(MON, MON)).tasks).toEqual([1, 0, 0, 0, 0, 0, 0]);
    expect((await facts(PREV)).tasks).toEqual([0, 0, 0, 0, 0, 0, 1]);
  });

  it('общие задачи — только закрытые самим человеком', async () => {
    await db.family.put({ id: 'f', selfMemberId: 'я' } as never);
    const shared = (id: string, by: string | null, over = {}) =>
      ({ id, familyId: 'f', title: id, completedAt: at(WEEK), completedBy: by, deletedAt: null, ...over }) as never;
    await db.familyTasks.bulkPut([
      shared('моя', 'я'), shared('чужая', 'другой'), shared('ничья', null), shared('удалена', 'я', { deletedAt: at(WEEK) }),
      shared('раньше', 'я', { completedAt: at(PREV) }),
    ]);
    expect((await facts()).family).toBe(1);
  });

  it('привычки: сегодняшняя без отметки — ещё не пропуск, назавтра — уже', async () => {
    await db.habits.bulkPut([habit('Вода'), habit('Архив', { archivedAt: at(WEEK) })] as never[]);
    const days = ['2027-01-11', '2027-01-12', '2027-01-14'];
    await db.habitLogs.bulkPut(days.map((date) => ({ ...base(date), habitId: 'Вода', date, value: null })) as never[]);
    expect((await facts(WEEK, SUN)).habits).toEqual({ done: 3, planned: 6 });
    expect((await facts(WEEK, MON)).habits).toEqual({ done: 3, planned: 7 });
  });

  it('«3 раза в неделю»: пропуск — когда уже не успеть, сверх нормы не в счёт, заморозка — не пропуск; «бросаю» не считается', async () => {
    const schedule = { type: 'timesPerWeek', times: 3 };
    const mark = (habitId: string, ...dates: string[]) =>
      db.habitLogs.bulkPut(dates.map((date) => ({ ...base(`${habitId}${date}`), habitId, date, value: null })) as never[]);
    await db.habits.bulkPut([
      habit('Зал', { schedule }),
      habit('Курение', { schedule: { type: 'weekdays', weekdays: [] }, target: 1, quitSince: '2027-01-01' }),
    ] as never[]);
    await db.habitLogs.put({ ...base('срыв'), habitId: 'Курение', date: '2027-01-12', value: 0 } as never);
    await mark('Зал', '2027-01-11', '2027-01-13');
    expect((await facts(WEEK, SUN)).habits).toEqual({ done: 2, planned: 2 });
    expect((await facts(WEEK, MON)).habits).toEqual({ done: 2, planned: 3 });
    await mark('Зал', '2027-01-15', '2027-01-16');
    expect((await facts(WEEK, MON)).habits).toEqual({ done: 3, planned: 3 });
    await db.habits.update('Зал', { frozenRanges: [{ from: '2027-01-04', to: '2027-01-08', origin: 'manual' }] } as never);
    await mark('Зал', '2027-01-04');
    expect((await facts(PREV, MON)).habits).toEqual({ done: 1, planned: 1 });
  });

  it('спорт: дни, а не записи, и цель той недели, а не нынешняя', async () => {
    await db.settings.update('app', { workoutWeeklyGoal: 5, workoutGoalHistory: [{ from: '', goal: 2 }, { from: WEEK, goal: 5 }] });
    await db.workouts.bulkPut([workout('а', WEEK), workout('б', WEEK), workout('в', '2027-01-13'), workout('г', PREV)] as never[]);
    expect((await facts()).sport).toEqual({ done: 2, goal: 5 });
    expect((await facts(PREV)).sport).toEqual({ done: 1, goal: 2 });
  });

  it('силы — среднее по отмеченным дням, обучение — минуты и дни живых материалов, отложено — вклады минус снятия', async () => {
    await db.energyLogs.bulkPut([['2027-01-11', 2], ['2027-01-13', 5]].map(([date, level]) => ({ ...base(`${date}`), date, level })) as never[]);
    await db.learningItems.bulkPut([{ ...base('книга') }, { ...base('стёрта'), deletedAt: at(WEEK) }] as never[]);
    await db.learningLogs.bulkPut([
      { ...base('1'), itemId: 'книга', date: WEEK, minutes: 40, amount: 1 },
      { ...base('2'), itemId: 'книга', date: SUN, minutes: null, amount: 5 },
      { ...base('3'), itemId: 'стёрта', date: WEEK, minutes: 90, amount: 1 },
    ] as never[]);
    await db.savingsDeposits.bulkPut([
      { ...base('1'), goalId: 'g', date: WEEK, amount: 5000 }, { ...base('2'), goalId: 'g', date: SUN, amount: -1500 },
      { ...base('3'), goalId: 'g', date: PREV, amount: 700 },
    ] as never[]);
    const f = await facts();
    expect(f.energy).toEqual({ avg: 3.5, n: 2 });
    expect(f.learning).toEqual({ minutes: 40, days: 2 });
    expect(f.saved).toEqual({ sum: 3500, n: 2 });
  });

  it('цели — только по делам и только сдвинувшиеся', async () => {
    const goal = (id: string, progressMode: string) => ({ ...base(id), title: id, progressMode, status: 'active', sortOrder: 0 });
    await db.goals.bulkPut([goal('ремонт', 'tasks'), goal('стоит', 'tasks'), goal('ручная', 'manual')] as never[]);
    await db.tasks.bulkPut([
      task('1', { goalId: 'ремонт', completedAt: at(PREV) }), task('2', { goalId: 'ремонт', completedAt: at(WEEK) }),
      task('3', { goalId: 'ремонт' }), task('4', { goalId: 'ремонт', completedAt: at(MON, '00:30') }),
      task('5', { goalId: 'стоит' }), task('6', { goalId: 'ручная', completedAt: at(WEEK) }),
    ]);
    expect((await facts()).goals).toEqual([{ id: 'ремонт', title: 'ремонт', from: 25, to: 50 }]);
    // Дело «Женских дней» в «Задачи» не идёт, а процент цели — тот же, что на её карточке.
    await db.tasks.put(task('7', { goalId: 'ремонт', completedAt: at(WEEK), origin: 'cycle' }));
    const [card, linked] = [await db.goals.get('ремонт'), await db.tasks.where({ goalId: 'ремонт' }).toArray()];
    expect((await facts(MON, MON)).goals[0].to).toBe(goalProgress(card!, linked));
  });

  it('пустая неделя — пустая и с целью тренировок, и с привычками без отметок', async () => {
    expect(weekEmpty(await facts())).toBe(true);
    await db.habits.put(habit('Вода') as never);
    expect(weekEmpty(await facts())).toBe(true);
    await db.habitLogs.put({ ...base('1'), habitId: 'Вода', date: WEEK, value: null } as never);
    expect(weekEmpty(await facts())).toBe(false);
  });

  // Записи каждой сферы по отдельности: одной хватает, чтобы неделя не была пустой,
  // а скрытый раздел молчит — иначе строка на «Сегодня» звала бы на чистый экран.
  const one = { ...base('1'), date: WEEK };
  const spheres: [string, string, () => Promise<unknown>][] = [
    ['задача', 'tasks', () => db.tasks.put(task('1', { completedAt: at(WEEK) }))],
    ['общая задача', 'family', () =>
      Promise.all([db.family.put({ id: 'f', selfMemberId: 'я' } as never), db.familyTasks.put({ id: '1', completedAt: at(WEEK), completedBy: 'я', deletedAt: null } as never)])],
    ['привычка', 'habits', () => Promise.all([db.habits.put(habit('Вода') as never), db.habitLogs.put({ ...one, habitId: 'Вода', value: null } as never)])],
    ['тренировка', 'health', () => db.workouts.put(workout('1', WEEK) as never)],
    ['силы', 'energy', () => db.energyLogs.put({ ...one, level: 3 } as never)],
    ['страницы без времени', 'learning', () => Promise.all([db.learningItems.put(base('книга') as never), db.learningLogs.put({ ...one, itemId: 'книга', amount: 5 } as never)])],
    ['вклад', 'finance', () => db.savingsDeposits.put({ ...one, goalId: 'g', amount: 100 } as never)],
  ];
  it.each(spheres)('%s: неделя не пуста, а со скрытым разделом — пуста', async (_, section, seed) => {
    await seed();
    expect(weekEmpty(await facts())).toBe(false);
    await db.settings.update('app', { navConfig: { bottom: [], more: [], hidden: [section] } });
    expect(weekEmpty(await facts())).toBe(true);
  });
});

describe('не закрыто и переехало', () => {
  it('не закрыто — открытые со сроком до конца недели, и прежние тоже', () => {
    const list = [
      task('следующая', { dueDate: MON }), task('эта', { dueDate: SUN }), task('давняя', { dueDate: '2026-12-01' }), task('без срока'),
      task('сделана', { dueDate: WEEK, completedAt: at(MON) }), task('заморожена', { dueDate: WEEK, frozenAt: at(WEEK) }),
      task('из цикла', { dueDate: WEEK, origin: 'cycle' }), task('удалена', { dueDate: WEEK, deletedAt: at(WEEK) }),
    ];
    expect(leftOpen(list, WEEK).map((t) => t.id)).toEqual(['давняя', 'эта']);
  });

  it('переехало — по записи о неделях; сделанное в ту же неделю и вернувшееся — нет', () => {
    const left = { movedWeeks: [{ from: PREV, to: WEEK }] };
    const list = [
      task('уехала', { ...left, dueDate: MON }), task('уехала и сделана', { ...left, dueDate: MON, completedAt: at(MON, '00:30') }),
      task('сделана в срок', { ...left, dueDate: MON, completedAt: at(SUN, '23:00') }), task('вернулась', { ...left, dueDate: SUN }),
      task('вернулась и сделана позже', { ...left, dueDate: SUN, completedAt: at(MON) }),
      task('без срока', left), task('удалена', { ...left, dueDate: MON, deletedAt: at(MON) }), task('не уезжала', { dueDate: MON }),
    ];
    const ids = (start: string) => movedOn(list, start).map((t) => t.id);
    expect(ids(WEEK)).toEqual(['уехала', 'уехала и сделана', 'без срока']);
    // Стояла и в прошлой неделе — видна и там.
    expect(ids(PREV)).toContain('уехала');
    expect(ids(MON)).toEqual([]);
    expect(ids('2026-12-28')).toEqual([]);
  });
});
