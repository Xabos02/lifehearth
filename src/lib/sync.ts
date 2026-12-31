// Движок E2E-синхронизации: pull (получить чужие изменения, расшифровать,
// применить по принципу «новейший побеждает») + push (зашифровать свои свежие
// изменения и отправить). Содержимое шифруется на устройстве; на Worker уходит
// только шифротекст + служебные поля.
//
// Когда запускается: при старте, возврате в приложение, раз в минуту (запасной
// путь), через DEBOUNCE_MS после своей правки, перед уходом в фон и — главное
// — по сигналу сервера о чужой правке (lib/syncLive.ts): чужое появляется
// через секунды, а не на следующем опросе.

import type { IndexableType, Table } from 'dexie';
import { db } from '../db/db';
import { isHollow, isPurged, later, partKind, PARTS, writtenAt } from '../db/purge';
import type { BaseEntity, SyncConfig } from '../db/types';
import {
  encryptJSON,
  decryptJSON,
  generateKey,
  exportKeyRaw,
  importKeyRaw,
  newAccountId,
  randomToken,
  encodePairing,
  decodePairing,
  encodeMeet,
  decodeMeet,
  generateBoxKeyPair,
  exportBoxPublic,
  exportBoxPrivate,
  importBoxPublic,
  importBoxPrivate,
  sealFor,
  openFrom,
  wireId,
  wireIdKey,
  type PairingData,
} from './crypto';
import { t } from './i18n';
import { reconcileIncomingReminder } from './push';
import { getSyncConfig, patchSyncConfig, saveSyncConfig, clearSyncConfig } from './syncState';

// Адрес живёт в lib/workerUrl.ts — одна точка на всё приложение. Отсюда он
// ре-экспортируется, потому что на него уже ссылается клиент AI-прокси
// (lib/ai/aiClient.ts) и ломать его импорт незачем.
export { WORKER_URL } from './workerUrl';
import { WORKER_URL } from './workerUrl';
import { hasConsent } from './consent';
const PUSH_CHUNK = 200;
// Потолок пачки по объёму — по той же причине, что и на приёме: двести кусков
// вложений в одном теле запроса это сто мегабайт, которые не уйдут никогда.
const PUSH_MAX_BYTES = 3 * 1024 * 1024;
// Потолок ОДНОЙ записи. На сервере шифротекст ложится в колонку D1, а там
// значение не больше 2 МБ. Запись крупнее сервер не примет никогда: пачка
// падает целиком, клиент роняет цикл, курсор не двигается — и на следующем
// круге всё повторяется. Синхронизация встаёт насовсем, причём молча.
//
// Сейчас так может выйти у задачи: фотографии лежат прямо в её строке, и
// десяток снимков перерастает лимит. Пока снимки не переехали в отдельную
// таблицу чанками, такую запись просто не отправляем: она остаётся на
// устройстве, а обмен продолжает работать. Про пропуск честно сообщаем.
const RECORD_MAX_BYTES = 1_600_000;
/** Примет ли сервер запись: длина её шифротекста (crypto.ts, encryptJSON) — это
 *  base64 от JSON и 28 байт вектора с меткой. */
export function fitsServer(row: object): boolean {
  const bytes = new TextEncoder().encode(JSON.stringify(row)).length;
  return Math.ceil(((bytes + 28) * 4) / 3) <= RECORD_MAX_BYTES;
}
// Потолок тела для fetch с keepalive: браузер даёт 64 КиБ на все такие
// запросы разом, больше — отказ ещё до отправки.
const KEEPALIVE_MAX_BYTES = 60_000;
/** Записи, применённые с сервера и ещё не вышедшие из окна отправки:
 *  «аккаунт:таблица:id» → updatedAt. См. push (эхо). Аккаунт — потому что
 *  принятого из прежнего в новом ещё нет. В памяти: после перезагрузки
 *  одно лишнее эхо безвредно — сервер его отвергнет. */
const remoteApplied = new Map<string, string>();

// Таблицы, которые синхронизируются. settings (device-local) и sync (секреты)
// сюда НЕ входят намеренно. Включены legacy habits/metrics (пустые) — безвредно.
const SYNCED_TABLES = [
  'projects',
  'tasks',
  'goals',
  'habits',
  'habitLogs',
  'notes',
  'noteFiles',
  'noteFolders',
  'learningItems',
  'learningLogs',
  'learningParts',
  'expenseItems',
  'savingsGoals',
  'savingsDeposits',
  'energyItems',
  'energyLogs',
  'placeItems',
  'metrics',
  'metricLogs',
  'reminderSections',
  'reminderItems',
  'taskPhotos',
  'taskFiles',
  'workouts',
  'exerciseDefs',
  'workoutTemplates',
] as const;
type SyncedTable = (typeof SYNCED_TABLES)[number];
const isSynced = (t: string): t is SyncedTable => (SYNCED_TABLES as readonly string[]).includes(t);

// Непрозрачные id на проводе (задача 35). У этих таблиц id выведен из
// содержимого — 'health:ferritin:2026-09-25', хеш снимка, id семьи, — и сервер
// видел, какие анализы и когда. Они едут под НОВЫМИ именами с id = HMAC
// (crypto.ts, wireId). Новые имена — не для красоты: бандл 1.40 незнакомую
// таблицу пропускает до расшифровки, а знакомую с чужим id искал бы по нему
// локально (table.get(r.id)), не находил бы — и затирал более свежую строку.
// Локальные id не меняются; принятая запись пишется по id из шифротекста.
// Открытые строки прежних версий переносит сервер (renamePlain, /sync/rename).
const WIRE = new Map<string, string>([
  ['metrics', 'metrics2'],
  ['metricLogs', 'metricLogs2'],
  ['taskPhotos', 'taskPhotos2'],
  ['familyShare', 'familyShare2'],
]);
const FROM_WIRE = new Map([...WIRE].map(([local, wire]) => [wire, local]));
/** Выравнивание шифротекста непрозрачных таблиц: длина замера иначе выдаёт анализ. */
const WIRE_PAD = 512;
/** Таблица и id на провод: непрозрачные для WIRE, остальные как есть. */
async function wireOf(k: CryptoKey, table: string, id: string): Promise<{ table: string; id: string }> {
  const opaque = WIRE.get(table);
  return opaque ? { table: opaque, id: await wireId(k, table, id) } : { table, id };
}

interface RemoteRecord {
  table: string;
  id: string;
  updatedAt: string;
  deletedAt: string | null;
  ciphertext: string;
  /** Номер прихода на сервер; нет — сервер старше этого поля. */
  seq?: number;
}

type Row = Record<string, unknown> & Pick<BaseEntity, 'id' | 'updatedAt' | 'deletedAt' | 'purgedAt' | 'prior'>;

// Полезная нагрузка записи familyShare: семейное подключение, реплицируемое
// между устройствами ОДНОГО аккаунта. Ключ семьи — в сыром base64url виде,
// но только внутри шифротекста аккаунтного ключа.
interface FamilySharePayload {
  familyId: string;
  familyToken: string;
  keyRaw: string;
  familyName: string;
  selfMemberId: string;
  joinedAt: string;
  enabled: boolean;
  updatedAt: string;
  // Всё, что связано с исключением участников. Без этого второе устройство
  // после смены ключа группы читало бы старую переписку, но не новую, а с
  // потерей ownerSecret владелец перестал бы быть владельцем.
  keyEpoch?: number;
  keysRaw?: Record<string, string>;
  boxPub?: string;
  boxPriv?: string;
  boxVerifiedAt?: string;
  ownerSecret?: string;
  ownerMemberId?: string;
  // Чат заведён как личный: без пометки на втором устройстве он, единственный
  // у человека, показался бы «Группой».
  pair?: boolean;
}

/** Связка ключей из сырых значений синка. Общая для «группы ещё нет» и
 *  «группа есть, ключ сменился» — оба пути раскладывают её одинаково. */
async function keyRingFrom(p: FamilySharePayload, current: CryptoKey): Promise<Record<string, CryptoKey>> {
  const ring: Record<string, CryptoKey> = {};
  for (const [e, raw] of Object.entries(p.keysRaw ?? {})) ring[e] = await importKeyRaw(raw);
  ring[String(p.keyEpoch ?? 0)] = current;
  return ring;
}

/** Применять ли удалённую правку: если локальной нет или удалённая новее (LWW). */
export function shouldApply(localUpdatedAt: string | undefined, remoteUpdatedAt: string): boolean {
  return !localUpdatedAt || remoteUpdatedAt > localUpdatedAt;
}

export function authHeaders(c: SyncConfig): Record<string, string> {
  return {
    'X-Account': c.accountId,
    Authorization: `Bearer ${c.authToken}`,
    'Content-Type': 'application/json',
  };
}

// Имя устройства для сервера: по нему сервер не отдаёт устройству его же
// записи и не будит его же сокет. Едет в строке запроса и в теле, а НЕ
// заголовком: новый заголовок — новый preflight, и приложение, обновившееся
// раньше сервера, ломалось бы целиком вместо того, чтобы работать по-старому.
//
// Выдаётся один раз и живёт с конфигом. Первый обмен после обновления зовёт
// это сразу из двух мест (круг обмена и живое соединение) — выдача общая,
// иначе у устройства оказалось бы два имени.
let deviceIdInFlight: Promise<string> | null = null;
let knownDeviceId = '';

export async function ensureDeviceId(c: SyncConfig): Promise<SyncConfig> {
  if (c.deviceId) {
    knownDeviceId = c.deviceId;
    return c;
  }
  deviceIdInFlight ??= (async () => {
    const fresh = await getSyncConfig();
    if (fresh?.deviceId) return fresh.deviceId;
    const deviceId = randomToken(12);
    await patchSyncConfig({ deviceId });
    return deviceId;
  })();
  try {
    const deviceId = await deviceIdInFlight;
    knownDeviceId = deviceId;
    return { ...c, deviceId };
  } finally {
    deviceIdInFlight = null;
  }
}

/** Имя этого устройства, каким его знает сервер, — для фильтра сигналов о
 *  своих же правках. Пусто до первого обмена. */
export function currentDeviceId(): string {
  return knownDeviceId;
}

/** Сколько ждать сервер, пока от него ничего не приходит. */
const SILENCE_MS = 60_000;
/** Самая медленная сеть, на которую рассчитана отправка: 4 байта в
 *  миллисекунду, 32 кбит/с. */
const SLOWEST_UPLOAD = 4;

/** Запрос обмена со сроком ожидания. Без него запрос, повисший на заглохшей
 *  сети, держал замок running, и обмен стоял до перезапуска приложения.
 *
 *  Срок — на тишину, а не на весь ответ: страница истории весит до трёх
 *  мегабайт, и общий срок рвал бы первую загрузку на медленной сети каждый раз
 *  на том же месте. Пока данные идут, ждём сколько нужно. Хода отправки не
 *  видно, поэтому на тело время добавлено по самой медленной сети. */
async function syncFetch(url: string, init: RequestInit & { body?: string }): Promise<Response> {
  const ctl = new AbortController();
  const wait = (ms: number) =>
    setTimeout(() => ctl.abort(new DOMException('сервер молчит', 'TimeoutError')), ms);
  let timer = wait(SILENCE_MS + (init.body?.length ?? 0) / SLOWEST_UPLOAD);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    const reader = res.body?.getReader();
    const parts: Uint8Array<ArrayBuffer>[] = [];
    while (reader) {
      clearTimeout(timer);
      timer = wait(SILENCE_MS);
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
    return new Response(parts.length ? new Blob(parts) : null, { status: res.status });
  } finally {
    clearTimeout(timer);
  }
}

// === PULL ===

/**
 * Сбой ОТНОСИТСЯ К САМОЙ ЗАПИСИ (её можно пропустить и идти дальше), а не к
 * хранилищу? Битый шифротекст, не-JSON внутри, испорченный base64 — запись
 * «ядовитая», следующие к ней отношения не имеют. А вот QuotaExceededError,
 * DatabaseClosedError и прочие сбои IndexedDB означают, что не применится
 * НИЧЕГО: их надо пробросить, чтобы цикл упал и курсор не уехал вперёд по
 * записям, которые на самом деле не записаны.
 */
function isPoisonRecord(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name ?? '';
  return name === 'OperationError' || name === 'SyntaxError' || name === 'InvalidCharacterError' || name === 'DataError';
}

/**
 * Конфликты по уникальным индексам.
 *
 * У части таблиц есть уникальные индексы: &[habitId+date] у отметок привычек,
 * &date у отметок энергии — они держат правило «одна отметка в день» на уровне
 * базы. При этом id генерируются случайно на каждом устройстве. Отметил
 * привычку (или уровень энергии) за один день на маке и на телефоне до
 * обмена — получаются две строки с разными id и одинаковым ключом, и put
 * входящей падает с ConstraintError.
 *
 * А ConstraintError не считается «ядовитой записью», значит pullPage бросает
 * его дальше и курсор lastPullSeq не двигается. Синхронизация встаёт НАВСЕГДА и
 * молча — вместе с задачами, заметками, целями и финансами. Именно так и было
 * с energyLogs: разрешение конфликта написали под habitLogs поимённо, а вторую
 * таблицу с уникальным индексом просто забыли.
 *
 * Поэтому идём не по списку таблиц, а по схеме: спрашиваем у Dexie, какие
 * индексы объявлены уникальными, и разрешаем каждый по LWW — как везде в
 * синке. Новая таблица с уникальным индексом попадает сюда сама, без правок.
 *
 * Возвращает false, если побеждает локальная запись и писать не нужно.
 */
async function resolveUniqueConflicts(table: Table<Row>, obj: Row): Promise<boolean> {
  for (const idx of table.schema.indexes) {
    if (!idx.unique) continue;
    const keys = Array.isArray(idx.keyPath) ? idx.keyPath : [idx.keyPath as string];
    const values = keys.map((k) => obj[k]);
    // Пустое значение в ключе индекса не индексируется — конфликтовать нечему.
    if (values.some((v) => v === undefined || v === null || v === '')) continue;
    const dup = await table
      .where(idx.name)
      .equals(idx.compound ? (values as IndexableType) : (values[0] as IndexableType))
      .first();
    if (!dup || dup.id === obj.id) continue;
    if (obj.updatedAt > (dup.updatedAt ?? '')) {
      await table.delete(dup.id); // входящая свежее — снимаем локальный дубль
      continue;
    }
    return false; // локальная запись свежее — входящую игнорируем
  }
  return true;
}

/** Применить входящее семейное подключение. true — если что-то записано.
 *  (Остальные таблицы пишутся пачкой в pullPage.) */
async function applyFamilyShare(c: SyncConfig, ciphertext: string, seen: boolean): Promise<boolean> {
  // Семейное подключение с другого МОЕГО устройства: восстанавливаем конфиг
  // (ключ/токен зашифрованы аккаунтным ключом). Курсоры чтения — свои,
  // с нуля: бэкфилл комнаты доберёт историю. FamilyRunner увидит новую
  // группу через liveQuery и сам поднимет соединение.
  {
    const p = await decryptJSON<FamilySharePayload>(c.key, ciphertext);
    const local = await db.family.get(p.familyId);
    const key = await importKeyRaw(p.keyRaw);
    if (!local) {
      // Выход стирает группу только здесь, её запись на сервере остаётся, и
      // чтение с нуля (обновление, «Перечитать всё») завело бы её назад.
      // Есть пометка о выходе — заводим, только если в группу вступили после
      // него (с другого своего устройства). Пометки нет (выход до 1.41) —
      // не заводим то, что это устройство уже получало: раз группы нет,
      // из неё вышли. Цена: группа, в которую вступили на обновлённом
      // устройстве, пока это было на 1.40, сама не придёт — только по
      // приглашению.
      const leftAt = (await db.settings.get('app'))?.leftFamilies?.[p.familyId];
      if (leftAt ? p.joinedAt <= leftAt : seen) return false;
      await db.family.put({
        id: p.familyId,
        familyId: p.familyId,
        familyToken: p.familyToken,
        familyKey: key,
        familyName: p.familyName,
        selfMemberId: p.selfMemberId,
        lastSeq: 0,
        lastReadSeq: 0,
        enabled: p.enabled,
        joinedAt: p.joinedAt,
        updatedAt: p.updatedAt,
        keyEpoch: p.keyEpoch ?? 0,
        keyRing: await keyRingFrom(p, key),
        boxPub: p.boxPub,
        boxPriv: p.boxPriv,
        boxVerifiedAt: p.boxVerifiedAt,
        ownerSecret: p.ownerSecret,
        ownerMemberId: p.ownerMemberId,
        ...(p.pair ? { pair: true } : {}),
      });
      return true;
    }
    // Пара, которую сервер подтвердил на другом моём устройстве, побеждает
    // свою неподтверждённую — чей бы конфиг ни был новее. Иначе устройство с
    // разошедшейся парой осталось бы снаружи: сервер держит за участником
    // первый зарегистрированный ключ и на чужую пару задачу не откроет.
    // Подтверждённую свою не трогаем: она и есть закреплённая. Пометка «сервер
    // не признал» (unverifiedAt) снимается: с этой парой тикет дадут, и
    // FamilyRunner переподключит группу.
    let adopted = false;
    if (p.boxVerifiedAt && p.boxPub && p.boxPriv && !local.boxVerifiedAt && p.boxPub !== local.boxPub) {
      await db.family.update(p.familyId, { boxPub: p.boxPub, boxPriv: p.boxPriv, boxVerifiedAt: p.boxVerifiedAt, unverifiedAt: undefined });
      adopted = true;
    }
    // Пометка «личный» только ставится, никогда не снимается, и мимо «новейший
    // побеждает»: копия, заведённая версией до 1.79 (тот же конфиг без
    // пометки), иначе осталась бы «Группой» навсегда. updatedAt не трогаем —
    // запись не уезжает эхом обратно.
    if (p.pair && !local.pair) {
      await db.family.update(p.familyId, { pair: true });
      adopted = true;
    }
    if (shouldApply(local.updatedAt, p.updatedAt)) {
      await db.family.update(p.familyId, {
        familyToken: p.familyToken,
        familyName: p.familyName,
        enabled: p.enabled,
        updatedAt: p.updatedAt,
        // Ключ забираем, только если пришла эпоха новее: два устройства
        // одного человека могут разойтись, и откат на прежний ключ сделал бы
        // свежую переписку нечитаемой.
        ...((p.keyEpoch ?? 0) > (local.keyEpoch ?? 0)
          ? { familyKey: key, keyEpoch: p.keyEpoch ?? 0, keyRing: { ...(local.keyRing ?? {}), ...(await keyRingFrom(p, key)) } }
          : {}),
        ...(local.ownerSecret ? {} : { ownerSecret: p.ownerSecret }),
        ...(local.ownerMemberId ? {} : { ownerMemberId: p.ownerMemberId }),
      });
      return true;
    }
    return adopted;
  }
}

/** Сейчас, но позже данной версии: часы устройства могли отстать. */
function nowAfter(at: string): string {
  const now = new Date().toISOString();
  return now > at ? now : later(at);
}

/** Пришло «удалено навсегда», а здесь есть чего терять: правка или файл,
 *  которых удаливший не видел. Что он видел, говорит сама пустая строка (prior).
 *  По отправленному не понять: старую правку сервер отвергает молча, а принятое
 *  с него после перезапуска выглядит своим неотправленным.
 *
 *  Лежит в корзине и здесь — правку удалили вместе с записью, а приложенный без
 *  связи файл — нет: корзина новее только по времени.
 *
 *  Не ответит и она — в корзину клала прежняя версия (какую правку, неизвестно),
 *  здешняя правка старше удалённой, речь об отметке, — бережём то, чего не видел
 *  сервер. Сколько своего отправлено, у только что подключённого устройства не
 *  узнать — тогда верим удалению, иначе старый телефон воскресил бы всё стёртое. */
async function hasUnseen(c: SyncConfig, name: string, local: Row | undefined, purged: Row): Promise<boolean> {
  const sent = c.lastPushAt || c.sentTo;
  const unsent = (table: string, r: Row) =>
    (Boolean(sent) && r.updatedAt >= sent! && remoteApplied.get(`${c.accountId}:${table}:${r.id}`) !== r.updatedAt) ||
    Boolean(c.oversized?.some((m) => m.id === r.id && m.at === r.updatedAt));
  const seen = purged.prior?.at === purged.deletedAt ? purged.prior : undefined;
  const files = purged.prior?.files ?? [];
  if (local && !local.deletedAt) {
    const at = writtenAt(local);
    if (seen && at >= seen.was ? at > seen.was : unsent(name, local)) return true;
  }
  for (const p of PARTS) {
    if (p.of !== name) continue;
    const held = await db
      .table<Row>(p.table)
      .where(p.key)
      .equals(purged.id)
      .filter((r) => {
        const kind = partKind(r);
        if (r.deletedAt || kind === 'photo' || (kind === 'mark' && local?.deletedAt)) return false;
        return r.updatedAt > purged.updatedAt || (kind === 'file' ? !files.includes(r.id) : unsent(p.table, r));
      })
      .first();
    if (held) return true;
  }
  return false;
}

async function pullPage(
  c: SyncConfig,
  after: number,
): Promise<{ applied: number; skipped: number; nextAfter: number; hasMore: boolean; plainIds: boolean }> {
  const device = c.deviceId ? `&device=${encodeURIComponent(c.deviceId)}` : '';
  // Прежний курсор по времени едет рядом с новым — для сервера, который ещё
  // не обновился (или откатился): он читает только since. Без него такой
  // сервер отдавал бы всю историю на каждом опросе, пока не выкатится.
  const since = `&since=${encodeURIComponent(c.lastPullAt ?? '')}`;
  const res = await syncFetch(`${WORKER_URL}/sync/pull?after=${after}${device}${since}`, {
    headers: authHeaders(c),
  });
  if (!res.ok) throw new Error(`pull ${res.status}`);
  const data = (await res.json()) as {
    records: RemoteRecord[];
    hasMore: boolean;
    nextAfter?: number;
    nextSince?: string;
    plainIds?: boolean;
  };
  let applied = 0;
  let skipped = 0;

  // Расшифровка — ВНЕ транзакции, запись — в ОДНОЙ.
  //
  // Раньше каждая запись применялась сама по себе, и каждая будила подписки
  // экранов. Страница — это до пятисот записей: после релиза, добавившего
  // таблицу в обмен, приложение перечитывает всю историю и получает сотни
  // перерисовок подряд. На телефоне это выглядит как зависший экран.
  //
  // Транзакция Dexie не переживает ожидания не-Dexie операций, а расшифровка
  // как раз такая. Поэтому сначала разбираем всю страницу, потом пишем пачкой —
  // тот же приём, что в семейном чате (family/familyChat.ts, applyBatch).
  const decoded: { name: SyncedTable; obj: Row }[] = [];
  // До этого номера устройство уже читало (c — снимок до перемотки). Первый
  // круг 1.41 — по курсору 1.40: непрозрачные записи он пропускал, но
  // семейные тогда шли открыто.
  const seenSeq = c.opaquePullSeq ?? c.lastPullSeq ?? 0;
  for (const r of data.records) {
    // Непрозрачная таблица (*2, задача 35) — это та же локальная таблица.
    const name = FROM_WIRE.get(r.table) ?? r.table;
    // Записи семейных подключений применяются особо (импорт ключей — тоже
    // ожидание не-Dexie), поэтому идут прежним путём, по одной.
    if (name === 'familyShare') {
      try {
        if (await applyFamilyShare(c, r.ciphertext, (r.seq ?? Infinity) <= seenSeq)) applied++;
      } catch (e) {
        if (!isPoisonRecord(e)) throw e;
        skipped++;
        console.warn(`sync: пропущена запись ${r.table}/${r.id}`, e);
      }
      continue;
    }
    if (!isSynced(name)) continue; // незнакомая таблица — пропускаем
    // Сбой на ОДНОЙ «ядовитой» записи (битый шифротекст, не-JSON внутри) не
    // должен ронять весь цикл: иначе курсор lastPullSeq не сдвинется и синк
    // встанет навсегда — перестанут приходить и задачи, и заметки, и семья.
    try {
      decoded.push({ name, obj: await decryptJSON<Row>(c.key, r.ciphertext) });
    } catch (e) {
      if (!isPoisonRecord(e)) throw e;
      skipped++;
      console.warn(`sync: пропущена запись ${r.table}/${r.id}`, e);
    }
  }

  // Задачи, пришедшие с другого устройства, — их напоминание сводится после
  // транзакции: внутри неё сетевой запрос оборвал бы транзакцию Dexie.
  const taskChanges: { before: Row | undefined; after: Row }[] = [];
  let weightIn = false;
  if (decoded.length) {
    const names = new Set<string>(decoded.map((d) => d.name));
    for (const p of PARTS) if (names.has(p.of) || names.has(p.table)) names.add(p.of).add(p.table);
    names.add('sync');
    // Сбой ХРАНИЛИЩА пропускать нельзя: там не применится ничего, и сдвинутый
    // курсор увёл бы за собой записи, которые не записаны. Поэтому ошибка
    // транзакции летит наружу, как и раньше.
    await db.transaction('rw', [...names], async () => {
      // Записи этой страницы, которые здесь удалены навсегда: их файлы и
      // отметки сервер отдаёт по-прежнему, а возвращать их нельзя.
      const gone = new Map<string, Row>();
      let reread = false;
      const resend: NonNullable<SyncConfig['resend']> = [];
      /** Записать со своим временем и отправить поимённо: оно раньше окна отправки. */
      const keep = async (name: string, row: Row, at: string) => {
        await db.table<Row>(name).put({ ...row, updatedAt: at, prior: { at, was: writtenAt(row) } });
        resend.push({ table: name, id: row.id, at });
      };
      /** Это удаление отсюда ещё не ушло — на сервере запись цела. */
      const unsentPurge = async (purged: Row) =>
        Boolean((await getSyncConfig())?.resend?.some((m) => m.id === purged.id && m.at === purged.updatedAt));
      // Файл приложили уже после удаления — на устройстве, которое о нём не
      // знало. Стирать его нельзя, а без записи его не увидеть: пустая строка
      // снова живая. Время — сразу за удалением, а не «сейчас»: запись с
      // содержимым, если она у кого-то цела, должна оказаться новее. Пометка
      // остаётся: по ней там и узнают, что эта — пустая (isHollow).
      const revive = async (name: string, purged: Row) => {
        gone.delete(`${name}:${purged.id}`);
        // Пустую убираем, чтобы она не легла поверх целой, и читаем целую.
        if (await unsentPurge(purged)) {
          await db.table(name).delete(purged.id);
          reread = true;
          return;
        }
        await keep(name, { ...purged, deletedAt: null }, later(purged.updatedAt));
      };
      for (const p of PARTS) {
        const ids = new Set(decoded.map((d) => (d.name === p.table ? d.obj[p.key] : undefined)));
        for (const id of ids) {
          const of = typeof id === 'string' && (await db.table<Row>(p.of).get(id));
          if (of && isPurged(of)) gone.set(`${p.of}:${of.id}`, of);
        }
      }
      for (const { name, obj } of decoded) {
        const table = db.table<Row>(name);
        const part = PARTS.find((p) => p.table === name);
        const owner = part && gone.get(`${part.of}:${String(obj[part.key])}`);
        if (owner) {
          const kind = partKind(obj);
          if (obj.deletedAt || obj.updatedAt <= owner.updatedAt || kind === 'photo') continue;
          // Запоздалая отметка — не файл: пустую запись ради неё не заводим. Цела
          // запись там, где отметили, — придёт она, и отметки дочитаются.
          if (kind === 'mark' && !(await unsentPurge(owner))) continue;
          await revive(part.of, owner);
          reread = true;
        }
        // По id из ШИФРОТЕКСТА, а не с провода: у непрозрачных таблиц на
        // проводе HMAC, и поиск по нему не нашёл бы локальную строку — тогда
        // «новейший побеждает» не сработал бы, и входящая затёрла бы свежую.
        const local = await table.get(obj.id);
        // Здесь запись цела, а пришла возвращённая после удаления: пустая или с
        // правкой старше здешней. Вернётся всем она, а не пришедшая. Вместо пустой —
        // и та, что лежит здесь в корзине: содержимое больше нигде могло не уцелеть.
        const older = local && writtenAt(obj) < writtenAt(local);
        if (local && !local.purgedAt && !obj.deletedAt && obj.updatedAt >= local.updatedAt && ((older && !local.deletedAt) || isHollow(obj))) {
          const kept = { ...local, deletedAt: null };
          await keep(name, kept, later(obj.updatedAt));
          if (name === 'tasks') taskChanges.push({ before: undefined, after: kept });
          continue;
        }
        // Время равно, а правки разные — вернули оба, и сервер взял более позднюю.
        const tie = local?.updatedAt === obj.updatedAt && writtenAt(obj) > writtenAt(local);
        if (!tie && !shouldApply(local?.updatedAt, obj.updatedAt)) continue;
        if (!(await resolveUniqueConflicts(table, obj))) continue;
        // Пустой кусок файла: так удаление дойдёт и до сервера в следующем
        // выпуске. Запись здесь цела — цел и файл, с новым временем он вернётся всем.
        if (part && isPurged(obj) && local && !local.deletedAt && (await db.table(part.of).get(String(obj[part.key])))) {
          await table.put({ ...local, updatedAt: nowAfter(obj.updatedAt) });
          continue;
        }
        const parts = PARTS.filter((p) => p.of === name);
        if (isPurged(obj)) {
          if (await hasUnseen(c, name, local, obj)) {
            // Время — за удалением, и запись вернётся всем. Не «сейчас»: иначе она
            // затёрла бы правку, которую после удаления сделали на третьем
            // устройстве. Двойка — чтобы быть новее пустой ожившей (revive). Живой —
            // и та, что лежит здесь в корзине: иначе ту же правку затёрла бы корзина.
            if (local && !isPurged(local)) {
              const kept = { ...local, deletedAt: null };
              await keep(name, kept, later(later(obj.updatedAt)));
              if (name === 'tasks') taskChanges.push({ before: undefined, after: kept });
              // Файл мог и не уйти: часы переводили. Не дойдёт он — удалить запись смогут только здесь.
              const missed = (r: Row) => partKind(r) === 'file' && !obj.prior?.files?.includes(r.id);
              for (const p of parts) {
                const rows = db.table<Row>(p.table).where(p.key).equals(obj.id).and(missed);
                await rows.each((r) => void resend.push({ table: p.table, id: r.id, at: r.updatedAt }));
              }
            } else {
              await revive(name, obj);
              reread = true; // остальные её файлы здесь уже стёрты
            }
            continue;
          }
          gone.set(`${name}:${obj.id}`, obj);
          for (const p of parts) await db.table(p.table).where(p.key).equals(obj.id).delete();
        } else {
          // Ожила: её файлы здесь стёрты, а сервер второй раз их не отдаст. Пометка
          // есть и у той, в которую здесь уже записали, но ещё не отправили.
          if (local?.purgedAt && !isHollow(local) && parts.length) reread = true;
          gone.delete(`${name}:${obj.id}`);
          if (!isHollow(obj)) delete obj.purgedAt;
        }
        // Пишем НАПРЯМУЮ (минуя repo) — сохраняем серверный updatedAt, иначе
        // синк зациклится (repo проставил бы новый updatedAt).
        await table.put(obj);
        // Эхо — по ЛОКАЛЬНЫМ имени и id: push проверяет по ним же.
        remoteApplied.set(`${c.accountId}:${name}:${obj.id}`, obj.updatedAt);
        applied++;
        // У возвращённой (prior — от keep) напоминание снял удаливший, хотя здесь она
        // выглядит прежней: before пуст, чтобы его поставили заново.
        if (name === 'tasks') taskChanges.push({ before: obj.prior?.at === obj.updatedAt && !obj.deletedAt ? undefined : local, after: obj });
        if (name === 'metricLogs' && obj.metricId === 'health:weight') weightIn = true;
      }
      if (reread) await patchSyncConfig({ reread }, c.accountId);
      if (resend.length) await patchSyncConfig({ resend: [...((await getSyncConfig())?.resend ?? []), ...resend] }, c.accountId);
    });
  }
  for (const { before, after } of taskChanges) {
    void reconcileIncomingReminder(before as never, after as never).catch(() => {});
  }
  // Вес с другого устройства — и в профиль: копию последнего замера там
  // читают «Главная» и ИМТ, а настройки не синхронизируются. Только по весу:
  // по сну или пульсу пересчёт стёр бы вес профиля, заведённый до дневника.
  // Импорт ленивый — как у consent.ts: модуль раздела тянет за собой repo,
  // а тот этот файл. Сбой глушим: замер уже записан, копия догонит со
  // следующей записью веса, а ронять из-за неё обмен нельзя.
  if (weightIn) {
    try {
      await (await import('../features/health/measures')).syncProfileWeight();
    } catch {
      /* профиль догонит дневник со следующей записью веса */
    }
  }

  // Сервер без нового курсора (ещё не обновился) nextAfter не отдаёт — тогда
  // по seq стоим на месте, а двигаем прежний курсор по времени: он ответил
  // по-старому, и ходить к нему надо по-старому, пока не обновится.
  const legacy = typeof data.nextAfter !== 'number' || !Number.isFinite(data.nextAfter);
  if (legacy && typeof data.nextSince === 'string') {
    await patchSyncConfig({ lastPullAt: data.nextSince }, c.accountId);
    c.lastPullAt = data.nextSince;
    return { applied, skipped, nextAfter: after, hasMore: Boolean(data.hasMore), plainIds: false };
  }
  const nextAfter = legacy ? after : (data.nextAfter as number);
  return { applied, skipped, nextAfter, hasMore: data.hasMore && nextAfter > after, plainIds: data.plainIds === true };
}

/** Курсор pull двигается вперёд, а сервер отдаёт только то, что за ним.
 *  Значит запись, пропущенную как «незнакомая таблица», уже не переспросить:
 *  курсор ушёл вперёд вместе со всей страницей.
 *
 *  Так и терялись данные при обновлении. Второй телефон на старом бандле
 *  получал папки заметок и цели-копилок, не знал таких таблиц, пропускал их
 *  через continue — но курсор всё равно сдвигал. После обновления
 *  приложения эти записи не приходили уже никогда, и причина ниоткуда не
 *  видна: на сервере всё цело, на одном устройстве есть, на другом нет.
 *
 *  Поэтому запоминаем набор таблиц, который знала двигавшая курсор версия.
 *  Появились новые — один раз переспрашиваем всё с начала. Полный ре-pull
 *  безопасен: запись применяется только если она свежее локальной. */
async function rewindIfTablesGrew(c: SyncConfig): Promise<number> {
  const known = c.knownTables;
  const now = [...SYNCED_TABLES];
  if (known && now.every((t) => known.includes(t))) return c.lastPullSeq ?? 0;
  // Поля ещё нет — значит курсор двигала версия ДО этой защиты, и что она
  // умела, мы не знаем. Раз не знаем — считаем, что могли пропустить, и
  // перечитываем. Пропустить этот случай было бы бессмысленно: именно этот
  // релиз и добавляет таблицы, из-за которых всё затевалось.
  //
  // Цена — один полный pull истории аккаунта, единожды. Для личных объёмов
  // это секунды, и он безопасен: запись применяется, только если свежее
  // локальной.
  await patchSyncConfig({ knownTables: now, lastPullSeq: 0 }, c.accountId);
  return 0;
}

/** Сколько курсору позволено обгонять часы устройства, прежде чем считать его
 *  сломанным. Секунды набегают законно — расхождение часов между телефоном и
 *  ноутбуком, задержка сети. Сутки — уже не расхождение. */
const CURSOR_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/** Курсор отправки, уехавший в будущее, чинится сам.
 *
 *  Часы устройства отъехали назад — и новые правки получают штамп МЕНЬШЕ
 *  курсора, то есть не попадают в окно отправки никогда. Молча: ошибки нет,
 *  обмен «успешен», данные просто не уезжают.
 *
 *  Лечение: сбросить курсор и переотправить с начала. Это безопасно — сервер
 *  принимает запись, только если она свежее его копии. Цена — один полный
 *  круг, единожды.
 *
 *  Курсор приёма той же болезнью болел зеркально — пока был меткой времени
 *  с чужих часов. Теперь это порядковый номер, который ставит сервер, и
 *  чинить там нечего. */
export function cursorFromFuture(cursor: string, now: number): boolean {
  if (!cursor) return false;
  // Прежний курсор приёма был составным «updatedAt|id» — разбираем и такой.
  const at = Date.parse(cursor.split('|')[0]);
  return Number.isFinite(at) && at > now + CURSOR_FUTURE_TOLERANCE_MS;
}

/** Курсор приёма — порядковый номер прихода записи на сервер.
 *
 *  Раньше это была метка времени правки, а её ставит устройство-автор по
 *  своим часам. Стоило записи прийти на сервер позже, чем другая, более
 *  свежая по метке, — телефон создал задачу без сети и отправил через час,
 *  часы двух устройств разошлись на секунды, — и для всех, кто ту свежую уже
 *  получил, эта запись становилась невидимой навсегда: сервер честно отвечал
 *  «новее ничего нет». На сервере цела, на одном устройстве есть, на другом
 *  нет. Так задачи, заведённые ночью на телефоне, не доезжали до мака.
 *
 *  Номер ставит сервер в момент прихода: что пришло позже, то и читается
 *  позже, часы устройств ни при чём. */
async function pull(c: SyncConfig): Promise<{ applied: number; skipped: number; plainIds: boolean }> {
  let applied = 0;
  let skipped = 0;
  let plainIds = false;
  // min с opaquePullSeq: бандл 1.40 во второй вкладке двигает общий
  // lastPullSeq, пропуская непрозрачные таблицы как незнакомые, — этот
  // отрезок перечитываем. Поля нет (первый круг 1.41) — с нуля, один раз.
  let after = Math.min(await rewindIfTablesGrew(c), c.opaquePullSeq ?? 0);
  for (;;) {
    const page = await pullPage(c, after);
    applied += page.applied;
    skipped += page.skipped;
    plainIds ||= page.plainIds;
    after = page.nextAfter;
    // Курсор двигаем ПОСТРАНИЧНО, а не после всего цикла. Иначе обрыв на
    // середине (закрыли вкладку, пропала сеть) стирает весь прогресс, и
    // следующий заход начинает с начала. На полном перечитывании истории —
    // а оно случается после каждого релиза, добавившего таблицу в обмен, —
    // телефон может не досидеть до конца НИКОГДА и качать одно и то же.
    //
    // Безопасно по той же причине, что и сам ре-pull: запись применяется,
    // только если свежее локальной, так что повтор ничего не портит.
    await patchSyncConfig({ lastPullSeq: after, opaquePullSeq: after }, c.accountId);
    if (!page.hasMore) break;
  }
  return { applied, skipped, plainIds };
}

// === PUSH ===
// Выборка по индексу updatedAt в окне [lastPushAt, cutoff).
//
// Раньше здесь был полный скан каждой из двадцати таблиц с фильтром в памяти.
// Среди них noteFiles — куски вложений по 400 КиБ — и tasks с фотографиями
// прямо в строке, а запускается отправка через полторы секунды после каждой
// правки: пока пишешь заметку, на каждую паузу поднималась вся база. Индекс
// добавлен в v19.
async function push(c: SyncConfig): Promise<{ pushed: number; oversized: number }> {
  // Курсор снимаем ДО скана и двигаем ровно на него — а НЕ на максимум
  // updatedAt среди найденных строк. Иначе правка, сделанная во время скана в
  // уже прочитанную таблицу, получает штамп МЕНЬШЕ нового курсора и не уедет
  // в облако никогда (фильтр следующего цикла её отбросит). Верхняя граница
  // окна отсекает всё, что записано после снятия курсора, — оно уедет
  // следующим циклом.
  const cutoff = new Date().toISOString();
  // Курсор отправки из будущего — часы устройства отъехали назад. Всё, что
  // человек написал после этого, оказывается «старее» курсора и не уезжает
  // никогда. Отправляем с начала: сервер разберётся по времени правки.
  const from = cursorFromFuture(c.lastPushAt, Date.now()) ? '' : c.lastPushAt;
  if (from !== c.lastPushAt) {
    console.warn(`sync: курсор отправки из будущего (${c.lastPushAt}) — отправляем с начала`);
  }
  // Окно ПОЛУОТКРЫТОЕ: [lastPushAt, cutoff). Верхняя граница строгая, иначе
  // запись, созданная в ту же миллисекунду, что и cutoff, но уже после его
  // снятия, не попадёт ни в это окно (её ещё нет в базе), ни в следующее
  // (фильтр там строго больше cutoff). Нижняя граница включающая — она лишь
  // переотправит одну пограничную запись, что безвредно: на сервере стоит
  // ON CONFLICT ... WHERE excluded.updated_at > records.updated_at.
  const k = await wireIdKey(c.key);
  // Один раз вся история замеров уходит под непрозрачными id с выравниванием
  // (задача 35): открытые строки сервер перенесёт и сам, но с прежней длиной,
  // а по длине видно, какой это анализ. Десятки килобайт, единожды. Снимки
  // (taskPhotos) не переотправляются: в их длине ничего нет, а весят они много.
  const resend = !c.healthResent;
  const fresh: { name: string; row: Row }[] = [];
  for (const name of SYNCED_TABLES) {
    const resendAll = resend && (name === 'metrics' || name === 'metricLogs');
    const lo = resendAll ? '' : from;
    // between(lower, upper, includeLower, includeUpper) — то же полуоткрытое
    // окно, что и раньше, только границы теперь считает база.
    const rows = await db
      .table<Row>(name)
      .where('updatedAt')
      .between(lo, cutoff, true, false)
      .toArray();
    for (const row of rows) {
      // Эхо: запись, только что ПРИНЯТАЯ с сервера, по метке времени попадает
      // в окно отправки (её updatedAt — время чужой правки, а оно позже
      // нашего прошлого круга) и уезжала бы обратно целиком — с фотографиями
      // по сотням килобайт, — чтобы сервер её отверг как не более свежую.
      // Та же строка с той же меткой = та, что пришла; правленная получает
      // новую метку и едет как положено.
      // При переотправке истории эхо не отсекаем: принятое в этом же круге
      // тоже должно уйти выровненным (иначе при пустом lastPushAt — новое
      // устройство, «Перечитать всё» — оно осталось бы с прежней длиной).
      if (!resendAll && remoteApplied.get(`${c.accountId}:${name}:${row.id}`) === row.updatedAt) continue;
      fresh.push({ name, row });
    }
  }
  for (const { name, row } of fresh) {
    // Ожила своей правкой: дописали открытую заметку, сохранили открытую форму.
    if (!row.purgedAt || isPurged(row) || isHollow(row)) continue;
    // Часы отстают — правка оказалась «раньше» удаления, и сервер её отверг бы.
    const at = row.updatedAt;
    if (at < row.purgedAt) row.updatedAt = later(later(row.purgedAt));
    delete row.purgedAt;
    await db.transaction('rw', name, 'sync', async () => {
      await db.table<Row>(name).where('id').equals(row.id).modify((r) => {
        if (isPurged(r)) return;
        delete r.purgedAt;
        if (r.updatedAt === at) r.updatedAt = row.updatedAt;
      });
      if (PARTS.some((p) => p.of === name)) await patchSyncConfig({ reread: true }, c.accountId);
    });
  }
  // Пустые строки удалённого навсегда — поимённо: их время раньше окна. Строку
  // за это время изменили — едет обычным путём, по своему новому времени.
  for (const m of c.resend ?? []) {
    if (m.at >= from && m.at < cutoff) continue; // уже в окне
    const row = isSynced(m.table) && (await db.table<Row>(m.table).get(m.id));
    if (row && row.updatedAt === m.at) fresh.push({ name: m.table, row });
  }
  // Живые куски — раньше записи, которая на них ссылается: оборвись отправка
  // между ними, на другом устройстве заметка стояла бы без своих фото.
  const isChunk = (f: { name: string; row: Row }) => !f.row.deletedAt && CHUNK_TABLES.some((n) => n === f.name);
  fresh.sort((x, y) => Number(isChunk(y)) - Number(isChunk(x)));
  // Шифруем параллельно (Promise.all), а не последовательно await в цикле —
  // не блокирует main-thread при правке задачи с большим набором изменений.
  const out: RemoteRecord[] = await Promise.all(
    fresh.map(async ({ name, row }) => ({
      ...(await wireOf(k, name, row.id)),
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt ?? null,
      ciphertext: await encryptJSON(c.key, row, WIRE.has(name) ? WIRE_PAD : 1),
    })),
  );
  // Семейные подключения — на другие МОИ устройства (ключ семьи внутри
  // шифротекста аккаунтного ключа; серверу, как и всё остальное, не виден).
  //
  // Здесь окно считается в памяти, а не запросом по индексу, как у таблиц выше:
  // у `family` индекса по updatedAt нет, а строк в ней столько же, сколько у
  // человека семейных групп — одна-две. Индекс ради этого не нужен, а вот
  // отбор нужен: без него отправлялись бы все подключения при каждом пуше.
  const famFresh = (await db.family.toArray()).filter(
    (f) => typeof f.updatedAt === 'string' && f.updatedAt >= from && f.updatedAt < cutoff,
  );
  for (const f of famFresh) {
    const keysRaw: Record<string, string> = {};
    for (const [e, k] of Object.entries(f.keyRing ?? {})) keysRaw[e] = await exportKeyRaw(k);
    const payload: FamilySharePayload = {
      familyId: f.familyId,
      familyToken: f.familyToken,
      keyRaw: await exportKeyRaw(f.familyKey),
      familyName: f.familyName,
      selfMemberId: f.selfMemberId,
      joinedAt: f.joinedAt,
      enabled: f.enabled,
      updatedAt: f.updatedAt!,
      keyEpoch: f.keyEpoch ?? 0,
      keysRaw,
      boxPub: f.boxPub,
      boxPriv: f.boxPriv,
      boxVerifiedAt: f.boxVerifiedAt,
      ownerSecret: f.ownerSecret,
      ownerMemberId: f.ownerMemberId,
      ...(f.pair ? { pair: true } : {}),
    };
    out.push({
      ...(await wireOf(k, 'familyShare', f.familyId)),
      updatedAt: f.updatedAt!,
      deletedAt: null,
      ciphertext: await encryptJSON(c.key, payload, WIRE_PAD),
    });
  }
  // Отсев неподъёмных. Считаем по шифротексту — именно он ложится в колонку.
  const sendable = out.filter((r) => r.ciphertext.length <= RECORD_MAX_BYTES);
  const oversized = out.length - sendable.length;
  if (oversized > 0) console.warn(`sync: пропущено записей, слишком больших для сервера: ${oversized}`);
  // Курсор их пройдёт, и следующая отправка о них уже не узнает. Прежние
  // отметки держим, пока запись та же: updatedAt меняют и правка, и удаление, и
  // принятая с сервера версия. Первые в out — те же строки, что в fresh.
  const heavy = fresh
    .filter(({ row }, i) => out[i].ciphertext.length > RECORD_MAX_BYTES && !row.deletedAt)
    .map(({ name, row }) => ({ table: name as string, id: row.id, at: row.updatedAt }));
  for (const m of c.oversized ?? []) {
    if (heavy.some((h) => h.table === m.table && h.id === m.id)) continue;
    if ((await db.table(m.table).where('updatedAt').equals(m.at).primaryKeys()).includes(m.id)) heavy.push(m);
  }

  for (const batch of batchByBytes(sendable)) {
    const body = JSON.stringify({ records: batch, ...(c.deviceId ? { device: c.deviceId } : {}) });
    const res = await syncFetch(`${WORKER_URL}/sync/push`, {
      method: 'POST',
      headers: authHeaders(c),
      body,
      // Отправка перед сворачиванием (см. flushSyncNow): keepalive доносит
      // запрос, даже если страница уже ушла в фон. Браузер держит для таких
      // запросов 64 КиБ на всё — пачку крупнее шлём обычным путём.
      keepalive: body.length < KEEPALIVE_MAX_BYTES,
    });
    if (!res.ok) throw new Error(`push ${res.status}`);
  }
  await db.transaction('rw', db.sync, async () => {
    // Вычёркиваем только то, что видели в начале: удалённое навсегда, пока шла
    // отправка, ждёт следующей.
    const left = (await getSyncConfig())?.resend?.filter((m) => !c.resend?.some((s) => s.id === m.id && s.at === m.at));
    await patchSyncConfig(
      { lastPushAt: cutoff, oversized: heavy, resend: left, ...(resend ? { healthResent: true } : {}) },
      c.accountId,
    );
  });
  // Принятое до этой отсечки в окно отправки больше не попадёт — забываем.
  for (const [key, at] of remoteApplied) if (at < cutoff) remoteApplied.delete(key);
  return { pushed: sendable.length, oversized };
}

/** Куски снимков и файлов — часть задачи или заметки, а не отдельные записи. */
const CHUNK_TABLES: readonly SyncedTable[] = ['noteFiles', 'taskPhotos', 'taskFiles'];

/** Запись, которой нет на сервере, и версия, о которой речь. */
export type Unsent = NonNullable<SyncConfig['oversized']>[number];

/** Какие записи ждут отправки: окно то же, что у push, и принятое с сервера
 *  так же не в счёт. По ключам индекса — сами строки (снимки в них) не читаем. */
export async function unsentRecords(): Promise<Unsent[]> {
  const c = await getSyncConfig();
  if (!c) return [];
  const out: Unsent[] = [];
  for (const table of SYNCED_TABLES) {
    if (CHUNK_TABLES.includes(table)) continue;
    await db
      .table<Row>(table)
      .where('updatedAt')
      .aboveOrEqual(c.lastPushAt)
      .eachKey((key, cursor) => {
        const at = String(key);
        const id = String(cursor.primaryKey);
        if (remoteApplied.get(`${c.accountId}:${table}:${id}`) !== at) out.push({ table, id, at });
      });
  }
  for (const m of c.resend ?? []) {
    if (m.at < c.lastPushAt && !CHUNK_TABLES.some((n) => n === m.table) && !out.some((r) => r.id === m.id)) out.push(m);
  }
  return out;
}

/** Перенести на сервере открытые id прежних версий под непрозрачные (задача 35).
 *
 *  Ключа у сервера нет, поэтому пары «открытый id → HMAC» считает клиент, а
 *  переносит сервер — атомарно, со слиянием по «новейший побеждает»: вслепую
 *  удалять открытые строки нельзя, среди них правки устройств на 1.40, ещё не
 *  дошедшие сюда. Первый запрос — с пустым списком: сервер отвечает, что
 *  осталось. Не бросает: не вышло — перенесём на следующем круге (сервер
 *  повторит plainIds). ponytail: до 20 × 100 строк за круг, остаток — на
 *  следующем; убрать вместе с /sync/rename, когда открытых нет неделями. */
async function renamePlain(c: SyncConfig): Promise<void> {
  const k = await wireIdKey(c.key);
  let rename: { table: string; id: string; to: string }[] = [];
  for (let i = 0; i < 20; i++) {
    const res = await syncFetch(`${WORKER_URL}/sync/rename`, {
      method: 'POST',
      headers: authHeaders(c),
      body: JSON.stringify({ rename }),
    }).catch(() => null);
    if (!res?.ok) return;
    const { ids } = (await res.json().catch(() => ({}))) as { ids?: unknown };
    const todo = (Array.isArray(ids) ? ids : []).filter(
      (x): x is { table: string; id: string } =>
        !!x && typeof x.table === 'string' && WIRE.has(x.table) && typeof x.id === 'string',
    );
    if (!todo.length) return;
    rename = await Promise.all(todo.map(async (x) => ({ ...x, to: await wireId(k, x.table, x.id) })));
  }
}

// === Оркестрация ===
let running = false;
let lastError: string | null = null;
// Просьба прогнать ещё круг, пришедшая ПОКА круг шёл. Раньше такой вызов
// просто выходил по флагу, и правка, сделанная во время обмена (или чужая,
// о которой сообщил сокет), ждала следующего повода — до минуты. Теперь
// текущий круг дорабатывает и сразу идёт на второй.
let rerunRequested = false;
/** Сколько кругов подряд позволено одному вызову — защита от бесконечного
 *  «пока шёл, попросили ещё». Три хватает: правка → круг → чужой сигнал.
 *  Просьба, оставшаяся после третьего (или пришедшая в самом хвосте, когда
 *  круги уже кончились), не теряется — её подхватывает новый вызов. */
const MAX_ROUNDS = 3;
// Полное перечитывание попросили, пока круг шёл: сброшенные курсоры он
// перезаписал бы своими, поэтому сброс повторяется в начале его следующего
// круга (см. requestFullResync).
let resetPending = false;

/** Прочитать историю с начала: имя устройства новое — сервер отдаст всё как
 *  чужое. opaquePullSeq не трогаем: по нему видно, что устройство уже получало
 *  (applyFamilyShare). */
const REREAD = (): Partial<SyncConfig> => ({
  lastPullSeq: 0,
  lastPullAt: '',
  deviceId: randomToken(12),
  reread: undefined,
});

/** То же и на отправку. Поимённый список остаётся, хотя уедет вся база: по нему
 *  видно, какие удаления навсегда сервер ещё не получил (revive в pullPage). */
const FULL_RESET = (c: SyncConfig | undefined): Partial<SyncConfig> => ({
  ...REREAD(),
  opaquePullSeq: 0,
  sentTo: c?.lastPushAt || c?.sentTo,
  lastPushAt: '',
});

/** Перечитать и переотправить всё с начала: восстановление из копии, кнопка
 *  «Перечитать всё заново».
 *
 *  Одних курсоров мало. Сервер не отдаёт устройству его же записи (они у
 *  него есть) — но после восстановления старой копии их как раз нет: всё,
 *  что устройство само создало и удалило после снятия копии, на сервере
 *  помечено его именем и не вернулось бы никогда. Поэтому вместе с курсорами
 *  меняется имя: прежние «свои» записи становятся чужими и приходят, а LWW
 *  защищает от отката того, что свежее.
 *
 *  Идущий круг обмена перезаписал бы сброс своими курсорами — тогда сброс
 *  повторится в начале его следующего круга. */
export async function requestFullResync(): Promise<void> {
  if (running) {
    // Сброс — в начале следующего круга, а не сейчас: сейчас идущий круг
    // подхватил бы пустой курсор отправки и отправил бы всю базу, а
    // следующий круг — ещё раз.
    resetPending = true;
    rerunRequested = true;
    return;
  }
  await patchSyncConfig(FULL_RESET(await getSyncConfig()));
  knownDeviceId = (await getSyncConfig())?.deviceId ?? '';
}

export interface RunSyncOptions {
  /** Сначала отправить, потом получить. Для ухода в фон: на iPhone страница
   *  замирает через секунды, и приём, стоящий перед отправкой, мог бы её
   *  не дождаться. */
  pushFirst?: boolean;
}

/** Один цикл: pull → push. Возвращает null, если синк выключен или уже идёт
 *  (тогда идущий цикл, закончив, прогонит ещё один). */
export async function runSync(opts: RunSyncOptions = {}): Promise<{
  pulled: number;
  pushed: number;
  skipped: number;
  /** Записи, которые сервер не примет никогда: больше лимита колонки. */
  oversized: number;
} | null> {
  // Флаг — СРАЗУ после синхронной проверки, до первого await: если между
  // проверкой и установкой оказывается await-разрыв (раньше здесь стоял
  // getSyncConfig), второй конкурентный вызов (visibilitychange + интервал,
  // дебаунс + ручной запуск) успевает пройти проверку, и два цикла гоняют
  // курсоры lastPullSeq/lastPushAt наперегонки — последний завершившийся молча
  // перезаписывает более ранний.
  if (running) {
    rerunRequested = true;
    return null;
  }
  running = true;
  // Сбрасываем ЗДЕСЬ, до первого await, а не в начале круга: просьба может
  // прийти между этой строкой и стартом круга — и её нельзя стереть.
  rerunRequested = false;
  lastError = null;
  try {
    const first = await getSyncConfig();
    // Без согласия на внешнее — пауза (задача 34). Конфиг не трогаем: снять
    // enabled значило бы показать «Включить синхронизацию», и новый аккаунт
    // встал бы рядом со старым, ключ которого у человека сохранён. Эта строка
    // закрывает все пути обмена: раннер, дебаунс после правок, уход в фон,
    // сигнал сокета, кнопки настроек.
    if (!first || !first.enabled || !hasConsent()) return null;
    const total = { pulled: 0, pushed: 0, skipped: 0, oversized: 0 };
    let c: SyncConfig | undefined = await ensureDeviceId(first);
    for (let round = 0; round < MAX_ROUNDS && c; round++) {
      if (resetPending || c.reread) {
        const reset = resetPending ? FULL_RESET(c) : REREAD();
        resetPending = false;
        await patchSyncConfig(reset);
        c = await getSyncConfig();
        if (!c?.enabled) break;
        knownDeviceId = c.deviceId ?? '';
      }
      let plainIds = false;
      if (opts.pushFirst && round === 0) {
        const sent = await push(c);
        total.pushed += sent.pushed;
        total.oversized = sent.oversized;
        const after = await getSyncConfig(); // курсор push обновился
        const got = after ? await pull(after) : { applied: 0, skipped: 0, plainIds: false };
        total.pulled += got.applied;
        total.skipped += got.skipped;
        plainIds = got.plainIds;
      } else {
        const got = await pull(c);
        const fresh = await getSyncConfig(); // курсор pull обновился
        const sent = fresh ? await push(fresh) : { pushed: 0, oversized: 0 };
        total.pulled += got.applied;
        total.skipped += got.skipped;
        total.pushed += sent.pushed;
        total.oversized = sent.oversized;
        plainIds = got.plainIds;
      }
      // Перенос — ПОСЛЕ приёма и отправки: всё открытое, что сервер отдал,
      // уже применено здесь, а своя история ушла под непрозрачными id.
      if (plainIds) await renamePlain(c).catch(() => {});
      c = await getSyncConfig();
      if (!rerunRequested && !c?.reread) break;
      rerunRequested = false;
      if (!c?.enabled) break;
    }
    await patchSyncConfig({ lastSyncedAt: new Date().toISOString() });
    // Прошлая неудача больше не актуальна — снимаем отметку.
    await clearSyncFailure();
    return total;
  } catch (e) {
    lastError = String(e);
    // Фоновый цикл запускается сам и ошибку никому не показывает: раньше она
    // жила только в переменной модуля и пропадала при перезагрузке. Оставляем
    // след в настройках, чтобы экран синхронизации мог сказать честно.
    await noteSyncFailure(humanReason(e));
    throw e;
  } finally {
    running = false;
    // Просьба, пришедшая в хвосте (между последним кругом и этой строкой) или
    // оставшаяся после MAX_ROUNDS, — новым вызовом, уже вне этого. Раньше
    // флаг здесь просто стирался, и сигнал сокета откатывался к минутному
    // опросу.
    if (rerunRequested) {
      rerunRequested = false;
      setTimeout(() => void runSync().catch(() => {}), 0);
    }
  }
}

/** Причина отказа человеческим языком.
 *
 *  Код ошибки сам по себе ничего не говорит тому, кто открыл экран
 *  синхронизации. А чинится всё по-разному: 401/403 — устройство отвязали или
 *  токен протух, лечится переподключением; отказ сети — ждать связи; 5xx —
 *  сервер, ждать. Раньше всё это выглядело одинаково: «последняя попытка не
 *  удалась». */
export function humanReason(e: unknown): string {
  const s = String(e);
  const code = /\b(pull|push)\s+(\d{3})/.exec(s);
  if (code) {
    const status = Number(code[2]);
    if (status === 401 || status === 403)
      return t('сервер не признал это устройство — подключите его заново');
    if (status === 413) return t('запись не поместилась на сервере');
    if (status >= 500) return t('сервер отвечает ошибкой — попробуйте позже');
    return t('сервер ответил отказом ({status})', { status });
  }
  // «Load failed» и «…offline» — так об обрыве говорит Safari.
  if (/Failed to fetch|Load failed|NetworkError|network|offline|TimeoutError|AbortError/i.test(s)) return t('нет связи с сервером');
  return s.replace(/^Error:\s*/, '');
}

/** Отметить неудачу обмена. Ошибки записи настроек глотаем: если уж и она не
 *  прошла, то показывать всё равно негде, а ронять цикл из-за пометки нельзя. */
async function noteSyncFailure(reason: string): Promise<void> {
  try {
    // update, а не put прочитанной строки (и ниже так же): настройку, сменённую
    // между чтением и записью, put вернул бы назад.
    await db.settings.update('app', { syncFailedAt: new Date().toISOString(), syncFailedReason: reason });
  } catch {
    /* негде отметить — не беда */
  }
}

async function clearSyncFailure(): Promise<void> {
  try {
    const s = await db.settings.get('app');
    if (s?.syncFailedAt) await db.settings.update('app', { syncFailedAt: null, syncFailedReason: null });
  } catch {
    /* негде отметить — не беда */
  }
}

/** Разбить записи на пачки: не длиннее PUSH_CHUNK и не тяжелее
 *  PUSH_MAX_BYTES. Одна запись, которая сама больше потолка, едет в
 *  собственной пачке — иначе она заблокировала бы обмен навсегда. */
export function batchByBytes(rows: RemoteRecord[]): RemoteRecord[][] {
  const out: RemoteRecord[][] = [];
  let cur: RemoteRecord[] = [];
  let bytes = 0;
  for (const r of rows) {
    const size = r.ciphertext.length;
    if (cur.length && (cur.length >= PUSH_CHUNK || bytes + size > PUSH_MAX_BYTES)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(r);
    bytes += size;
  }
  if (cur.length) out.push(cur);
  return out;
}

export function syncRunning(): boolean {
  return running;
}

export function lastSyncError(): string | null {
  return lastError;
}

// Debounce-синк после правок: любая локальная запись через repo дёргает это,
// пачка изменений за DEBOUNCE_MS уходит одним синком. runSync сам выходит,
// если синк выключен, поэтому накладных для не-настроенных пользователей нет.
//
// Пауза короткая: она нужна лишь для того, чтобы серия правок подряд (набор
// текста, перестановка нескольких задач) уехала одной пачкой, а не по одной.
// Дальше сервер сам будит остальные устройства (lib/syncLive.ts), так что
// эта пауза — почти вся задержка между правкой здесь и её появлением там.
const DEBOUNCE_MS = 800;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleSyncSoon(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void runSync().catch(() => {});
  }, DEBOUNCE_MS);
}

/** Отправить накопленное сейчас, не дожидаясь паузы. Зовётся, когда
 *  приложение уходит в фон: на iPhone таймеры свёрнутого приложения не
 *  срабатывают, и правка, сделанная за секунду до блокировки экрана,
 *  оставалась на телефоне до следующего открытия — а другое устройство тем
 *  временем спрашивало, где она. */
export function flushSyncNow(): void {
  if (!debounceTimer) return;
  clearTimeout(debounceTimer);
  debounceTimer = null;
  void runSync({ pushFirst: true }).catch(() => {});
}

// === Жизненный цикл сопряжения ===

/** Создать новый аккаунт синхронизации на этом устройстве (первое устройство). */
export async function createSyncAccount(): Promise<void> {
  const key = await generateKey();
  await saveSyncConfig({
    id: 'config',
    accountId: newAccountId(),
    authToken: randomToken(),
    key,
    enabled: true,
    lastPullSeq: 0,
    lastPullAt: '',
    deviceId: randomToken(12),
    lastPushAt: '',
    lastSyncedAt: '',
  });
  await dropOldAccountMarks();
  await enableCloudBackup();
}

/**
 * Принимающая сторона встречи: ответить своим одноразовым ключом и забрать
 * конверт с секретами аккаунта.
 *
 * Первый ответ побеждает — сервер второго не примет. Это и есть защита от
 * того, кто подсмотрел QR: чтобы влезть, ему нужно успеть ответить раньше
 * настоящего второго устройства, стоя рядом в те же минуты, а не когда-нибудь
 * потом со скриншотом.
 */
async function claimPairing(meet: { pairId: string; pub: string }): Promise<PairingData> {
  const pair = await generateBoxKeyPair();
  const res = await fetch(`${WORKER_URL}/pair/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairId: meet.pairId, pubB: await exportBoxPublic(pair.publicKey) }),
  });
  if (res.status === 409) throw new Error(t('Этот код уже использован. Покажите новый на первом устройстве.'));
  if (res.status === 404) throw new Error(t('Код устарел. Покажите новый на первом устройстве.'));
  if (!res.ok) throw new Error(t('Не удалось подключиться. Проверьте связь и попробуйте снова.'));

  // Ждём, пока первое устройство положит конверт: ему нужно заметить ответ.
  const theirPub = await importBoxPublic(meet.pub);
  for (let i = 0; i < 60; i++) {
    const cl = await fetch(`${WORKER_URL}/pair/claim?pairId=${encodeURIComponent(meet.pairId)}`).catch(() => null);
    if (cl?.ok) {
      const { sealed } = (await cl.json()) as { sealed: string | null };
      if (sealed) return openFrom<PairingData>(theirPub, pair.privateKey, sealed);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(t('Первое устройство не ответило. Попробуйте ещё раз.'));
}

/** Подключить это устройство к существующему аккаунту: по коду встречи или по
 *  сохранённой резервной копии доступа.
 *
 *  confirmSwitch — вопрос перед переходом в ДРУГОЙ аккаунт: записи двух людей
 *  смешаются, а прежний ключ с телефона исчезнет (hasKey: если обмен отключили
 *  раньше, ключа уже нет, а записи остались). Спрашивает здесь, а не на
 *  экране: у кода встречи аккаунт виден только из конверта. Отказ (и некому
 *  спросить) — null, на телефоне всё как было. */
export async function connectSync(
  code: string,
  confirmSwitch?: (hasKey: boolean) => Promise<boolean>,
): Promise<{ records: number | null } | null> {
  // Код встречи (v:3) — не секрет: отвечаем своим одноразовым ключом и ждём
  // конверт с секретами. Старый пакет (v:1) остаётся рабочим: это резервная
  // копия доступа, сохранённая файлом, и восстановление по ней ломать нельзя.
  const meet = decodeMeet(code);
  const p = meet ? await claimPairing(meet) : decodePairing(code);
  // Восстановление по сохранённому ключу — единственный путь, где аккаунта
  // может не оказаться вовсе: у встречи он заведомо есть, её только что открыло
  // живое устройство. Сервер регистрирует незнакомый аккаунт молча, поэтому
  // спрашиваем отдельно и до сохранения конфига: иначе человек с верным ключом
  // от несуществующего аккаунта получал бодрое «Устройство подключено» и пустое
  // приложение — и не мог отличить успех от полной потери.
  let records: number | null = null;
  if (!meet) {
    const check = await fetch(`${WORKER_URL}/account/check`, {
      headers: { 'X-Account': p.accountId, Authorization: `Bearer ${p.authToken}` },
    }).catch(() => null);
    if (!check) throw new Error(t('Нет связи с сервером. Проверьте интернет и попробуйте снова.'));
    if (check.status === 401)
      throw new Error(t('Ключ не подошёл: сервер не признал доступ. Проверьте, что вставлен весь ключ целиком.'));
    // 404 — сервер старой версии, этого маршрута он ещё не знает. Тогда идём
    // прежним путём: проверка появится сама, когда сервер обновится. Ломать
    // восстановление из-за порядка выкатки нельзя — человек с ключом в руках
    // не должен зависеть от того, что и когда уехало на сервер.
    if (check.status !== 404) {
      if (!check.ok) throw new Error(t('Сервер не отвечает. Попробуйте позже — данные никуда не денутся.'));
      const body = (await check.json()) as { exists: boolean; records?: number };
      if (!body.exists)
        throw new Error(t('Аккаунта с этим ключом на сервере нет. Ключ верный по виду, но данных под ним не найдено.'));
      records = body.records ?? null;
    }
  }
  const key = await importKeyRaw(p.key);
  const before = await getSyncConfig();
  const owner = before?.accountId ?? (await db.settings.get('app'))?.leftAccountId;
  if (owner && owner !== p.accountId && !(await confirmSwitch?.(Boolean(before)))) return null;
  await saveSyncConfig({
    id: 'config',
    accountId: p.accountId,
    authToken: p.authToken,
    key,
    enabled: true,
    lastPullSeq: 0,
    lastPullAt: '',
    deviceId: randomToken(12),
    lastPushAt: '',
    lastSyncedAt: '',
  });
  if (before?.accountId !== p.accountId) await dropOldAccountMarks(owner);
  await enableCloudBackup();
  return { records };
}

/** Аккаунт на телефоне сменился. Облачная копия осталась в прежнем, под его
 *  ключом. Отметка «ключ сохранён» прежней версии не помнит, чей это ключ, и
 *  новый показался бы проверенным — привязываем её к прежнему аккаунту:
 *  вернётся он, вернётся и она. Прежний неизвестен — снимаем. */
async function dropOldAccountMarks(owner?: string): Promise<void> {
  const s = await db.settings.get('app');
  const from = owner ?? s?.leftAccountId;
  const unbound = s?.recoveryKeySavedAt && !s.recoveryKeySavedFor;
  await db.settings.update('app', {
    lastCloudBackupAt: null,
    ...(unbound && (from ? { recoveryKeySavedFor: from } : { recoveryKeySavedAt: null })),
  });
}

/** Включить облачную копию вместе с обменом.
 *
 *  Обмен возит задачи, заметки, цели и финансы, но НЕ возит дневник цикла и
 *  семейную переписку — они живут только в копии. Онбординг при этом обещает,
 *  что «зашифрованная копия переживёт даже потерю телефона», а копия была
 *  выключена по умолчанию и сама не включалась ничем: человек читал обещание,
 *  включал синхронизацию и оставался без единой копии. Раз в неделю — это один
 *  запрос к серверу в неделю, на лимиты это не влияет. */
async function enableCloudBackup(): Promise<void> {
  const s = await db.settings.get('app');
  if (s?.autoBackup === 'cloud') return;
  await db.settings.update('app', {
    autoBackup: 'cloud',
    autoBackupEvery: s?.autoBackupEvery ?? 'weekly',
    updatedAt: new Date().toISOString(),
  });
}

/** Пакет доступа целиком — РЕЗЕРВНАЯ КОПИЯ, которую человек сохраняет файлом
 *  на случай потери телефона. Секретен так же, как сам ключ, и не истекает. */
export async function getBackupCode(): Promise<string | null> {
  const c = await getSyncConfig();
  if (!c) return null;
  return encodePairing({ v: 1, accountId: c.accountId, authToken: c.authToken, key: await exportKeyRaw(c.key) });
}

/**
 * Открыть встречу для соседнего устройства и вернуть код для QR.
 *
 * В коде НЕТ секретов: номер встречи и одноразовый публичный ключ. Раньше на
 * этом месте показывался пакет доступа целиком — то есть ключ шифрования всех
 * данных, живущий вечно: скриншот QR в галерее или код, отправленный себе в
 * мессенджер, открывали аккаунт кому угодно и когда угодно. Теперь
 * подсмотренный код бесполезен: секреты уедут отдельно, зашифрованные общим
 * секретом встречи, а сама встреча гаснет через пятнадцать минут и после
 * первого же получения.
 *
 * Для человека порядок действий тот же: показать QR, отсканировать на втором
 * устройстве. Ждать и нажимать ничего не нужно.
 */
export async function startPairing(): Promise<{ code: string; pairId: string; priv: string } | null> {
  const c = await getSyncConfig();
  if (!c) return null;
  const pair = await generateBoxKeyPair();
  const pub = await exportBoxPublic(pair.publicKey);
  const priv = await exportBoxPrivate(pair.privateKey);
  const pairId = randomToken(12);
  const res = await fetch(`${WORKER_URL}/pair/offer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairId, pubA: pub }),
  });
  if (!res.ok) return null;
  return { code: encodeMeet({ v: 3, pairId, pub }), pairId, priv };
}

/**
 * Показывающая сторона: дождаться ответа второго устройства и передать ему
 * секреты, зашифрованные общим секретом встречи. Возвращает true, когда
 * конверт положен (то есть сопряжение состоялось).
 *
 * Опрос, а не сокет: встреча длится минуты, соединение ради неё держать
 * незачем, а лишний путь в вебсокетах — лишний источник поломок.
 */
export async function awaitPairing(
  pairId: string,
  priv: string,
  signal?: { aborted: boolean },
): Promise<boolean> {
  const c = await getSyncConfig();
  if (!c) return false;
  for (let i = 0; i < 150 && !signal?.aborted; i++) {
    const res = await fetch(`${WORKER_URL}/pair/state?pairId=${encodeURIComponent(pairId)}`).catch(() => null);
    if (!res) {
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }
    if (res.status === 404) return false; // встреча истекла
    const { pubB } = (await res.json()) as { pubB: string | null };
    if (pubB) {
      const sealed = await sealFor(await importBoxPublic(pubB), await importBoxPrivate(priv), {
        v: 1,
        accountId: c.accountId,
        authToken: c.authToken,
        key: await exportKeyRaw(c.key),
      });
      const put = await fetch(`${WORKER_URL}/pair/seal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairId, sealed }),
      });
      return put.ok;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

/** Полностью отключить синхронизацию на этом устройстве (локальные данные целы).
 *  Чьи они, телефон помнит — для вопроса при подключении чужого ключа. */
export async function disableSync(): Promise<void> {
  const c = await getSyncConfig();
  if (c) await db.settings.update('app', { leftAccountId: c.accountId });
  await clearSyncConfig();
}
