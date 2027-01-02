import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Напоминания ходят в воркер — в юните их не нужно.
vi.mock('../../lib/push', () => ({
  scheduleReminder: vi.fn(async () => {}),
  cancelReminder: vi.fn(async () => {}),
}));

import { db } from '../../db/db';
import { create } from '../../db/repo';
import { cancelReminder, scheduleReminder } from '../../lib/push';
import type { Task } from '../../db/types';
import { isSleeping, launchTasks, moveToDay, newSortOrder, newTaskSortOrder, skipTask, tasksOf, toggleTask } from './taskActions';
import { addDaysKey, todayKey, weekStartKey } from '../../lib/dates';

const { reminderFireAt } = await vi.importActual<typeof import('../../lib/push')>('../../lib/push');

describe('повторяющаяся задача: отметить и снять отметку', () => {
  beforeEach(async () => {
    await db.tasks.clear();
  });

  it('снятие отметки убирает созданный повтор — в базе снова одна задача', async () => {
    const task = await create(db.tasks, {
      title: 'Полить цветы',
      notes: '',
      projectId: null,
      goalId: null,
      priority: 0,
      dueDate: '2026-09-13',
      dueTime: null,
      duration: null,
      remindBefore: null,
      completedAt: null,
      checklist: [],
      recurrence: { type: 'weekly', interval: 1, weekdays: [7] },
      tags: [],
      sortOrder: 1000,
    });
    await toggleTask(task);
    const afterDone = (await db.tasks.toArray()).filter((t) => !t.deletedAt);
    expect(afterDone).toHaveLength(2);
    const done = afterDone.find((t) => t.id === task.id)!;
    expect(done.spawnedId).toBe(afterDone.find((t) => t.id !== task.id)!.id);

    await toggleTask(done);
    const afterUndo = (await db.tasks.toArray()).filter((t) => !t.deletedAt);
    expect(afterUndo).toHaveLength(1);
    expect(afterUndo[0].id).toBe(task.id);
    expect(afterUndo[0].completedAt).toBeNull();
    expect(afterUndo[0].spawnedId).toBeNull();
  });

  it('правленный повтор (название изменили) при снятии отметки остаётся', async () => {
    const task = await create(db.tasks, {
      title: 'Планёрка',
      notes: '',
      projectId: null,
      goalId: null,
      priority: 0,
      dueDate: '2026-09-13',
      dueTime: null,
      duration: null,
      remindBefore: null,
      completedAt: null,
      checklist: [],
      recurrence: { type: 'weekly', interval: 1, weekdays: [1] },
      tags: [],
      sortOrder: 1000,
    });
    await toggleTask(task);
    const done = (await db.tasks.get(task.id))!;
    await db.tasks.update(done.spawnedId!, { title: 'Планёрка (правка)', updatedAt: '2026-09-14T10:00:00.000Z' });
    await toggleTask(done);
    const alive = (await db.tasks.toArray()).filter((t) => !t.deletedAt);
    expect(alive).toHaveLength(2);
    expect(alive.find((t) => t.id === done.spawnedId)?.title).toBe('Планёрка (правка)');
  });

  it('повтор, которому перестановка соседей сменила только место, при снятии отметки уходит', async () => {
    const task = await create(db.tasks, {
      title: 'Зарядка',
      notes: '',
      projectId: null,
      goalId: null,
      priority: 0,
      dueDate: todayKey(),
      dueTime: '08:00',
      duration: null,
      remindBefore: null,
      completedAt: null,
      checklist: [{ id: 'a', text: 'Планка', done: true }],
      recurrence: { type: 'daily', interval: 1 },
      tags: ['утро'],
      sortOrder: 1000,
    });
    await toggleTask(task);
    const done = (await db.tasks.get(task.id))!;
    await db.tasks.update(done.spawnedId!, { sortOrder: 3000, updatedAt: '2099-01-01T10:00:00.000Z' });
    await toggleTask(done);
    expect((await db.tasks.toArray()).filter((t) => !t.deletedAt).map((t) => t.id)).toEqual([task.id]);
  });

  it.each([
    ['сменили начало периода — остаётся', { startDate: '2026-10-05' }, null],
    ['сделали «Временной» — остаётся', { temporary: true }, null],
    ['сменилось только место — уходит', { sortOrder: 3000 }, expect.any(String)],
  ])('повтор с периодом при снятии отметки: %s', async (_, edit, deletedAt) => {
    const task = await create(db.tasks, {
      title: 'Показания счётчиков',
      notes: '',
      projectId: null,
      goalId: null,
      priority: 0,
      startDate: '2026-09-10',
      dueDate: '2026-09-25',
      dueTime: null,
      duration: null,
      remindBefore: null,
      completedAt: null,
      checklist: [],
      recurrence: { type: 'monthly', interval: 1, dayOfMonth: 25 },
      tags: [],
      sortOrder: 1000,
    });
    await toggleTask(task);
    const done = (await db.tasks.get(task.id))!;
    await db.tasks.update(done.spawnedId!, { ...edit, updatedAt: '2099-01-01T10:00:00.000Z' });
    await toggleTask(done);
    expect((await db.tasks.get(done.spawnedId!))?.deletedAt).toEqual(deletedAt);
  });

  it('повтор, который уже тронули (выполнили), при снятии отметки не трогается', async () => {
    const task = await create(db.tasks, {
      title: 'Отчёт',
      notes: '',
      projectId: null,
      goalId: null,
      priority: 0,
      dueDate: '2026-09-13',
      dueTime: null,
      duration: null,
      remindBefore: null,
      completedAt: null,
      checklist: [],
      recurrence: { type: 'daily', interval: 1 },
      tags: [],
      sortOrder: 1000,
    });
    await toggleTask(task);
    const done = (await db.tasks.get(task.id))!;
    await db.tasks.update(done.spawnedId!, { completedAt: '2026-09-14T10:00:00.000Z' });
    await toggleTask(done);
    const alive = (await db.tasks.toArray()).filter((t) => !t.deletedAt);
    expect(alive).toHaveLength(2);
  });
});

// «Каждый месяц 10-го» с напоминанием за 30 минут. Раньше число повтора в
// новой задаче по умолчанию было 1-м, и следующий раз вместе с напоминанием
// уезжал на 1-е. Форма теперь берёт число из срока; здесь проверяется вторая
// половина цепочки — что после отметки напоминание ставится на следующее
// 10-е, в то же время, и при отметке в срок, и с опозданием.
describe('ежемесячный повтор: напоминание следующего раза', () => {
  const monthlyOn10 = () =>
    create(db.tasks, {
      title: 'Оплатить интернет',
      notes: '',
      projectId: null,
      goalId: null,
      priority: 0,
      dueDate: '2026-10-10',
      dueTime: '09:00',
      duration: null,
      remindBefore: 30,
      completedAt: null,
      checklist: [],
      recurrence: { type: 'monthly', interval: 1, dayOfMonth: 10 },
      tags: [],
      sortOrder: 1000,
    });

  beforeEach(async () => {
    await db.tasks.clear();
    vi.mocked(scheduleReminder).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  for (const [when, today] of [
    ['в срок', '2026-10-10T08:00:00'],
    ['с опозданием на день', '2026-10-11T12:00:00'],
    ['с опозданием на три недели', '2026-10-31T12:00:00'],
  ] as const) {
    it(`отмечена ${when} — напоминание на 10 ноября в 8:30`, async () => {
      // Подменяем только Date: таймеры fake-indexeddb должны идти как есть.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(today));
      await toggleTask(await monthlyOn10());

      expect(scheduleReminder).toHaveBeenCalledTimes(1);
      const next = vi.mocked(scheduleReminder).mock.calls[0][0] as Task;
      expect(next.dueDate).toBe('2026-11-10');
      expect(next.dueTime).toBe('09:00');
      expect(next.remindBefore).toBe(30);
      expect(reminderFireAt(next)).toBe(new Date('2026-11-10T08:30:00').getTime());
    });
  }
});

describe('ручной повтор: отметка усыпляет, запуск возвращает в работу', () => {
  beforeEach(async () => {
    await db.tasks.clear();
  });

  it('отметка не плодит копию, запуск ставит копию без срока, отметка уходит в историю', async () => {
    const task = await create(db.tasks, {
      title: 'Генеральная уборка',
      notes: '',
      projectId: null,
      goalId: null,
      priority: 0,
      dueDate: '2026-10-20',
      dueTime: '10:00',
      duration: null,
      remindBefore: 30,
      completedAt: null,
      checklist: [{ id: 'c1', text: 'Окна', done: true }],
      recurrence: { type: 'manual' },
      tags: [],
      sortOrder: 3000,
    });

    // Отметили: второй задачи нет, отмеченная спит на месте.
    expect(await toggleTask(task)).toBeNull();
    const alive = async () => (await db.tasks.toArray()).filter((t) => !t.deletedAt);
    expect(await alive()).toHaveLength(1);
    const asleep = (await db.tasks.get(task.id))!;
    expect(isSleeping(asleep)).toBe(true);

    // Запустили: свежая копия на том же месте, без срока и напоминания,
    // с чистым чеклистом; отмеченная больше не спит — она в истории.
    await launchTasks([asleep]);
    const [done, fresh] = [(await db.tasks.get(task.id))!, (await alive()).find((t) => t.id !== task.id)!];
    expect(done.completedAt).not.toBeNull();
    expect(isSleeping(done)).toBe(false);
    expect(done.spawnedId).toBe(fresh.id);
    expect(fresh).toMatchObject({
      completedAt: null,
      dueDate: null,
      dueTime: null,
      remindBefore: null,
      sortOrder: 3000,
      recurrence: { type: 'manual' },
    });
    expect(fresh.checklist.map((i) => i.done)).toEqual([false]);

    // Повторный запуск того же — ничего не делает.
    await launchTasks([done]);
    expect(await alive()).toHaveLength(2);

    // Промах: сняли отметку с истории — копия убирается, задача снова в работе.
    await toggleTask(done);
    const back = await alive();
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ id: task.id, completedAt: null, spawnedId: null });
  });

  it('замороженная отмеченная не спит, пропуск переносит на сегодня, а не к «повтору»', async () => {
    const base = {
      notes: '', projectId: null, goalId: null, priority: 0 as const, dueTime: null, duration: null,
      remindBefore: null, checklist: [], recurrence: { type: 'manual' as const }, tags: [], sortOrder: 1000,
    };
    const frozen = await create(db.tasks, { ...base, title: 'Помыть машину', dueDate: null, completedAt: '2026-10-20T10:00:00.000Z', frozenAt: '2026-10-19T10:00:00.000Z' });
    expect(isSleeping(frozen)).toBe(false);

    const overdue = await create(db.tasks, { ...base, title: 'Полить цветы', dueDate: '2026-10-01', completedAt: null });
    await skipTask(overdue);
    expect((await db.tasks.get(overdue.id))!.dueDate).toBe(todayKey());
  });

  it('двойной тап по ↻ со старым снимком задачи даёт одну копию', async () => {
    const asleep = await create(db.tasks, {
      title: 'Генеральная уборка', notes: '', projectId: null, goalId: null, priority: 0, dueDate: null,
      dueTime: null, duration: null, remindBefore: null, completedAt: '2026-10-20T10:00:00.000Z', checklist: [],
      recurrence: { type: 'manual' }, tags: [], sortOrder: 1000,
    });
    await Promise.all([launchTasks([asleep]), launchTasks([asleep])]);
    await launchTasks([asleep]); // снимок из рендера всё ещё «спит»
    expect((await db.tasks.toArray()).filter((t) => !t.deletedAt)).toHaveLength(2);
  });
});


// Место новой задачи считается по тому же списку, что на экране: при
// выключенной группировке временные стоят вперемешку с обычными, а задачи
// удалённого проекта — в «Без проекта». Иначе новая вставала над важной.
describe('newSortOrder', () => {
  it('в одну миллисекунду — всё равно разный: позже созданное выше', () => {
    const [a, b, c] = [newSortOrder(), newSortOrder(), newSortOrder()];
    expect(a > b && b > c).toBe(true);
  });
});

describe('newTaskSortOrder: список как на экране', () => {
  const row = (id: string, priority: 0 | 3, sortOrder: number, extra: Partial<Task> = {}) => ({
    id, title: id, notes: '', projectId: null, goalId: null, priority, dueDate: null, dueTime: null,
    duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [],
    sortOrder, createdAt: '', updatedAt: '', deletedAt: null, ...extra,
  });
  beforeEach(async () => {
    await db.tasks.clear();
    await db.projects.clear();
    await db.settings.clear();
  });

  it('группировка выключена — важная временная во главе держит новую ниже себя', async () => {
    await db.settings.put({ id: 'app', groupTemporary: false } as never);
    await db.tasks.bulkPut([row('h', 3, 1000, { temporary: true }), row('n', 0, 2000)] as never[]);
    const order = await newTaskSortOrder(null, 0, false);
    expect(order).toBeGreaterThan(1000);
    expect(order).toBeLessThan(2000);
  });

  it('несколько подряд по одному списку: зазора под важной нет — перенумеровали, и порядок верный', async () => {
    await db.tasks.bulkPut([row('h', 3, 1), row('n', 0, 1 + Number.EPSILON)] as never[]);
    const list = await tasksOf(null);
    for (const id of ['c', 'b', 'a']) {
      const task = row(id, 0, await newTaskSortOrder(null, 0, false, list)) as unknown as Task;
      await db.tasks.put(task);
      list.push(task);
    }
    expect((await db.tasks.toCollection().sortBy('sortOrder')).map((x) => x.id)).toEqual(['h', 'a', 'b', 'c', 'n']);
  });

  it('задача удалённого проекта стоит в «Без проекта» — и учитывается', async () => {
    await db.projects.put({ id: 'gone', name: 'x', color: '#000', emoji: '', parentId: null, sortOrder: 1, archivedAt: null, createdAt: '', updatedAt: '', deletedAt: '2026-11-16' } as never);
    await db.tasks.bulkPut([row('h', 3, 1000, { projectId: 'gone' }), row('n', 0, 2000)] as never[]);
    const order = await newTaskSortOrder(null, 0, false);
    expect(order).toBeGreaterThan(1000);
    expect(order).toBeLessThan(2000);
  });
});

// «Перенести всё на сегодня» у просроченных: повторяющиеся по расписанию не
// трогаем, «Вернуть» ставит всё как было — и сроки, и напоминания.
describe('moveToDay: просроченные — на сегодня и обратно', () => {
  // Среда: «пять дней назад» — всегда прошлая неделя, в какой бы день ни гоняли тесты.
  const today = '2026-12-16';
  const old = addDaysKey(today, -5);
  const row = (id: string, extra: Partial<Task> = {}) => ({
    id, title: id, notes: '', projectId: null, goalId: null, priority: 0, dueDate: old, dueTime: null,
    duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [],
    sortOrder: 1000, createdAt: '', updatedAt: '', deletedAt: null, ...extra,
  }) as Task;
  const daily = row('daily', { recurrence: { type: 'daily', interval: 1 }, skippedCount: 2, remindBefore: 10 });
  const tasks = [
    row('once', { dueTime: '10:00', remindBefore: 10, skippedCount: 1 }),
    row('period', { startDate: addDaysKey(today, -9) }),
    row('manual', { recurrence: { type: 'manual' } }),
    daily,
  ];
  const stored = async () =>
    new Map((await db.tasks.toArray()).map((t) => [t.id, { ...t, updatedAt: '' }]));
  const reminded = () => vi.mocked(scheduleReminder).mock.calls.map(([t]) => `${t.id} ${t.dueDate} ${t.dueTime}`);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${today}T12:00:00`));
    await db.tasks.clear();
    await db.tasks.bulkPut(tasks);
    vi.mocked(scheduleReminder).mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('разовые и «Вручную» — на сегодня, у повторяющейся срок и счётчик прежние', async () => {
    await moveToDay(tasks);
    const now = await stored();
    // Час остаётся, пропуском перенос не считается.
    expect(now.get('once')).toEqual({ ...tasks[0], dueDate: today, startDate: null, movedWeeks: [{ from: '2026-12-07', to: '2026-12-07' }] });
    expect(now.get('period')).toMatchObject({ dueDate: today, startDate: null });
    expect(now.get('manual')).toMatchObject({ dueDate: today });
    expect(await db.tasks.get('daily')).toEqual(daily);
    // Без напоминания — без запроса: сервер не узнаёт о правке.
    await vi.waitFor(() => expect(reminded()).toEqual([`once ${today} 10:00`]));
  });

  it('«Вернуть» ставит прежние сроки, начало периода и напоминания', async () => {
    const before = await stored();
    const undo = await moveToDay(tasks);
    await vi.waitFor(() => expect(reminded()).toHaveLength(1));
    await undo();
    expect(await stored()).toEqual(before);
    await vi.waitFor(() => expect(reminded().slice(1)).toEqual([`once ${old} 10:00`]));
  });

  it('«Вернуть» не трогает дело, которому после переноса дали другой срок', async () => {
    const undo = await moveToDay(tasks);
    const friday = addDaysKey(today, 3);
    await db.tasks.update('once', { dueDate: friday });
    await undo();
    expect((await db.tasks.get('once'))!.dueDate).toBe(friday);
    expect((await db.tasks.get('manual'))!.dueDate).toBe(old);
  });

  it('переносит и на заданный день, помнит неделю, с которой дело уехало; «Вернуть» возвращает и её', async () => {
    const week = weekStartKey(old);
    const monday = addDaysKey(weekStartKey(today), 7);
    const before = [{ from: '2026-01-05', to: '2026-01-05' }];
    await db.tasks.update('manual', { movedWeeks: before });
    const undo = await moveToDay((await db.tasks.toArray()), monday);
    const mark = { from: week, to: weekStartKey(today) };
    expect(await db.tasks.get('once')).toMatchObject({ dueDate: monday, movedWeeks: [mark] });
    expect(await db.tasks.get('manual')).toMatchObject({ dueDate: monday, movedWeeks: [...before, mark] });
    expect((await db.tasks.get('daily'))!.movedWeeks).toBeUndefined();
    await undo();
    expect(await db.tasks.get('once')).not.toHaveProperty('movedWeeks');
    expect(await db.tasks.get('manual')).toMatchObject({ dueDate: old, movedWeeks: before });
  });

  // Сервер отвечает медленно: первая постановка ещё в пути, когда нажали «Вернуть».
  async function undoOnSlowNet(meanwhile: Partial<Task>) {
    let done = () => {};
    const slow = new Promise<void>((r) => (done = r));
    vi.mocked(scheduleReminder).mockImplementationOnce(async () => (await slow) as never);
    const undo = await moveToDay(tasks);
    await vi.waitFor(() => expect(reminded()).toEqual([`once ${today} 10:00`]));
    await undo();
    expect(reminded()).toHaveLength(1);
    await db.tasks.update('once', meanwhile);
    done();
  }

  it('«Вернуть» снимает напоминание только после того, как его поставили', async () => {
    await undoOnSlowNet({});
    await vi.waitFor(() => expect(reminded()).toEqual([`once ${today} 10:00`, `once ${old} 10:00`]));
  });

  it('пока сеть думала, дело отложили на завтра — уходит этот срок, а не снятие', async () => {
    const tomorrow = addDaysKey(today, 1);
    await undoOnSlowNet({ dueDate: tomorrow });
    await vi.waitFor(() => expect(reminded()).toEqual([`once ${today} 10:00`, `once ${tomorrow} 10:00`]));
  });

  it('пока сеть думала, дело отметили — напоминание снимается, а не остаётся о сделанном', async () => {
    vi.mocked(cancelReminder).mockClear();
    await undoOnSlowNet({ completedAt: '2026-10-20T10:00:00.000Z' });
    await vi.waitFor(() => expect(cancelReminder).toHaveBeenCalledWith('once'));
    expect(reminded()).toHaveLength(1);
  });
});

describe('«Итог недели» узнаёт, с какой недели дело уехало', () => {
  it('«Пропустить» у разового и у повторяющегося', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-13T12:00:00'));
    await db.tasks.clear();
    const row = { notes: '', projectId: null, goalId: null, priority: 0, dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [], tags: [], sortOrder: 0 } as const;
    const once = await create(db.tasks, { ...row, checklist: [], tags: [], title: 'разовое', dueDate: '2027-01-05', recurrence: null });
    const weekly = await create(db.tasks, { ...row, checklist: [], tags: [], title: 'по вторникам', dueDate: '2027-01-12', recurrence: { type: 'weekly', interval: 1, weekdays: [2] } });
    await skipTask(once);
    await skipTask(weekly);
    expect(await db.tasks.get(once.id)).toMatchObject({ dueDate: '2027-01-13', movedWeeks: [{ from: '2027-01-04', to: '2027-01-04' }] });
    expect(await db.tasks.get(weekly.id)).toMatchObject({ dueDate: '2027-01-19', movedWeeks: [{ from: '2027-01-11', to: '2027-01-11' }] });
    vi.useRealTimers();
  });
});
