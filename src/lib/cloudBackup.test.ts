// Защита единственной облачной копии от перезаписи «пустым» устройством.
//
// Хранение latest-only: /backup/put стирает прежнюю копию и кладёт новую. При
// этом часть таблиц — история цикла и семейная переписка — дельта-синком НЕ
// возится (см. SYNCED_TABLES в lib/sync.ts) и существует ровно на том
// устройстве, где её вводили. А отметка «копия создана» лежит в settings,
// которые между устройствами тоже не синхронизируются, — то есть на втором
// телефоне в настройках всегда горело «копию ещё не делали».
//
// Отсюда сценарий потери: копия сделана с основного устройства, человек
// открывает настройки на втором, видит «ещё не создана», жмёт «Сохранить
// сейчас» — и полная копия заменяется снапшотом без цикла и без переписки.
// Вернуть неоткуда.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { db } = await import('../db/db');
const { generateKey } = await import('./crypto');
const { encryptJSON, decryptJSON } = await import('./crypto');
const { pushAccountSnapshot, BackupWouldLoseDataError, BackupCheckFailedError } = await import('./cloudBackup');

const realFetch = globalThis.fetch;

/** Что «лежит в облаке» на время теста. null — копии нет. */
let remote: { chunks: { chunk: number; ciphertext: string }[]; updatedAt: string | null } = {
  chunks: [],
  updatedAt: null,
};
/** Манифест копии: несколько чисел о её содержимом под шифром. null — копия
 *  снята прежней версией и манифеста не имеет. */
let remoteManifest: string | null = null;
let putCalls = 0;

async function seedSync() {
  const key = await generateKey();
  await db.sync.put({
    id: 'config',
    enabled: true,
    accountId: 'acc-1',
    authToken: 'tok-1',
    key,
    lastPulledAt: null,
  } as never);
  return key;
}

/** Положить в «облако» копию с заданным числом записей цикла. */
async function putRemote(key: CryptoKey, cycleDays: number) {
  const file = {
    app: 'life-hub',
    schemaVersion: 12,
    exportedAt: '2026-07-01T00:00:00.000Z',
    data: {
      cycleDays: Array.from({ length: cycleDays }, (_, i) => ({ date: `2026-01-${i + 1}` })),
      familyMessages: [],
    },
  };
  remote = {
    chunks: [{ chunk: 0, ciphertext: await encryptJSON(key, JSON.stringify(file)) }],
    updatedAt: '2026-07-01T00:00:00.000Z',
  };
}

describe('перезапись облачной копии', () => {
  beforeEach(async () => {
    putCalls = 0;
    remote = { chunks: [], updatedAt: null };
    remoteManifest = null;
    await Promise.all([db.sync.clear(), db.cycleDays.clear(), db.cycleSettings.clear()]);
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.endsWith('/backup/meta')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              updatedAt: remote.updatedAt,
              total: remote.chunks.length,
              manifest: remoteManifest,
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/backup/get')) {
        return Promise.resolve(new Response(JSON.stringify(remote), { status: 200 }));
      }
      if (url.endsWith('/backup/put')) {
        putCalls++;
        return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;
  });

  it('устройство без данных НЕ затирает полную копию', async () => {
    const key = await seedSync();
    await putRemote(key, 214); // на основном устройстве 214 дней цикла
    // здесь — ни одного

    await expect(pushAccountSnapshot()).rejects.toThrow(BackupWouldLoseDataError);
    expect(putCalls, 'запись вообще не должна была уйти').toBe(0);
  });

  it('в ошибке сказано, чего именно лишимся и от какого числа копия', async () => {
    // Без чисел сообщение бесполезно: «что-то потеряется» человек прочитает
    // как «опять что-то не так» и нажмёт «всё равно».
    const key = await seedSync();
    await putRemote(key, 214);
    try {
      await pushAccountSnapshot();
      expect.unreachable('должно было бросить');
    } catch (e) {
      expect(e).toBeInstanceOf(BackupWouldLoseDataError);
      const err = e as InstanceType<typeof BackupWouldLoseDataError>;
      expect(err.losing).toContainEqual({ table: 'cycleDays', had: 214, now: 0 });
      expect(err.remoteDate).toBe('2026-07-01T00:00:00.000Z');
    }
  });

  it('force записывает: осознанное «да, всё равно заменить»', async () => {
    const key = await seedSync();
    await putRemote(key, 214);
    await expect(pushAccountSnapshot(true)).resolves.toBeGreaterThan(0);
    expect(putCalls).toBe(1);
  });

  it('данных стало БОЛЬШЕ — пишем молча, вопросов не задаём', async () => {
    const key = await seedSync();
    await putRemote(key, 2);
    await db.cycleDays.bulkPut([
      { date: '2026-01-01' },
      { date: '2026-01-02' },
      { date: '2026-01-03' },
    ] as never[]);
    await expect(pushAccountSnapshot()).resolves.toBeGreaterThan(0);
    expect(putCalls).toBe(1);
  });

  it('копии в облаке нет — первая запись проходит', async () => {
    await seedSync();
    await expect(pushAccountSnapshot()).resolves.toBeGreaterThan(0);
    expect(putCalls).toBe(1);
  });

  // DATA-1. Раньше любой сбой сверки читался как «копии нет»: один сорванный
  // запрос — и почти пустой телефон записывал себя поверх полной копии. «Не
  // знаю» и «пусто» — разные ответы: пишем только после второго.
  describe('облако не сказало, что в нём лежит, — не пишем', () => {
    const answer = (body: string, status: number) => () => Promise.resolve(new Response(body, { status }));
    it.each<[string, () => Promise<Response>]>([
      ['обрыв сети', () => Promise.reject(new TypeError('Failed to fetch'))],
      // Тело нарочно похоже на «копии нет»: решать должен код ответа.
      ['503', answer('{"updatedAt":null,"total":0,"manifest":null}', 503)],
      ['401', answer('{"error":"unauthorized"}', 401)],
      ['страница входа в Wi-Fi вместо ответа', answer('<html>Войдите в сеть</html>', 200)],
      ['ответ без числа кусков', answer('{}', 200)],
    ])('%s', async (_name, metaAnswer) => {
      const key = await seedSync();
      await putRemote(key, 214);
      const prev = globalThis.fetch;
      let broken = true;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
        broken && String(input).endsWith('/backup/meta')
          ? metaAnswer()
          : prev(input as RequestInfo, init)) as typeof fetch;

      await expect(pushAccountSnapshot()).rejects.toThrow(BackupCheckFailedError);
      expect(putCalls, 'запись не должна была уйти').toBe(0);

      // Связь вернулась — защита на месте, копия по-прежнему цела.
      broken = false;
      await expect(pushAccountSnapshot()).rejects.toThrow(BackupWouldLoseDataError);
      expect(putCalls).toBe(0);
    });
  });

  it('синхронизация выключена — копии нет и запроса нет', async () => {
    const spy = vi.fn();
    globalThis.fetch = spy as unknown as typeof fetch;
    await expect(pushAccountSnapshot()).resolves.toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('защита копии не зависит от её размера', () => {
  beforeEach(async () => {
    putCalls = 0;
    remote = { chunks: [], updatedAt: null };
    remoteManifest = null;
    await Promise.all([db.sync.clear(), db.cycleDays.clear(), db.cycleSettings.clear()]);
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.endsWith('/backup/meta')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ updatedAt: remote.updatedAt, total: remote.chunks.length, manifest: remoteManifest }),
            { status: 200 },
          ),
        );
      }
      // Скачивание копии ПАДАЕТ — ровно то, что случается, когда копия
      // большая: не хватило памяти или вышел таймаут. Ответ начался, но до
      // конца не дошёл — не то же самое, что нет связи.
      if (url.endsWith('/backup/get')) {
        const torn = new ReadableStream({ start: (c) => c.error(new TypeError('network error')) });
        return Promise.resolve(new Response(torn, { status: 200 }));
      }
      if (url.endsWith('/backup/put')) {
        putCalls++;
        return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;
  });

  it('копия не затирается, даже когда скачать её не удалось', async () => {
    // Раньше это и был самый опасный случай: ошибка скачивания означала
    // «пиши так», и защита молча отключалась тем вернее, чем больше данных
    // было под угрозой.
    const key = await seedSync();
    remote.chunks = [{ chunk: 0, ciphertext: 'неважно' }];
    remote.updatedAt = '2026-07-01T00:00:00.000Z';
    remoteManifest = await encryptJSON(key, { cycleDays: 214, familyMessages: 900 });

    await expect(pushAccountSnapshot()).rejects.toThrow(BackupWouldLoseDataError);
    expect(putCalls, 'запись не должна была уйти').toBe(0);
  });

  it('в ошибке видно, чего именно лишились бы', async () => {
    const key = await seedSync();
    remote.chunks = [{ chunk: 0, ciphertext: 'неважно' }];
    remoteManifest = await encryptJSON(key, { cycleDays: 214 });

    try {
      await pushAccountSnapshot();
      throw new Error('ожидали отказ');
    } catch (e) {
      expect(e).toBeInstanceOf(BackupWouldLoseDataError);
      const err = e as InstanceType<typeof BackupWouldLoseDataError>;
      expect(err.losing.find((l) => l.table === 'cycleDays')?.had).toBe(214);
    }
  });

  it('когда терять нечего — копия пишется', async () => {
    const key = await seedSync();
    remote.chunks = [{ chunk: 0, ciphertext: 'неважно' }];
    remoteManifest = await encryptJSON(key, { cycleDays: 0, familyMessages: 0 });

    await pushAccountSnapshot();
    expect(putCalls).toBe(1);
  });

  // Копия есть, а что в ней — узнать не вышло. Молча не пишем, но и навсегда
  // не запираем: ошибка та же, что у более полной копии, и экран по ней
  // спрашивает «Заменить» — дальше пишет force.
  it.each<[string, () => Promise<string | null>]>([
    ['манифест зашифрован другим ключом', async () => encryptJSON(await generateKey(), { cycleDays: 214 })],
    ['манифест побит', async () => 'не шифротекст'],
    ['манифеста нет (копия прежней версии)', async () => null],
  ])('%s, и скачать копию не удалось — без спроса не пишем, force пишет', async (_name, manifest) => {
    await seedSync();
    remote.chunks = [{ chunk: 0, ciphertext: 'неважно' }];
    remote.updatedAt = '2026-07-01T00:00:00.000Z';
    remoteManifest = await manifest();

    const err = await pushAccountSnapshot().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackupWouldLoseDataError);
    expect(err).toMatchObject({ losing: [], remoteDate: '2026-07-01T00:00:00.000Z' });
    expect(putCalls, 'запись не должна была уйти').toBe(0);

    await expect(pushAccountSnapshot(true)).resolves.toBeGreaterThan(0);
    expect(putCalls).toBe(1);
  });

  // Сорванное скачивание само по себе не говорит, что случилось: сервер, не
  // осиливший большую копию, браузеру виден так же, как пропавшая сеть.
  // Различает повторный вопрос о копии: облако отвечает — дело в ней.
  it.each([
    ['связь пропала — «облако не ответило»', false, 'BackupCheckFailedError'],
    ['облако на связи, копию не отдаёт — «не прочитать», иначе тупик', true, 'BackupWouldLoseDataError'],
  ])('скачивание сорвалось: %s', async (_name, online, error) => {
    await seedSync();
    remote.chunks = [{ chunk: 0, ciphertext: 'неважно' }];
    const prev = globalThis.fetch;
    let torn = false;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/backup/get')) torn = true;
      return torn && !(online && String(input).endsWith('/backup/meta'))
        ? Promise.reject(new TypeError('Failed to fetch'))
        : prev(input as RequestInfo, init);
    }) as typeof fetch;
    await expect(pushAccountSnapshot()).rejects.toMatchObject({ name: error });
    expect(putCalls).toBe(0);
  });
});

describe('копия без годного манифеста сверяется целиком', () => {
  afterEach(() => db.cycleDays.clear());
  beforeEach(async () => {
    putCalls = 0;
    remoteManifest = null;
    await Promise.all([db.sync.clear(), db.cycleDays.clear(), db.cycleSettings.clear()]);
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/backup/put')) putCalls++;
      const meta = { updatedAt: remote.updatedAt, total: remote.chunks.length, manifest: remoteManifest };
      return Promise.resolve(new Response(JSON.stringify(url.endsWith('/backup/meta') ? meta : remote), { status: 200 }));
    }) as typeof fetch;
  });

  it('копия скачалась, но не читается (другой ключ) — не пишем', async () => {
    await seedSync();
    await putRemote(await generateKey(), 214);
    await expect(pushAccountSnapshot()).rejects.toMatchObject({ name: 'BackupWouldLoseDataError', losing: [] });
    expect(putCalls).toBe(0);
  });

  it('сведения говорят «копия есть», а кусков не пришло — не пишем', async () => {
    await seedSync();
    remote = { chunks: [], updatedAt: null };
    const prev = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/backup/meta')
        ? Promise.resolve(new Response('{"updatedAt":"2026-07-01T00:00:00.000Z","total":2,"manifest":null}', { status: 200 }))
        : prev(input as RequestInfo, init)) as typeof fetch;
    await expect(pushAccountSnapshot()).rejects.toMatchObject({ name: 'BackupWouldLoseDataError', losing: [] });
    expect(putCalls).toBe(0);
  });

  it('побит только манифест, а сама копия читается — сверяем по ней: беднее — отказ с числами, не беднее — пишем', async () => {
    const key = await seedSync();
    remoteManifest = 'не шифротекст';
    await putRemote(key, 2);
    await expect(pushAccountSnapshot()).rejects.toMatchObject({ losing: [{ table: 'cycleDays', had: 2, now: 0 }] });
    expect(putCalls).toBe(0);

    await db.cycleDays.bulkPut([{ date: '2026-01-01' }, { date: '2026-01-02' }] as never[]);
    await expect(pushAccountSnapshot()).resolves.toBeGreaterThan(0);
    expect(putCalls).toBe(1);
  });
});

describe('манифест уезжает вместе с копией', () => {
  it('в записи есть манифест, и в нём настоящие числа', async () => {
    // Без этого защита деградирует к старому пути молча: следующая проверка
    // не найдёт манифеста и снова пойдёт скачивать копию целиком.
    let body: string | null = null;
    const key = await seedSync();
    await db.cycleDays.bulkPut([
      { id: 'd1', date: '2026-08-01', updatedAt: '2026-08-01T00:00:00.000Z', deletedAt: null },
      { id: 'd2', date: '2026-08-02', updatedAt: '2026-08-02T00:00:00.000Z', deletedAt: null },
    ] as never[]);

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.endsWith('/backup/meta')) {
        return Promise.resolve(new Response(JSON.stringify({ updatedAt: null, total: 0, manifest: null }), { status: 200 }));
      }
      if (url.endsWith('/backup/put')) {
        body = String(init?.body ?? '');
        return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;

    await pushAccountSnapshot();

    expect(body).toBeTruthy();
    const parsed = JSON.parse(body!) as { manifest?: string };
    expect(parsed.manifest, 'манифест обязан уехать вместе с копией').toBeTruthy();
    const counts = await decryptJSON<Record<string, number>>(key, parsed.manifest!);
    expect(counts.cycleDays).toBe(2);
  });
});
