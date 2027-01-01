// Регресс-тесты движка синхронизации — каждый ловит конкретный дефект,
// который жил в проде и терял данные:
//
// 1. Курсор push двигался на максимальный updatedAt среди отправленных строк.
//    Правка, сделанная во время скана в уже прочитанную таблицу, получала
//    штамп меньше курсора и не уезжала в облако никогда.
// 2. Между `if (running)` и `running = true` стоял await: два конкурентных
//    вызова runSync проходили проверку и гоняли курсоры наперегонки.
// 3. Одна «ядовитая» запись (битый шифротекст) роняла весь pull: курсор не
//    двигался, синхронизация вставала навсегда.
// 4. У habitLogs уникальный индекс &[habitId+date] при случайных id: отметка
//    привычки с двух устройств давала ConstraintError, запись молча терялась.
// 5. Курсор приёма был меткой времени правки с часов устройства-автора:
//    запись, пришедшая на сервер позже более свежей, для остальных устройств
//    пропадала навсегда. Теперь это порядковый номер прихода (nextAfter).

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { db, DEFAULT_SETTINGS } = await import('../db/db');
const { generateKey, encodePairing, encryptJSON, decryptJSON, exportKeyRaw, importKeyRaw, wireId, wireIdKey } = await import('./crypto');
const { clearSyncConfig, getSyncConfig, patchSyncConfig, saveSyncConfig } = await import('./syncState');
const { runSync, batchByBytes, connectSync, unsentRecords, fitsServer, syncRunning } = await import('./sync');
const { liveQuery } = await import('dexie');

const realFetch = globalThis.fetch;

type FetchStub = (url: string, init?: RequestInit) => Promise<Response> | Response;

function jsonRes(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const jsonRes500 = () => new Response('{}', { status: 500 });

/** Подменить сеть. Обработчик получает url и init, отвечает за оба эндпоинта. */
function mockFetch(handler: FetchStub) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init),
  ) as typeof fetch;
}

/** Пустой pull + приём push с накоплением отправленных записей. */
function mockQuietNetwork(pushedOut?: { table: string; id: string; updatedAt: string }[]) {
  mockFetch((url, init) => {
    if (url.includes('/sync/pull')) return jsonRes({ records: [], hasMore: false, nextAfter: 0 });
    if (url.includes('/sync/push')) {
      if (pushedOut && init?.body) {
        pushedOut.push(...(JSON.parse(String(init.body)) as { records: typeof pushedOut }).records);
      }
      return jsonRes({ ok: true });
    }
    throw new Error(`неожиданный запрос: ${url}`);
  });
}

async function seedSync(): Promise<CryptoKey> {
  const key = await generateKey();
  await db.sync.put({
    id: 'config',
    accountId: 'acc-1',
    authToken: 'tok-1',
    key,
    enabled: true,
    lastPullAt: '',
    lastPushAt: '',
    lastSyncedAt: '',
  } as never);
  return key;
}

beforeEach(async () => {
  await db.open();
});

afterEach(async () => {
  // Круг, который тест запустил и не дождался, на медленной машине доживал до
  // следующего: там runSync отвечал null, и падал он.
  await vi.waitFor(() => expect(syncRunning()).toBe(false));
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
  // Чистим ВСЕ таблицы, а не список поимённо: список молча устаревает, и
  // записи из прошлого теста ломают следующий там, где есть уникальные
  // индексы. Пересоздавать базу всё равно дороже.
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe('курсор push', () => {
  it('двигается на cutoff и не перепрыгивает запись, легшую после снятия курсора', async () => {
    await seedSync();
    const past = new Date(Date.now() - 60_000).toISOString();
    // Запись «из будущего» моделирует правку, сделанную ПОСЛЕ снятия cutoff,
    // но ДО конца цикла — раньше она задирала курсор и терялась навсегда.
    // Запас 150 мс: между этой строкой и снятием cutoff в runSync — только
    // два put и мок сети, на порядок быстрее даже под нагрузкой CI.
    const future = new Date(Date.now() + 150).toISOString();
    await db.tasks.put({ id: 't-past', title: 'a', updatedAt: past, deletedAt: null } as never);
    await db.tasks.put({ id: 't-future', title: 'b', updatedAt: future, deletedAt: null } as never);

    const sent: { table: string; id: string; updatedAt: string }[] = [];
    mockQuietNetwork(sent);

    const r1 = await runSync();
    // Уехала только запись из окна; будущая — нет.
    expect(r1?.pushed).toBe(1);
    expect(sent.map((s) => s.id)).toEqual(['t-past']);
    // Курсор — cutoff цикла, он ОБЯЗАН быть меньше updatedAt будущей записи.
    // Старый код ставил сюда max(updatedAt)=future и запись выпадала навсегда.
    const c1 = await getSyncConfig();
    expect(c1 && c1.lastPushAt < future).toBe(true);

    // Время записи наступило — следующий цикл её доставляет.
    await new Promise((res) => setTimeout(res, 200));
    const r2 = await runSync();
    expect(r2?.pushed).toBe(1);
    expect(sent.map((s) => s.id)).toEqual(['t-past', 't-future']);
  });
});

describe('критическая секция runSync', () => {
  it('конкурентный вызов не запускает второй цикл параллельно — он идёт следом', async () => {
    await seedSync();
    let pullCalls = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    mockFetch(async (url) => {
      if (url.includes('/sync/pull')) {
        pullCalls++;
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((res) => setTimeout(res, 20)); // держим цикл занятым
        inFlight--;
        return jsonRes({ records: [], hasMore: false, nextAfter: 0 });
      }
      return jsonRes({ ok: true });
    });

    const [a, b] = await Promise.all([runSync(), runSync()]);
    // Второй вызов вышел по флагу — гонки курсоров нет. Но просьба не
    // пропала: первый цикл, закончив, прогнал ещё один круг. Раньше такой
    // вызов терялся, и правка, сделанная во время обмена (или чужая, о
    // которой сообщил сокет), ждала следующего повода — до минуты.
    expect(maxInFlight).toBe(1);
    expect(pullCalls).toBe(2);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it('вызов после конца цикла новых кругов не плодит', async () => {
    await seedSync();
    let pullCalls = 0;
    mockFetch(async (url) => {
      if (url.includes('/sync/pull')) {
        pullCalls++;
        return jsonRes({ records: [], hasMore: false, nextAfter: 0 });
      }
      return jsonRes({ ok: true });
    });
    await runSync();
    expect(pullCalls).toBe(1);
  });
});

describe('ядовитая запись в pull', () => {
  it('пропускается со счётчиком, не роняя цикл и не блокируя курсор', async () => {
    const key = await seedSync();
    const t = new Date().toISOString();
    const good = await encryptJSON(key, { id: 'n-ok', title: 'жив', updatedAt: t, deletedAt: null });
    mockFetch((url) => {
      if (url.includes('/sync/pull'))
        return jsonRes({
          records: [
            // Кириллица не пройдёт atob → InvalidCharacterError, запись «ядовитая».
            { table: 'notes', id: 'n-bad', updatedAt: t, deletedAt: null, ciphertext: 'мусор' },
            { table: 'notes', id: 'n-ok', updatedAt: t, deletedAt: null, ciphertext: good },
          ],
          hasMore: false,
          nextAfter: 7,
        });
      return jsonRes({ ok: true });
    });

    const r = await runSync();
    // Битая пропущена и посчитана, валидная применена, курсор уехал вперёд.
    expect(r?.skipped).toBe(1);
    expect(r?.pulled).toBe(1);
    expect(await db.notes.get('n-ok')).toBeTruthy();
    const c = await getSyncConfig();
    expect(c?.lastPullSeq).toBe(7);
  });
});

describe('конфликт habitLogs по [habitId+date]', () => {
  it('входящая свежее — локальный дубль снимается, входящая записывается', async () => {
    const key = await seedSync();
    const older = '2026-08-16T10:00:00.000Z';
    const newer = '2026-08-16T11:00:00.000Z';
    await db.habitLogs.put({ id: 'local', habitId: 'h1', date: '2026-08-16', updatedAt: older, deletedAt: null } as never);
    const ct = await encryptJSON(key, { id: 'remote', habitId: 'h1', date: '2026-08-16', updatedAt: newer, deletedAt: null });
    mockFetch((url) => {
      if (url.includes('/sync/pull'))
        return jsonRes({
          records: [{ table: 'habitLogs', id: 'remote', updatedAt: newer, deletedAt: null, ciphertext: ct }],
          hasMore: false,
          nextAfter: 3,
        });
      return jsonRes({ ok: true });
    });

    const r = await runSync();
    // Без разрешения конфликта put падал ConstraintError и запись терялась.
    expect(r?.pulled).toBe(1);
    expect(await db.habitLogs.get('remote')).toBeTruthy();
    expect(await db.habitLogs.get('local')).toBeUndefined();
  });

  it('локальная свежее — входящая игнорируется', async () => {
    const key = await seedSync();
    const older = '2026-08-16T10:00:00.000Z';
    const newer = '2026-08-16T11:00:00.000Z';
    await db.habitLogs.put({ id: 'local', habitId: 'h1', date: '2026-08-16', updatedAt: newer, deletedAt: null } as never);
    const ct = await encryptJSON(key, { id: 'remote', habitId: 'h1', date: '2026-08-16', updatedAt: older, deletedAt: null });
    mockFetch((url) => {
      if (url.includes('/sync/pull'))
        return jsonRes({
          records: [{ table: 'habitLogs', id: 'remote', updatedAt: older, deletedAt: null, ciphertext: ct }],
          hasMore: false,
          nextAfter: 3,
        });
      return jsonRes({ ok: true });
    });

    await runSync();
    expect(await db.habitLogs.get('local')).toBeTruthy();
    expect(await db.habitLogs.get('remote')).toBeUndefined();
  });
});

describe('конфликт energyLogs по date', () => {
  // У energyLogs уникальный индекс &date (db.ts, версия 16) — «одна отметка в
  // день». Та же ловушка, что у привычек, но разрешения конфликта для неё не
  // было: put падал с ConstraintError, а ConstraintError не считается
  // «ядовитой записью», значит pullPage бросал ошибку дальше и курсор
  // курсор не двигался. Синхронизация вставала НАВСЕГДА и молча — вместе
  // с задачами, заметками, целями и финансами.
  it('входящая свежее — локальный дубль снимается, синк не встаёт', async () => {
    const key = await seedSync();
    const older = '2026-08-16T10:00:00.000Z';
    const newer = '2026-08-16T11:00:00.000Z';
    await db.energyLogs.put({ id: 'local', date: '2026-08-16', level: 2, updatedAt: older, deletedAt: null } as never);
    const ct = await encryptJSON(key, { id: 'remote', date: '2026-08-16', level: 5, updatedAt: newer, deletedAt: null });
    mockFetch((url) => {
      if (url.includes('/sync/pull'))
        return jsonRes({
          records: [{ table: 'energyLogs', id: 'remote', updatedAt: newer, deletedAt: null, ciphertext: ct }],
          hasMore: false,
          nextAfter: 3,
        });
      return jsonRes({ ok: true });
    });

    const r = await runSync();
    expect(r?.pulled).toBe(1);
    expect(await db.energyLogs.get('remote')).toBeTruthy();
    expect(await db.energyLogs.get('local')).toBeUndefined();
    // И главное: курсор уехал вперёд, то есть следующий цикл пойдёт дальше.
    const c = await getSyncConfig();
    expect(c?.lastPullSeq).toBe(3);
  });

  it('локальная свежее — входящая игнорируется', async () => {
    const key = await seedSync();
    const older = '2026-08-16T10:00:00.000Z';
    const newer = '2026-08-16T11:00:00.000Z';
    await db.energyLogs.put({ id: 'local', date: '2026-08-16', level: 4, updatedAt: newer, deletedAt: null } as never);
    const ct = await encryptJSON(key, { id: 'remote', date: '2026-08-16', level: 1, updatedAt: older, deletedAt: null });
    mockFetch((url) => {
      if (url.includes('/sync/pull'))
        return jsonRes({
          records: [{ table: 'energyLogs', id: 'remote', updatedAt: older, deletedAt: null, ciphertext: ct }],
          hasMore: false,
          nextAfter: 3,
        });
      return jsonRes({ ok: true });
    });

    await runSync();
    expect(await db.energyLogs.get('local')).toBeTruthy();
    expect(await db.energyLogs.get('remote')).toBeUndefined();
  });

  it('мягко удалённая отметка держит дату — входящая всё равно применяется', async () => {
    // Снять отметку через приложение = мягкое удаление: строка остаётся и
    // продолжает занимать date. Без разрешения конфликта человек не мог бы
    // починить синк даже вручную.
    const key = await seedSync();
    const older = '2026-08-16T10:00:00.000Z';
    const newer = '2026-08-16T11:00:00.000Z';
    await db.energyLogs.put({
      id: 'local', date: '2026-08-16', level: 2, updatedAt: older, deletedAt: older,
    } as never);
    const ct = await encryptJSON(key, { id: 'remote', date: '2026-08-16', level: 5, updatedAt: newer, deletedAt: null });
    mockFetch((url) => {
      if (url.includes('/sync/pull'))
        return jsonRes({
          records: [{ table: 'energyLogs', id: 'remote', updatedAt: newer, deletedAt: null, ciphertext: ct }],
          hasMore: false,
          nextAfter: 3,
        });
      return jsonRes({ ok: true });
    });

    const r = await runSync();
    expect(r?.pulled).toBe(1);
    expect(await db.energyLogs.get('remote')).toBeTruthy();
  });
});

describe('отправка изменений не читает таблицы целиком', () => {
  it('берёт окно по индексу updatedAt, а не всю базу', async () => {
    // Раньше push читал КАЖДУЮ из двадцати синхронизируемых таблиц целиком и
    // отбирал свежие строки уже в памяти. Среди них noteFiles — куски
    // вложений по 400 КиБ — и tasks с фотографиями прямо в строке. И всё это
    // через полторы секунды после каждой правки: пока пишешь заметку, на
    // каждую паузу в наборе поднималась вся база.
    //
    // Отличить одно от другого можно точно: полное чтение идёт через
    // store.getAll, выборка по индексу — через index.getAll.
    await seedSync();
    const old = '2020-01-01T00:00:00.000Z';
    // Полсотни старых записей, которые отправлять не нужно.
    await db.notes.bulkPut(
      Array.from({ length: 50 }, (_, i) => ({
        id: `n${i}`,
        title: `Заметка ${i}`,
        content: 'x'.repeat(5000),
        createdAt: old,
        updatedAt: old,
        deletedAt: null,
      })) as never[],
    );
    await patchSyncConfig({ lastPushAt: '2026-01-01T00:00:00.000Z' });
    // И одна свежая — только она и должна уехать.
    const fresh = new Date().toISOString();
    await db.notes.put({
      id: 'fresh', title: 'Свежая', content: 'привет',
      createdAt: fresh, updatedAt: fresh, deletedAt: null,
    } as never);

    // Считаем ИМЕНА таблиц, прочитанных целиком: пара служебных (например,
    // список семейных подключений — единицы строк) читается полностью и
    // законно, а вот синхронизируемых среди них быть не должно.
    const scanned: string[] = [];
    let indexReads = 0;
    const orig = {
      store: IDBObjectStore.prototype.getAll,
      index: IDBIndex.prototype.getAll,
    };
    IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...args: unknown[]) {
      scanned.push(this.name);
      return (orig.store as (...a: unknown[]) => IDBRequest).apply(this, args);
    } as typeof orig.store;
    IDBIndex.prototype.getAll = function (this: IDBIndex, ...args: unknown[]) {
      indexReads += 1;
      return (orig.index as (...a: unknown[]) => IDBRequest).apply(this, args);
    } as typeof orig.index;

    const pushed: { table: string; id: string; updatedAt: string }[] = [];
    mockQuietNetwork(pushed);

    try {
      await runSync();
    } finally {
      IDBObjectStore.prototype.getAll = orig.store;
      IDBIndex.prototype.getAll = orig.index;
    }

    // Уехала ровно свежая запись.
    expect(pushed.map((r) => r.id)).toEqual(['fresh']);
    // Ни одна таблица с пользовательскими данными не прочитана целиком.
    expect(scanned.filter((name) => name === 'notes' || name === 'tasks' || name === 'noteFiles')).toEqual([]);
    expect(indexReads).toBeGreaterThan(0);
  });
});

describe('семейные подключения уезжают на другие устройства', () => {
  it('свежая группа попадает в отправку, старая — нет', async () => {
    // Группы читаются иначе, чем остальные таблицы (индекса по updatedAt у них
    // нет, да и групп единицы), поэтому отбор окна для них написан отдельно —
    // и однажды уже отвалился при правке соседнего кода: осталась ссылка на
    // удалённую функцию, то есть отправка падала бы целиком.
    const accountKey = await seedSync();
    await patchSyncConfig({ lastPushAt: '2026-01-01T00:00:00.000Z' });
    const key = await generateKey();
    const base = {
      familyToken: 'tok', familyKey: key, familyName: 'Наши', selfMemberId: 'me',
      lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: '2026-01-01T00:00:00.000Z',
      keyEpoch: 0, keyRing: { '0': key }, deletedAt: null,
    };
    await db.family.bulkPut([
      { ...base, id: 'old', familyId: 'old', updatedAt: '2025-06-01T00:00:00.000Z' },
      { ...base, id: 'new', familyId: 'new', updatedAt: new Date().toISOString() },
    ] as never[]);

    const sent: { table: string; id: string; updatedAt: string }[] = [];
    mockQuietNetwork(sent);
    await runSync();

    // Под непрозрачным именем и id (задача 35): id семьи сервер не видит.
    const shares = sent.filter((r) => r.table === 'familyShare2');
    expect(shares.map((r) => r.id)).toEqual([await wireId(await wireIdKey(accountKey), 'familyShare', 'new')]);
  });
});

describe('выход из группы переживает чтение с нуля', () => {
  // Выход стирает группу только на этом устройстве, её запись на сервере
  // остаётся. Обновление 1.41 перечитывает сервер с нуля — и без защиты
  // заводило покинутую группу назад: звонки из неё снова звонили.
  const share = async (key: CryptoKey, familyId: string, seq: number, joinedAt = '2026-01-01T00:00:00.000Z') => ({
    seq,
    table: 'familyShare2',
    id: familyId,
    updatedAt: '2026-09-01T00:00:00.000Z',
    deletedAt: null,
    ciphertext: await encryptJSON(key, {
      familyId, familyToken: 'tok', keyRaw: await exportKeyRaw(await generateKey()), familyName: 'Наши',
      selfMemberId: 'me', joinedAt, enabled: true, updatedAt: '2026-09-01T00:00:00.000Z',
    }),
  });
  async function pullOnce(records: unknown[]) {
    mockFetch((url) => {
      if (url.includes('/sync/pull')) return jsonRes({ records, hasMore: false, nextAfter: 9 });
      return jsonRes({ ok: true, ids: [] });
    });
    await runSync();
    return (await db.family.toArray()).map((f) => f.id).sort();
  }
  const settings = () => db.settings.put({ id: 'app', theme: 'dark', weekStart: 1, lastBackupAt: null, schemaVersion: 1, updatedAt: '' } as never);

  it('вышли на этом устройстве — не возвращается; вступили заново с другого — приходит', async () => {
    const key = await seedSync();
    await settings();
    const { clearFamily } = await import('./family/familyState');
    await db.family.put({ id: 'gone', familyId: 'gone' } as never);
    await db.family.put({ id: 'back', familyId: 'back' } as never);
    await clearFamily('gone');
    await clearFamily('back');
    const later = new Date(Date.now() + 60_000).toISOString();
    expect(await pullOnce([await share(key, 'gone', 1), await share(key, 'back', 2, later), await share(key, 'kept', 3)]))
      .toEqual(['back', 'kept']);
  });

  it('вышли до 1.41 (пометки нет) — уже полученная запись группу не заводит, новая заводит', async () => {
    const key = await seedSync();
    await settings();
    await patchSyncConfig({ lastPullSeq: 5 }); // курсор 1.40, opaquePullSeq ещё нет
    expect(await pullOnce([await share(key, 'left-long-ago', 3), await share(key, 'fresh', 7)])).toEqual(['fresh']);
  });

  it('запись, которую проскочила вкладка 1.40, группу заводит', async () => {
    // 1.40 двигает lastPullSeq, пропуская *2 как незнакомые: виденное — по
    // курсору 1.41, иначе новая группа с другого устройства не пришла бы.
    const key = await seedSync();
    await settings();
    await patchSyncConfig({ opaquePullSeq: 60, lastPullSeq: 90 });
    expect(await pullOnce([await share(key, 'joined-elsewhere', 70)])).toEqual(['joined-elsewhere']);
  });
});

describe('пара ключей группы между моими устройствами', () => {
  // Группа была на двух моих устройствах до появления ключей (26.07): каждое
  // завело свою пару, а сервер закрепил за участником первую. С аудита 18.11
  // сервер не пускает соединение без подтверждённой личности — устройство с
  // чужой парой осталось бы снаружи навсегда, если не переймёт подтверждённую.
  async function pullShare(accountKey: CryptoKey, extra: Record<string, unknown>) {
    const at = '2026-09-01T00:00:00.000Z'; // старше локального конфига
    const record = {
      seq: 1,
      table: 'familyShare2',
      id: 'fam',
      updatedAt: at,
      deletedAt: null,
      ciphertext: await encryptJSON(accountKey, {
        familyId: 'fam', familyToken: 'tok', keyRaw: await exportKeyRaw(await generateKey()), familyName: 'Наши',
        selfMemberId: 'me', joinedAt: '2026-01-01T00:00:00.000Z', enabled: true, updatedAt: at, ...extra,
      }),
    };
    mockFetch((url) => {
      if (url.includes('/sync/pull')) return jsonRes({ records: [record], hasMore: false, nextAfter: 9 });
      return jsonRes({ ok: true, ids: [] });
    });
    await runSync();
    return db.family.get('fam');
  }
  async function localGroup(extra: Record<string, unknown>) {
    const key = await generateKey();
    await db.family.put({
      id: 'fam', familyId: 'fam', familyToken: 'tok', familyKey: key, familyName: 'Наши', selfMemberId: 'me',
      lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-11-18T00:00:00.000Z', keyEpoch: 0, keyRing: { '0': key }, ...extra,
    } as never);
  }

  it('подтверждённая сервером пара с другого устройства заменяет свою неподтверждённую', async () => {
    const accountKey = await seedSync();
    await localGroup({ boxPub: 'pub-своя', boxPriv: 'priv-своя', unverifiedAt: '2026-11-18T09:30:00.000Z' });
    const got = await pullShare(accountKey, { boxPub: 'pub-закреплённая', boxPriv: 'priv-закреплённая', boxVerifiedAt: '2026-11-18T10:00:00.000Z' });
    expect(got).toMatchObject({ boxPub: 'pub-закреплённая', boxPriv: 'priv-закреплённая', boxVerifiedAt: '2026-11-18T10:00:00.000Z' });
    // Сервер эту пару признаёт — пометка «не признал» больше не держит группу.
    expect(got?.unverifiedAt, 'пометка пережила подтверждённую пару').toBeUndefined();
  });

  it('своя подтверждённая пара не уступает ничьей, неподтверждённая чужая — своей', async () => {
    const accountKey = await seedSync();
    await localGroup({ boxPub: 'pub-своя', boxPriv: 'priv-своя', boxVerifiedAt: '2026-11-18T09:00:00.000Z' });
    expect(await pullShare(accountKey, { boxPub: 'pub-другая', boxPriv: 'priv-другая', boxVerifiedAt: '2026-11-18T10:00:00.000Z' }))
      .toMatchObject({ boxPub: 'pub-своя' });
    await db.family.clear();
    await localGroup({ boxPub: 'pub-своя', boxPriv: 'priv-своя' });
    expect(await pullShare(accountKey, { boxPub: 'pub-другая', boxPriv: 'priv-другая' })).toMatchObject({ boxPub: 'pub-своя' });
  });

  it('личный чат приезжает на второе устройство личным', async () => {
    // Без пометки единственный чат человека встал бы на втором телефоне
    // «Группой» с общими задачами: первая группа без неё — общая.
    const accountKey = await seedSync();
    expect(await pullShare(accountKey, { pair: true })).toMatchObject({ pair: true });
  });

  it('пометку «личный» дописывает и в копию без неё, даже если та новее', async () => {
    // Копию завела версия до 1.79 (без пометки), а локальный конфиг новее
    // входящего — «новейший побеждает» её бы не пустил.
    const accountKey = await seedSync();
    await localGroup({});
    expect(await pullShare(accountKey, { pair: true })).toMatchObject({ pair: true });
  });
});

describe('пачки отправки ограничены объёмом, а не только числом записей', () => {
  it('тяжёлые записи едут порознь — иначе тело запроса вырастает до сотен мегабайт', () => {
    // Строки бывают очень разные: обычная задача — сотни байт, кусок вложения
    // заметки — больше полумегабайта после шифрования. Двести таких кусков в
    // одном теле запроса не уйдут никогда: обмен падает на каждой попытке,
    // курсор стоит, синхронизация мертва навсегда.
    const heavy = (id: string) => ({
      table: 'noteFiles',
      id,
      updatedAt: '2026-08-22T00:00:00.000Z',
      deletedAt: null,
      ciphertext: 'x'.repeat(1_200_000),
    });
    const batches = batchByBytes([heavy('a'), heavy('b'), heavy('c'), heavy('d')]);

    // По три штуки в пачку не влезает — потолок три мегабайта.
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) {
      const size = b.reduce((n, r) => n + r.ciphertext.length, 0);
      // Пачка либо в пределах потолка, либо состоит из одной записи.
      expect(size <= 3 * 1024 * 1024 || b.length === 1).toBe(true);
    }
    // Ничего не потеряли и порядок сохранён.
    expect(batches.flat().map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('запись тяжелее потолка едет одна, а не блокирует обмен', () => {
    const giant = {
      table: 'noteFiles', id: 'big', updatedAt: '2026-08-22T00:00:00.000Z',
      deletedAt: null, ciphertext: 'x'.repeat(5 * 1024 * 1024),
    };
    const small = {
      table: 'tasks', id: 't1', updatedAt: '2026-08-22T00:00:01.000Z',
      deletedAt: null, ciphertext: 'привет',
    };
    const batches = batchByBytes([giant, small]);
    expect(batches[0].map((r) => r.id)).toEqual(['big']);
    expect(batches[1].map((r) => r.id)).toEqual(['t1']);
  });

  it('лёгкие записи собираются в пачку, а не по одной', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
      table: 'tasks', id: `t${i}`, updatedAt: '2026-08-22T00:00:00.000Z',
      deletedAt: null, ciphertext: 'короткая строка',
    }));
    expect(batchByBytes(rows)).toHaveLength(1);
  });
});

describe('запись, которую сервер не примет, не вешает обмен навсегда', () => {
  it('слишком большая запись пропускается, остальное уезжает, курсор двигается', async () => {
    // У задачи фотографии лежат прямо в строке. Десяток снимков — и шифротекст
    // одной записи перерастает то, что колонка на сервере способна принять
    // (D1: значение колонки ≤ 2 МБ). Сервер отказывает на всей пачке, клиент
    // роняет цикл, курсор не двигается — и на следующем круге всё повторяется.
    // Синхронизация встаёт НАСОВСЕМ: перестают ездить и заметки, и цели, и
    // финансы, причём молча.
    await seedSync();
    const t = new Date().toISOString();
    // Задача с «фотографиями»: одна строка заведомо больше лимита.
    await db.tasks.put({
      id: 'heavy', title: 'Тяжёлая задача', photos: ['x'.repeat(2_500_000)],
      createdAt: t, updatedAt: t, deletedAt: null,
    } as never);
    await db.tasks.put({
      id: 'light', title: 'Обычная задача',
      createdAt: t, updatedAt: t, deletedAt: null,
    } as never);

    const sent: { table: string; id: string; updatedAt: string }[] = [];
    mockQuietNetwork(sent);

    const r = await runSync();

    // Лёгкая задача уехала.
    expect(sent.map((x) => x.id)).toContain('light');
    // Неподъёмная — нет, и это не помешало циклу дойти до конца.
    expect(sent.map((x) => x.id)).not.toContain('heavy');
    expect(r).toBeTruthy();
    // Курсор двинулся — следующий цикл пойдёт дальше, а не упрётся в ту же запись.
    const c = await getSyncConfig();
    expect(c?.lastPushAt).not.toBe('');
  });

  it('о непосланных записях сказано, а не проглочено', async () => {
    await seedSync();
    const t = new Date().toISOString();
    await db.tasks.put({
      id: 'heavy', title: 'Товар', photos: ['x'.repeat(2_500_000)],
      createdAt: t, updatedAt: t, deletedAt: null,
    } as never);
    mockQuietNetwork();

    const r = await runSync();
    expect(r?.oversized).toBe(1);
  });

  it('fitsServer до байта сходится с тем, что отсеет отправка', async () => {
    const key = await generateKey();
    // Шифротекст в 1,6 млн знаков — это 1 199 972 байта записи.
    const row = (bytes: number) => {
      const r = { id: 'n1', title: 'Дача', content: '' };
      const empty = new TextEncoder().encode(JSON.stringify(r)).length;
      return { ...r, content: 'x'.repeat(bytes - empty) };
    };
    for (const [bytes, fits] of [[1_199_972, true], [1_199_973, false]] as const) {
      expect((await encryptJSON(key, row(bytes))).length <= 1_600_000).toBe(fits);
      expect(fitsServer(row(bytes))).toBe(fits);
    }
  });

  it('отметка о ней держится и в следующих обменах, пока её не облегчили и не отправили', async () => {
    await seedSync();
    const pause = () => new Promise((r) => setTimeout(r, 5));
    const put = async (over: object) => {
      const t = new Date().toISOString();
      await db.tasks.put({ id: 'heavy', title: 'Товар', photos: ['x'.repeat(2_500_000)], createdAt: t, updatedAt: t, deletedAt: null, ...over } as never);
      await pause(); // правка строго раньше отсечки
    };
    const marked = async () => (await getSyncConfig())?.oversized?.map((m) => `${m.table}:${m.id}`);
    const sent: { table: string; id: string; updatedAt: string }[] = [];
    mockQuietNetwork(sent);

    await put({});
    await runSync();
    await runSync();
    expect(await marked()).toEqual(['tasks:heavy']);

    // Поправили название — всё ещё тяжёлая; запись одна, а не две.
    await put({ title: 'Тяжёлая задача' });
    await runSync();
    expect(await marked()).toEqual(['tasks:heavy']);

    // Облегчили, но отправка сорвалась: ещё не ушла.
    await put({ photos: [] });
    mockFetch((url) => (url.includes('/sync/pull') ? jsonRes({ records: [], hasMore: false, nextAfter: 0 }) : jsonRes500()));
    await expect(runSync()).rejects.toThrow();
    expect(await marked()).toEqual(['tasks:heavy']);
    mockQuietNetwork(sent);
    await runSync();
    expect(sent.map((x) => x.id)).toEqual(['heavy']);
    expect(await marked()).toEqual([]);
  });

  it('удалённая — в корзину или насовсем — больше не считается', async () => {
    await seedSync();
    mockQuietNetwork();
    const t = new Date().toISOString();
    for (const id of ['a', 'b', 'c'])
      await db.tasks.put({ id, title: id, photos: ['x'.repeat(2_500_000)], createdAt: t, updatedAt: t, deletedAt: null } as never);
    await new Promise((r) => setTimeout(r, 5));
    await runSync();
    const at = new Date().toISOString();
    await db.tasks.update('a', { deletedAt: at, updatedAt: at });
    await db.tasks.delete('b');
    await new Promise((r) => setTimeout(r, 5));
    await runSync();
    expect((await getSyncConfig())?.oversized?.map((m) => m.id)).toEqual(['c']);
  });
});

describe('служебные отметки обмена не затирают настройки', () => {
  /** Человек меняет настройку ровно между чтением строки обменом и записью.
   *  Возвращает то, что он выбрал последним (не читали — не успел). */
  function changeThemeOnEveryRead() {
    const chosen = { theme: 'dark' };
    const read = db.settings.get.bind(db.settings) as (key: string) => Promise<unknown>;
    vi.spyOn(db.settings, 'get').mockImplementation((async (key: string) => {
      const row = await read(key);
      await db.settings.update('app', { theme: 'light' });
      chosen.theme = 'light';
      return row;
    }) as never);
    return chosen;
  }
  const row = async () => (await db.settings.toArray())[0];

  it('неудача', async () => {
    await seedSync();
    await db.settings.put({ ...DEFAULT_SETTINGS, theme: 'dark' });
    mockFetch(() => jsonRes500());
    const chosen = changeThemeOnEveryRead();
    await expect(runSync()).rejects.toThrow();
    expect(await row()).toMatchObject({ ...chosen, syncFailedReason: expect.any(String) });
  });

  it('снятие неудачи', async () => {
    await seedSync();
    await db.settings.put({ ...DEFAULT_SETTINGS, theme: 'dark', syncFailedAt: '2026-12-01T10:00:00.000Z' });
    mockQuietNetwork();
    const chosen = changeThemeOnEveryRead();
    await runSync();
    expect(await row()).toMatchObject({ ...chosen, syncFailedAt: null });
  });
});

describe('причина неудачи — по-русски', () => {
  it.each(['Load failed', 'Failed to fetch', 'The Internet connection appears to be offline.'])(
    'нет сети, браузер говорит «%s» — «нет связи с сервером»',
    async (said) => {
      await seedSync();
      await db.settings.put(DEFAULT_SETTINGS);
      mockFetch(() => Promise.reject(new TypeError(said)));
      await expect(runSync()).rejects.toThrow();
      expect((await db.settings.get('app'))?.syncFailedReason).toBe('нет связи с сервером');
    },
  );
});

describe('курсор, записанный в тот же миг, не возвращает прежнее подключение', () => {
  // Обмен читал строку конфига и клал её обратно целиком: «Отключить» или новый
  // ключ, пришедшиеся между чтением и записью, пропадали.
  it('отключили', async () => {
    await seedSync();
    await Promise.all([patchSyncConfig({ lastPullSeq: 5 }, 'acc-1'), clearSyncConfig()]);
    expect(await getSyncConfig()).toBeUndefined();
  });

  it('перешли в другой аккаунт', async () => {
    await seedSync();
    const next = { ...(await getSyncConfig())!, accountId: 'acc-2', lastPullSeq: 0 };
    await Promise.all([patchSyncConfig({ lastPullSeq: 5 }, 'acc-1'), saveSyncConfig(next)]);
    expect(await getSyncConfig()).toMatchObject({ accountId: 'acc-2', lastPullSeq: 0 });
  });
});

describe('перечитывание истории не теряет прогресс при обрыве', () => {
  it('курсор двигается после каждой страницы, а не только в конце', async () => {
    // Полное перечитывание случается после каждого релиза, добавившего таблицу
    // в обмен. Оно идёт страницами, и если курсор сохранять только в самом
    // конце, обрыв посередине (закрыли вкладку, пропала сеть) стирает весь
    // прогресс. На большой истории с вложениями телефон может не досидеть до
    // конца никогда и качать одно и то же.
    const key = await seedSync();
    const t1 = '2026-08-22T00:00:01.000Z';
    const ct = await encryptJSON(key, { id: 'n1', title: 'Заметка', content: '', updatedAt: t1, deletedAt: null });

    let pulls = 0;
    mockFetch((url) => {
      if (url.includes('/sync/pull')) {
        pulls++;
        if (pulls === 1) {
          return jsonRes({
            records: [{ table: 'notes', id: 'n1', updatedAt: t1, deletedAt: null, ciphertext: ct }],
            hasMore: true,
            nextAfter: 1,
          });
        }
        // Вторая страница не доехала — обрыв связи.
        return new Response('', { status: 500 });
      }
      return jsonRes({ ok: true });
    });

    await expect(runSync()).rejects.toThrow();

    // Первая страница применена и ЗАСЧИТАНА: следующий заход продолжит с неё,
    // а не начнёт всё сначала.
    expect(await db.notes.get('n1')).toBeTruthy();
    const c = await getSyncConfig();
    expect(c?.lastPullSeq).toBe(1);
  });
});

describe('страница входящих применяется одной пачкой', () => {
  it('подписки экранов просыпаются раз на страницу, а не на каждую запись', async () => {
    // После релиза, добавившего таблицу в обмен, приложение перечитывает всю
    // историю. Пятьсот записей, применённых по одной, — это пятьсот пробуждений
    // подписок и столько же перерисовок подряд: на телефоне выглядит как
    // зависший экран.
    const key = await seedSync();
    const t = '2026-08-22T09:00:00.000Z';
    const records = await Promise.all(
      Array.from({ length: 12 }, async (_, i) => ({
        table: 'tasks',
        id: `t${i}`,
        updatedAt: `2026-08-22T09:00:${String(i).padStart(2, '0')}.000Z`,
        deletedAt: null,
        ciphertext: await encryptJSON(key, {
          id: `t${i}`, title: `Задача ${i}`,
          createdAt: t, updatedAt: `2026-08-22T09:00:${String(i).padStart(2, '0')}.000Z`, deletedAt: null,
        }),
      })),
    );

    // Считаем пробуждения живой подписки — ровно то, от чего перерисовываются
    // экраны.
    let wakes = 0;
    const sub = liveQuery(() => db.tasks.count()).subscribe(() => {
      wakes++;
    });
    await new Promise((r) => setTimeout(r, 50)); // первое срабатывание — начальное

    mockFetch((url) => {
      if (url.includes('/sync/pull'))
        return jsonRes({ records, hasMore: false, nextAfter: 12 });
      return jsonRes({ ok: true });
    });

    const r = await runSync();
    await new Promise((r) => setTimeout(r, 100));
    sub.unsubscribe();

    // Все двенадцать записей применены.
    expect(r?.pulled).toBe(12);
    expect(await db.tasks.count()).toBe(12);
    // Пробуждений заметно меньше, чем записей: страница применена пачкой.
    // По одной было бы не меньше двенадцати.
    expect(wakes).toBeLessThan(6);
  });

  it('битая запись пропускается, остальные с той же страницы применяются', async () => {
    const key = await seedSync();
    const t = '2026-08-22T09:00:00.000Z';
    const good = await encryptJSON(key, { id: 'ok', title: 'Целая', createdAt: t, updatedAt: t, deletedAt: null });
    mockFetch((url) => {
      if (url.includes('/sync/pull'))
        return jsonRes({
          records: [
            { table: 'tasks', id: 'bad', updatedAt: t, deletedAt: null, ciphertext: 'мусор' },
            { table: 'tasks', id: 'ok', updatedAt: t, deletedAt: null, ciphertext: good },
          ],
          hasMore: false,
          nextAfter: 2,
        });
      return jsonRes({ ok: true });
    });

    const r = await runSync();
    expect(r?.skipped).toBe(1);
    expect(await db.tasks.get('ok')).toBeTruthy();
    expect(await db.tasks.get('bad')).toBeUndefined();
  });
});

describe('курсор приёма — порядок прихода на сервер', () => {
  it('спрашивает сервер по after, двигает lastPullSeq и представляется устройством', async () => {
    const key = await seedSync();
    // knownTables ставит первый же круг — иначе защита от новых таблиц
    // честно перечитает всё с нуля, и after=40 не дойдёт до сервера.
    mockQuietNetwork();
    await runSync();
    await patchSyncConfig({ lastPullSeq: 40, opaquePullSeq: 40 });
    const ct = await encryptJSON(key, {
      id: 'late',
      title: 'Ночная задача',
      updatedAt: '2026-09-18T01:00:00.000Z',
      deletedAt: null,
    });
    const urls: string[] = [];
    mockFetch((url) => {
      if (url.includes('/sync/pull')) {
        urls.push(url);
        // Метка записи СТАРЕЕ всего, что устройство уже видело, — но пришла
        // она позже (seq 41 > 40), и по seq её видно. По времени — не было бы.
        return jsonRes({
          records: [{ table: 'tasks', id: 'late', updatedAt: '2026-09-18T01:00:00.000Z', deletedAt: null, ciphertext: ct }],
          hasMore: false,
          nextAfter: 41,
        });
      }
      return jsonRes({ ok: true });
    });

    const r = await runSync();
    expect(r?.pulled).toBe(1);
    expect(urls[0]).toContain('/sync/pull?after=40');
    expect(await db.tasks.get('late')).toBeTruthy();
    const c = await getSyncConfig();
    expect(c?.lastPullSeq).toBe(41);
    // Имя устройства выдано при первом обмене и едет в строке запроса (не
    // заголовком: новый заголовок — новый preflight, и приложение, обновившееся
    // раньше сервера, ломалось бы целиком) — сервер по нему не отдаёт
    // устройству его же записи.
    expect(c?.deviceId).toMatch(/^[A-Za-z0-9_-]{8,}$/);
    expect(urls[0]).toContain(`&device=${c?.deviceId}`);
  });

  it('конфиг без lastPullSeq (старое приложение) читает с нуля — один раз', async () => {
    await seedSync();
    // knownTables должен быть на месте, иначе сработает другая защита (новые
    // таблицы → перечитать всё) и до фолбэка `?? 0` дело не дойдёт вовсе.
    mockQuietNetwork();
    await runSync();
    const c = await getSyncConfig();
    await db.sync.put({ ...c, lastPullSeq: undefined } as never);
    const urls: string[] = [];
    mockFetch((url) => {
      if (url.includes('/sync/pull')) {
        urls.push(url);
        return jsonRes({ records: [], hasMore: false, nextAfter: 40 });
      }
      return jsonRes({ ok: true });
    });
    await runSync();
    expect(urls[0]).toContain('after=0');
    expect((await getSyncConfig())?.lastPullSeq).toBe(40);
  });

  it('сервер без nextAfter (ещё не обновился) курсор по seq не ломает, а по времени двигает', async () => {
    // Старый сервер читает только since: без него он отдавал бы всю историю
    // на каждом опросе, пока не выкатится. Поэтому прежний курсор едет рядом
    // с новым и двигается по старому ответу.
    await seedSync();
    mockQuietNetwork();
    await runSync(); // knownTables
    await patchSyncConfig({ lastPullSeq: 5, opaquePullSeq: 5, lastPullAt: '2026-09-18T01:00:00.000Z|a' });
    const urls: string[] = [];
    let pulls = 0;
    mockFetch((url) => {
      if (url.includes('/sync/pull')) {
        urls.push(url);
        pulls++;
        return jsonRes({ records: [], hasMore: pulls === 1, nextSince: pulls === 1 ? 'x|y' : 'x|z' });
      }
      return jsonRes({ ok: true });
    });
    await runSync();
    const c = await getSyncConfig();
    expect(c?.lastPullSeq).toBe(5);
    expect(c?.lastPullAt).toBe('x|z');
    expect(urls[0]).toContain('since=2026-09-18T01%3A00%3A00.000Z%7Ca');
    expect(urls[1]).toContain('since=x%7Cy'); // вторая страница — с курсора первой
  });
});

describe('отправка перед уходом в фон', () => {
  it('flushSyncNow отправляет накопленное сразу, не дожидаясь паузы', async () => {
    const { scheduleSyncSoon, flushSyncNow } = await import('./sync');
    await seedSync();
    const past = new Date(Date.now() - 1000).toISOString();
    await db.tasks.put({ id: 't-bg', title: 'перед блокировкой', updatedAt: past, deletedAt: null } as never);
    const sent: { table: string; id: string; updatedAt: string }[] = [];
    const order: string[] = [];
    let keepalive: boolean | undefined;
    mockFetch((url, init) => {
      if (url.includes('/sync/pull')) {
        order.push('pull');
        return jsonRes({ records: [], hasMore: false, nextAfter: 0 });
      }
      if (url.includes('/sync/push')) {
        order.push('push');
        keepalive = init?.keepalive;
        sent.push(...(JSON.parse(String(init?.body)) as { records: typeof sent }).records);
        return jsonRes({ ok: true });
      }
      throw new Error(`неожиданный запрос: ${url}`);
    });
    scheduleSyncSoon();
    flushSyncNow();
    // Дождаться ВСЕГО круга (отправка, потом приём): он стартовал из
    // flushSyncNow без ожидания, и оборванный на середине круг ушёл бы в
    // следующие тесты с настоящей сетью.
    for (let i = 0; i < 100 && order.length < 2; i++) await new Promise((res) => setTimeout(res, 10));
    expect(sent.map((s) => s.id)).toEqual(['t-bg']);
    // Маленькая пачка едет с keepalive — доедет и из свёрнутого приложения.
    expect(keepalive).toBe(true);
    // И отправка идёт ПЕРВОЙ: приём перед ней iPhone мог бы уже не дождаться.
    expect(order).toEqual(['push', 'pull']);
  });

  it('без накопленного flushSyncNow ничего не запускает', async () => {
    const { flushSyncNow } = await import('./sync');
    await seedSync();
    let calls = 0;
    mockFetch(() => {
      calls++;
      return jsonRes({ records: [], hasMore: false, nextAfter: 0 });
    });
    flushSyncNow();
    await new Promise((res) => setTimeout(res, 30));
    expect(calls).toBe(0);
  });
});

describe('просьба о повторном круге не теряется', () => {
  it('вызов в хвосте цикла (после кругов, до конца) даёт новый цикл', async () => {
    await seedSync();
    let pullCalls = 0;
    let kicked = false;
    mockFetch((url) => {
      if (url.includes('/sync/pull')) pullCalls++;
      return jsonRes({ records: [], hasMore: false, nextAfter: 0, ok: true });
    });
    // Хвост цикла — запись lastSyncedAt. Ловим её и просим ещё круг ровно там:
    // раньше finally стирал флаг, и сигнал сокета откатывался к минутному опросу.
    const realPut = db.sync.put.bind(db.sync);
    vi.spyOn(db.sync, 'put').mockImplementation(((obj: { lastSyncedAt?: string }, key?: string) => {
      if (!kicked && obj.lastSyncedAt && obj.lastSyncedAt !== '') {
        kicked = true;
        void runSync();
      }
      return realPut(obj as never, key as never);
    }) as never);
    await runSync();
    for (let i = 0; i < 50 && pullCalls < 2; i++) await new Promise((res) => setTimeout(res, 10));
    expect(kicked).toBe(true);
    expect(pullCalls).toBe(2);
  });
});

describe('эхо: принятое с сервера не уезжает обратно', () => {
  it('запись, применённая по pull, в следующую отправку не попадает; правленная — попадает', async () => {
    const key = await seedSync();
    mockQuietNetwork();
    await runSync(); // knownTables и курсоры на месте
    // Чужая правка СВЕЖЕЕ нашего прошлого круга — обычное дело: именно так
    // её метка и попадает в наше окно отправки.
    await new Promise((res) => setTimeout(res, 5));
    const t = new Date().toISOString();
    const ct = await encryptJSON(key, { id: 'echo', title: 'чужая', updatedAt: t, deletedAt: null });
    const sent: { id: string }[] = [];
    let served = false;
    mockFetch((url, init) => {
      if (url.includes('/sync/pull')) {
        if (served) return jsonRes({ records: [], hasMore: false, nextAfter: 5 });
        served = true;
        return jsonRes({
          records: [{ table: 'tasks', id: 'echo', updatedAt: t, deletedAt: null, ciphertext: ct }],
          hasMore: false,
          nextAfter: 5,
        });
      }
      sent.push(...(JSON.parse(String(init?.body)) as { records: { id: string }[] }).records);
      return jsonRes({ ok: true });
    });
    await runSync();
    expect(await db.tasks.get('echo')).toBeTruthy();
    // Метка чужой правки попадает в окно отправки — но это та же строка, что
    // пришла: уезжать обратно (с фотографиями по сотням килобайт) ей незачем.
    expect(sent.map((r) => r.id)).not.toContain('echo');
    // А правленная здесь получает новую метку и едет как положено. Правим
    // напрямую в базе, а не через repo: тот заводит таймер отложенной
    // отправки, который пережил бы тест и выстрелил бы в соседнем.
    await db.tasks.update('echo', { title: 'моя', updatedAt: new Date().toISOString() });
    await runSync();
    expect(sent.map((r) => r.id)).toContain('echo');
  });
});

describe('перешли в другой аккаунт — принятое из прежнего уходит в новый', () => {
  // Метка «пришло с сервера» не знала, с какого: в новый аккаунт запись не
  // уезжала, курсор уходил вперёд, и там её не было, пока её не изменят.

  /** Телефон в acc-1: своя задача и ещё одна с другого устройства; отправка в
   *  acc-1 срывается. Возвращает переход в acc-2 и то, что туда ушло. */
  async function phone(duringPull: (move: () => Promise<unknown>) => unknown = () => {}) {
    const key = await seedSync();
    const updatedAt = new Date().toISOString();
    const row = { id: 'fromA', title: 'с другого устройства', updatedAt, deletedAt: null };
    const records = [{ table: 'tasks', id: 'fromA', updatedAt, deletedAt: null, ciphertext: await encryptJSON(key, row) }];
    await db.tasks.put({ id: 'mine', title: 'своя', updatedAt, deletedAt: null } as never);
    const code = encodePairing({ v: 1, accountId: 'acc-2', authToken: 'tok-2', key: await exportKeyRaw(await generateKey()) });
    const move = () => connectSync(code, async () => true);
    const inNew: string[] = [];
    mockFetch(async (url, init) => {
      if (url.includes('/account/check')) return jsonRes({ exists: true, records: 0 });
      const isNew = new Headers(init?.headers).get('X-Account') === 'acc-2';
      if (url.includes('/sync/pull')) {
        if (isNew) return jsonRes({ records: [], hasMore: false, nextAfter: 0 });
        await duringPull(move);
        return jsonRes({ records, hasMore: false, nextAfter: 1 });
      }
      if (!isNew) return jsonRes500();
      inNew.push(...(JSON.parse(String(init?.body)) as { records: { id: string }[] }).records.map((r) => r.id));
      return jsonRes({ ok: true });
    });
    return { move, inNew };
  }

  it('после обмена, в котором сорвалась отправка', async () => {
    const { move, inNew } = await phone();
    await expect(runSync()).rejects.toThrow();
    expect(await unsentRecords()).toHaveLength(1); // в прежнем аккаунте чужая уже есть
    await move();
    expect(await unsentRecords()).toHaveLength(2); // а в новом — ещё нет
    await runSync();
    expect(inNew.sort()).toEqual(['fromA', 'mine']);
  });

  it('посреди идущего обмена', async () => {
    const { inNew } = await phone((move) => move());
    await runSync();
    expect(inNew.sort()).toEqual(['fromA', 'mine']);
  });
});

describe('сколько ждёт отправки', () => {
  it('своё неотправленное — да; отправленное, принятое с сервера и куски снимков — нет', async () => {
    const key = await seedSync();
    const old = '2026-12-01T10:00:00.000Z';
    await db.tasks.put({ id: 'sent', title: 'a', updatedAt: old, deletedAt: null } as never);
    mockQuietNetwork();
    await runSync();
    expect(await unsentRecords()).toHaveLength(0);

    // Чужая правка пришла, а отправка после неё сорвалась: метка у принятой
    // записи свежее курсора, но отправлять её незачем.
    const later = new Date(Date.now() + 1000).toISOString();
    const theirs = { id: 'theirs', title: 'b', updatedAt: later, deletedAt: null };
    const records = [{ table: 'tasks', id: 'theirs', updatedAt: later, deletedAt: null, ciphertext: await encryptJSON(key, theirs) }];
    await db.tasks.put({ id: 'mine', title: 'c', updatedAt: new Date().toISOString(), deletedAt: null } as never);
    await db.noteFiles.put({ id: 'n1:0', noteId: 'n1', updatedAt: new Date().toISOString(), deletedAt: null } as never);
    mockFetch((url) => (url.includes('/sync/pull') ? jsonRes({ records, hasMore: false, nextAfter: 1 }) : jsonRes500()));
    await expect(runSync()).rejects.toThrow();
    expect((await db.tasks.get('theirs'))?.title).toBe('b');
    expect(await unsentRecords()).toHaveLength(1);
  });
});

describe('имя устройства', () => {
  it('два одновременных запроса имени дают одно имя — то, что сохранено', async () => {
    // Первый обмен после обновления зовёт выдачу сразу из двух мест: круг
    // обмена и живое соединение. Без общей выдачи у устройства было бы два
    // имени, и сервер отдавал бы ему его же записи.
    const { ensureDeviceId } = await import('./sync');
    await seedSync();
    const c = (await getSyncConfig())!;
    const [a, b] = await Promise.all([ensureDeviceId(c), ensureDeviceId(c)]);
    expect(a.deviceId).toBeTruthy();
    expect(a.deviceId).toBe(b.deviceId);
    expect((await getSyncConfig())?.deviceId).toBe(a.deviceId);
  });
});

describe('полное перечитывание', () => {
  it('сбрасывает курсоры и меняет имя устройства — сервер отдаст прежние свои записи как чужие', async () => {
    const { requestFullResync } = await import('./sync');
    await seedSync();
    mockQuietNetwork();
    await runSync();
    const before = await getSyncConfig();
    await patchSyncConfig({ lastPullSeq: 77 });
    await requestFullResync();
    const after = await getSyncConfig();
    expect(after?.lastPullSeq).toBe(0);
    expect(after?.lastPushAt).toBe('');
    expect(after?.deviceId).toBeTruthy();
    expect(after?.deviceId).not.toBe(before?.deviceId);
  });

  it('просьба во время идущего круга не перезаписывается его курсорами', async () => {
    const { requestFullResync } = await import('./sync');
    await seedSync();
    mockQuietNetwork();
    await runSync();
    const urls: string[] = [];
    let resolvePull: (() => void) | null = null;
    let pulls = 0;
    mockFetch(async (url) => {
      if (url.includes('/sync/pull')) {
        urls.push(url);
        pulls++;
        if (pulls === 1) await new Promise<void>((r) => (resolvePull = r)); // первый круг завис на приёме
        return jsonRes({ records: [], hasMore: false, nextAfter: 33 });
      }
      return jsonRes({ ok: true });
    });
    const first = runSync();
    for (let i = 0; i < 50 && !resolvePull; i++) await new Promise((res) => setTimeout(res, 5));
    await requestFullResync(); // пока круг идёт
    resolvePull!();
    await first;
    // Круг дописал бы lastPullSeq=33 поверх сброса — но сброс повторился в
    // его следующем круге, и тот пошёл с нуля.
    expect(urls.length).toBeGreaterThanOrEqual(2);
    expect(urls[urls.length - 1]).toContain('after=0');
  });
});

describe('напоминание задачи, пришедшей с другого устройства', () => {
  it('задачу выполнили на устройстве без уведомлений — этот телефон снимает её напоминание', async () => {
    // Мак без пушей закрыл задачу; напоминание стоит на подписке этого
    // телефона — раньше оно приходило о сделанном деле.
    const store = new Map([['life-hub-push-sub', JSON.stringify({ endpoint: 'https://push.example/1' })]]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: () => {}, removeItem: () => {} });
    const key = await seedSync();
    const older = '2026-09-25T10:00:00.000Z';
    const newer = '2026-09-25T11:00:00.000Z';
    const task = { id: 't1', title: 'Позвонить в банк', dueDate: '2099-01-01', dueTime: '14:30', remindBefore: 15, deletedAt: null };
    await db.tasks.put({ ...task, completedAt: null, updatedAt: older } as never);
    const ct = await encryptJSON(key, { ...task, completedAt: newer, updatedAt: newer });
    const cancels: string[] = [];
    mockFetch((url, init) => {
      if (url.includes('/sync/pull'))
        return jsonRes({ records: [{ table: 'tasks', id: 't1', updatedAt: newer, deletedAt: null, ciphertext: ct }], hasMore: false, nextAfter: 3 });
      if (url.includes('/cancel')) cancels.push(String(init?.body));
      return jsonRes({ ok: true });
    });
    try {
      await runSync();
      await vi.waitFor(() => expect(cancels).toEqual([JSON.stringify({ taskId: 't1' })]));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('непрозрачные id на проводе (задача 35)', () => {
  const T0 = '2026-09-25T09:00:00.000Z';
  const T1 = '2026-09-25T10:00:00.000Z';
  const T2 = '2026-09-25T11:00:00.000Z';
  const log = (value: number, updatedAt: string) => ({
    id: 'health:weight:2026-09-25', metricId: 'health:weight', date: '2026-09-25', value,
    createdAt: T0, updatedAt, deletedAt: null,
  });
  type Sent = { table: string; id: string; updatedAt: string; ciphertext: string };
  /** Сеть: заданные ответы pull, сбор отправленного и вызовов /sync/rename. */
  function net(pulls: unknown[], renameReplies: unknown[] = []) {
    const sent: Sent[] = [];
    const renames: unknown[] = [];
    const urls: string[] = [];
    mockFetch((url, init) => {
      if (url.includes('/sync/pull')) {
        urls.push(url);
        return jsonRes(pulls.shift() ?? { records: [], hasMore: false, nextAfter: 0 });
      }
      if (url.includes('/sync/push')) {
        sent.push(...(JSON.parse(String(init?.body)) as { records: Sent[] }).records);
        return jsonRes({ ok: true });
      }
      if (url.includes('/sync/rename')) {
        renames.push(JSON.parse(String(init?.body)).rename);
        const next = renameReplies.shift();
        return next === 404 ? new Response('', { status: 404 }) : jsonRes(next ?? { ok: true, ids: [] });
      }
      return jsonRes({ ok: true });
    });
    return { sent, renames, urls };
  }

  it('замеры, снимки и семья уходят под *2 с HMAC и выравниванием; задачи — как были', async () => {
    const key = await seedSync();
    const now = new Date().toISOString();
    await db.metrics.put({ id: 'health:hemoglobin', name: 'Гемоглобин', createdAt: now, updatedAt: now, deletedAt: null } as never);
    await db.metricLogs.put(log(81.5, now) as never);
    await db.taskPhotos.put({ id: `${'a'.repeat(64)}_0`, taskId: 't1', createdAt: now, updatedAt: now, deletedAt: null } as never);
    await db.tasks.put({ id: 't1', title: 'Сдать анализы', createdAt: now, updatedAt: now, deletedAt: null } as never);
    const { sent } = net([]);
    await runSync();

    expect(sent.map((r) => r.table).sort()).toEqual(['metricLogs2', 'metrics2', 'taskPhotos2', 'tasks']);
    const k = await wireIdKey(key);
    // Тот же ключ, импортированный заново (второе устройство), даёт тот же id.
    const k2 = await wireIdKey(await importKeyRaw(await exportKeyRaw(key)));
    const logOut = sent.find((r) => r.table === 'metricLogs2')!;
    expect(logOut.id).toBe(await wireId(k, 'metricLogs', 'health:weight:2026-09-25'));
    expect(logOut.id).toBe(await wireId(k2, 'metricLogs', 'health:weight:2026-09-25'));
    // Эталон, посчитанный вне приложения (Python hmac): смена метки, обрезки
    // или вывода ключа разделила бы одну запись на два id между версиями.
    const fixed = await wireIdKey(await importKeyRaw('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'));
    expect(await wireId(fixed, 'metricLogs', 'health:weight:2026-09-25')).toBe('uYaEefmKqKNQUxRfcSY_Bg');
    for (const r of sent.filter((x) => x.table !== 'tasks')) {
      expect(r.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(r.id).not.toMatch(/health|2026|aaaa/);
      // base64url → байты: iv 12 + тег 16, остальное — выровненный JSON.
      const bytes = Buffer.from(r.ciphertext, 'base64url').length;
      expect((bytes - 28) % 512).toBe(0);
    }
    expect((await decryptJSON<{ id: string }>(key, logOut.ciphertext)).id).toBe('health:weight:2026-09-25');
    expect(sent.find((r) => r.table === 'tasks')?.id).toBe('t1');
  });

  it('«новейший побеждает» — по id из шифротекста: входящая старее не затирает, свежее — применяется без эха', async () => {
    const key = await seedSync();
    const k = await wireIdKey(key);
    await db.metricLogs.put(log(80.1, T1) as never);
    const wid = await wireId(k, 'metricLogs', 'health:weight:2026-09-25');
    const older = { table: 'metricLogs2', id: wid, updatedAt: T0, deletedAt: null, ciphertext: await encryptJSON(key, log(80.5, T0), 512) };
    const { sent } = net([{ records: [older], hasMore: false, nextAfter: 3 }]);
    await patchSyncConfig({ lastPushAt: T0 });
    await runSync();
    expect((await db.metricLogs.get('health:weight:2026-09-25'))?.value).toBe(80.1);
    expect(sent.filter((r) => r.table === 'metricLogs2').map((r) => r.id)).toContain(wid);

    const newer = { ...older, updatedAt: T2, ciphertext: await encryptJSON(key, log(80.9, T2), 512) };
    const again = net([{ records: [newer], hasMore: false, nextAfter: 4 }]);
    await runSync();
    expect((await db.metricLogs.get('health:weight:2026-09-25'))?.value).toBe(80.9);
    expect(again.sent.filter((r) => r.table === 'metricLogs2')).toEqual([]); // эхо не уехало
  });

  it('открытые id прежних версий: применяются, обратно не уезжают, сервер переносит по посчитанным парам', async () => {
    const key = await seedSync();
    await patchSyncConfig({ healthResent: true, lastPushAt: T0 });
    const k = await wireIdKey(key);
    const plain = { table: 'metricLogs', id: 'health:weight:2026-09-25', updatedAt: T1, deletedAt: null, ciphertext: await encryptJSON(key, log(79.9, T1)) };
    const { sent, renames } = net(
      [{ records: [plain], hasMore: false, nextAfter: 5, plainIds: true }],
      [
        { ok: true, ids: [{ table: 'metricLogs', id: 'health:weight:2026-09-25' }, { table: 'tasks', id: 't1' }] },
        { ok: true, ids: [] },
      ],
    );
    const r = await runSync();
    expect(r).not.toBeNull();
    expect((await db.metricLogs.get('health:weight:2026-09-25'))?.value).toBe(79.9);
    expect(sent).toEqual([]); // принятое — не эхом
    expect(renames).toEqual([
      [],
      [{ table: 'metricLogs', id: 'health:weight:2026-09-25', to: await wireId(k, 'metricLogs', 'health:weight:2026-09-25') }],
    ]);
  });

  it('сервер без /sync/rename (404) — обмен успешен, открытые остаются до следующего раза', async () => {
    await seedSync();
    net([{ records: [], hasMore: false, nextAfter: 1, plainIds: true }], [404]);
    expect(await runSync()).not.toBeNull();
  });

  it('курсор: первый круг 1.41 читает с нуля; отрезок, пройденный 1.40 во второй вкладке, перечитывается', async () => {
    await seedSync();
    const first = net([]);
    await runSync(); // knownTables
    await patchSyncConfig({ lastPullSeq: 50, opaquePullSeq: undefined });
    const a = net([{ records: [], hasMore: false, nextAfter: 60 }]);
    await runSync();
    expect(a.urls[0]).toContain('after=0');
    expect((await getSyncConfig())?.opaquePullSeq).toBe(60);
    await patchSyncConfig({ lastPullSeq: 90 }); // старая вкладка ушла вперёд, пропуская *2
    const b = net([{ records: [], hasMore: false, nextAfter: 95 }]);
    await runSync();
    expect(b.urls[0]).toContain('after=60');
    expect(first.urls.length).toBeGreaterThan(0);
  });

  it('история замеров уходит под *2 один раз, даже старее курсора отправки', async () => {
    await seedSync();
    await db.metricLogs.put(log(81, '2026-01-01T00:00:00.000Z') as never);
    await patchSyncConfig({ lastPushAt: T0 });
    const a = net([]);
    await runSync();
    expect(a.sent.map((r) => r.table)).toEqual(['metricLogs2']);
    expect((await getSyncConfig())?.healthResent).toBe(true);
    const b = net([]);
    await runSync();
    expect(b.sent).toEqual([]);
  });

  it('замер с устройства на 1.40, принятый в том же круге, тоже уходит под *2', async () => {
    // Иначе отсечка эха пропустила бы его, флаг переотправки встал бы, и
    // перенос оставил бы на сервере невыровненную длину навсегда.
    const key = await seedSync();
    const pulled = log(80, T1);
    const { sent } = net([{
      records: [{ seq: 1, table: 'metricLogs', id: pulled.id, updatedAt: T1, deletedAt: null, ciphertext: await encryptJSON(key, pulled) }],
      hasMore: false, nextAfter: 1,
    }]);
    await runSync();
    expect(sent.map((r) => r.table)).toEqual(['metricLogs2']);
  });
});

// Профиль держит у себя копию последнего веса: её читают «Главная» и ИМТ.
// Догоняла она дневник только при замере на ЭТОМ устройстве — вес, введённый
// на телефоне, на ноутбуке показывался в «Замерах», а «Главная» и ИМТ
// оставались на прежнем числе, пока здесь не введут или не удалят замер.
describe('вес с другого устройства доходит до профиля', () => {
  const T1 = '2026-11-15T08:00:00.000Z';
  const T2 = '2026-11-15T09:00:00.000Z';
  const weight = (date: string, value: number, updatedAt: string, deletedAt: string | null = null) => ({
    id: `health:weight:${date}`, metricId: 'health:weight', date, value, createdAt: T1, updatedAt, deletedAt,
  });

  it('новый замер обновляет профиль, его удаление возвращает прежний', async () => {
    const key = await seedSync();
    await db.settings.put({ ...DEFAULT_SETTINGS, profile: { name: 'Аня', heightCm: 170, weightKg: 80 } });
    await db.metricLogs.put(weight('2026-11-14', 80, '2026-11-14T08:00:00.000Z') as never);
    const k = await wireIdKey(key);
    const wid = await wireId(k, 'metricLogs', 'health:weight:2026-11-15');
    const rec = async (row: ReturnType<typeof weight>) => ({
      table: 'metricLogs2', id: wid, updatedAt: row.updatedAt, deletedAt: row.deletedAt,
      ciphertext: await encryptJSON(key, row, 512),
    });
    const pulls: unknown[] = [{ records: [await rec(weight('2026-11-15', 78.4, T1))], hasMore: false, nextAfter: 1 }];
    mockFetch((url) =>
      url.includes('/sync/pull') ? jsonRes(pulls.shift() ?? { records: [], hasMore: false, nextAfter: 0 }) : jsonRes({ ok: true }),
    );
    const profile = async () => (await db.settings.get('app'))?.profile;

    await runSync();
    expect(await profile()).toEqual({ name: 'Аня', heightCm: 170, weightKg: 78.4 });

    pulls.push({ records: [await rec(weight('2026-11-15', 78.4, T2, T2))], hasMore: false, nextAfter: 2 });
    await runSync();
    expect((await profile())?.weightKg).toBe(80);
  });
});
