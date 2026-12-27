import type { Table, UpdateSpec } from 'dexie';
import type { BaseEntity, SyncConfig } from './types';
import { db } from './db';
import { blankOf, isPurged, later, partKind, PARTS, writtenAt, type PurgeTable } from './purge';
import { t } from '../lib/i18n';
import { scheduleSyncSoon } from '../lib/sync';

// Единственная точка записи в БД. UI-код не вызывает Dexie-методы записи
// напрямую — это гарантирует sync-ready штампы (id/updatedAt/deletedAt)
// и единый триггер мгновенной синхронизации после правок. (Применение
// входящих записей при pull идёт мимо repo — напрямую в Dexie — поэтому
// синк не зацикливается.)

export function now(): string {
  return new Date().toISOString();
}

export function uid(): string {
  return crypto.randomUUID();
}

export async function create<T extends BaseEntity>(
  table: Table<T, string>,
  data: Omit<T, keyof BaseEntity>,
): Promise<T> {
  const ts = now();
  const entity = {
    ...data,
    id: uid(),
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  } as T;
  await table.add(entity);
  scheduleSyncSoon();
  return entity;
}

/** Создать запись с ЗАДАННЫМ id.
 *
 *  Обычный create выдаёт случайный идентификатор, и для большинства записей это
 *  правильно. Но у кусков вложения id обязан считаться из содержимого: два
 *  устройства перекладывают одну и ту же задачу в новый формат независимо друг
 *  от друга, и со случайными идентификаторами получились бы два комплекта одних
 *  и тех же снимков — оба уехали бы на сервер и остались там навсегда.
 *
 *  put, а не add: повторное перекладывание той же задачи (второе устройство,
 *  повторный запуск после обрыва) обязано быть безобидным, а не падать. */
export async function createWithId<T extends BaseEntity>(
  table: Table<T, string>,
  id: string,
  data: Omit<T, keyof BaseEntity>,
): Promise<T> {
  const ts = now();
  const entity = { ...data, id, createdAt: ts, updatedAt: ts, deletedAt: null } as T;
  await table.put(entity);
  scheduleSyncSoon();
  return entity;
}

/** Несколько записей с заданными id — одной транзакцией и одной меткой
 *  времени. Для кусков одного вложения: по одному их писать нельзя — убитая
 *  между записями вкладка оставила бы кусок, из которого ничего не собрать,
 *  а разные метки дали бы синку решать «кто новее» по каждому куску отдельно. */
export async function createManyWithId<T extends BaseEntity>(
  table: Table<T, string>,
  items: ReadonlyArray<{ id: string; data: Omit<T, keyof BaseEntity> }>,
): Promise<void> {
  if (items.length === 0) return;
  const ts = now();
  await table.bulkPut(items.map(({ id, data }) => ({ ...data, id, createdAt: ts, updatedAt: ts, deletedAt: null }) as T));
  scheduleSyncSoon();
}

export async function update<T extends BaseEntity>(
  table: Table<T, string>,
  id: string,
  changes: Partial<Omit<T, 'id' | 'createdAt'>>,
): Promise<void> {
  await table.update(id, { ...changes, updatedAt: now() } as UpdateSpec<T>);
  scheduleSyncSoon();
}

/** Несколько правок одной транзакцией — для перестановок, где меняется
 *  sortOrder у половины списка. По одной их писать нельзя: убитая между
 *  записями вкладка (iOS сворачивает приложение сразу после жеста) оставляла
 *  половину задач с новым порядком, половину со старым, и список после синка
 *  собирался не так, как человек его видел. Один updatedAt на всех и один
 *  вызов синка. */
export async function updateMany<T extends BaseEntity>(
  table: Table<T, string>,
  items: ReadonlyArray<{ id: string; changes: Partial<Omit<T, 'id' | 'createdAt'>> }>,
): Promise<void> {
  if (items.length === 0) return;
  const ts = now();
  await table.bulkUpdate(items.map(({ id, changes }) => ({ key: id, changes: { ...changes, updatedAt: ts } as UpdateSpec<T> })));
  scheduleSyncSoon();
}

/** Отправить строки поимённо: их время раньше окна отправки. Зовётся внутри
 *  транзакции, которая их записала (и захватила таблицу sync). */
async function resendLater(items: NonNullable<SyncConfig['resend']>): Promise<void> {
  const c = await db.sync.get('config');
  if (c) await db.sync.put({ ...c, resend: [...(c.resend ?? []), ...items] });
}

/** Служебная перезапись: содержимое то же, меняется только то, как оно лежит.
 *  Время — сразу за прежней версией, а не «сейчас»: иначе простой просмотр затёр
 *  бы более свежую правку с другого устройства. Возвращает новый updatedAt. */
export async function rewrite<T extends BaseEntity>(
  table: Table<T, string>,
  row: BaseEntity,
  changes: Partial<Omit<T, 'id' | 'createdAt'>>,
): Promise<string> {
  const at = later(row.updatedAt);
  await table.update(row.id, { ...changes, updatedAt: at, prior: { at, was: writtenAt(row) } } as UpdateSpec<T>);
  await resendLater([{ table: table.name, id: row.id, at }]);
  scheduleSyncSoon();
  return at;
}

/** Мягкое удаление: запись скрывается из UI, но остаётся для будущего синка.
 *  Какую правку удалили, строка помнит (prior): «Удалить навсегда» не должно
 *  стереть на другом устройстве ту, которой здесь не видели. */
export async function remove<T extends BaseEntity>(
  table: Table<T, string>,
  id: string,
): Promise<void> {
  const at = now();
  await table.update(id, (row: T) => void Object.assign(row, { deletedAt: at, updatedAt: at, prior: { at, was: writtenAt(row) } }));
  scheduleSyncSoon();
}

/** Отмена мягкого удаления — кнопка «Вернуть» в плашке после удаления. */
export async function restore<T extends BaseEntity>(
  table: Table<T, string>,
  id: string,
): Promise<void> {
  if (isPurged(await table.get(id))) return; // возвращать нечего
  await table.update(id, { deletedAt: null, updatedAt: now() } as unknown as UpdateSpec<T>);
  scheduleSyncSoon();
}

/** Удалить навсегда: содержимое и файлы стираются здесь, а пустые строки
 *  (db/purge.ts) уносят удаление на остальные устройства. Одной транзакцией:
 *  обрыв посередине не оставит ни записи без файлов, ни файлов без записи, а
 *  корзина из сотен записей не перерисовывает экран на каждой.
 *
 *  deletedAt — та, что человек видел в корзине: пока он отвечал на вопрос,
 *  запись могли восстановить, и живую стирать нельзя. */
export async function purge(items: ReadonlyArray<{ table: PurgeTable; id: string; deletedAt: string }>): Promise<void> {
  const used = new Set(items.map((i) => i.table));
  const parts = PARTS.filter((p) => used.has(p.of));
  await db.transaction('rw', [...used, ...parts.map((p) => p.table), 'sync'], async () => {
    const sent: NonNullable<SyncConfig['resend']> = [];
    for (const { table, id, deletedAt } of items) {
      const row = await db.table<BaseEntity>(table).get(id);
      if (row?.deletedAt !== deletedAt || isPurged(row)) continue;
      let seen = row.updatedAt;
      const files: string[] = [];
      for (const p of parts) {
        if (p.of !== table) continue;
        const own = db.table<BaseEntity>(p.table).where(p.key).equals(id);
        await own.each((r) => {
          if (r.updatedAt > seen) seen = r.updatedAt;
          if (partKind(r) === 'file') files.push(r.id);
        });
        await own.delete();
      }
      const blank = blankOf(table, row, t('Удалено навсегда'), seen, files);
      await db.table(table).put(blank);
      sent.push({ table, id, at: blank.updatedAt });
    }
    await resendLater(sent);
  });
  scheduleSyncSoon();
}

/** Файлы и отметки удалённого навсегда, которые оставила прежняя версия: пустую
 *  строку она приняла как обычную, а о том, что под ней, не знала. */
export async function dropPurgedParts(): Promise<void> {
  for (const p of PARTS) {
    await db.transaction('rw', p.of, p.table, async () => {
      for (const row of await db.table<BaseEntity>(p.of).filter(isPurged).toArray()) {
        await db.table<BaseEntity>(p.table).where(p.key).equals(row.id).and((r) => r.updatedAt <= row.updatedAt).delete();
      }
    });
  }
}

/** Фильтр живых записей — применять после каждого чтения списком. */
export function alive<T extends BaseEntity>(rows: T[]): T[] {
  return rows.filter((r) => !r.deletedAt);
}
