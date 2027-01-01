import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import type { Workout, WorkoutLive } from '../../db/types';
import { addWorkoutSession, importParsed, removeWorkouts, sessionMates, undoImport, updateWithMates, type WorkoutDraft } from './workoutRepo';

// Занятие лежит по видам, а заметка, «как прошло» и ход живой тренировки — одни
// на всё занятие (поиск 23.12.2026, №4 и №10).

beforeEach(async () => {
  await Promise.all([db.workouts.clear(), db.exerciseDefs.clear()]);
});

const LIVE: WorkoutLive = {
  startedAt: '2026-12-22T16:00:00.000Z', endedAt: '2026-12-22T17:08:00.000Z', setsDone: 3, setsTotal: 3,
  notes: [{ at: 60_000, text: 'колено', where: 'Бег' }],
};
const draft = (type: Workout['type'], p: Partial<WorkoutDraft> = {}): WorkoutDraft => ({
  date: '2026-12-22', type, minutes: 20, distanceKm: null, effort: 2, note: 'после отпуска', source: 'manual',
  groupId: null, customLabel: null, customColor: null, ...p,
});
/** Живое занятие: бег (с ходом), силовая, бокс. */
const session = () => addWorkoutSession([draft('run', { live: LIVE }), draft('strength'), draft('boxing')]);
const stored = async () => alive(await db.workouts.toArray()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const edit = (w: Workout, p: Partial<WorkoutDraft>): WorkoutDraft => draft(w.type, { groupId: w.groupId, note: w.note, effort: w.effort, ...p });

describe('ход живой тренировки', () => {
  it('удалён один вид, на котором он лежит, — переходит следующему по занятию', async () => {
    const [run] = await session();
    await removeWorkouts(run, await sessionMates(run), false);
    expect((await stored()).map((w) => [w.type, w.live?.notes?.[0].text])).toEqual([['strength', 'колено'], ['boxing', undefined]]);
    // Удалённая запись цела: вернётся — вернётся как была.
    expect((await db.workouts.get(run.id))!.live).toEqual(LIVE);
  });

  it('удалён вид без него или всё занятие — никуда не переходит', async () => {
    const [run, strength] = await session();
    await removeWorkouts(strength, await sessionMates(strength), false);
    expect((await stored()).map((w) => [w.type, !!w.live])).toEqual([['run', true], ['boxing', false]]);
    await removeWorkouts(run, await sessionMates(run), true);
    expect(await stored()).toEqual([]);
  });

  it('вид ушёл на другой день один — ход остаётся занятию; целиком — ничего не меняется', async () => {
    const [run] = await session();
    await updateWithMates(run, edit(run, { date: '2026-12-20', note: 'другая' }), await sessionMates(run), false);
    const [moved, strength, boxing] = await stored();
    expect(moved).toMatchObject({ date: '2026-12-20', groupId: null, note: 'другая' });
    expect('live' in moved).toBe(false);
    expect([strength.live, boxing.live]).toEqual([LIVE, undefined]);
    // Заметка ушедшего вида — уже не про это занятие.
    expect([strength.note, boxing.note]).toEqual(['после отпуска', 'после отпуска']);

    await updateWithMates(strength, edit(strength, { date: '2026-12-21' }), await sessionMates(strength), true);
    expect((await stored()).map((w) => [w.date, !!w.live])).toEqual([['2026-12-20', false], ['2026-12-21', true], ['2026-12-21', false]]);
  });
});

describe('ход живой тренировки — соседу с той же датой', () => {
  // Занятие, разорванное переносом до 1.78.0: groupId общий, а дни разные.
  it('первый по порядку вид лежит на другом дне — ход идёт тому, что остался на этом', async () => {
    const [strength, run] = await addWorkoutSession([draft('strength'), draft('run', { live: LIVE }), draft('boxing')]);
    await db.workouts.update(strength.id, { date: '2026-12-20' });
    await removeWorkouts(run, await sessionMates(run), false);
    expect((await stored()).map((w) => [w.type, !!w.live])).toEqual([['strength', false], ['boxing', true]]);
  });
  it('на этом дне соседей нет — любому другому виду занятия', async () => {
    const [strength, run] = await addWorkoutSession([draft('strength'), draft('run', { live: LIVE })]);
    await db.workouts.update(strength.id, { date: '2026-12-20' });
    await removeWorkouts(run, await sessionMates(run), false);
    expect((await stored()).map((w) => [w.type, !!w.live])).toEqual([['strength', true]]);
  });
});

describe('заметка и «как прошло» — одни на занятие', () => {
  it('правка одного вида идёт остальным, где стояло то же; нетронутое не пишется', async () => {
    const [, strength] = await session();
    await updateWithMates(strength, edit(strength, { note: 'легко зашло', minutes: 50 }), await sessionMates(strength), false);
    expect((await stored()).map((w) => [w.note, w.effort, w.minutes])).toEqual([['легко зашло', 2, 20], ['легко зашло', 2, 50], ['легко зашло', 2, 20]]);

    const before = (await stored()).map((w) => w.updatedAt);
    await new Promise((r) => setTimeout(r, 2));
    await updateWithMates((await stored())[1], edit((await stored())[1], { minutes: 40 }), await sessionMates(strength), false);
    expect((await stored()).map((w, i) => w.updatedAt === before[i])).toEqual([true, false, true]);
  });

  it('старые записи с разными значениями: чужое не затирается', async () => {
    const [run, strength, boxing] = await session();
    await db.workouts.update(run.id, { note: 'колено болит', effort: 4 });
    await updateWithMates(strength, edit(strength, { note: 'сила', effort: 1 }), await sessionMates(strength), false);
    expect((await stored()).map((w) => [w.note, w.effort])).toEqual([['колено болит', 4], ['сила', 1], ['сила', 1]]);
    expect((await db.workouts.get(boxing.id))!.live).toBeUndefined();
  });
});

it('импорт незнакомого вида заводит его в справочник один раз; «Вернуть» убирает и записи, и вид', async () => {
  const row = (date: string, customLabel?: string) => ({ date, type: customLabel ? ('custom' as const) : ('run' as const), customLabel, minutes: 60, distanceKm: null, note: '' });
  const added = await importParsed([row('2026-12-01', 'Теннис'), row('2026-12-02', 'теннис'), row('2026-12-03')]);
  const defs = alive(await db.exerciseDefs.toArray());
  expect(defs.map((d) => d.label)).toEqual(['Теннис']);
  expect((await db.workouts.orderBy('date').toArray()).map((w) => [w.type, w.customLabel, w.customColor])).toEqual([
    ['custom', 'Теннис', defs[0].color], ['custom', 'Теннис', defs[0].color], ['run', null, null],
  ]);
  await undoImport(added);
  expect([alive(await db.workouts.toArray()), alive(await db.exerciseDefs.toArray())]).toEqual([[], []]);
});

it('импорт чинит минуты прошлой версии вместе с добавлением, «Вернуть» возвращает и их', async () => {
  const row = { date: '2026-12-01', type: 'run' as const, minutes: 2, distanceKm: null, note: '' };
  const { ids } = await importParsed([row]);
  const was = { minutes: 2, importKey: '2026-12-01|run|2|' };
  const fix = { id: ids[0], changes: { minutes: 90, importKey: '2026-12-01|run|90|' }, was };
  const added = await importParsed([{ ...row, date: '2026-12-02', minutes: 30 }], [fix]);
  expect((await stored()).map((w) => w.minutes).sort()).toEqual([30, 90]);
  expect(await db.workouts.get(ids[0])).toMatchObject(fix.changes);
  await undoImport(added);
  expect(await stored()).toMatchObject([{ id: ids[0], ...was }]);
});
