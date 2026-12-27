import type { Table, UpdateSpec } from 'dexie';
import type { BaseEntity } from './types';
import { db } from './db';
import { blankOf, isPurged, PARTS, type PurgeTable } from './purge';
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

/** Мягкое удаление: запись скрывается из UI, но остаётся для будущего синка. */
export async function remove<T extends BaseEntity>(
  table: Table<T, string>,
  id: string,
): Promise<void> {
  await table.update(id, { deletedAt: now(), updatedAt: now() } as unknown as UpdateSpec<T>);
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

/** Удалить навсегда: содержимое и файлы стираются здесь, а пустая строка
 *  (db/purge.ts) уносит удаление на остальные устройства. Одной транзакцией:
 *  обрыв посередине не оставит ни записи без файлов, ни файлов без записи.
 *
 *  deletedAt — та, что человек видел в корзине: пока он отвечал на вопрос,
 *  запись могли восстановить, и живую стирать нельзя. */
export async function purge(table: PurgeTable, id: string, deletedAt: string): Promise<void> {
  const parts = PARTS.filter((p) => p.of === table);
  await db.transaction('rw', [table, ...parts.map((p) => p.table), 'sync'], async () => {
    const row = await db.table<BaseEntity>(table).get(id);
    if (row?.deletedAt !== deletedAt || isPurged(row)) return;
    let seen = row.updatedAt;
    for (const p of parts) {
      const own = db.table<BaseEntity>(p.table).where(p.key).equals(id);
      await own.each((r) => void (seen = r.updatedAt > seen ? r.updatedAt : seen));
      await own.delete();
    }
    const blank = blankOf(table, row, t('Удалено навсегда'), seen);
    await db.table(table).put(blank);
    const c = await db.sync.get('config');
    if (c) await db.sync.put({ ...c, resend: [...(c.resend ?? []), { table, id, at: blank.updatedAt }] });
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
