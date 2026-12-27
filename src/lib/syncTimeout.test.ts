// Срок ожидания у запросов обмена. Отдельным файлом: повисший круг держит замок
// обмена в памяти модуля, и поломка здесь уронила бы все тесты обмена разом.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { db, DEFAULT_SETTINGS } = await import('../db/db');
const { generateKey, encryptJSON } = await import('./crypto');
const { runSync } = await import('./sync');

const realFetch = globalThis.fetch;
const jsonRes = (data: unknown) => new Response(JSON.stringify(data));
const quiet = (url: string) =>
  jsonRes(url.includes('/sync/pull') ? { records: [], hasMore: false, nextAfter: 0 } : { ok: true });

function mockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init)) as typeof fetch;
}

async function seedSync(): Promise<CryptoKey> {
  const key = await generateKey();
  await db.sync.put({
    id: 'config', accountId: 'acc-1', authToken: 'tok-1', key, enabled: true,
    lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
  } as never);
  return key;
}

describe('срок ожидания у запросов обмена', () => {
  // Часы подменяем только у таймеров: база и WebCrypto живут по настоящим.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(async () => {
    vi.useRealTimers();
    globalThis.fetch = realFetch;
    await Promise.all(db.tables.map((t) => t.clear()));
  });

  /** Крутить часы, пока обмен не кончится, но не дольше ms. Часы идут, только
   *  когда обмен ждёт именно их: иначе на медленной машине они убегали вперёд
   *  настоящей работы (база, шифр), и тест падал через раз. */
  async function pass(ms: number, finished: () => boolean) {
    const giveUp = performance.now() + 4_000;
    for (let at = 0; at < ms && !finished() && performance.now() < giveUp; ) {
      if (vi.getTimerCount()) {
        await vi.advanceTimersByTimeAsync(5_000);
        at += 5_000;
      }
      await new Promise((r) => setImmediate(r));
    }
  }
  /** Сеть, которая отвечает через ms и, как настоящая, рвётся по сигналу. */
  const later = (ms: number, init: RequestInit | undefined, answer: () => Response) =>
    new Promise<Response>((resolve, reject) => {
      const id = setTimeout(() => resolve(answer()), ms);
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(id);
        reject(init.signal!.reason as Error);
      });
    });

  it('сервер молчит — запрос рвётся, причина сказана, следующий обмен проходит', async () => {
    await seedSync();
    await db.settings.put(DEFAULT_SETTINGS);
    mockFetch((_, init) => later(3_600_000, init, () => jsonRes({})));
    let failed = '';
    void runSync().catch((e: unknown) => (failed = String(e)));
    await pass(90_000, () => failed !== '');
    expect(failed).not.toBe('');
    expect((await db.settings.get('app'))?.syncFailedReason).toBe('нет связи с сервером');

    mockFetch(quiet);
    expect(await runSync()).not.toBeNull();
  });

  it('медленная, но живая загрузка страницы не рвётся, сколько бы ни шла', async () => {
    const key = await seedSync();
    const row = { id: 't-slow', title: 'Доехала', updatedAt: '2026-12-01T10:00:00.000Z', deletedAt: null };
    const page = JSON.stringify({
      records: [{ table: 'tasks', id: row.id, updatedAt: row.updatedAt, deletedAt: null, ciphertext: await encryptJSON(key, row) }],
      hasMore: false,
      nextAfter: 1,
    });
    mockFetch((url, init) => {
      if (!url.includes('/sync/pull')) return jsonRes({ ok: true });
      // Десять кусков по сорок секунд: почти семь минут на одну страницу.
      const size = Math.ceil(page.length / 10);
      let i = 0;
      return new Response(
        new ReadableStream({
          async pull(ctl) {
            await later(40_000, init, () => jsonRes({}));
            ctl.enqueue(new TextEncoder().encode(page.slice(i * size, ++i * size)));
            if (i * size >= page.length) ctl.close();
          },
        }),
      );
    });
    let done: unknown = null;
    void runSync().then((r) => (done = r));
    await pass(8 * 60_000, () => done !== null);
    expect(done).toMatchObject({ pulled: 1 });
    expect((await db.tasks.get('t-slow'))?.title).toBe('Доехала');
  });

  it('загрузка замерла на середине — рвётся', async () => {
    await seedSync();
    mockFetch((_, init) =>
      new Response(
        new ReadableStream({
          start(ctl) {
            ctl.enqueue(new TextEncoder().encode('{"records":['));
            init?.signal?.addEventListener('abort', () => ctl.error(init.signal!.reason));
          },
        }),
      ),
    );
    let failed = '';
    void runSync().catch((e: unknown) => (failed = String(e)));
    await pass(90_000, () => failed !== '');
    expect(failed).not.toBe('');
  });

  it('большой снимок на медленной сети (64 кбит/с) уходит', async () => {
    await seedSync();
    const t = new Date(Date.now() - 1000).toISOString();
    await db.taskPhotos.put({ id: 'p1', taskId: 't1', data: 'x'.repeat(1_100_000), updatedAt: t, deletedAt: null } as never);
    let sent = 0;
    mockFetch((url, init) => {
      if (url.includes('/sync/pull')) return quiet(url);
      sent = String(init?.body).length;
      return later(sent / 8, init, () => jsonRes({ ok: true }));
    });
    let done: unknown = null;
    void runSync().then((r) => (done = r), (e: unknown) => (done = e));
    await pass(5 * 60_000, () => done !== null);
    expect(sent, 'снимок и правда большой').toBeGreaterThan(1_400_000);
    expect(done).toMatchObject({ pushed: 1 });
  });
});
