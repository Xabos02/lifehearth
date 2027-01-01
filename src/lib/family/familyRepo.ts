// Запись семейных сущностей (задачи, участники) в конкретную группу. Пишет
// локально (seq=0 — «ещё без серверного seq»), затем отправляет на DO через
// familyChat. НЕ использует личный repo/scheduleSyncSoon — у семьи свой транспорт.

import { db } from '../../db/db';
import type { FamilyTask, FamilyMember, Priority } from '../../db/types';
import { PRESET_COLORS } from '../colors';
import { getFamilyConfig } from './familyState';
import { sendItem } from './familyChat';
import { noteUnsent, same, unsentAt } from './taskMerge';
import { cancelReminder, scheduleReminder, type ReminderTask } from '../push';
import { t } from '../i18n';
import { orderUnderHigh, renumberUnderHigh } from '../taskOrder';
import type { Unsent } from '../sync';

function stripMeta<T extends { id: string; seq: number; familyId: string; pendingNotify?: unknown; unsent?: unknown; deletedHere?: unknown }>(
  row: T,
): Omit<T, 'id' | 'seq' | 'familyId' | 'pendingNotify' | 'unsent' | 'deletedHere'> {
  const { id, seq, familyId, pendingNotify, unsent, deletedHere, ...rest } = row;
  void id;
  void seq;
  void familyId;
  void pendingNotify; // локальные пометки доставки, чужим устройствам они не нужны
  void unsent;
  void deletedHere;
  return rest;
}

/** Напоминание, которое задача должна иметь сейчас, или null. */
function reminderOf(task: FamilyTask | undefined): ReminderTask | null {
  if (!task || task.completedAt || task.deletedAt || !task.dueDate || task.remindBefore == null) return null;
  return { id: task.id, title: task.title, dueDate: task.dueDate, dueTime: task.dueTime ?? null, remindBefore: task.remindBefore };
}

/** Привести напоминание на сервере к задаче после записи.
 *
 *  Все пути записи семейной задачи идут через create/update, поэтому решение
 *  живёт здесь, а не в каждой кнопке. Раньше оно было раскидано по экранам и
 *  расходилось: снятая отметка «выполнена» снимала напоминание и не
 *  возвращала его (колокольчик в списке оставался), а правка цвета или
 *  приоритета ставила напоминание заново. На сервере оно одно на задачу, и
 *  такая правка с телефона другого участника (с включёнными уведомлениями)
 *  молча забирала его у автора. Теперь напоминание трогается, только когда
 *  меняется то, из чего оно состоит. */
function syncReminder(before: FamilyTask | undefined, after: FamilyTask): void {
  const now = reminderOf(after);
  if (now) {
    if (JSON.stringify(reminderOf(before)) !== JSON.stringify(now)) void scheduleReminder(now);
  } else if (before?.dueDate && before.remindBefore != null) {
    void cancelReminder(after.id, true);
  }
}

function colorFor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return PRESET_COLORS[h % PRESET_COLORS.length];
}

/** Общие дела и новые сообщения, которых сервер ещё не подтвердил. Группы, куда
 *  писать уже некуда (исключили, удалили), не в счёт.
 *
 *  Сообщение без номера индекс seq не держит — его видно по разнице ключей, и
 *  саму переписку со снимками и голосовыми читать не нужно. ponytail: правка
 *  или удаление уже доставленного сообщения сюда не попадает — номер у него
 *  есть; понадобится — нужен индекс по status. */
export async function unsentFamily(): Promise<Unsent[]> {
  const open = new Set((await db.family.toArray()).filter((f) => f.enabled && !f.removedAt && !f.groupDeletedAt).map((f) => f.familyId));
  if (!open.size) return [];
  const numbered = new Set(await db.familyMessages.orderBy('seq').primaryKeys());
  const rest = (await db.familyMessages.toCollection().primaryKeys()).filter((id) => !numbered.has(id));
  const messages = (await db.familyMessages.bulkGet(rest)).filter(
    (m) => m?.status === 'pending' && open.has(m.familyId) && !m.system && !m.reaction && !m.fileChunk,
  );
  const tasks = (await db.familyTasks.where('seq').equals(0).toArray()).filter((x) => open.has(x.familyId));
  return [
    ...messages.map((m) => ({ table: 'familyMessages', id: m!.clientMsgId, at: m!.createdAt })),
    ...tasks.map((x) => ({ table: 'familyTasks', id: x.id, at: unsentAt(x) ?? '' })),
  ];
}

export async function upsertSelfMember(familyId: string, displayName: string): Promise<void> {
  const c = await getFamilyConfig(familyId);
  if (!c) return;
  const existing = await db.familyMembers.get(c.selfMemberId);
  const member: FamilyMember = {
    id: c.selfMemberId,
    familyId,
    seq: 0,
    displayName: displayName.trim() || t('Без имени'),
    color: existing?.color ?? colorFor(c.selfMemberId),
    joinedAt: existing?.joinedAt ?? c.joinedAt,
    leftAt: null,
    // Публичный ключ едет вместе с именем: остальным он нужен, чтобы при
    // исключении кого-то третьего суметь передать нам новый ключ группы.
    boxPub: c.boxPub ?? existing?.boxPub,
    removedAt: existing?.removedAt ?? null,
  };
  await db.familyMembers.put(member);
  await sendItem(familyId, 'member', member.id, stripMeta(member));
}

/** Открытые задачи в порядке списка — по убыванию порядка. keep — отмеченные,
 *  которые пока остаются на своих местах (полоса в чате). */
export function openFamilyTasks(rows: FamilyTask[], keep: string[] = []): FamilyTask[] {
  return rows
    .filter((x) => !x.deletedAt && (!x.completedAt || keep.includes(x.id)))
    .sort((a, b) => b.sortOrder - a.sortOrder);
}

export async function createFamilyTask(
  familyId: string,
  data: {
    title: string;
    notes?: string;
    priority?: Priority;
    dueDate?: string | null;
    dueTime?: string | null;
    remindBefore?: number | null;
    color?: string | null;
    assigneeId?: string | null;
    sortOrder?: number;
  },
): Promise<FamilyTask | null> {
  const c = await getFamilyConfig(familyId);
  if (!c) return null;
  // Новая встаёт наверх списка, обычная — сразу под важными во главе
  // (orderUnderHigh). Список семейных идёт по убыванию порядка.
  const active = openFamilyTasks(await db.familyTasks.where('familyId').equals(familyId).toArray());
  const top = Date.now();
  let sortOrder = data.sortOrder ?? ((data.priority ?? 0) === 3 ? top : orderUnderHigh(active, top, -1));
  if (sortOrder === null) {
    // Зазор под важными кончился — порядок группы раздаём заново.
    const fresh = renumberUnderHigh(active, -1);
    for (const w of fresh.writes) await updateFamilyTask(familyId, w.id, { sortOrder: w.sortOrder });
    sortOrder = fresh.order;
  }
  const task: FamilyTask = {
    id: crypto.randomUUID(),
    familyId,
    seq: 0,
    title: data.title.trim(),
    notes: data.notes ?? '',
    priority: data.priority ?? 0,
    dueDate: data.dueDate ?? null,
    dueTime: data.dueTime ?? null,
    remindBefore: data.remindBefore ?? null,
    color: data.color ?? null,
    assigneeId: data.assigneeId ?? null,
    createdBy: c.selfMemberId,
    completedAt: null,
    completedBy: null,
    sortOrder,
    deletedAt: null,
  };
  await db.familyTasks.put(task);
  syncReminder(undefined, task);
  await sendItem(familyId, 'task', task.id, stripMeta(task));
  return task;
}

/** Новый порядок — перестановкой тех же sortOrder: список идёт по убыванию,
 *  первая в новом порядке берёт наибольшее из прежних значений. Возвращает
 *  только задачи, у которых значение сменилось.
 *
 *  Раньше каждый перенос переписывал ВСЕ задачи метками часов своего
 *  телефона. Каждая уходила участникам отдельной правкой — и могла в гонке
 *  перетереть их ещё не отправленную правку любой задачи списка (отметку
 *  «выполнена», сделанную без сети), а долгое нажатие без движения рассылало
 *  весь список впустую. Перестановка трогает только сдвинутые строки. */
export function reorderedSortOrders(
  rows: { id: string; sortOrder: number }[],
  orderedIds: string[],
): { id: string; sortOrder: number }[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ids = orderedIds.filter((id) => byId.has(id));
  const slots = ids.map((id) => byId.get(id)!.sortOrder).sort((a, b) => b - a);
  // Равные значения разводим на единицу: перестановкой одинаковых чисел
  // порядок не выразить. Пару с одним значением оставляют встречные переносы
  // двух участников — чужая правка перетирает часть своей. Без разводки эти
  // две задачи уже никогда не поменять местами: перенос ничего не писал, и
  // строка возвращалась на прежнее место.
  for (let i = 1; i < slots.length; i++) if (slots[i] >= slots[i - 1]) slots[i] = slots[i - 1] - 1;
  return ids.flatMap((id, i) => (byId.get(id)!.sortOrder === slots[i] ? [] : [{ id, sortOrder: slots[i] }]));
}

/** Переставляет активные задачи в новом порядке (перенос удержанием в списке). */
export async function reorderFamilyTasks(familyId: string, orderedIds: string[]): Promise<void> {
  const rows = (await db.familyTasks.bulkGet(orderedIds)).filter((r): r is FamilyTask => Boolean(r));
  for (const { id, sortOrder } of reorderedSortOrders(rows, orderedIds)) {
    await updateFamilyTask(familyId, id, { sortOrder });
  }
}

export async function updateFamilyTask(
  familyId: string,
  id: string,
  changes: Partial<FamilyTask>,
  notify?: 'done',
): Promise<void> {
  const at = new Date().toISOString();
  let saved = null as { local: FamilyTask; next: FamilyTask } | null;
  // Чтение и запись — одной операцией: иначе версия с сервера, пришедшая между
  // ними, пропала бы под строкой, посчитанной без неё.
  await db.familyTasks.update(id, (local, ctx) => {
    // «Сохранить», ничего не изменив, — не правка. Копия дела с нынешним временем
    // отменила бы чужую правку, которая ещё не дошла.
    if (!notify && (Object.keys(changes) as (keyof FamilyTask)[]).every((f) => same(changes[f], local[f]))) return false;
    // Флаг повтора пуша «выполнена» ставится ДО отправки, а снимает его эхо
    // сервера (applyBatch заменяет строку целиком, в шифротекст флаг не едет).
    // Раньше он ставился, только если кадр не ушёл, — а кадр, ушедший в
    // мёртвый, но ещё открытый сокет, считался ушедшим: задача доезжала при
    // переподключении, пуш — никогда. Снятие галочки гасит флаг: иначе
    // отложенный пуш объявит выполненной задачу, с которой отметку уже сняли.
    const pendingNotify = changes.completedAt === null ? undefined : (notify ?? local.pendingNotify);
    const next: FamilyTask = { ...local, ...changes, id, familyId, seq: 0, pendingNotify, unsent: noteUnsent(local, changes, at) }; // seq=0 → неподтверждённая правка
    saved = { local: { ...local }, next };
    ctx.value = next;
  });
  if (!saved) return;
  syncReminder(saved.local, saved.next);
  await sendItem(familyId, 'task', id, stripMeta(saved.next), notify, at);
}

export async function toggleFamilyTask(familyId: string, task: FamilyTask): Promise<void> {
  const c = await getFamilyConfig(familyId);
  if (!c) return;
  const done = !task.completedAt;
  await updateFamilyTask(
    familyId,
    task.id,
    done
      ? { completedAt: new Date().toISOString(), completedBy: c.selfMemberId }
      : { completedAt: null, completedBy: null },
    // Пуш только на «выполнена». Снятие галочки — не событие для остальных.
    done ? 'done' : undefined,
  );
}

export async function deleteFamilyTask(familyId: string, id: string): Promise<void> {
  await updateFamilyTask(familyId, id, { deletedAt: new Date().toISOString(), deletedHere: true });
}
