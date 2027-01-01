// Что происходит с автозадачами, когда связку с задачами выключают.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, DEFAULT_SETTINGS } from '../../db/db';
import { updateSettings } from '../../hooks/useSettings';
import type { CycleDayLog } from '../../db/cycleTypes';
import { addDaysKey } from '../dates';
import { putDay, rebuildCycles, setCycleState, syncAutoTasks, updateCycleSettings, ensureCycleSetup } from './cycleRepo';

const NOW = '2026-08-22T10:00:00.000Z';

async function seedAutoTask(id: string, extra: Record<string, unknown> = {}) {
  await db.tasks.put({
    id,
    title: 'Купить прокладки или тампоны',
    notes: '',
    checklist: [],
    origin: 'cycle',
    originKey: 'supplies',
    dueDate: '2026-09-01',
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    completedAt: null,
  } as never);
  if (Object.keys(extra).length) await db.tasks.update(id, extra as never);
}

/** Задачу поставил раздел на этом устройстве: связка включена, пометка есть. */
async function ours(id: string, key: 'supplies' | 'checkup') {
  await ensureCycleSetup();
  const s = (await db.cycleSettings.get('app'))!;
  await db.cycleSettings.put({
    ...s,
    integrations: { ...s.integrations, autoTasks: true },
    autoTaskMarks: { supplies: null, checkup: null, [key]: { id, due: '2026-09-01' } },
  });
}

describe('выключение связки с задачами', () => {
  beforeEach(async () => {
    await db.open();
    await Promise.all(db.tables.map((t) => t.clear()));
    // Женский профиль — как у всех, кто видит раздел. Без него задачи уходят
    // в корзину уже потому, что раздела у профиля нет (пол сильнее тумблера),
    // и тесты про выключенную связку проверяли бы пол, а не тумблер: мутант
    // «syncAutoTasks игнорирует тумблер» проходил весь набор.
    await db.settings.put({ ...DEFAULT_SETTINGS, gender: 'female' });
  });

  it('автозадача уходит в корзину, а не стирается насовсем', async () => {
    // Полное удаление уносило вместе с задачей заметки и чек-лист, которые
    // человек мог к ней дописать, и вернуть их было нечем. Хуже того, оно не
    // доезжало до второго устройства: синхронизация возит пометку об удалении,
    // а не отсутствие записи, — телефон присылал задачу обратно.
    await seedAutoTask('auto-1');
    await ours('auto-1', 'supplies');
    await updateCycleSettings({ integrations: { autoTasks: false } as never });

    await syncAutoTasks();

    const task = await db.tasks.get('auto-1');
    // Запись на месте — с пометкой об удалении.
    expect(task).toBeTruthy();
    expect(task?.deletedAt).toBeTruthy();
  });

  it('дописанное человеком не исчезает вместе с задачей', async () => {
    await seedAutoTask('auto-1', { notes: 'взять ночные, в «Магните»' });
    await ours('auto-1', 'supplies');
    await updateCycleSettings({ integrations: { autoTasks: false } as never });

    await syncAutoTasks();

    // Задача в корзине, и заметка при ней: её можно восстановить.
    expect((await db.tasks.get('auto-1'))?.notes).toBe('взять ночные, в «Магните»');
  });

  it('смена пола на мужской уносит нетронутые автозадачи в корзину', async () => {
    // У мужского профиля раздела нет — и его задач в общем списке тоже быть
    // не должно. Раньше они оставались: план автозадач пола не знал, а смена
    // пола его и не запускала. Тронутую человеком — не трогаем, как и при
    // выключенной связке: это уже его запись.
    // Визит к врачу от прогноза не зависит: без циклов «запасы» ушли бы и так.
    await seedAutoTask('auto-1', { originKey: 'checkup', title: 'Плановый визит к врачу' });
    await seedAutoTask('mine', { notes: 'взять выписку' });
    await ours('auto-1', 'checkup');
    await syncAutoTasks();
    expect((await db.tasks.get('auto-1'))?.deletedAt).toBeFalsy();

    await updateSettings({ gender: 'male' });

    expect((await db.tasks.get('auto-1'))?.deletedAt).toBeTruthy();
    expect((await db.tasks.get('mine'))?.deletedAt).toBeFalsy();
  });

  it('сбой пересчёта задач не отменяет уже сохранённые настройки', async () => {
    // Пересчёт идёт после записи. Если он падал, падало и сохранение — уже
    // записанное: снятие кода (PinSection.remove) не доходило до
    // lockCycleSection(), сохранение кода — до очистки полей. Пересчёт цикла
    // (rebuildCycles) такую ошибку глушит давно — теперь так же и здесь.
    await ensureCycleSetup();
    const broken = vi.spyOn(db.tasks, 'where').mockImplementation(() => {
      throw new Error('сбой пересчёта задач');
    });
    try {
      await expect(updateCycleSettings({ lock: 'none' })).resolves.toBeUndefined();
      await expect(updateSettings({ gender: 'male' })).resolves.toBeUndefined();
      // Пересчёт действительно падал, а не прошёл мимо.
      expect(broken).toHaveBeenCalledTimes(2);
    } finally {
      broken.mockRestore();
    }
    expect((await db.cycleSettings.get('app'))?.lock).toBe('none');
    expect((await db.settings.get('app'))?.gender).toBe('male');
  });
});

// Было (проверка 01.01.2027): перенесли «Пополнить запасы» с 15 на 17 июля,
// отметили головную боль — срок снова 15-е; выполнили — рядом встала вторая;
// удалили «Плановый визит» — вернулся, и так каждый раз.
describe('решение человека о задаче раздела остаётся в силе', () => {
  const at = (date: string) => vi.setSystemTime(new Date(`${date}T12:00:00`));
  /** Любая отметка запускает пересчёт — с неё всё и возвращалось. */
  const mark = (date: string) => putDay(date, { note: 'болит голова' });
  const ofKind = async (originKey: string) =>
    (await db.tasks.toArray()).filter((t) => t.originKey === originKey);
  const live = async (originKey: string) =>
    (await ofKind(originKey)).filter((t) => !t.deletedAt && !t.completedAt);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at('2026-07-08');
    await db.open();
    await Promise.all(db.tables.map((t) => t.clear()));
    await db.settings.put({ ...DEFAULT_SETTINGS, gender: 'female' });
    await ensureCycleSetup();
    const ts = new Date().toISOString();
    // Шесть ровных циклов по 28 дней, текущий — с 1 июля.
    const starts = Array.from({ length: 7 }, (_, i) => addDaysKey('2026-07-01', -28 * i));
    await db.cycleDays.bulkPut(
      starts.flatMap((s) =>
        [0, 1, 2, 3, 4].map((i): CycleDayLog => ({
          date: addDaysKey(s, i), bleeding: 'medium', isBleedingDay: 1,
          createdAt: ts, updatedAt: ts, source: 'user',
        })),
      ),
    );
    await rebuildCycles();
    await updateCycleSettings({ integrations: { autoTasks: true } as never });
    expect(await live('supplies')).toHaveLength(1);
    expect(await live('checkup')).toHaveLength(1);
  });
  afterEach(() => vi.useRealTimers());

  it('перенесённый срок не возвращается', async () => {
    const [t] = await live('supplies');
    const moved = addDaysKey(t.dueDate!, 2);
    await db.tasks.update(t.id, { dueDate: moved });
    await mark('2026-07-08');
    expect((await db.tasks.get(t.id))?.dueDate).toBe(moved);
    // И при выключенном прогнозе такая задача остаётся: её ведёт человек.
    await updateCycleSettings({ predictionsEnabled: false });
    expect(await live('supplies')).toHaveLength(1);
  });

  for (const [what, patch] of [
    ['выполненная', { completedAt: '2026-07-08T12:00:00.000Z' }],
    ['удалённая', { deletedAt: '2026-07-08T12:00:00.000Z' }],
  ] as const) {
    it(`${what} «Пополнить запасы» не появляется снова в этом цикле, а в следующем — появляется`, async () => {
      const [t] = await live('supplies');
      await db.tasks.update(t.id, patch);
      await mark('2026-07-08');
      await mark('2026-07-09');
      expect(await ofKind('supplies')).toHaveLength(1);

      at('2026-07-29');
      await putDay('2026-07-29', { bleeding: 'medium' });
      expect(await live('supplies')).toHaveLength(1);
    });
  }

  it('купила в первый день новой менструации, до отметки — на следующий раз задача есть', async () => {
    const [t] = await live('supplies');
    at('2026-07-29');
    await db.tasks.update(t.id, { completedAt: new Date().toISOString() });
    await putDay('2026-07-29', { bleeding: 'medium' });
    expect(await live('supplies')).toHaveLength(1);
  });

  it('перенесла срок, началась новая менструация, удалила — в этом цикле задача не возвращается', async () => {
    const [t] = await live('supplies');
    await db.tasks.update(t.id, { dueDate: '2026-08-02' });
    at('2026-07-29');
    await putDay('2026-07-29', { bleeding: 'medium' });
    expect((await live('supplies')).map((x) => x.id)).toEqual([t.id]);

    at('2026-07-31');
    await db.tasks.update(t.id, { deletedAt: new Date().toISOString() });
    await mark('2026-07-31');
    expect(await live('supplies')).toHaveLength(0);

    at('2026-08-26');
    await putDay('2026-08-26', { bleeding: 'medium' });
    expect(await live('supplies')).toHaveLength(1);
  });

  it('удалённый «Плановый визит» не возвращается, выполненный — через год', async () => {
    const [t] = await live('checkup');
    await db.tasks.update(t.id, { deletedAt: new Date().toISOString() });
    for (const d of ['2026-07-06', '2026-07-07', '2026-07-08']) await mark(d);
    expect(await ofKind('checkup')).toHaveLength(1);

    await db.tasks.update(t.id, { deletedAt: null, completedAt: new Date().toISOString() });
    await mark('2026-07-08');
    expect((await live('checkup')).map((x) => x.dueDate)).toEqual(['2027-07-08']);
  });

  it('то, что удалили и выполнили до обновления, тоже не возвращается', async () => {
    await db.tasks.toCollection().modify({ deletedAt: new Date().toISOString() });
    // Прежняя версия пометок не вела.
    await db.cycleSettings.update('app', { autoTaskMarks: undefined });
    await mark('2026-07-08');
    await mark('2026-07-07');
    expect(await db.tasks.count()).toBe(2);
  });

  it('второе устройство без связки или без циклов чужие задачи не убирает', async () => {
    const ids = (await db.tasks.toArray()).map((t) => t.id).sort();
    // Задачи приехали синхронизацией, пометок и циклов здесь нет.
    await Promise.all([db.cycleSettings.clear(), db.cycleDays.clear(), db.cycles.clear()]);
    await ensureCycleSetup();
    const alive = async () => (await db.tasks.toArray()).filter((t) => !t.deletedAt).map((t) => t.id).sort();
    await mark('2026-07-08');
    expect(await alive()).toEqual(ids);
    await updateCycleSettings({ integrations: { autoTasks: true } as never });
    await mark('2026-07-08');
    expect(await alive()).toEqual(ids);
  });

  it('выключили и включили «Задачи по циклу» — перенос и выполнение помнятся, удалённое возвращается', async () => {
    const toggle = async () => {
      await updateCycleSettings({ integrations: { autoTasks: false } as never });
      await updateCycleSettings({ integrations: { autoTasks: true } as never });
    };
    const [t] = await live('supplies');
    const moved = addDaysKey(t.dueDate!, 2);
    await db.tasks.update(t.id, { dueDate: moved });
    await toggle();
    expect((await live('supplies')).map((x) => x.dueDate)).toEqual([moved]);

    await db.tasks.update(t.id, { completedAt: new Date().toISOString() });
    await toggle();
    expect(await live('supplies')).toHaveLength(0);

    await db.tasks.update(t.id, { completedAt: null, deletedAt: new Date().toISOString() });
    await toggle();
    expect(await live('supplies')).toHaveLength(1);
  });

  it('после первого пересчёта на новой версии чужая задача своей не становится', async () => {
    await db.tasks.clear();
    await db.cycleSettings.update('app', { autoTaskMarks: undefined });
    await setCycleState('pregnancy', '2026-07-08');
    await seedAutoTask('other');
    await mark('2026-07-08');
    expect((await db.tasks.get('other'))?.deletedAt).toBeFalsy();
  });

  it('выполненное на прежней версии в этом цикле не ставится снова', async () => {
    const [t] = await live('supplies');
    await db.tasks.update(t.id, { completedAt: new Date().toISOString() });
    await db.cycleSettings.update('app', { autoTaskMarks: undefined });
    await mark('2026-07-08');
    await mark('2026-07-08');
    expect(await live('supplies')).toHaveLength(0);
  });

  it('задачи прежней версии раздел признаёт своими, даже если его ещё не открывали', async () => {
    await db.cycleSettings.update('app', { autoTaskMarks: undefined });
    await updateCycleSettings({ integrations: { autoTasks: false } as never });
    expect(await live('supplies')).toHaveLength(0);
    expect(await live('checkup')).toHaveLength(0);
  });

  it('два пересчёта разом не ставят задачу дважды', async () => {
    await updateCycleSettings({ integrations: { autoTasks: false } as never });
    await db.tasks.clear();
    await db.cycleSettings.update('app', { integrations: { autoTasks: true } as never });
    await Promise.all([syncAutoTasks(), syncAutoTasks()]);
    expect(await live('supplies')).toHaveLength(1);
    expect(await live('checkup')).toHaveLength(1);
  });

  it('убрало само приложение — при включении задачи возвращаются', async () => {
    await updateCycleSettings({ integrations: { autoTasks: false } as never });
    expect(await live('supplies')).toHaveLength(0);
    await updateCycleSettings({ integrations: { autoTasks: true } as never });
    expect(await live('supplies')).toHaveLength(1);
    expect(await live('checkup')).toHaveLength(1);
  });

  it('прогноз выключен или идёт беременность — «Пополнить запасы» уходит, потом возвращается', async () => {
    await updateCycleSettings({ predictionsEnabled: false });
    expect(await live('supplies')).toHaveLength(0);
    expect(await live('checkup')).toHaveLength(1);
    await updateCycleSettings({ predictionsEnabled: true });
    expect(await live('supplies')).toHaveLength(1);

    await setCycleState('pregnancy', '2026-07-08');
    expect(await live('supplies')).toHaveLength(0);
    await setCycleState(null, '2026-07-08');
    expect(await live('supplies')).toHaveLength(1);
  });
});
