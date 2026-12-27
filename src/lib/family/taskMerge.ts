// Общее дело правили двое, пока у одного не было связи: сводим по полям.
//
// Сервер хранит последнюю версию дела целиком и содержимого не видит, поэтому
// сводит телефон, у которого правка ещё не ушла. Для этого рядом с ней лежит
// unsent: что именно изменено здесь, каким это поле было у всех и когда его
// правили. Формат обмена прежний: наружу unsent не едет.

import type { FamilyTask } from '../../db/types';

type Field = keyof FamilyTask;
type Unsent = NonNullable<FamilyTask['unsent']>;

const CONTENT: Field[] = ['title', 'notes', 'priority', 'dueDate', 'dueTime', 'remindBefore', 'color', 'assigneeId'];
const FIELDS: Field[] = [...CONTENT, 'completedAt', 'completedBy', 'sortOrder', 'deletedAt'];

export const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
/** Отличается ли содержание — всё, кроме отметки, места в списке и удаления. */
export const contentDiffers = (a: FamilyTask, b: FamilyTask) => CONTENT.some((f) => !same(a[f], b[f]));

/** Что изменено здесь и ещё не подтверждено — с учётом новой правки. */
export function noteUnsent(local: FamilyTask, changes: Partial<FamilyTask>, at: string): Unsent {
  const unsent: Unsent = local.seq === 0 ? { ...local.unsent } : {};
  for (const f of FIELDS) {
    if (f in changes && !same(changes[f], local[f])) {
      const before = unsent[f];
      unsent[f] = before ? { ...before, own: [...(before.own ?? []), local[f]], at } : { was: local[f], seq: local.seq, own: [], at };
    }
  }
  return unsent;
}

/** Время последней неотправленной правки: уходит с кадром как время записи —
 *  по нему другой телефон решает, чья правка одного и того же поля позже. */
export function unsentAt(t: FamilyTask): string | undefined {
  return Object.values(t.unsent ?? {}).map((u) => u!.at).sort().at(-1);
}

/** Версия сервера с моими правками поверх. Не осталось ничего своего — она и
 *  есть: дело подтверждено. Иначе seq 0 — «ждёт отправки». */
function withMine(theirs: FamilyTask, mine: FamilyTask, unsent: Unsent): FamilyTask {
  const own = Object.keys(unsent) as Field[];
  if (own.length === 0) return theirs;
  return {
    ...theirs,
    ...Object.fromEntries(own.map((f) => [f, mine[f]])),
    seq: 0,
    unsent,
    // Пуш «выполнена» повторяем, только пока не дошла сама отметка.
    pendingNotify: unsent.completedAt ? mine.pendingNotify : undefined,
  };
}

/** Пришла чужая версия, а здесь лежит неотправленная правка.
 *
 *  Разные поля сходятся. Одно и то же поле правили оба — остаётся более поздняя
 *  правка (from.at — время пришедшей версии). Правка, вернувшая поле к тому, что
 *  было (поставил отметку и снял), чужую не перебивает. Один удалил, другой
 *  изменил содержание — дело остаётся, иначе правка пропала бы молча; отметка
 *  «выполнено» и перенос удаления не отменяют.
 *  from.self — версия моя же: с другого моего устройства или эхо, которое это
 *  устройство уже не узнаёт (перезапуск). Здесь удаление — своё же решение, и
 *  дело остаётся, только если содержание меняли позже него.
 *  from.inFlight — моя отправка ещё в пути: пришедшая версия опередила её на
 *  сервере, и моей правки в ней быть не могло.
 *  from.replaced — было ли поле таким до моей же недавней правки, уже
 *  подтверждённой: тогда пришедшая версия собрана ещё без неё.
 *  Время — у версии, а не у поля: другой сменил название раньше меня, а позже
 *  отметил «выполнено» — останется его название. Моё отброшенное — в lost. */
export function mergeTask(
  mine: FamilyTask,
  theirs: FamilyTask,
  from: { at: string; self: boolean; inFlight: boolean; replaced: (f: string, v: unknown) => boolean },
): { row: FamilyTask; lost: Partial<FamilyTask> | null } {
  // Моё же прежнее значение в чужой версии — не чужая правка: кадр дошёл, а
  // ответ потерялся, и другой правил дело уже поверх него.
  const theirsChanged = (f: Field) => {
    const u = mine.unsent?.[f];
    return ![u ? u.was : mine[f], ...(u?.own ?? [])].some((v) => same(v, theirs[f])) && !from.replaced(f, theirs[f]);
  };
  // Версия целиком такая, какой дело было до моих правок. Те из них, что ушли в
  // сокет раньше неё, другой, скорее всего, видел и вернул как было: решение за
  // ним. Сокет мог быть и мёртвым — тогда не видел, поэтому об этом говорим (lost).
  // ponytail: вернул одно и заодно изменил другое — не отличить от «моей правки
  // не видел», остаётся моя. Точно — только время каждого поля в самой записи.
  const undone = !from.inFlight && FIELDS.every((f) => same(theirs[f], mine.unsent?.[f] ? mine.unsent[f].was : mine[f]));
  const unsent: Unsent = {};
  const dropped: Partial<FamilyTask> = {};
  for (const [f, u] of Object.entries(mine.unsent ?? {}) as [Field, NonNullable<Unsent[string]>][]) {
    if (same(mine[f], theirs[f])) continue; // уже у всех
    // Выполнили оба: остаётся та отметка, что у всех, — второй раз не объявляем.
    if (mine.completedAt && theirs.completedAt && (f === 'completedAt' || f === 'completedBy')) continue;
    if (
      // theirs.seq > u.seq: ту же версию сервер присылает и второй раз, если связь моргнула.
      (undone && u.sent && theirs.seq > u.seq && from.at > u.at && f !== 'deletedAt') || // удалённое вернуть нельзя
      (theirsChanged(f) && (from.at > u.at || (!from.self && same(mine[f], u.was))))
    ) {
      if (u.own && !same(mine[f], u.was)) Object.assign(dropped, { [f]: mine[f] });
      continue;
    }
    unsent[f] = { ...u, was: theirs[f], seq: theirs.seq };
  }
  for (const f of FIELDS) {
    if (!mine.unsent?.[f] && !same(mine[f], theirs[f]) && from.replaced(f, theirs[f])) unsent[f] = { was: theirs[f], seq: theirs.seq, at: from.at };
  }
  if (mine.deletedAt && !theirs.deletedAt && (!from.self || from.at > mine.deletedAt)) {
    if (CONTENT.some((f) => !same(theirs[f], mine[f]) && theirsChanged(f))) delete unsent.deletedAt;
  }
  if (theirs.deletedAt && !mine.deletedAt) {
    const removed = theirs.deletedAt;
    if (!CONTENT.some((f) => unsent[f] && (!from.self || unsent[f].at > removed))) return { row: theirs, lost: worthTelling(mine, theirs, dropped) };
    unsent.deletedAt = { was: theirs.deletedAt, seq: theirs.seq, at: unsentAt(mine)! };
  }
  const row = withMine(theirs, mine, unsent);
  return { row, lost: worthTelling(mine, row, dropped) };
}

/** О чём из отброшенного сказать, значениями для «Вернуть». Молчим, когда терять
 *  нечего: дело я удалил сам, сдвинут только порядок в списке. */
function worthTelling(mine: FamilyTask, row: FamilyTask, dropped: Partial<FamilyTask>): Partial<FamilyTask> | null {
  if (mine.deletedAt) return null;
  if (CONTENT.some((f) => f in dropped)) return row.deletedAt ? { ...dropped, deletedAt: null } : dropped;
  return 'completedAt' in dropped && !row.deletedAt ? dropped : null;
}

/** Вернулось эхо моей же отправки. Нового в нём нет: чем строка здесь от него
 *  отличается — то ещё не у всех. Это и правки, сделанные следом, и чужие,
 *  которые моя отправка на сервере накрыла, разминувшись с ними в пути. */
export function confirmTask(mine: FamilyTask, echo: FamilyTask, at: string): FamilyTask {
  const unsent: Unsent = {};
  for (const f of FIELDS) {
    const u = mine.unsent?.[f];
    if (!same(mine[f], echo[f])) unsent[f] = { was: echo[f], seq: echo.seq, own: u?.own, at: u?.at ?? at };
  }
  return withMine(echo, mine, unsent);
}
