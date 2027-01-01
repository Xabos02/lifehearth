// «Не считать этот цикл» и свои симптомы: что остаётся в базе после записи.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, DEFAULT_SETTINGS } from '../../db/db';
import type { EpisodeKind, CycleDayLog } from '../../db/cycleTypes';
import { addDaysKey } from '../dates';
import { setLang } from '../i18n';
import {
  addCustomSymptom,
  ensureCycleSetup,
  deleteDay,
  putDay,
  putOverride,
  rebuildCycles,
  renameSymptom,
  setCycleState,
  stateChange,
  setSymptomEnabled,
  syncAutoTasks,
  updateCycleSettings,
  wipeCycleData,
} from './cycleRepo';
import { predictNextPeriod } from './predict';
import { forecastStats } from './stats';
import { builtInSymptoms } from './symptoms';

const TODAY = '2026-07-25';

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00`));
  await db.open();
  await Promise.all(db.tables.map((t) => t.clear()));
});

/** Менструации по пять дней: начала через заданные длины, последняя — текущая. */
async function seed(from: string, lengths: number[]): Promise<string[]> {
  const starts = [from];
  for (const len of lengths) starts.push(addDaysKey(starts[starts.length - 1], len));
  const ts = new Date().toISOString();
  await db.cycleDays.bulkPut(
    starts.flatMap((s) =>
      [0, 1, 2, 3, 4].map(
        (i): CycleDayLog => ({
          date: addDaysKey(s, i), bleeding: 'medium', isBleedingDay: 1,
          createdAt: ts, updatedAt: ts, source: 'user',
        }),
      ),
    ),
  );
  await rebuildCycles();
  return starts;
}

const average = async () => forecastStats(await db.cycles.toArray()).stats.averageLength;
const marked = async () => (await db.cycles.toArray()).filter((c) => c.excluded === 1).map((c) => c.startDate);

describe('«не считать этот цикл»', () => {
  it('44 дня среди 28: без них среднее 28, а после отмены — снова 32 и тот же прогноз', async () => {
    const starts = await seed('2026-03-12', [28, 28, 44, 28]);
    const before = await average();
    expect(before).toBe(32);
    const forecast = async () => predictNextPeriod({ cycles: await db.cycles.toArray(), today: TODAY });
    const wide = await forecast();

    await putOverride(starts[2], { excluded: 1, excludeReason: 'illness' });
    expect(await average()).toBe(28);
    expect((await forecast()).nCyclesUsed).toBe(wide.nCyclesUsed - 1);
    expect((await db.cycles.get(starts[2]))?.excludeReason).toBe('illness');
    // Сами отметки на месте.
    expect(await db.cycleDays.count()).toBe(25);

    await putOverride(starts[2], { excluded: undefined, excludeReason: undefined });
    expect(await average()).toBe(before);
    expect(await forecast()).toEqual(wide);
    expect(await marked()).toEqual([]);
  });

  it('решение остаётся у цикла, когда дописали забытый первый день, и снимается одним нажатием', async () => {
    const starts = await seed('2026-03-12', [28, 28, 44, 28]);
    await putOverride(starts[2], { excluded: 1 });
    const earlier = addDaysKey(starts[2], -1);
    await putDay(earlier, { bleeding: 'light' });
    expect(await marked()).toEqual([earlier]);

    await putOverride(earlier, { excluded: undefined, excludeReason: undefined });
    expect(await marked()).toEqual([]);
    // Правка у цикла одна: прежняя не осталась лежать под старой датой.
    expect((await db.cycleOverrides.toArray()).map((o) => o.startDate)).toEqual([earlier]);
  });

  it('решение остаётся и когда первый день сняли, и когда дописали несколько', async () => {
    const starts = await seed('2026-03-12', [28, 28, 44, 28]);
    await putOverride(starts[2], { excluded: 1 });
    await deleteDay(starts[2]);
    expect(await marked()).toEqual([addDaysKey(starts[2], 1)]);
    for (const i of [0, -1, -2, -3]) await putDay(addDaysKey(starts[2], i), { bleeding: 'light' });
    expect(await marked()).toEqual([addDaysKey(starts[2], -3)]);
  });
});

describe('свои симптомы', () => {
  afterEach(() => setLang('ru'));

  it('свой симптом встаёт в конец, а встроенные заводятся, даже если справочник был пуст', async () => {
    const own = await addCustomSymptom('  Звон  в ушах ');
    expect(own).toMatchObject({ label: 'Звон в ушах', group: 'custom', builtIn: false, enabled: true });
    await ensureCycleSetup();
    const all = await db.cycleSymptoms.orderBy('key').toArray();
    expect(all).toHaveLength(builtInSymptoms('').length + 1);
    expect(Math.max(...all.map((s) => s.order))).toBe(own.order);
  });

  it('то же название второй раз не заводится, а убранный симптом возвращается с прежней историей', async () => {
    const [own, twice] = await Promise.all([addCustomSymptom('Звон в ушах'), addCustomSymptom('звон в ушах')]);
    expect(twice.key).toBe(own.key);
    expect((await addCustomSymptom('усталость')).key).toBe('fatigue');
    // Сверяем с тем, что на экране: в английском интерфейсе это Fatigue.
    setLang('en');
    expect((await addCustomSymptom('Fatigue')).key).toBe('fatigue');
    setLang('ru');

    await setSymptomEnabled(own.key, false);
    expect((await addCustomSymptom('Звон в ушах')).key).toBe(own.key);
    expect((await db.cycleSymptoms.get(own.key))?.enabled).toBe(true);
    expect(await db.cycleSymptoms.where('group').equals('custom').count()).toBe(1);
  });

  it('новое имя получают и прежние отметки: ключ тот же', async () => {
    const own = await addCustomSymptom('Звон в ушх');
    await putDay(TODAY, { symptoms: [{ key: own.key, severity: 2 }] });
    await renameSymptom(own.key, ' Звон в ушах ');
    expect((await db.cycleSymptoms.get(own.key))?.label).toBe('Звон в ушах');
    expect((await db.cycleDays.get(TODAY))?.symptomKeys).toEqual([own.key]);
  });
});

describe('беременность, роды, контрацепция — одним выбором', () => {
  const episodes = async () =>
    (await db.cycleEpisodes.orderBy('startDate').toArray()).map((e) => [e.kind, e.startDate, e.endDate]);
  const forecast = async () =>
    predictNextPeriod({
      cycles: await db.cycles.orderBy('startDate').toArray(),
      episodes: await db.cycleEpisodes.toArray(),
      today: TODAY,
    }).predictedStart;

  it('пока идёт — прогноза нет; роды закрывают беременность, обычный цикл — роды', async () => {
    await seed('2026-03-12', [28, 28, 28]);
    expect(await forecast()).toBeDefined();

    await setCycleState('pregnancy', '2026-06-20');
    expect(await episodes()).toEqual([['pregnancy', '2026-06-20', undefined]]);
    expect(await forecast()).toBeUndefined();

    await setCycleState('postpartum', '2026-07-01');
    await setCycleState(null, '2026-07-20');
    expect(await episodes()).toEqual([
      ['pregnancy', '2026-06-20', '2026-06-30'],
      ['postpartum', '2026-07-01', '2026-07-19'],
    ]);
    // Менструации после родов ещё не было — считать не от чего.
    expect(await forecast()).toBeUndefined();
  });

  it('дату можно поправить: тот же выбор двигает начало, а не заводит второй эпизод', async () => {
    await setCycleState('hormonal_suppression', '2026-07-10');
    await setCycleState('hormonal_suppression', '2026-05-01');
    expect(await episodes()).toEqual([['hormonal_suppression', '2026-05-01', undefined]]);
    await setCycleState(null, '2026-07-20');
    await setCycleState(null, '2026-07-15');
    expect(await episodes()).toEqual([['hormonal_suppression', '2026-05-01', '2026-07-14']]);
  });

  it('выбрали по ошибке и вернули в тот же день — следа не остаётся', async () => {
    await setCycleState('pregnancy', TODAY);
    await setCycleState(null, TODAY);
    expect(await episodes()).toEqual([]);
    await setCycleState('pregnancy', TODAY);
    await setCycleState('hormonal_suppression', TODAY);
    expect(await episodes()).toEqual([['hormonal_suppression', TODAY, undefined]]);
  });

  const change = async (...args: [EpisodeKind | null, string]) => {
    const c = stateChange(await db.cycleEpisodes.toArray(), ...args);
    return { fate: c.fate, blockedBy: c.blockedBy?.kind };
  };

  it('дата, на которую приходится прошлая запись, не подходит: ничего не двигается молча', async () => {
    await setCycleState('pregnancy', '2026-01-10');
    await setCycleState(null, '2026-03-01');
    const before = await episodes();
    // Раньше начала законченной беременности другое состояние не поставить.
    expect(await change('hormonal_suppression', '2026-01-05')).toEqual({ fate: undefined, blockedBy: 'pregnancy' });
    await setCycleState('hormonal_suppression', '2026-01-05');
    expect(await episodes()).toEqual(before);

    await setCycleState('hormonal_suppression', '2026-06-01');
    expect(await change('hormonal_suppression', '2026-02-01')).toMatchObject({ blockedBy: 'pregnancy' });
    await setCycleState('hormonal_suppression', '2026-02-01');
    expect(await episodes()).toEqual([...before, ['hormonal_suppression', '2026-06-01', undefined]]);
  });

  it('закрыла беременность по ошибке — та же дата открывает её снова', async () => {
    await setCycleState('pregnancy', '2026-01-10');
    await setCycleState(null, '2026-07-20');
    expect(await change('pregnancy', '2026-01-10')).toEqual({ fate: 'moves', blockedBy: undefined });
    await setCycleState('pregnancy', '2026-01-10');
    expect(await episodes()).toEqual([['pregnancy', '2026-01-10', undefined]]);
  });

  it('«После родов» по ошибке — «Беременность» продолжается, а не начинается вторая', async () => {
    await setCycleState('pregnancy', '2026-02-10');
    await setCycleState('postpartum', TODAY);
    expect(await change('pregnancy', '2026-02-10')).toMatchObject({ fate: 'back' });
    await setCycleState('pregnancy', '2026-02-10');
    expect(await episodes()).toEqual([['pregnancy', '2026-02-10', undefined]]);
  });

  it('дату родов можно сдвинуть раньше: беременность закончится накануне', async () => {
    await setCycleState('pregnancy', '2025-10-01');
    await setCycleState('postpartum', '2026-07-10');
    await setCycleState('postpartum', '2026-07-05');
    expect(await episodes()).toEqual([
      ['pregnancy', '2025-10-01', '2026-07-04'],
      ['postpartum', '2026-07-05', undefined],
    ]);
    // Но не раньше самой беременности.
    expect(await change('postpartum', '2025-10-01')).toMatchObject({ blockedBy: 'pregnancy' });
  });

  it('шторка знает заранее, что станет с прежней записью', async () => {
    expect(await change('pregnancy', '2026-05-01')).toEqual({ fate: undefined, blockedBy: undefined });
    await setCycleState('pregnancy', '2026-05-01');
    expect(await change(null, '2026-05-01')).toMatchObject({ fate: 'erased' });
    expect(await change(null, '2026-05-02')).toMatchObject({ fate: 'ends' });
    expect(await change('postpartum', '2026-07-01')).toMatchObject({ fate: 'ends' });
    await setCycleState(null, '2026-07-01');
    // Внутрь законченной — та укоротится; после неё — не тронется.
    expect(await change('postpartum', '2026-06-20')).toMatchObject({ fate: 'ends' });
    expect(await change('postpartum', '2026-07-10')).toEqual({ fate: undefined, blockedBy: undefined });
  });
});

describe('«Была, не помню когда»', () => {
  it('дни нашлись — цикл снова считается', async () => {
    const [, long] = await seed('2026-04-11', [28, 56]);
    await putOverride(long, { excluded: 1, excludeReason: 'missed_period' });
    expect(await marked()).toEqual([long]);
    for (let i = 0; i < 5; i++) await putDay(addDaysKey(long, 28 + i), { bleeding: 'medium' });
    expect(await marked()).toEqual([]);
    expect(await average()).toBe(28);
  });
});

describe('«Стереть раздел»', () => {
  it('убирает все записи раздела и его нетронутые задачи, чужого не трогает', async () => {
    await db.settings.put({ ...DEFAULT_SETTINGS, gender: 'female' });
    await ensureCycleSetup();
    await updateCycleSettings({ integrations: { autoTasks: true } as never });
    await seed('2026-03-30', [28, 28, 28, 28]);
    await setCycleState('hormonal_suppression', '2026-01-01');
    await setCycleState(null, '2026-02-01');
    await addCustomSymptom('Озноб');
    await syncAutoTasks();
    const alive = async () => (await db.tasks.toArray()).filter((t) => !t.deletedAt).map((t) => t.title).sort();
    expect(await alive()).toEqual(['Плановый визит к врачу', 'Пополнить запасы']);
    const own = (await db.tasks.toArray()).find((t) => t.originKey === 'checkup')!;
    await db.tasks.update(own.id, { notes: 'взять выписку' });

    await wipeCycleData();

    for (const t of ['cycleDays', 'cycles', 'cycleOverrides', 'cycleEpisodes', 'cyclePredictions', 'cycleSettings', 'cycleSymptoms'] as const) {
      expect(await db[t].count(), t).toBe(0);
    }
    // Дополненная человеком задача — уже его запись.
    expect(await alive()).toEqual(['Плановый визит к врачу']);

    // И перенесённая тоже — даже когда раздел откроют снова.
    await db.tasks.update(own.id, { notes: '' });
    await ensureCycleSetup();
    await putDay(TODAY, { bleeding: 'medium' });
    expect(await alive()).toEqual(['Плановый визит к врачу']);
  });
});
