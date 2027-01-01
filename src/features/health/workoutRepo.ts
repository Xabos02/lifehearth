import { db } from '../../db/db';
import { alive, create, uid, updateMany } from '../../db/repo';
import { scheduleSyncSoon } from '../../lib/sync';
import { isDateKey } from '../../lib/dates';
import type { Workout } from '../../db/types';
import { addExerciseDef } from './exerciseDefRepo';
import { dupKey, UNDONE, type MinuteFix, type ParsedWorkout } from './importWorkouts';

export type WorkoutDraft = Omit<Workout, keyof import('../../db/types').BaseEntity>;

/** Живые тренировки для экранов — без записей с днём, которого нет в
 *  календаре ('2026-02-31', '2026-25-09'). Такие записывал импорт CSV до
 *  15.11.2026, синк привозит их и с других устройств, а format на такой дате
 *  бросает RangeError: вместо «Спорта» и «Сегодня» было «Что-то пошло не так»,
 *  и после перезагрузки тоже. */
export function shownWorkouts(rows: Workout[]): Workout[] {
  return alive(rows).filter((w) => isDateKey(w.date));
}

export async function addWorkout(draft: WorkoutDraft): Promise<Workout> {
  return create(db.workouts, draft);
}

/** Ход живой тренировки (`live`: время, самочувствие, заметки по ходу) лежит в
 *  одной записи, а принадлежит занятию. Запись уходит из занятия одна —
 *  удалена или перенесена — ход остаётся соседу: раньше он пропадал с ней.
 *  Сосед — с того же дня: у занятий, разорванных старым переносом, groupId
 *  общий и с чужим днём, и ход уезжал туда. */
const heir = (w: Workout, mates: Workout[]) =>
  w.live && !mates.some((m) => m.live) ? (mates.find((m) => m.date === w.date) ?? mates[0]) : undefined;

/** Мягкое удаление вида или (`whole`) всего занятия — одной записью: убитая на
 *  середине вкладка не оставит полузанятие. */
export async function removeWorkouts(w: Workout, mates: Workout[], whole: boolean): Promise<void> {
  const ts = new Date().toISOString();
  const to = whole ? undefined : heir(w, mates);
  await updateMany(db.workouts, [
    ...[w, ...(whole ? mates : [])].map((x) => ({ id: x.id, changes: { deletedAt: ts } })),
    ...(to ? [{ id: to.id, changes: { live: w.live } }] : []),
  ]);
}

/** Правка вида вместе с соседями по занятию — одной записью (аудит 1.64.0, H2):
 *  по одной убитая между правками вкладка оставила бы занятие на двух днях.
 *
 *  Другой день: `whole` — занятие переезжает целиком, иначе вид уходит
 *  отдельной тренировкой. Заметка и «как прошло» — одни на занятие (форма пишет
 *  их во все виды): правка идёт и соседям, у которых стояло то же самое.
 *  Разошедшиеся — записанные по-разному раньше — остаются своими. */
export async function updateWithMates(w: Workout, changes: WorkoutDraft, mates: Workout[], whole: boolean): Promise<void> {
  if (changes.date !== w.date && !whole) {
    const to = heir(w, mates);
    await updateMany(db.workouts, [
      { id: w.id, changes: { ...changes, groupId: null, ...(to ? { live: undefined } : {}) } },
      ...(to ? [{ id: to.id, changes: { live: w.live } }] : []),
    ]);
    return;
  }
  await updateMany(db.workouts, [
    { id: w.id, changes },
    ...mates.flatMap((m) => {
      const c: Partial<WorkoutDraft> = {};
      if (whole) c.date = changes.date;
      // Занятие — вид и день (sessions.ts): разорванные старым переносом — порознь.
      if (m.date === w.date) {
        if (m.note === w.note && changes.note !== w.note) c.note = changes.note;
        if (m.effort === w.effort && changes.effort !== w.effort) c.effort = changes.effort;
      }
      return Object.keys(c).length > 0 ? [{ id: m.id, changes: c }] : [];
    }),
  ]);
}

/** Другие живые виды того же занятия (общий groupId) — в порядке ввода. */
export async function sessionMates(w: Workout): Promise<Workout[]> {
  if (!w.groupId) return [];
  return alive(await db.workouts.where('groupId').equals(w.groupId).toArray())
    .filter((x) => x.id !== w.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Несколько видов «в одно целое» — одна транзакция, один groupId на всех,
 *  если видов больше одного (один вид — как раньше, groupId=null: старые
 *  записи и импорт от него не отличить). */
export async function addWorkoutSession(items: WorkoutDraft[]): Promise<Workout[]> {
  const groupId = items.length > 1 ? uid() : null;
  // Порядок ввода — в createdAt, по миллисекунде на вид: с одной меткой на
  // всех список дня ставил виды занятия по случайному id. updatedAt — одна:
  // у второго вида она была на миллисекунду впереди часов, и «Отменить» у
  // ассистента принимала его за правку человека (editedSince).
  const t0 = Date.now();
  const updatedAt = new Date(t0).toISOString();
  const rows: Workout[] = items.map((draft, i) => (
    { ...draft, groupId, id: uid(), createdAt: new Date(t0 + i).toISOString(), updatedAt, deletedAt: null }
  ));
  await db.transaction('rw', db.workouts, async () => {
    await db.workouts.bulkAdd(rows);
  });
  scheduleSyncSoon();
  return rows;
}

/** Что сделал импорт: записи, новые свои виды и починенные минуты — «Вернуть»
 *  отменяет всё сразу. */
export interface Imported {
  ids: string[];
  defIds: string[];
  fixes: MinuteFix[];
}

/** Импорт разобранных строк — одной транзакцией: выгрузка за год это сотни
 *  строк, и по одной они бы дёргали liveQuery экрана на каждую, а обрыв на
 *  середине оставлял бы половину. Все с пометкой source=import. */
export async function importParsed(rows: ParsedWorkout[], fixes: MinuteFix[] = []): Promise<Imported> {
  const ids: string[] = [];
  const defIds = new Set<string>();
  await db.transaction('rw', db.workouts, db.exerciseDefs, async () => {
    const had = new Set(alive(await db.exerciseDefs.toArray()).map((d) => d.id));
    for (const r of rows) {
      // Незнакомый вид — через тот же справочник, что «+ Своё» в форме.
      const def = r.customLabel ? await addExerciseDef(r.customLabel) : null;
      if (def && !had.has(def.id)) defIds.add(def.id);
      const w = await create(db.workouts, {
        date: r.date,
        type: r.type,
        minutes: r.minutes,
        distanceKm: r.distanceKm,
        effort: null,
        note: r.note,
        source: 'import',
        groupId: null,
        customLabel: def?.label ?? null,
        customColor: def?.color ?? null,
        importKey: dupKey(r),
      });
      ids.push(w.id);
    }
    await updateMany(db.workouts, fixes);
  });
  return { ids, defIds: [...defIds], fixes };
}

/** «Вернуть» после импорта: пачка мягко удаляется одной записью (могла уже
 *  уйти в синк — жёсткое удаление вернулось бы с сервера), а её ключи
 *  помечаются отменёнными: тот же файл потом импортируется снова. */
export async function undoImport({ ids, defIds, fixes }: Imported): Promise<void> {
  const rows = await db.workouts.bulkGet(ids);
  const ts = new Date().toISOString();
  await updateMany(
    db.workouts,
    rows.flatMap((w) => (w ? [{ id: w.id, changes: { deletedAt: ts, importKey: UNDONE + (w.importKey ?? dupKey(w)) } }] : [])),
  );
  await updateMany(db.workouts, fixes.map((f) => ({ id: f.id, changes: f.was })));
  await updateMany(db.exerciseDefs, defIds.map((id) => ({ id, changes: { deletedAt: ts } })));
}
