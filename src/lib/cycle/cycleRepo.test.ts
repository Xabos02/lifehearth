// «Не считать этот цикл» и свои симптомы: что остаётся в базе после записи.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db/db';
import type { CycleDayLog } from '../../db/cycleTypes';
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
  setSymptomEnabled,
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
  it('исключённый цикл не меняет среднюю и прогноз, «снова считать» возвращает как было', async () => {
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
