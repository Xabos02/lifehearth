// «Удалить навсегда» на нескольких своих устройствах: у каждого своя база и свои
// модули, сервер обмена — подставной, по правилам воркера (новее по updatedAt,
// чтение по порядку прихода, своё устройству не отдаётся).
//
// Удаление необратимо и уходит на все устройства, поэтому здесь важнее всего
// обратное: что оно НЕ стирает — правку, сделанную позже или ещё не отправленную.
//
// На тех же двух устройствах — фото тяжёлых заметок (notePhotos.ts): перевод в
// куски не затирает чужую правку и не теряет ни одного фото.

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import Dexie from 'dexie';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseEntity } from '../db/types';

// Холста в Node нет: превью — метка снимка без его веса.
vi.mock('./image', () => ({ compressImage: async (f: Blob) => `data:image/jpeg;base64,${btoa((await f.text()).slice(0, 9))}` }));

interface Rec { table: string; id: string; updatedAt: string; deletedAt: string | null; ciphertext: string }
const server = new Map<string, Rec & { seq: number; device: string }>();
let seq = 0;

interface Device {
  host: string;
  on: boolean;
  idb: IDBFactory;
  db: typeof import('../db/db').db;
  repo: typeof import('../db/repo');
  sync: typeof import('./sync');
  backup: typeof import('../db/backup');
  photos: typeof import('./notePhotos');
}
const devices: Device[] = [];

/** Что сделать, пока запрос «в пути»: правки посреди обмена, обрывы. */
let onPush: (() => Promise<unknown>) | null = null;
let onPull: (() => Promise<unknown>) | null = null;
/** Сколько записей сервер отдаёт за раз. */
let limit = Infinity;

async function answer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  if (!devices.find((d) => d.host === url.host)!.on) throw new TypeError('Failed to fetch');
  if (url.pathname === '/sync/push') {
    const body = JSON.parse(String(init?.body)) as { records: Rec[]; device?: string };
    await onPush?.();
    for (const r of body.records) {
      const prev = server.get(`${r.table}:${r.id}`);
      if (!prev || r.updatedAt > prev.updatedAt) server.set(`${r.table}:${r.id}`, { ...r, seq: ++seq, device: body.device ?? '' });
    }
    return Response.json({ ok: true });
  }
  if (url.pathname === '/sync/pull') {
    await onPull?.();
    const after = Number(url.searchParams.get('after'));
    const rest = [...server.values()].filter((r) => r.seq > after).sort((x, y) => x.seq - y.seq);
    const page = rest.slice(0, limit);
    return Response.json({
      records: page.filter((r) => r.device !== url.searchParams.get('device')),
      hasMore: rest.length > limit,
      nextAfter: page.at(-1)?.seq ?? after,
    });
  }
  return new Response('{}', { status: 404 });
}

/** Запустить приложение на устройстве: память чистая, база — какая была. */
async function start(d: Device): Promise<void> {
  vi.resetModules();
  vi.stubEnv('VITE_WORKER_URL', `https://${d.host}`);
  Dexie.dependencies.indexedDB = d.idb as never;
  d.db = (await import('../db/db')).db;
  d.repo = await import('../db/repo');
  d.sync = await import('./sync');
  d.backup = await import('../db/backup');
  d.photos = await import('./notePhotos');
  await d.db.open();
  vi.unstubAllEnvs();
}

/** Устройство со своей базой и своими модулями. */
async function load(name: string): Promise<Device> {
  const d = { host: `${name}.test`, on: true, idb: new IDBFactory() } as Device;
  await start(d);
  devices.push(d);
  return d;
}

/** Приложение закрыли и открыли. Только у b — он загружен последним. */
async function reopen(d: Device): Promise<void> {
  d.db.close();
  await start(d);
}

let a: Device;
let b: Device;
let c: Device;

beforeAll(async () => {
  a = await load('a');
  c = await load('c');
  b = await load('b'); // последним: см. «восстановление из копии»
}, 30_000);

const connect = async (d: Device, key: CryptoKey) =>
  d.db.sync.put({
    id: 'config', accountId: 'acc', authToken: 'tok', key, enabled: true, healthResent: true,
    lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
  });
let key: CryptoKey;
const realSetTimeout = globalThis.setTimeout;

beforeEach(async () => {
  server.clear();
  seq = 0;
  onPush = null;
  onPull = null;
  limit = Infinity;
  vi.stubGlobal('fetch', vi.fn(answer));
  // Обмен через 800 мс после правки выключен: круги здесь зовёт сам тест.
  vi.stubGlobal('setTimeout', ((f: () => void, ms?: number) => (ms === 800 ? 0 : realSetTimeout(f, ms))) as typeof setTimeout);
  key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  for (const d of devices) {
    d.on = true;
    // Базу — заново, а не очистить: fake-indexeddb хранит все прошлые транзакции
    // базы и перебирает их на каждую новую, к концу файла тесты шли втрое дольше.
    await d.db.delete();
    await d.db.open();
    await connect(d, key);
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Круг обмена у каждого по порядку. Пауза — чтобы время правок не совпало. */
async function sync(...ds: Device[]) {
  for (const d of ds) {
    await sleep(3);
    await d.sync.runSync();
  }
  await sleep(3);
}
const note = (d: Device, id: string) => d.db.notes.get(id);
const files = async (d: Device, id: string) => (await d.db.noteFiles.where('noteId').equals(id).toArray()).map((f) => f.fileId).sort();
const addFile = (d: Device, noteId: string, fileId: string) =>
  d.repo.create(d.db.noteFiles, { noteId, fileId, idx: 0, total: 1, name: `${fileId}.pdf`, mime: 'application/pdf', size: 3, data: 'data:,abc' });
/** Как экран корзины: удалённая и не стёртая. */
const inTrash = async (d: Device, id: string) => {
  const { isPurged } = await import('../db/purge');
  const n = await note(d, id);
  return Boolean(n?.deletedAt) && !isPurged(n);
};
const purge = async (d: Device, id: string) => d.repo.purge([{ table: 'notes', id, deletedAt: (await note(d, id))!.deletedAt! }]);

/** «В корзину» на прежней версии: больше она в строке ничего не меняет. */
const trashByOld = (d: Device, id: string) => d.db.notes.update(id, { deletedAt: d.repo.now(), updatedAt: d.repo.now() });

/** Строка, пришедшая на сервер с третьего устройства — другой версии. */
async function fromElsewhere(table: string, row: BaseEntity & Record<string, unknown>) {
  const { encryptJSON } = await import('./crypto');
  const { id, updatedAt, deletedAt } = row;
  server.set(`${table}:${id}`, { table, id, updatedAt, deletedAt, ciphertext: await encryptJSON(key, row), seq: ++seq, device: 'third' });
}

/** Заметка с файлом, которая есть у обоих; удалена в корзину и доехала. */
async function trashed(): Promise<string> {
  const { id } = await a.repo.create(a.db.notes, { title: 'Пароли', content: 'секрет', tags: ['дом'], pinned: true, folderId: 'f1' });
  await addFile(a, id, 'скан');
  await a.repo.remove(a.db.notes, id);
  await sync(a, b);
  expect(await files(b, id)).toEqual(['скан']);
  return id;
}

describe('удаление навсегда доезжает', () => {
  it('у второго нет ни содержимого, ни файлов, ни строки в корзине; «Перечитать всё» не возвращает', async () => {
    const id = await trashed();
    await purge(a, id);
    expect(await a.sync.unsentRecords()).toHaveLength(1);
    await sync(a, b);
    expect(await a.sync.unsentRecords()).toHaveLength(0);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: '', tags: [], folderId: 'f1' });
      expect(await inTrash(d, id)).toBe(false);
      expect(await files(d, id)).toEqual([]);
      await d.sync.requestFullResync();
      await sync(d);
      expect(await inTrash(d, id)).toBe(false);
      expect(await files(d, id)).toEqual([]);
    }
  });

  it('удалённое, пока шла отправка, не теряется — уходит следующей', async () => {
    const [one, two] = [await trashed(), await trashed()];
    await purge(a, one);
    onPush = async () => {
      onPush = null;
      await purge(a, two);
    };
    await sync(a);
    expect(await a.sync.unsentRecords()).toHaveLength(1);
    await sync(a, b);
    expect([await inTrash(b, one), await inTrash(b, two)]).toEqual([false, false]);
  });

  it('строку успели изменить до отправки — «ждёт отправки» не застревает', async () => {
    const id = await trashed();
    await purge(a, id);
    await b.repo.restore(b.db.notes, id);
    await sync(b, a);
    expect((await a.db.sync.get('config'))?.resend).toEqual([]);
    expect(await a.sync.unsentRecords()).toHaveLength(0);
  });

  it('восстановили, пока открыт вопрос, — живая запись не стирается', async () => {
    const id = await trashed();
    const { deletedAt } = (await note(a, id))!;
    await a.repo.restore(a.db.notes, id);
    await a.repo.purge([{ table: 'notes', id, deletedAt: deletedAt! }]);
    expect(await note(a, id)).toMatchObject({ content: 'секрет', deletedAt: null });
  });

  it('файл пришёл, когда запись уже лежала в корзине, — удаление навсегда новее и его', async () => {
    const id = await trashed();
    await addFile(b, id, 'позже');
    await sync(b, a);
    await purge(a, id);
    await sync(a, b);
    for (const d of [a, b]) {
      await d.sync.requestFullResync();
      await sync(d);
      expect(await note(d, id)).toMatchObject({ content: '', deletedAt: expect.any(String) });
      expect(await files(d, id)).toEqual([]);
    }
  });

  it('«Вернуть» в плашке, нажатое уже после удаления навсегда, пустую запись не заводит', async () => {
    const id = await trashed();
    await purge(a, id);
    await a.repo.restore(a.db.notes, id);
    expect((await note(a, id))?.deletedAt).toBeTruthy();
  });

  it('сбой посреди удаления — запись и файлы на месте', async () => {
    const id = await trashed();
    const fail = () => { throw new Error('нет места'); };
    a.db.noteFiles.hook('deleting', fail);
    await expect(purge(a, id)).rejects.toThrow();
    a.db.noteFiles.hook('deleting').unsubscribe(fail);
    expect(await note(a, id)).toMatchObject({ content: 'секрет' });
    expect(await files(a, id)).toEqual(['скан']);
    expect((await a.db.sync.get('config'))?.resend ?? []).toEqual([]);
  });
});

describe('более поздняя правка сильнее удаления навсегда', () => {
  it.each(['раньше', 'позже'])('правка дошла до сервера %s пустой строки', async (when) => {
    const id = await trashed();
    // Пока a удаляет навсегда, b без связи восстановил запись.
    await b.repo.restore(b.db.notes, id);
    await purge(a, id);
    await (when === 'раньше' ? sync(b, a) : sync(a, b));
    await sync(a, b, a);
    for (const d of [a, b]) expect(await note(d, id)).toMatchObject({ content: 'секрет', deletedAt: null });
  });
});

describe('в удалённое навсегда записали позже — запись видна, и файлы возвращаются', () => {
  /** У обоих запись стёрта, файлы тоже; на сервере куски файла остались. */
  async function purgedOnBoth(): Promise<string> {
    const id = await trashed();
    await purge(a, id);
    await sync(a, b);
    expect([await files(a, id), await files(b, id)]).toEqual([[], []]);
    return id;
  }
  /** Перечитывание — один раз: просьба снята, пометок нет, курсор снова впереди. */
  async function calm(id: string) {
    for (const d of [a, b]) {
      const c = await d.db.sync.get('config');
      expect(c?.reread).toBeUndefined();
      expect(c?.lastPullSeq).toBeGreaterThan(0);
      expect((await note(d, id))?.purgedAt).toBeUndefined();
    }
  }

  it('сохранили открытую форму: она не трогает deletedAt — запись в корзине у обоих, с файлами', async () => {
    const id = await purgedOnBoth();
    await b.repo.update(b.db.notes, id, { title: 'Дописано', content: 'важное' });
    await sync(b, a);
    for (const d of [a, b]) {
      expect(await inTrash(d, id)).toBe(true);
      expect(await note(d, id)).toMatchObject({ title: 'Дописано', content: 'важное' });
      expect(await files(d, id)).toEqual(['скан']);
    }
    await sync(a, b);
    await calm(id);
  });

  it('дописали открытую заметку — она снова в списке у обоих, с файлами', async () => {
    const id = await purgedOnBoth();
    await b.repo.update(b.db.notes, id, { content: 'важное', deletedAt: null });
    await sync(b, a);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: 'важное', deletedAt: null });
      expect(await files(d, id)).toEqual(['скан']);
    }
    await calm(id);
  });

  it.each([3, 600])('часы отстают на %i с: дописали открытую заметку, едва пришло удаление, — текст остаётся у обоих, с файлами', async (seconds) => {
    const behind = async (what: () => Promise<unknown>) => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - seconds * 1000 });
      await what().finally(() => vi.useRealTimers());
    };
    const { id } = await a.repo.create(a.db.notes, { title: 'Дача', content: 'было', tags: [], pinned: false, folderId: null });
    await addFile(a, id, 'скан');
    await sync(a);
    await behind(() => sync(b));
    await a.repo.remove(a.db.notes, id);
    await purge(a, id);
    await sync(a);
    await behind(() => sync(b));
    expect(await note(b, id)).toMatchObject({ content: '' });
    await behind(() => b.repo.update(b.db.notes, id, { content: 'важное', deletedAt: null }));
    for (let i = 0; i < 2; i++) {
      await behind(() => sync(b));
      await sync(a);
    }
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: 'важное', deletedAt: null });
      expect(await files(d, id)).toEqual(['скан']);
    }
    await calm(id);
  });

  it('приложение закрыли сразу после оживления — файлы дочитываются при следующем запуске', async () => {
    const id = await trashed();
    await b.repo.restore(b.db.notes, id);
    await purge(a, id);
    await sync(b);
    // Обмен обрывается сразу после приёма: ожившая запись в базе, а до чтения с
    // начала дело не дошло.
    onPull = () => a.db.sync.update('config', { enabled: false });
    await sync(a);
    expect(await note(a, id)).toMatchObject({ content: 'секрет', deletedAt: null });
    expect(await files(a, id)).toEqual([]);
    onPull = null;
    await a.db.sync.update('config', { enabled: true });
    await sync(a);
    expect(await files(a, id)).toEqual(['скан']);
    await calm(id);
  });

  it('дописали здесь без связи, а с другого устройства пришла правка позже — файлы возвращаются и сюда', async () => {
    const { id } = await a.repo.create(a.db.notes, { title: 'Дача', content: 'было', tags: [], pinned: false, folderId: null });
    await addFile(a, id, 'скан');
    await sync(a, b, c);
    await c.repo.remove(c.db.notes, id);
    await purge(c, id);
    await sync(c, a);
    await a.repo.update(a.db.notes, id, { content: 'с телефона', deletedAt: null });
    await sleep(3);
    await b.repo.update(b.db.notes, id, { content: 'позже' });
    await sync(b, a, c);
    for (const d of [a, b, c]) {
      expect(await note(d, id)).toMatchObject({ content: 'позже', deletedAt: null });
      expect(await files(d, id)).toEqual(['скан']);
    }
    await calm(id);
  });

  it('удалили навсегда ещё раз — снова не видно нигде', async () => {
    const id = await purgedOnBoth();
    await b.repo.update(b.db.notes, id, { content: 'важное' });
    await sync(b, a);
    await purge(a, id);
    await sync(a, b);
    for (const d of [a, b]) {
      expect(await inTrash(d, id)).toBe(false);
      expect(await note(d, id)).toMatchObject({ content: '' });
      expect(await files(d, id)).toEqual([]);
    }
  });
});

describe('чужое удаление навсегда не стирает того, чего сервер ещё не видел', () => {
  /** Живая заметка с файлом у обоих. */
  async function shared(): Promise<string> {
    const { id } = await a.repo.create(a.db.notes, { title: 'Дача', content: 'было', tags: [], pinned: false, folderId: null });
    await addFile(a, id, 'скан');
    await sync(a, b);
    return id;
  }
  const kill = async (id: string) => {
    await a.repo.remove(a.db.notes, id);
    await purge(a, id);
    await sync(a);
  };

  it('правка без связи, сделанная до удаления, — запись остаётся у обоих с ней и с файлом', async () => {
    const id = await shared();
    await b.repo.update(b.db.notes, id, { content: 'дописано' });
    await kill(id);
    await sync(b, b, a);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: 'дописано', deletedAt: null });
      expect(await files(d, id)).toEqual(['скан']);
    }
  });

  it.each([
    ['до удаления', false],
    ['после удаления', false],
    ['до удаления, и нажали «Перечитать всё заново»', true],
    ['после удаления, и нажали «Перечитать всё заново»', true],
  ])('файл приложили без связи %s — он и запись остаются у обоих', async (when, again) => {
    const id = await shared();
    if (when.startsWith('после')) await kill(id);
    await addFile(b, id, 'новый');
    if (when.startsWith('до')) await kill(id);
    if (again) await b.sync.requestFullResync();
    await sync(b);
    // Файл дошёл до сервера раньше записи: пустая, ожившая у a ради файла, не
    // должна затереть содержимое, которое идёт следом.
    server.get(`notes:${id}`)!.seq = ++seq;
    await sync(a, b);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: 'было', deletedAt: null });
      expect(await files(d, id)).toEqual(['новый', 'скан']);
    }
  });

  it.each(['правка', 'файл'])('сбережённая здесь запись (не отправлено: %s) не затирает правку, сделанную после удаления на третьем устройстве', async (what) => {
    const id = await shared();
    await sync(c);
    if (what === 'файл') await addFile(b, id, 'новый');
    else await b.repo.update(b.db.notes, id, { content: 'мелочь' });
    await kill(id);
    await c.repo.update(c.db.notes, id, { content: 'важное' });
    // b выходит в сеть раньше c.
    await sync(b, c, a, b);
    for (const d of [a, b, c]) {
      expect(await note(d, id)).toMatchObject({ content: 'важное', deletedAt: null });
      expect(await files(d, id)).toEqual(what === 'файл' ? ['новый', 'скан'] : ['скан']);
    }
  });

  it.each(['здесь удаление уже отправлено', 'удаление здесь уходит раньше, чем читается сервер'])('файл ушёл, а запись цела только там, где его приложили (%s), — пустая ожившая её не затирает', async (when) => {
    const id = await shared();
    await b.repo.remove(b.db.notes, id);
    await purge(b, id);
    if (when.startsWith('здесь')) await sync(b);
    await sleep(3);
    await addFile(a, id, 'новый');
    await sleep(3);
    // a уходит в фон: файл отправлен, а прочитать удаление a не успевает.
    onPull = () => Promise.reject(new TypeError('Failed to fetch'));
    await a.sync.runSync({ pushFirst: true }).catch(() => {});
    onPull = null;
    await sleep(3);
    await b.sync.runSync({ pushFirst: true });
    await sync(b, a, b, c);
    for (const d of [a, b, c]) {
      expect(await note(d, id)).toMatchObject({ title: 'Дача', content: 'было', deletedAt: null });
      expect(await files(d, id)).toEqual(['новый', 'скан']);
    }
  });

  // Сбережённая получает время удаления, и по нему уже не видно, чья правка позже.
  it.each(
    ['правка', 'файл'].flatMap((what) =>
      ['отправлено', 'не отправлено'].flatMap((sent) =>
        ['первым в сеть вышел b', 'первым в сеть вышел c', 'удаление прочли оба, b отправил первым', 'удаление прочли оба, c отправил первым'].map((when) => [what, sent, when]),
      ),
    ),
  )('удаливший не видел ни того, что на b (%s, %s), ни более поздней правки на c (%s) — у всех остаётся она', async (what, sent, when) => {
    const id = await shared();
    await sync(c);
    if (what === 'файл') await addFile(b, id, 'новый');
    else await b.repo.update(b.db.notes, id, { content: 'раньше' });
    if (sent === 'отправлено') await sync(b);
    await sleep(3);
    await c.repo.update(c.db.notes, id, { content: 'позже' });
    await sleep(3);
    await kill(id);
    const [one, two] = when.includes('b') ? [b, c] : [c, b];
    if (when.startsWith('удаление')) {
      // Второй читает, пока первый отправляет, а отправить ему не дают.
      onPush = async () => {
        onPush = () => Promise.reject(new TypeError('Failed to fetch'));
        await two.sync.runSync().catch(() => {});
        onPush = null;
      };
    }
    await sync(one, two, a, b, c, a, b, c);
    const kept = (await note(a, id))!;
    expect(kept).toMatchObject({ content: 'позже', deletedAt: null });
    for (const d of [a, b, c]) {
      expect(await note(d, id)).toEqual(kept);
      // Файл, который до удаления видели все, вернулся; новый — тоже, если уцелел на b.
      expect(await files(d, id)).toEqual(what === 'файл' ? ['новый', 'скан'] : ['скан']);
    }
  });

  // Сбережённая от первого удаления хранит, когда её правили на самом деле.
  it('запись пережила удаление, и её удалили снова — более позднюю правку с третьего устройства это не стирает', async () => {
    const id = await shared();
    await sync(c);
    await b.repo.update(b.db.notes, id, { content: 'раньше' });
    await sleep(3);
    await c.repo.update(c.db.notes, id, { content: 'позже' });
    await sleep(3);
    await kill(id);
    await sync(b, a, b);
    expect(await note(a, id)).toMatchObject({ content: 'раньше', deletedAt: null });
    await kill(id);
    await sync(b);
    // c уходит в фон: сервер его правку отвергает — она старше обоих удалений.
    await c.sync.runSync({ pushFirst: true });
    await sync(c, a, b);
    for (const d of [a, b, c]) {
      expect(await note(d, id)).toMatchObject({ content: 'позже', deletedAt: null });
      expect(await files(d, id)).toEqual(['скан']);
    }
  });

  it('файл приложило устройство на прежней версии — запись возвращается пустой, но с файлами', async () => {
    const id = await shared();
    await kill(id);
    await sync(b);
    // Прежняя версия пустую строку просто кладёт, а кусок отправляет как есть.
    const at = new Date().toISOString();
    await fromElsewhere('noteFiles', {
      id: 'old:0', noteId: id, fileId: 'со старой', idx: 0, total: 1, name: 'x', mime: 'x', size: 1, data: 'data:,x',
      createdAt: at, updatedAt: at, deletedAt: null,
    });
    await sync(a, b);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: '', deletedAt: null });
      expect(await files(d, id)).toEqual(['скан', 'со старой']);
    }
  });

  it.each(['на прежней версии', 'на новой'])('стёртую привычку отметили без связи %s — пустой она не оживает', async (where) => {
    const { id } = await a.repo.create(a.db.habits, {
      name: 'Таблетки', emoji: '', color: '#5b7cfa', schedule: { type: 'daily' }, target: 2, unit: 'шт', goalId: null, archivedAt: null, sortOrder: 1,
    });
    await sync(a, b);
    await a.repo.remove(a.db.habits, id);
    await a.repo.purge([{ table: 'habits', id, deletedAt: (await a.db.habits.get(id))!.deletedAt! }]);
    await sync(a);
    const log = { habitId: id, date: '2026-12-27', value: 1 };
    const at = new Date().toISOString();
    if (where === 'на новой') await b.repo.create(b.db.habitLogs, log);
    else await fromElsewhere('habitLogs', { ...log, id: 'old', createdAt: at, updatedAt: at, deletedAt: null });
    await sleep(3);
    // Отметка доходит раньше, чем b узнал об удалении.
    onPull = () => Promise.reject(new TypeError('Failed to fetch'));
    await b.sync.runSync({ pushFirst: true }).catch(() => {});
    onPull = null;
    await sync(a);
    expect(await a.db.habits.get(id)).toMatchObject({ deletedAt: expect.any(String) });
    await sync(b, a);
    for (const d of [a, b]) {
      // На новой версии привычка у b цела — вернётся она, вместе с отметкой.
      expect(await d.db.habits.get(id)).toMatchObject(
        where === 'на новой' ? { name: 'Таблетки', target: 2, deletedAt: null } : { name: 'Удалено навсегда', deletedAt: expect.any(String) },
      );
      expect(await d.db.habitLogs.count()).toBe(where === 'на новой' ? 1 : 0);
    }
  });

  // Стирать файлы и на сервере будет следующий выпуск — пустыми кусками. К нему
  // эта версия должна быть готова заранее: она ещё будет на чьём-то телефоне.
  it('пустой кусок не стирает файл записи, которая здесь жива, — файл возвращается всем', async () => {
    const id = await shared();
    const chunk = (await a.db.noteFiles.where('noteId').equals(id).first())!;
    const at = new Date().toISOString();
    await fromElsewhere('noteFiles', { ...chunk, data: '', name: '', size: 0, deletedAt: at, updatedAt: at, purgedAt: at });
    await sync(a, a, b);
    for (const d of [a, b]) {
      expect(await d.db.noteFiles.get(chunk.id)).toMatchObject({ data: 'data:,abc', deletedAt: null });
    }
  });

  // Уход в фон отправляет раньше, чем читает: сервер старую правку молча
  // отвергает, и к приходу удаления она выглядит отправленной.
  it.each([
    ['правка и файл', 'прочитано в том же круге'],
    ['правка и файл', 'приём оборвался, приложение открыли заново'],
    ['правка', 'прочитано в том же круге'],
    ['правка', 'приём оборвался, приложение открыли заново'],
    ['файл', 'прочитано в том же круге'],
    ['файл', 'приём оборвался, приложение открыли заново'],
  ])('без связи: %s, а первым после неё ушли в фон (%s) — запись остаётся у обоих', async (what, when) => {
    const id = await shared();
    if (what.startsWith('правка')) await b.repo.update(b.db.notes, id, { content: 'дописано' });
    if (what.endsWith('файл')) await addFile(b, id, 'новый');
    await sleep(3);
    await kill(id);
    if (when.startsWith('приём')) onPull = () => Promise.reject(new TypeError('Failed to fetch'));
    await b.sync.runSync({ pushFirst: true }).catch(() => {});
    onPull = null;
    if (when.startsWith('приём')) await reopen(b);
    await sync(b, b, a);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: what === 'файл' ? 'было' : 'дописано', deletedAt: null });
      expect(await files(d, id)).toEqual(what === 'правка' ? ['скан'] : ['новый', 'скан']);
    }
  });

  it.each(['правка', 'файл'])('на сервер всё дошло (%s), но удаливший этого не видел — запись остаётся у обоих', async (what) => {
    const id = await shared();
    if (what === 'правка') await b.repo.update(b.db.notes, id, { content: 'дописано' });
    else await addFile(b, id, 'новый');
    await sync(b);
    await kill(id);
    await sync(b, a);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: what === 'файл' ? 'было' : 'дописано', deletedAt: null });
      expect(await files(d, id)).toEqual(what === 'правка' ? ['скан'] : ['новый', 'скан']);
    }
  });

  // «В корзину» старше только по времени: приложенного без связи удаливший не видел.
  it.each(['дошёл до сервера', 'ещё не ушёл'].flatMap((sent) => ['эта версия', 'прежняя'].map((by) => [sent, by])))(
    'запись уже в корзине у обоих, а файл, приложенный без связи, %s (в корзину клала %s) — запись возвращается с ним всем, и новому телефону',
    async (sent, by) => {
      const id = await shared();
      await addFile(b, id, 'новый');
      await sleep(3);
      await (by === 'прежняя' ? trashByOld(a, id) : a.repo.remove(a.db.notes, id));
      await sync(a);
      if (sent === 'ещё не ушёл') onPush = () => Promise.reject(new TypeError('Failed to fetch'));
      await b.sync.runSync().catch(() => {});
      onPush = null;
      expect(await inTrash(b, id)).toBe(true);
      await purge(a, id);
      await sync(a, b, a, c);
      for (const d of [a, b, c]) {
        expect(await note(d, id)).toMatchObject({ title: 'Дача', content: 'было', deletedAt: null });
        expect(await files(d, id)).toEqual(['новый', 'скан']);
      }
    },
  );

  // Часы спешили, их поправили: время файла раньше окна отправки, сам он не уйдёт.
  it('файл не уехал из-за сбитых часов — он доезжает с возвращённой записью, и второе удаление срабатывает', async () => {
    const id = await shared();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 600_000 });
    await sync(b).finally(() => vi.useRealTimers());
    await addFile(b, id, 'новый');
    await sync(b, a);
    expect(await files(a, id)).toEqual(['скан']);
    await kill(id);
    onPush = async () => expect((await b.sync.unsentRecords()).map((r) => r.table)).toEqual(['notes']);
    await sync(b);
    onPush = null;
    await sync(a);
    for (const d of [a, b]) expect(await files(d, id)).toEqual(['новый', 'скан']);
    await kill(id);
    await sync(b, a);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: '', deletedAt: expect.any(String) });
      expect(await files(d, id)).toEqual([]);
    }
  });

  // Новый телефон о записи не знал и завёл ради файла пустую.
  it('невиденный файл первым прочитал новый телефон, а запись цела в корзине здесь — возвращается она, а не пустая', async () => {
    const id = await shared();
    await addFile(b, id, 'новый');
    await sleep(3);
    await a.repo.remove(a.db.notes, id);
    await sleep(3);
    // a в фоне: «в корзину» отправлено, чужое не прочитано.
    onPull = () => Promise.reject(new TypeError('Failed to fetch'));
    await a.sync.runSync({ pushFirst: true }).catch(() => {});
    onPull = null;
    await sync(b);
    expect(await inTrash(b, id)).toBe(true);
    await purge(a, id);
    await sync(a, c, b, c, a);
    for (const d of [a, b, c]) {
      expect(await note(d, id)).toMatchObject({ title: 'Дача', content: 'было', deletedAt: null });
      expect(await files(d, id)).toEqual(['новый', 'скан']);
    }
  });

  // Напоминание на сервере одно, и снял его удаливший — даже если здесь задача
  // выглядит прежней.
  it.each(['лежала здесь в корзине', 'здесь о корзине не знали', 'вернул её другой, а здесь о корзине не знали'])('задача возвращается с файлом (%s) — телефон снова ставит её напоминание', async (when) => {
    const { id } = await a.repo.create(a.db.tasks, {
      title: 'Врач', notes: '', projectId: null, goalId: null, priority: 0, dueDate: '2099-01-01', dueTime: '14:30', duration: null,
      remindBefore: 15, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1,
    });
    await sync(a, b, c);
    await b.repo.create(b.db.taskFiles, { taskId: id, fileId: 'новый', idx: 0, total: 1, name: 'x', mime: 'x', size: 1, data: 'data:,x' });
    await sleep(3);
    await a.repo.remove(a.db.tasks, id);
    if (when.startsWith('лежала')) await sync(a, b);
    await a.repo.purge([{ table: 'tasks', id, deletedAt: (await a.db.tasks.get(id))!.deletedAt! }]);
    await sync(a);
    const phone = when.startsWith('вернул') ? c : b;
    if (phone === c) await sync(b);
    const store = new Map([['life-hub-push-sub', '{}']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    await sync(phone);
    expect(await phone.db.tasks.get(id)).toMatchObject({ title: 'Врач', deletedAt: null });
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toContain(`https://${phone === c ? 'c' : 'b'}.test/schedule`));
  });

  it('здесь запись уже стёрта, к открытой заметке приложили файл, а её стёрли ещё и на третьем устройстве — целая возвращается с ним, а не пустая', async () => {
    const id = await shared();
    await sync(c);
    await b.repo.remove(b.db.notes, id);
    await purge(b, id);
    await sync(b);
    await addFile(b, id, 'новый');
    await sleep(3);
    await c.repo.remove(c.db.notes, id);
    await purge(c, id);
    // c уходит в фон: своё удаление отправлено, чужое не прочитано.
    onPull = () => Promise.reject(new TypeError('Failed to fetch'));
    await c.sync.runSync({ pushFirst: true }).catch(() => {});
    onPull = null;
    await sync(b, a, c, b);
    for (const d of [a, b, c]) {
      expect(await note(d, id)).toMatchObject({ title: 'Дача', content: 'было', deletedAt: null });
      expect(await files(d, id)).toEqual(['новый', 'скан']);
    }
  });

  it('большой файл доехал до удалившего не весь — он и запись остаются у обоих', async () => {
    const id = await shared();
    const chunk = { noteId: id, fileId: 'большой', total: 2, name: 'x', mime: 'x', size: 6, data: 'data:,x' };
    await b.repo.create(b.db.noteFiles, { ...chunk, idx: 0 });
    await sync(b, a);
    await b.repo.create(b.db.noteFiles, { ...chunk, idx: 1 });
    await sleep(3);
    await kill(id);
    await sync(b, b, a);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: 'было', deletedAt: null });
      expect(await files(d, id)).toEqual(['большой', 'большой', 'скан']);
    }
  });

  // Удалить мог тот, кто правил позже: по времени такая правка и так проиграла
  // бы, но удаливший её не видел, а сервер — тем более.
  it('правка без связи старше версии, которую удалили, — запись остаётся у обоих с ней', async () => {
    const id = await shared();
    await b.repo.update(b.db.notes, id, { content: 'дописано' });
    await sleep(3);
    await a.repo.update(a.db.notes, id, { content: 'правка a' });
    await kill(id);
    await sync(b, b, a);
    for (const d of [a, b]) expect(await note(d, id)).toMatchObject({ content: 'дописано', deletedAt: null });
  });

  // «В корзину» нажали на прежней версии: какую правку там видели, неизвестно.
  it('в корзину положила прежняя версия — неотправленная правка остаётся у обоих', async () => {
    const id = await shared();
    await b.repo.update(b.db.notes, id, { content: 'дописано' });
    await sleep(3);
    await trashByOld(a, id);
    await purge(a, id);
    await sync(a, b, b, a);
    for (const d of [a, b]) expect(await note(d, id)).toMatchObject({ content: 'дописано', deletedAt: null });
  });

  it('давно не включавшийся телефон, подключённый по ключу, удалённое не воскрешает', async () => {
    const id = await shared();
    await kill(id);
    await connect(b, key); // курсоров нет: что из своего отправлено, неизвестно
    await sync(b, a);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: '' });
      expect(await inTrash(d, id)).toBe(false);
      expect(await files(d, id)).toEqual([]);
    }
  });
});

// Что из лежащего здесь своё неотправленное, а что принято с сервера, обмен
// помнит до перезапуска, а курсор отправки отстаёт, пока она не пройдёт.
describe('удаливший видел всё, что здесь есть, — удалённое не возвращается', () => {
  const failed = () => Promise.reject(new TypeError('Failed to fetch'));
  const kill = async (id: string) => {
    await sleep(3);
    await a.repo.remove(a.db.notes, id);
    await purge(a, id);
    await sync(a, b, a);
  };
  const erased = async (id: string) => {
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: '', purgedAt: (await note(d, id))!.updatedAt });
      expect(await files(d, id)).toEqual([]);
    }
  };
  async function shared(): Promise<string> {
    const { id } = await a.repo.create(a.db.notes, { title: 'Дача', content: 'было', tags: [], pinned: false, folderId: null });
    await sync(a, b);
    return id;
  }

  it.each(['своя отправка сорвалась', 'обмен оборвался между страницами', 'часы отстают'])('приняли правку и файл, %s, приложение открыли заново', async (why) => {
    const id = await shared();
    const before = (await b.db.sync.get('config'))!.lastPushAt;
    await a.repo.update(a.db.notes, id, { content: 'дописал a' });
    await addFile(a, id, 'новый');
    await sync(a);
    if (why.startsWith('своя')) {
      await b.repo.create(b.db.notes, { title: 'Своё', content: '', tags: [], pinned: false, folderId: null });
      onPush = failed;
    }
    if (why.startsWith('обмен')) {
      await a.repo.create(a.db.notes, { title: 'Ещё', content: '', tags: [], pinned: false, folderId: null });
      await sync(a);
      limit = 1;
      let pages = 0;
      onPull = async () => void (++pages > 2 && (await failed())); // файл, заметка — и обрыв
    }
    await b.sync.runSync().catch(() => {});
    [onPush, onPull, limit] = [null, null, Infinity];
    if (why.startsWith('часы')) await b.db.sync.update('config', { lastPushAt: before });
    expect(await note(b, id)).toMatchObject({ content: 'дописал a' });
    await reopen(b);
    await kill(id);
    await erased(id);
  });

  it('правку и файл отправили отсюда, но закрылись раньше, чем это записали', async () => {
    const id = await shared();
    const before = (await b.db.sync.get('config'))!.lastPushAt;
    await b.repo.update(b.db.notes, id, { content: 'дописал b' });
    await addFile(b, id, 'новый');
    await sync(b);
    await b.db.sync.update('config', { lastPushAt: before });
    await reopen(b);
    await sync(a);
    expect(await note(a, id)).toMatchObject({ content: 'дописал b' });
    await kill(id);
    await erased(id);
  });

  // Отметок в списке стёртых файлов нет, и это ничего не значит.
  it.each(['разом', 'сначала «в корзину», а потом приложение открыли заново'])('привычка с отметками, удаление пришло %s', async (how) => {
    const { id } = await a.repo.create(a.db.habits, {
      name: 'Зарядка', emoji: '', color: '#5b7cfa', schedule: { type: 'daily' }, target: null, unit: '', goalId: null, archivedAt: null, sortOrder: 1,
    });
    await sync(a, b);
    await a.repo.create(a.db.habitLogs, { habitId: id, date: '2026-12-27', value: 1 });
    await (how === 'разом' ? sync(a, b) : sync(a));
    await a.repo.remove(a.db.habits, id);
    if (how !== 'разом') {
      await sync(a);
      await b.repo.create(b.db.notes, { title: 'Своё', content: '', tags: [], pinned: false, folderId: null });
      onPush = failed; // принятая отметка выглядит у b своей неотправленной
      await b.sync.runSync().catch(() => {});
      onPush = null;
      await reopen(b);
    }
    await a.repo.purge([{ table: 'habits', id, deletedAt: (await a.db.habits.get(id))!.deletedAt! }]);
    await sync(a, b, a);
    for (const d of [a, b]) {
      expect(await d.db.habits.get(id)).toMatchObject({ name: 'Удалено навсегда', deletedAt: expect.any(String) });
      expect(await d.db.habitLogs.count()).toBe(0);
    }
  });

  it('в корзину положила прежняя версия, а файл видели оба', async () => {
    const id = await shared();
    await addFile(b, id, 'новый');
    await sync(b, a);
    await trashByOld(a, id);
    await sync(a, b);
    await purge(a, id);
    await sync(a, b, a);
    await erased(id);
  });

  // Прежняя версия возвращает запись и кладёт её в корзину, не трогая того, что
  // записала про корзину новая: верить этому уже нельзя.
  it('вернули и снова удалили в корзину на прежней версии — о виденном судим не по прошлому разу', async () => {
    const id = await shared();
    await a.repo.remove(a.db.notes, id);
    await a.db.notes.update(id, { deletedAt: null, updatedAt: a.repo.now() });
    await sleep(3);
    await a.db.notes.update(id, { content: 'дописано', updatedAt: a.repo.now() });
    await sync(a, b);
    expect(await note(b, id)).toMatchObject({ content: 'дописано', deletedAt: null });
    await trashByOld(a, id);
    await purge(a, id);
    await sync(a, b, a);
    await erased(id);
  });
});

describe('удаление навсегда ещё не ушло, а записью тем временем пользовались на другом устройстве', () => {
  const kill = async (table: 'notes' | 'habits', id: string) => {
    await b.repo.remove(b.db.table<BaseEntity, string>(table), id);
    await b.repo.purge([{ table, id, deletedAt: (await b.db.table<BaseEntity>(table).get(id))!.deletedAt! }]);
    await sleep(3);
  };

  it.each(['', ', и здесь нажали «Перечитать всё заново»'])('к заметке приложили файл%s — она возвращается с текстом, а не пустой', async (again) => {
    const { id } = await a.repo.create(a.db.notes, { title: 'Дача', content: 'было', tags: [], pinned: false, folderId: null });
    await addFile(a, id, 'скан');
    await sync(a, b, c);
    await kill('notes', id);
    await addFile(a, id, 'новый');
    await sync(a);
    if (again) await b.sync.requestFullResync();
    await sync(b, a, c);
    for (const d of [a, b, c]) {
      expect(await note(d, id)).toMatchObject({ title: 'Дача', content: 'было', deletedAt: null });
      expect(await files(d, id)).toEqual(['новый', 'скан']);
    }
  });

  it('привычку отметили — она возвращается с названием, целью и всеми отметками', async () => {
    const { id } = await a.repo.create(a.db.habits, {
      name: 'Таблетки', emoji: '', color: '#5b7cfa', schedule: { type: 'daily' }, target: 2, unit: 'шт', goalId: null, archivedAt: null, sortOrder: 1,
    });
    await a.repo.create(a.db.habitLogs, { habitId: id, date: '2026-12-25', value: 1 });
    await sync(a, b, c);
    await kill('habits', id);
    await a.repo.create(a.db.habitLogs, { habitId: id, date: '2026-12-27', value: 1 });
    await sync(a, b, a, c);
    for (const d of [a, b, c]) {
      expect(await d.db.habits.get(id)).toMatchObject({ name: 'Таблетки', target: 2, unit: 'шт', deletedAt: null });
      expect(await d.db.habitLogs.where('habitId').equals(id).count()).toBe(2);
    }
  });
});

// Копию восстанавливает b: importBackup зовёт обмен ленивым import(), а он
// отдаёт модули устройства, загруженного последним.
describe('восстановление из копии', () => {
  it('возвращает удалённое навсегда — с файлами и на всех устройствах', async () => {
    const id = await trashed();
    await b.repo.restore(b.db.notes, id);
    const copy = await b.backup.exportBackup();
    await b.repo.remove(b.db.notes, id);
    await purge(b, id);
    await sync(b, a);
    await b.backup.importBackup(copy);
    await sync(b, a);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: 'секрет', deletedAt: null });
      expect(await files(d, id)).toEqual(['скан']);
    }
  });

  it('правку, сделанную на другом устройстве после удаления навсегда, не затирает', async () => {
    const id = await trashed();
    const copy = await b.backup.exportBackup();
    await purge(b, id);
    await sync(b, a);
    await a.repo.update(a.db.notes, id, { content: 'дописано', deletedAt: null });
    await sync(a);
    await b.backup.importBackup(copy); // о правке здесь ещё не знают
    await sync(b, a);
    for (const d of [a, b]) expect(await note(d, id)).toMatchObject({ content: 'дописано', deletedAt: null });
  });

  it('копия, снятая уже после удаления навсегда, ожившую с тех пор запись не стирает', async () => {
    const id = await trashed();
    await purge(b, id);
    await sync(b, a);
    const copy = await b.backup.exportBackup();
    await a.repo.update(a.db.notes, id, { content: 'дописано', deletedAt: null });
    await sync(a, b);
    await b.backup.importBackup(copy);
    await sync(b, a);
    for (const d of [a, b]) {
      expect(await note(d, id)).toMatchObject({ content: 'дописано', deletedAt: null });
      expect(await files(d, id)).toEqual(['скан']);
    }
  });
});

// Заметка со ссылкой на фото, пришедшая раньше самого фото, показывала бы одно
// превью — а оборвись отправка между ними, осталась бы такой надолго.
it('куски уходят раньше заметки: обрыв между ними не оставляет заметку без её файлов', async () => {
  const { id } = await a.repo.create(a.db.notes, { title: 'Дача', content: 'фото: ф0', tags: [], pinned: false, folderId: null });
  for (let i = 0; i < 9; i++) {
    await a.repo.create(a.db.noteFiles, { noteId: id, fileId: `ф${i}`, idx: 0, total: 1, name: 'ф.jpg', mime: 'image/jpeg', size: 3, data: 'x'.repeat(400_000) });
  }
  let sent = 0;
  onPush = async () => {
    if (++sent > 1) throw new TypeError('Failed to fetch');
  };
  await a.sync.runSync().catch(() => {});
  expect(sent, 'всё ушло одной пачкой — обрывать нечего').toBeGreaterThan(1);
  await sync(b);
  expect(await note(b, id)).toBeUndefined();
  expect((await files(b, id)).length).toBeGreaterThan(0);
  onPush = null;
  await sync(a, b);
  expect(await files(b, id)).toHaveLength(9);
  expect(await note(b, id)).toMatchObject({ content: 'фото: ф0' });
});

// Правила приёма разобраны выше поодиночке, а теряются данные на их сочетаниях.
// Зерно задано: упавший прогон повторяется шаг в шаг.
describe('200 случайных шагов двух устройств', () => {
  it.each([1000, 8919, 16838, 24757, 32676])('зерно %i: базы сходятся, а последняя правка, восстановление и файл целы', async (seed) => {
    let x = seed;
    const rnd = (n: number) => {
      x = (x * 48271) % 2147483647;
      return x % n;
    };
    const { isPurged } = await import('../db/purge');
    const last = new Map<string, string>();
    const owner = new Map<string, string>();
    const log: string[] = [];
    const round = (d: Device) => d.sync.runSync().catch(() => {});
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      ids.push((await a.repo.create(a.db.notes, { title: `n${i}`, content: 'начало', tags: [], pinned: false, folderId: null })).id);
    }
    await sync(a, b);

    for (let step = 0; step < 200; step++) {
      const d = [a, b][rnd(2)];
      const id = ids[rnd(ids.length)];
      const n = (await note(d, id))!;
      const act = ['правка', 'файл', 'в корзину', 'навсегда', 'навсегда', 'вернуть', 'обмен', 'обмен', 'обмен', 'сеть', 'перечитать'][rnd(11)];
      if (act === 'правка') await d.repo.update(d.db.notes, id, { content: `шаг ${step}`, deletedAt: null });
      else if (act === 'файл' && !n.deletedAt) owner.set((await addFile(d, id, `ф${step}`)).id, id);
      else if (act === 'в корзину' && !n.deletedAt) await d.repo.remove(d.db.notes, id);
      else if (act === 'навсегда' && n.deletedAt && !isPurged(n)) await purge(d, id);
      else if (act === 'вернуть' && n.deletedAt && !isPurged(n)) await d.repo.restore(d.db.notes, id);
      else {
        if (act === 'обмен') await round(d);
        if (act === 'сеть') d.on = !d.on;
        if (act === 'перечитать') await d.sync.requestFullResync();
        log.push(`${step} ${d.host[0]} ${act}`);
        await sleep(2);
        continue;
      }
      last.set(id, act);
      log.push(`${step} ${d.host[0]} ${act} n${ids.indexOf(id)}`);
      await sleep(2);
    }

    for (const d of [a, b]) d.on = true;
    await sync(a, b, a, b, a, b);
    for (const id of ids) {
      const trail = log.filter((l) => !/ n\d$/.test(l) || l.endsWith(`n${ids.indexOf(id)}`)).slice(-25).join('\n');
      const [na, nb] = [(await note(a, id))!, (await note(b, id))!];
      expect(na, trail).toEqual(nb);
      // Файлы никто не убирал: у видимой записи — все, что дошли до сервера.
      const stored = isPurged(na) ? [] : [...owner.keys()].filter((f) => owner.get(f) === id && server.has(`noteFiles:${f}`)).sort();
      for (const d of [a, b]) {
        expect((await d.db.noteFiles.where('noteId').equals(id).primaryKeys()).sort(), trail).toEqual(stored);
      }
      const act = last.get(id);
      if (act === 'правка' || act === 'вернуть') expect(na.deletedAt, trail).toBeNull();
      if (act === 'файл') expect(isPurged(na), trail).toBe(false);
    }
  }, 60_000);
});

const shot = (mark: string, size = 240_000) => `data:image/jpeg;base64,${btoa(mark.padEnd(9, '_') + 'x'.repeat(size))}`;
const imgOf = (src: string) => `<img src="${src}" alt="">`;
const markOf = (src?: string) => (src ? atob(src.split(',')[1].slice(0, 12)).replace(/_+$/, '') : 'превью');
/** Как открытый редактор (NoteEditorPage): записал текст, перевёл тяжёлую,
 *  отметил убранные и вернувшиеся фото. */
async function edit(d: Device, id: string, change: (html: string) => string) {
  const was = (await note(d, id))!.content;
  await d.repo.update(d.db.notes, id, { content: change(was), deletedAt: null });
  const { updatedAt, content } = (await note(d, id))!;
  const moved = await d.photos.lightenNote(id, updatedAt);
  await d.photos.markPhotos(id, d.photos.photoLinks(was), d.photos.photoLinks(moved?.content ?? content));
  return moved;
}
/** Метки фото, видимых на экране: полные в тексте (свои и из кусков) и карточки
 *  под ним. Ссылка, под которой кусков нет, — «превью …». */
async function shown(d: Device, id: string) {
  const rows = await d.db.noteFiles.where('noteId').equals(id).toArray();
  const full = d.photos.assembleNotePhotos(rows);
  const content = (await note(d, id))!.content;
  const links = d.photos.photoLinks(content);
  const inline = Array.from(content.matchAll(/<img src="([^"]+)"(?! data-photo)/g), (m) => markOf(m[1]));
  const cards = [...full.keys()].filter((f) => !links.has(f) && rows.some((r) => r.fileId === f && !r.deletedAt));
  return { text: [...inline, ...[...links].map((l) => markOf(full.get(l)))].sort(), cards: cards.map((f) => markOf(full.get(f))).sort() };
}

describe('фото тяжёлой заметки — кусками', () => {
  const heavy = (n: number) => `Дача${Array.from({ length: n }, (_, i) => imgOf(shot(`f${i}`))).join('')}`;
  const make = async (d: Device, content: string) =>
    (await d.repo.create(d.db.notes, { title: 'Дача', content, tags: [], pinned: false, folderId: null })).id;

  it('просмотр заметки не побеждает более свежую правку с другого устройства', async () => {
    const id = await make(a, heavy(3)); // ещё помещается на сервере, но уже тяжёлая
    await sync(a, b);
    b.on = false;
    await a.repo.update(a.db.notes, id, { content: 'дописано на телефоне' });
    await sync(a);
    expect(await b.photos.lightenNote(id, (await note(b, id))!.updatedAt)).not.toBeNull();
    b.on = true;
    await sync(b, a);
    for (const d of [a, b]) {
      expect((await note(d, id))!.content).toBe('дописано на телефоне');
      expect((await shown(d, id)).cards).toEqual(['f0', 'f1', 'f2']); // и фото не пропали
    }
  });

  const purged = async (d: Device, id: string) => {
    expect(await note(d, id)).toMatchObject({ content: '', purgedAt: (await note(d, id))!.updatedAt });
    expect(await files(d, id)).toEqual([]);
  };

  it.each(['до удаления', 'после удаления'])('просмотр тяжёлой заметки (%s) не возвращает удалённую навсегда', async (when) => {
    for (const first of ['приём', 'отправка', 'приём, а удаление ещё не ушло']) {
      const id = await make(a, heavy(3));
      await sync(a, b);
      const look = async () => expect(await b.photos.lightenNote(id, (await note(b, id))!.updatedAt)).not.toBeNull();
      if (when === 'до удаления') await look();
      await sleep(3);
      await a.repo.remove(a.db.notes, id);
      await purge(a, id);
      if (!first.endsWith('не ушло')) await sync(a);
      if (when === 'после удаления') await look();
      await sleep(3);
      await b.sync.runSync({ pushFirst: first === 'отправка' });
      await sync(a, b, a, b);
      for (const d of [a, b]) await purged(d, id);
    }
  });

  it.each([false, true])('в тяжёлую заметку без связи вставили фото, а её удалили навсегда — остаётся с ним у обоих (сначала отправка: %s)', async (pushFirst) => {
    const id = await make(a, heavy(3));
    await sync(a, b);
    await edit(b, id, (html) => html + imgOf(shot('f3')));
    await sleep(3);
    await a.repo.remove(a.db.notes, id);
    await purge(a, id);
    await sync(a);
    await b.sync.runSync({ pushFirst });
    await sync(b, a, b);
    for (const d of [a, b]) expect(await shown(d, id)).toEqual({ text: ['f0', 'f1', 'f2', 'f3'], cards: [] });
  });

  it('фоновый перенос снимков задачи не возвращает удалённую навсегда', async () => {
    const { migrateTaskPhotos } = await import('./taskPhotos'); // отдаёт модули b
    const task = {
      title: 'Дача', notes: '', projectId: null, goalId: null, priority: 0 as const, dueDate: null, dueTime: null, duration: null,
      remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1, photos: [shot('f0')],
    };
    for (const pushFirst of [false, true]) {
      const { id } = await a.repo.create(a.db.tasks, task);
      await sync(a, b);
      await a.repo.remove(a.db.tasks, id);
      await a.repo.purge([{ table: 'tasks', id, deletedAt: (await a.db.tasks.get(id))!.deletedAt! }]);
      await sync(a);
      expect(await migrateTaskPhotos()).toBe(1);
      await sleep(3);
      await b.sync.runSync({ pushFirst });
      await sync(a, b, a, b);
      for (const d of [a, b]) {
        expect(await d.db.tasks.get(id)).toMatchObject({ title: 'Удалено навсегда', deletedAt: expect.any(String) });
        expect(await d.db.taskPhotos.where('taskId').equals(id).count()).toBe(0);
      }
    }
  });

  it('открыли застрявшую — она уходит, и ждать отправки больше нечему', async () => {
    const id = await make(a, heavy(10));
    await sync(a, b);
    expect(await note(b, id)).toBeUndefined();
    expect((await a.db.sync.get('config'))!.oversized).toHaveLength(1);
    await a.photos.lightenNote(id, (await note(a, id))!.updatedAt);
    expect((await a.sync.unsentRecords()).map((r) => r.id)).toEqual([id]);
    await sync(a, b);
    expect(await a.sync.unsentRecords()).toEqual([]);
    expect((await a.db.sync.get('config'))!.oversized).toEqual([]);
    expect(await note(b, id)).toEqual(await note(a, id));
    expect(await shown(b, id)).toEqual({ text: Array.from({ length: 10 }, (_, i) => `f${i}`), cards: [] });
  });

  it('связь рвётся на каждой пачке — на втором устройстве ни разу нет заметки без её фото', async () => {
    // 22 фото — наименьшее, с чем пачек четыре (в пачке до 3 МиБ, это 7 фото):
    // три пачки одних фото и последняя с заметкой, обрыв перед каждой. Каждый
    // круг шифрует все фото заново, поэтому больше — только дольше.
    const id = await make(a, heavy(22));
    await a.photos.lightenNote(id, (await note(a, id))!.updatedAt);
    let ok = 0;
    for (let left = true; left; ok++) {
      let packs = 0;
      onPush = async () => {
        if (packs++ >= ok) throw new TypeError('Failed to fetch');
      };
      await sleep(3);
      await a.sync.runSync().catch(() => {});
      await sync(b);
      if (await note(b, id)) expect((await shown(b, id)).text).not.toContain('превью');
      left = packs > ok;
    }
    expect(ok, 'пачек меньше четырёх').toBeGreaterThan(4);
    onPush = null;
    expect((await shown(b, id)).text).toHaveLength(22);
    expect(await note(b, id)).toEqual(await note(a, id));
  });

  it('карточку убрали на прежней версии — фото в тексте остаётся; ссылку потеряли — фото карточкой', async () => {
    const id = await make(a, heavy(4));
    await a.photos.lightenNote(id, (await note(a, id))!.updatedAt);
    await sync(a, b);
    // b — прежняя версия: про data-photo не знает.
    const [first, second] = a.photos.photoLinks((await note(a, id))!.content);
    for (const r of await b.db.noteFiles.where('fileId').equals(first).toArray()) await b.repo.remove(b.db.noteFiles, r.id);
    await b.repo.update(b.db.notes, id, { content: (await note(b, id))!.content.replace(` data-photo="${second}"`, '') });
    await sync(b, a);
    // Правка здесь ничьих фото не убирает.
    await edit(a, id, (html) => `${html}<div>ещё строка</div>`);
    await sync(a, b);
    const { text, cards } = await shown(a, id);
    expect(text.filter((x) => x === 'f0')).toHaveLength(1);
    expect(cards).toEqual(['f1']);
  });

  it('убрали здесь — карточкой не встаёт; вернули отменой — снова на месте у обоих', async () => {
    const id = await make(a, heavy(4));
    await edit(a, id, (html) => html);
    const before = (await note(a, id))!.content;
    await edit(a, id, (html) => html.replace(/<img[^>]*>/, ''));
    await sync(a, b);
    for (const d of [a, b]) expect(await shown(d, id)).toEqual({ text: ['f1', 'f2', 'f3'], cards: [] });
    await edit(a, id, () => before);
    await sync(a, b);
    // И прежняя версия, которая удалённых кусков не показывает, снова отдаст его.
    for (const d of [a, b]) {
      expect((await shown(d, id)).text).toEqual(['f0', 'f1', 'f2', 'f3']);
      expect(await d.db.noteFiles.filter((r) => Boolean(r.deletedAt)).count()).toBe(0);
    }
  });

  // Правка здесь и на прежней версии, корзина, «навсегда», обрывы и перечитывание
  // вперемешку. Фото, переехавшее в куски, пропадает, только если его убрал человек.
  it.each([7, 1000, 8919])('зерно %i: 120 случайных шагов — ни одно переехавшее фото не пропало', async (seed) => {
    let x = seed;
    const rnd = (n: number) => {
      x = (x * 48271) % 2147483647;
      return x % n;
    };
    const { isPurged } = await import('../db/purge');
    const ids = [await make(a, heavy(3)), await make(a, 'пусто')];
    await sync(a, b);
    const kept = new Map(ids.map((id) => [id, new Set<string>()]));
    const log: string[] = [];
    const acts = ['текст', 'фото', 'фото', 'фото', 'убрать', 'открыть', 'старая: текст', 'старая: вырезать и вставить', 'старая: карточка',
      'в корзину', 'навсегда', 'вернуть', 'обмен', 'обмен', 'обмен', 'сеть', 'перечитать'];
    for (let step = 0; step < 120; step++) {
      const d = [a, b][rnd(2)];
      const id = ids[rnd(2)];
      const act = acts[rnd(acts.length)];
      const n = (await note(d, id))!;
      const live = !n.deletedAt;
      const links = [...d.photos.photoLinks(n.content)];
      const add = (moved: { photos: { full: string }[] } | null) => {
        for (const p of moved?.photos ?? []) kept.get(id)!.add(markOf(p.full));
      };
      const gone = async (link?: string) => {
        const rows = await d.db.noteFiles.where('noteId').equals(id).toArray();
        for (const [photo, full] of d.photos.assembleNotePhotos(rows)) if (!link || photo === link) kept.get(id)!.delete(markOf(full));
      };
      log.push(`${step} ${d.host[0]} ${act} n${ids.indexOf(id)}`);
      if (act === 'текст' && live) add(await edit(d, id, (html) => `${html}<div>шаг ${step}</div>`));
      if (act === 'фото' && live) add(await edit(d, id, (html) => html + imgOf(shot(`s${step}`))));
      if (act === 'открыть' && live) add(await d.photos.lightenNote(id, n.updatedAt));
      if (act === 'убрать' && live && links.length) {
        const link = links[rnd(links.length)];
        await gone(link);
        add(await edit(d, id, (html) => html.replace(new RegExp(`<img src="[^"]*" data-photo="${link}"[^>]*>`), '')));
      }
      if (act === 'старая: текст' && live) await d.repo.update(d.db.notes, id, { content: `${n.content}<div>старая ${step}</div>`, deletedAt: null });
      if (act === 'старая: вырезать и вставить' && live && links.length) {
        await d.repo.update(d.db.notes, id, { content: n.content.replace(` data-photo="${links[rnd(links.length)]}"`, '') });
      }
      if (act === 'старая: карточка' && live && links.length) {
        const link = links[rnd(links.length)];
        await gone(link);
        for (const r of await d.db.noteFiles.where('fileId').equals(link).toArray()) await d.repo.remove(d.db.noteFiles, r.id);
      }
      if (act === 'в корзину' && live) await d.repo.remove(d.db.notes, id);
      if (act === 'навсегда' && !live && !isPurged(n)) {
        await gone(); // стёр человек — вернутся, если запись оживёт, но не обязаны
        await purge(d, id);
      }
      if (act === 'вернуть' && !live && !isPurged(n)) await d.repo.restore(d.db.notes, id);
      if (act === 'обмен') await d.sync.runSync().catch(() => {});
      if (act === 'сеть') d.on = !d.on;
      if (act === 'перечитать') await d.sync.requestFullResync();
      await sleep(2);
    }
    for (const d of [a, b]) d.on = true;
    await sync(a, b, a, b, a, b);
    for (const id of ids) {
      const trail = log.filter((l) => /обмен|сеть|перечитать/.test(l) || l.endsWith(`n${ids.indexOf(id)}`)).slice(-40).join('\n');
      expect(await note(a, id), trail).toEqual(await note(b, id));
      if (isPurged(await note(a, id))) continue;
      const [sa, sb] = [await shown(a, id), await shown(b, id)];
      expect(sa, trail).toEqual(sb);
      expect(sa.text, trail).not.toContain('превью');
      expect([...kept.get(id)!].filter((m) => ![...sa.text, ...sa.cards].includes(m)), trail).toEqual([]);
    }
  }, 120_000);
});

const MARK = 'СЕКРЕТ';
/** Все поля записей корзины заполнены: строки и суммы — меткой. */
const FULL: Record<string, Record<string, unknown>> = {
  tasks: {
    title: MARK, notes: MARK, projectId: 'p', goalId: 'g', priority: 1, dueDate: '2031-01-01', startDate: '2031-01-01', dueTime: '20:31',
    duration: 2031, remindBefore: 2031, completedAt: null, checklist: [{ id: '1', text: MARK, done: false }], recurrence: { type: 'daily', interval: 2031 },
    tags: [MARK], sortOrder: 1, photos: [MARK], originKey: MARK, spawnedId: MARK, будущее: MARK,
  },
  notes: { title: MARK, content: MARK, tags: [MARK], pinned: true, folderId: 'f', будущее: MARK },
  goals: {
    title: MARK, description: MARK, targetDate: '2031-01-01', status: 'active', progressMode: 'numeric', progressManual: 2031,
    targetValue: 2031, currentValue: 2031, unitLabel: MARK, color: '#5b7cfa', sortOrder: 1,
  },
  projects: { name: MARK, color: '#5b7cfa', emoji: MARK, sortOrder: 1, archivedAt: null, parentId: null },
  habits: {
    name: MARK, emoji: MARK, color: '#5b7cfa', schedule: { type: 'daily' }, target: 2031, unit: MARK, goalId: null, archivedAt: null,
    sortOrder: 1, frozenRanges: [{ from: '2031-01-01', origin: 'manual' }],
  },
  learningItems: {
    title: MARK, author: MARK, kind: 'book', status: 'planned', goalId: null, progressUnit: 'pages', progressTarget: 2031, progressCurrent: 2031,
    notes: MARK, startedAt: '2031-01-01', finishedAt: '2031-01-01', dueDate: '2031-01-01',
  },
  expenseItems: {
    title: MARK, amount: 2031, kind: 'expense', category: MARK, recurrence: 'monthly', dayOfMonth: 2031, notes: MARK, active: true, sortOrder: 1,
  },
  energyItems: { title: MARK, description: MARK, category: MARK, effectiveness: 3, effort: 'low', sortOrder: 1 },
  placeItems: {
    title: MARK, kind: 'place', description: MARK, source: MARK, location: MARK, link: MARK, photo: MARK, tags: [MARK], status: 'idea', sortOrder: 1,
  },
  workoutTemplates: { name: MARK, items: [{ name: MARK }], totalMinutes: 2031, note: MARK, sortOrder: 1 },
};

/** Запись строкой, без её собственных id и меток времени: «20:31» бывает на
 *  часах, а «2031» — в случайном id. Любая другая метка или id остаётся. */
const bare = (row: BaseEntity) => {
  const own: unknown[] = [row.id, row.createdAt, row.updatedAt, row.deletedAt, row.purgedAt, row.prior?.at, row.prior?.was]
    .filter((v) => v === row.id || /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(String(v)));
  return JSON.stringify(row, (_, v: unknown) => (own.includes(v) ? '' : v));
};

it('от содержимого не остаётся ничего — ни здесь, ни в отправленном', async () => {
  for (const [table, row] of Object.entries(FULL)) {
    const t = a.db.table<BaseEntity, string>(table);
    const { id } = await a.repo.create(t, row as never);
    await a.repo.remove(t, id);
    await a.repo.purge([{ table: table as never, id, deletedAt: (await t.get(id))!.deletedAt! }]);
    expect(bare((await t.get(id))!), table).not.toMatch(/СЕКРЕТ|20:?31/);
  }
  await sync(a, b);
  for (const table of Object.keys(FULL)) {
    const [got] = await b.db.table(table).toArray();
    expect(got, table).toMatchObject({ purgedAt: got.updatedAt });
    expect(bare(got), table).not.toMatch(/СЕКРЕТ|20:?31/);
  }
});
