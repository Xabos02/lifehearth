// Сделанное в семье без связи: доходит целиком и по порядку.
//
// Клиент настоящий (familyChat, familyRepo, Dexie поверх fake-indexeddb),
// сервер настоящий (worker/src/familyRoom.js поверх node:sqlite). Подменены
// сеть и сокет: их можно оборвать, а кадры — потерять, как в метро.
//
// Второй участник — телефон прежней версии: шлёт запись целиком поверх того,
// что видел сам, и берёт любую версию с большим номером. На его месте может
// оказаться любой из телефонов семьи — обновляются они не разом.

import 'fake-indexeddb/auto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FamilyTask } from '../../db/types';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { FamilyRoom } = await import('../../../worker/src/familyRoom.js');
const { db } = await import('../../db/db');
const { generateKey, newAccountId, randomToken } = await import('../crypto');
const { decFamily, encFamily, ensureBoxKeys, registerMember } = await import('./familyKeys');
const { getFamilyConfig, patchFamilyConfig } = await import('./familyState');
const chat = await import('./familyChat');
const { createFamilyTask, deleteFamilyTask, toggleFamilyTask, updateFamilyTask } = await import('./familyRepo');
const { exportBackup, importBackup } = await import('../../db/backup');

// На каждый тест своя группа: движок прошлой ещё полсекунды дописывает её курсор.
let F = '';
const TOKEN = 'group-token';

type Frame = Record<string, unknown> & { type: string };
type Item = { seq: number; channel: string; itemId: string; senderMemberId: string; createdAt: string; ciphertext: string };

interface ServerSocket {
  att: Record<string, unknown> | null;
  send: (raw: string) => void;
  close: () => void;
  serializeAttachment: (a: Record<string, unknown>) => void;
  deserializeAttachment: () => Record<string, unknown> | null;
}

/** Комната целиком: в familyRoom.d.ts описаны только конструктор и fetch. */
interface Room {
  fetch: (r: Request) => Promise<Response>;
  consumeTicket: (ticket: string) => { memberId: string } | null;
  webSocketMessage: (ws: unknown, raw: string) => Promise<void>;
  ingest: (item: Record<string, unknown>, author: string) => Promise<unknown>;
  roomName: () => string | null;
  sql: { exec: (q: string, ...p: unknown[]) => unknown };
}
let room: Room;
let sockets: ServerSocket[] = [];
let net = true;
/** Кадры, которые мой телефон отдал в сокет, — дошли они или нет. */
let sent: Frame[] = [];

function bootRoom() {
  const sdb = new DatabaseSync(':memory:');
  sockets = [];
  const sql = {
    exec(query: string, ...params: unknown[]) {
      if (params.length === 0 && /;\s*\S/.test(query.trim())) {
        sdb.exec(query);
        return { toArray: () => [] };
      }
      const st = sdb.prepare(query);
      const rows = /^\s*SELECT/i.test(query)
        ? st.all(...(params as never[]))
        : (st.run(...(params as never[])), []);
      return { toArray: () => rows };
    },
  };
  room = new FamilyRoom(
    {
      storage: { sql, setAlarm: () => Promise.resolve() },
      getWebSockets: () => sockets,
      waitUntil: (p: Promise<unknown>) => void p,
      acceptWebSocket: () => {},
    },
    {},
  ) as unknown as Room;
}

function attach(memberId: string, deliver: (raw: string) => void): ServerSocket {
  const s: ServerSocket = {
    att: { memberId, bound: true },
    send: deliver,
    close: () => {
      sockets = sockets.filter((x) => x !== s);
    },
    serializeAttachment: (a) => {
      s.att = a;
    },
    deserializeAttachment: () => s.att,
  };
  sockets.push(s);
  return s;
}

/** Сокет моего телефона. dead — «заморожен» мобильной сетью: OPEN, отправка не
 *  падает, а на том конце уже никого. */
class PhoneWS {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static last: PhoneWS | null = null;
  readyState = 0;
  dead = false;
  /** Придержать входящие с этого типа кадра — «история ещё едет». */
  static holdFrom: string | null = null;
  /** Успеть что-то сделать на сервере, пока мой кадр в пути. */
  static onTheWay: ((f: Frame) => Promise<unknown> | undefined) | null = null;
  private held: string[] | null = null;
  /** Через сколько после истории приходит ready: по мобильной сети — не сразу. */
  static readyLag = 60;
  private inbox: Promise<unknown> = Promise.resolve();
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  private server: ServerSocket;
  constructor(url: string) {
    PhoneWS.last = this;
    const pass = room.consumeTicket(new URL(url).searchParams.get('ticket')!)!;
    this.server = attach(pass.memberId, (raw) => this.deliver(raw));
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.();
    });
  }
  private deliver(raw: string) {
    const type = (JSON.parse(raw) as Frame).type;
    if (PhoneWS.holdFrom === type) this.held ??= [];
    if (this.held) this.held.push(raw);
    else if (!this.dead)
      this.inbox = this.inbox.then(() => sleep(type === 'ready' ? PhoneWS.readyLag : 0)).then(() => void this.onmessage?.({ data: raw }));
  }
  release() {
    PhoneWS.holdFrom = null;
    const held = this.held ?? [];
    this.held = null;
    held.forEach((raw) => this.deliver(raw));
  }
  send(raw: string) {
    sent.push(JSON.parse(raw) as Frame);
    if (this.dead || this.readyState !== 1) return;
    const before = PhoneWS.onTheWay?.(JSON.parse(raw) as Frame);
    void Promise.resolve(before).then(() => room.webSocketMessage(this.server, raw));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.server.close();
    setTimeout(() => this.onclose?.({ code: 1006 }));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => Promise<unknown> | unknown, what = 'условие') {
  for (let i = 0; i < 300; i++) {
    if (await cond()) return;
    await sleep(10);
  }
  throw new Error(`не дождались: ${what}`);
}

const cfg = async () => (await getFamilyConfig(F))!;
const mine = (id: string) => db.familyTasks.get(id);

function offline() {
  net = false;
  PhoneWS.last?.close();
}
/** Сеть вернулась: подключиться и дождаться, пока всё своё подтвердится. */
async function online() {
  net = true;
  await sleep(5); // дать обрыву дойти до движка
  chat.connectFamily(F);
  await settled();
}
async function settled() {
  await until(() => chat.connectionState(F) === 'online', 'подключение');
  await until(async () => {
    const msgs = await db.familyMessages.where('familyId').equals(F).toArray();
    const tasks = await db.familyTasks.where('familyId').equals(F).toArray();
    return msgs.every((m) => m.status === 'acked') && tasks.every((t) => t.seq > 0);
  }, 'подтверждение всего отправленного');
  await sleep(120); // микро-пачка живых записей — 50 мс
}

/** Телефон прежней версии у второго участника. */
function oldPhone(memberId: string) {
  const items: Item[] = [];
  const sock = attach(memberId, (raw) => {
    const f = JSON.parse(raw) as Frame & Item;
    if (f.type === 'item') items.push(f);
  });
  const say = (f: Record<string, unknown>) => room.webSocketMessage(sock, JSON.stringify({ type: 'send', senderMemberId: memberId, ...f }));
  const task = async (id: string): Promise<FamilyTask> => {
    const last = items.filter((i) => i.channel === 'task' && i.itemId === id).at(-1)!;
    return { ...((await decFamily(await cfg(), last.ciphertext)) as FamilyTask), id, seq: last.seq };
  };
  return {
    items,
    task,
    /** seen — версия, поверх которой правит: по умолчанию последняя дошедшая. */
    async edit(id: string, changes: Partial<FamilyTask>, seen?: FamilyTask) {
      const { id: _id, seq: _seq, ...rest } = { ...(seen ?? (await task(id))), ...changes };
      void _id;
      void _seq;
      await say({ channel: 'task', itemId: id, ciphertext: await encFamily(await cfg(), rest) });
    },
    write: async (text: string) =>
      say({ channel: 'msg', clientMsgId: newAccountId(), createdAt: new Date().toISOString(), ciphertext: await encFamily(await cfg(), { text, deletedAt: null }) }),
    rename: (name: string) => room.webSocketMessage(sock, JSON.stringify({ type: 'rename', name })),
    /** Лента, как её рисует телефон: место — по первому номеру, текст — последний. */
    async feed(): Promise<string[]> {
      const rows = new Map<string, { seq: number; p: { text: string; deletedAt?: string | null; system?: boolean } }>();
      for (const i of items.filter((x) => x.channel === 'msg')) {
        rows.set(i.itemId, { seq: rows.get(i.itemId)?.seq ?? i.seq, p: (await decFamily(await cfg(), i.ciphertext)) as never });
      }
      return [...rows.values()].filter((r) => !r.p.deletedAt && !r.p.system).sort((a, b) => a.seq - b.seq).map((r) => r.p.text);
    },
  };
}

let bob: ReturnType<typeof oldPhone>;

beforeEach(async () => {
  F = newAccountId();
  bootRoom();
  net = true;
  sent = [];
  PhoneWS.last = null;
  PhoneWS.holdFrom = null;
  PhoneWS.onTheWay = null;
  PhoneWS.readyLag = 60;
  vi.stubGlobal('WebSocket', PhoneWS);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!net) throw new TypeError('Failed to fetch');
    return room.fetch(new Request(String(input), init));
  });
  for (const table of [db.family, db.familyMembers, db.familyTasks, db.familyMessages]) await table.clear();
  const key = await generateKey();
  const me = newAccountId();
  await db.family.put({
    id: F, familyId: F, familyToken: TOKEN, familyKey: key, familyName: 'Наши', selfMemberId: me,
    lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: new Date().toISOString(),
    keyEpoch: 0, keyRing: { '0': key }, ownerSecret: randomToken(), ownerMemberId: me,
  });
  await ensureBoxKeys(await cfg());
  await registerMember(F);
  bob = oldPhone('bob');
});

afterEach(async () => {
  chat.disconnectFamily(F);
  await sleep(5);
  vi.unstubAllGlobals();
});

/** Общая задача, которую видят оба. */
async function shared(over: Partial<FamilyTask> = {}): Promise<string> {
  await online();
  const t = (await createFamilyTask(F, { title: 'Купить хлеб' }))!;
  if (Object.keys(over).length) await updateFamilyTask(F, t.id, over);
  await settled();
  return t.id;
}

const taskFrames = (id: string) => sent.filter((f) => f.type === 'send' && f.itemId === id);

/** Правка дошла до всех, а ответ сервера — нет: связь пропала сразу после отправки. */
async function answerLost(edit: () => Promise<void>) {
  const n = bob.items.length;
  PhoneWS.holdFrom = 'item';
  await edit();
  await until(() => bob.items.length > n, 'моя правка у Боба');
  offline();
  PhoneWS.holdFrom = null;
}

describe('общее дело, изменённое без связи', () => {
  it('моё название и чужая отметка «выполнена» сходятся у обоих', async () => {
    const id = await shared();
    offline();
    await updateFamilyTask(F, id, { title: 'Купить хлеб и молоко', notes: 'молоко 3,2%' });
    await bob.edit(id, { completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob' });
    await online();
    const want = { title: 'Купить хлеб и молоко', notes: 'молоко 3,2%', completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob' };
    expect(await mine(id)).toMatchObject(want);
    expect(await bob.task(id)).toMatchObject(want);
  });

  it('моя отметка «выполнена» и чужой срок сходятся, пуш «выполнена» уходит один раз', async () => {
    const id = await shared();
    offline();
    await toggleFamilyTask(F, (await mine(id))!);
    await bob.edit(id, { dueDate: '2099-01-10' });
    sent = [];
    await online();
    expect(await bob.task(id)).toMatchObject({ dueDate: '2099-01-10', completedAt: expect.any(String), completedBy: (await cfg()).selfMemberId });
    expect((await mine(id))?.completedAt).toBeTruthy();
    expect(taskFrames(id).map((f) => f.notify)).toEqual(['done']);
  });

  it('другой уже отметил, а я без связи — позже: выполнил он, второй пуш «выполнена» не уходит', async () => {
    const id = await shared();
    offline();
    await bob.edit(id, { completedAt: new Date().toISOString(), completedBy: 'bob' });
    await sleep(5);
    await toggleFamilyTask(F, (await mine(id))!);
    await updateFamilyTask(F, id, { notes: 'моя заметка' });
    sent = [];
    await online();
    expect(await mine(id)).toMatchObject({ completedBy: 'bob', notes: 'моя заметка' });
    expect(await bob.task(id)).toMatchObject({ completedBy: 'bob', notes: 'моя заметка' });
    expect(taskFrames(id).map((f) => f.notify)).toEqual([undefined]);
  });

  it('одно и то же поле правили оба: остаётся более поздняя правка — чужая', async () => {
    const id = await shared();
    offline();
    await updateFamilyTask(F, id, { title: 'Моё', notes: 'моя заметка' });
    await sleep(5);
    await bob.edit(id, { title: 'Боба' });
    await online();
    expect(await mine(id)).toMatchObject({ title: 'Боба', notes: 'моя заметка' });
    expect(await bob.task(id)).toMatchObject({ title: 'Боба', notes: 'моя заметка' });
  });

  it('одно и то же поле правили оба: остаётся более поздняя правка — моя', async () => {
    const id = await shared();
    offline();
    await bob.edit(id, { title: 'Боба' });
    await sleep(5);
    await updateFamilyTask(F, id, { title: 'Моё' });
    await online();
    expect((await mine(id))?.title).toBe('Моё');
    expect((await bob.task(id)).title).toBe('Моё');
  });

  it('поставил отметку и тут же снял — чужую отметку это не снимает', async () => {
    const id = await shared();
    offline();
    await bob.edit(id, { completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob' });
    await sleep(5);
    await toggleFamilyTask(F, (await mine(id))!);
    await toggleFamilyTask(F, (await mine(id))!);
    await online();
    expect((await mine(id))?.completedBy).toBe('bob');
    expect((await bob.task(id)).completedBy).toBe('bob');
  });

  it('удалённое без связи не воскресает от чужой отметки или переноса', async () => {
    const id = await shared();
    offline();
    await deleteFamilyTask(F, id);
    await bob.edit(id, { completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob', sortOrder: 7 });
    await online();
    expect((await mine(id))?.deletedAt).toBeTruthy();
    expect((await bob.task(id)).deletedAt).toBeTruthy();
    expect(await bob.task(id)).not.toHaveProperty('deletedHere'); // и из очереди пометка наружу не едет
  });

  it('вторая правка подряд не стирается эхом первой, если сама пропала в мёртвом сокете', async () => {
    const id = await shared();
    PhoneWS.onTheWay = () => {
      PhoneWS.onTheWay = null;
      return undefined;
    };
    await updateFamilyTask(F, id, { title: 'Первая' });
    // Второй кадр сеть уже не донесла, а эхо первого — успело.
    const ws = PhoneWS.last!;
    const real = ws.send.bind(ws);
    ws.send = (raw: string) => void sent.push(JSON.parse(raw) as Frame);
    await updateFamilyTask(F, id, { title: 'Вторая' });
    await sleep(150);
    expect((await mine(id))?.title).toBe('Вторая');
    ws.send = real;
    offline();
    await online();
    expect((await mine(id))?.title).toBe('Вторая');
    expect((await bob.task(id)).title).toBe('Вторая');
  });

  it('пока история применяется, несведённая правка поверх чужой не уходит', async () => {
    const id = await shared();
    offline();
    await updateFamilyTask(F, id, { title: 'Моё' });
    await bob.edit(id, { completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob' });
    // История длинная: её расшифровка идёт дольше, чем сервер говорит ready.
    const c = await cfg();
    for (let i = 0; i < 400; i++) {
      await room.ingest({ channel: 'msg', clientMsgId: `long-${i}`, ciphertext: await encFamily(c, { text: 'x'.repeat(2000), deletedAt: null }) }, 'bob');
    }
    PhoneWS.readyLag = 0;
    sent = [];
    await online();
    expect(taskFrames(id)).toHaveLength(1);
    expect(await bob.task(id)).toMatchObject({ title: 'Моё', completedBy: 'bob' });
  });

  it('чужая правка, пришедшая на сервер, пока моя в пути, не затирается', async () => {
    const id = await shared();
    offline();
    await updateFamilyTask(F, id, { title: 'Моё' });
    PhoneWS.onTheWay = (f) => {
      if (f.itemId !== id) return undefined;
      PhoneWS.onTheWay = null;
      return bob.edit(id, { completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob' });
    };
    sent = [];
    await online();
    expect(await mine(id)).toMatchObject({ title: 'Моё', completedBy: 'bob' });
    expect(await bob.task(id)).toMatchObject({ title: 'Моё', completedBy: 'bob' });
    expect(taskFrames(id).length, 'повторы не зациклились').toBeLessThanOrEqual(2);
  });

  it('разминулись в пути, и чужое название позже: остаются и оно, и остальная чужая правка', async () => {
    const id = await shared();
    offline();
    await updateFamilyTask(F, id, { title: 'Моё' });
    await sleep(5);
    PhoneWS.onTheWay = (f) => {
      if (f.itemId !== id) return undefined;
      PhoneWS.onTheWay = null;
      return bob.edit(id, { title: 'Боба', notes: 'от Боба' });
    };
    await online();
    expect(await mine(id)).toMatchObject({ title: 'Боба', notes: 'от Боба' });
    expect(await bob.task(id)).toMatchObject({ title: 'Боба', notes: 'от Боба' });
  });

  it('чужая правка вклинилась между двумя моими подряд: остаются все три', async () => {
    const id = await shared();
    const seen = await bob.task(id); // первую мою правку Боб ещё не видел
    await updateFamilyTask(F, id, { title: 'Моё' });
    PhoneWS.onTheWay = () => {
      PhoneWS.onTheWay = null;
      return bob.edit(id, { dueDate: '2099-01-10' }, seen);
    };
    await updateFamilyTask(F, id, { notes: 'моя заметка' });
    await settled();
    await settled();
    const want = { title: 'Моё', notes: 'моя заметка', dueDate: '2099-01-10' };
    expect(await mine(id)).toMatchObject(want);
    expect(await bob.task(id)).toMatchObject(want);
  });

  it('то же, но первая моя правка уже подтверждена: чужая версия без неё её не откатывает', async () => {
    const id = await shared();
    const seen = await bob.task(id); // первую мою правку Боб ещё не видел
    await updateFamilyTask(F, id, { title: 'Моё' });
    await settled();
    PhoneWS.onTheWay = () => {
      PhoneWS.onTheWay = null;
      return bob.edit(id, { dueDate: '2099-01-10' }, seen);
    };
    await toggleFamilyTask(F, (await mine(id))!);
    await settled();
    await settled();
    const want = { title: 'Моё', completedAt: expect.any(String), dueDate: '2099-01-10' };
    expect(await mine(id)).toMatchObject(want);
    expect(await bob.task(id)).toMatchObject(want);
  });

  it('то же, и пока чужая версия и ответ едут, я правлю ещё: первая правка на месте', async () => {
    const id = await shared();
    const seen = await bob.task(id);
    await updateFamilyTask(F, id, { title: 'Моё' });
    await settled();
    PhoneWS.onTheWay = () => {
      PhoneWS.onTheWay = null;
      // Чужая версия уже здесь, ответ на мою отметку ещё едет — в этот миг ещё одна правка.
      return bob.edit(id, { dueDate: '2099-01-10' }, seen).then(() => until(async () => (await mine(id))?.dueDate, 'срок Боба здесь')).then(() => void updateFamilyTask(F, id, { notes: 'моя заметка' }));
    };
    await toggleFamilyTask(F, (await mine(id))!);
    await settled();
    await settled();
    const want = { title: 'Моё', completedAt: expect.any(String), dueDate: '2099-01-10', notes: 'моя заметка' };
    expect(await mine(id)).toMatchObject(want);
    expect(await bob.task(id)).toMatchObject(want);
  });

  it('давнюю мою отметку другой снял, разминувшись с моей новой правкой: она снята', async () => {
    const id = await shared();
    await toggleFamilyTask(F, (await mine(id))!);
    await settled();
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 60_000);
    PhoneWS.onTheWay = () => {
      PhoneWS.onTheWay = null;
      return bob.edit(id, { completedAt: null, completedBy: null });
    };
    await updateFamilyTask(F, id, { notes: 'моя заметка' });
    await settled();
    await settled();
    vi.mocked(Date.now).mockRestore();
    const want = { completedAt: null, completedBy: null, notes: 'моя заметка' };
    expect(await mine(id)).toMatchObject(want);
    expect(await bob.task(id)).toMatchObject(want);
  });

  it('другой отметил по ошибке и сразу снял, оба раза разминувшись с моими правками: отметка снята', async () => {
    const id = await shared();
    const crossing = (changes: Partial<FamilyTask>) => {
      PhoneWS.onTheWay = () => {
        PhoneWS.onTheWay = null;
        return bob.edit(id, changes);
      };
    };
    crossing({ completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob' });
    await updateFamilyTask(F, id, { notes: 'раз' });
    await settled();
    await settled();
    expect(await bob.task(id)).toMatchObject({ notes: 'раз', completedBy: 'bob' }); // мой телефон дослал его отметку
    crossing({ completedAt: null, completedBy: null });
    await updateFamilyTask(F, id, { notes: 'два' });
    await settled();
    await settled();
    const want = { notes: 'два', completedAt: null, completedBy: null };
    expect(await mine(id)).toMatchObject(want);
    expect(await bob.task(id)).toMatchObject(want);
  });

  it('запрос ключа к нечитаемой записи завис — чужие правки всё равно приходят, и моя их не стирает', async () => {
    const id = await shared();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/family/keys')
        ? new Promise((_, fail) => init?.signal?.addEventListener('abort', () => fail(new TypeError('срок вышел'))))
        : real(input, init),
    );
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController();
      setTimeout(() => c.abort(), 100); // вместо 10 секунд
      return c.signal;
    });
    const alien = { ...(await cfg()), keyEpoch: 7, familyKey: await generateKey() };
    await room.ingest({ channel: 'msg', clientMsgId: newAccountId(), ciphertext: await encFamily(alien, { text: 'нечитаемое' }) }, 'bob');
    await bob.edit(id, { title: 'Боба' });
    await until(async () => (await mine(id))?.title === 'Боба', 'правка Боба');
    vi.mocked(AbortSignal.timeout).mockRestore();
    await updateFamilyTask(F, id, { notes: 'моя заметка' });
    await settled();
    expect(await bob.task(id)).toMatchObject({ title: 'Боба', notes: 'моя заметка' });
  });

  it('пометка о неотправленном наружу не едет, а приехавшая (телефон после отката) отбрасывается', async () => {
    const id = await shared();
    await updateFamilyTask(F, id, { title: 'Моё' });
    await settled();
    expect(await bob.task(id)).not.toHaveProperty('unsent');
    await bob.edit(id, { notes: 'от Боба', unsent: { title: { was: 'Моё', seq: 1, at: '2099-01-01T00:00:00.000Z' } } });
    await until(async () => (await mine(id))?.notes === 'от Боба', 'правка Боба');
    expect((await mine(id))?.unsent).toBeUndefined();
  });

  it('правка в секунду подключения не уходит поверх ещё не прочитанной чужой', async () => {
    const id = await shared();
    offline();
    await bob.edit(id, { completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob' });
    net = true;
    await sleep(5);
    PhoneWS.holdFrom = 'backfill'; // сокет открыт, история ещё едет
    sent = [];
    chat.connectFamily(F);
    await until(() => sent.at(-1)?.type === 'hello', 'hello');
    await updateFamilyTask(F, id, { title: 'Моё' });
    PhoneWS.last!.release();
    await settled();
    expect(taskFrames(id)).toHaveLength(1);
    expect(await bob.task(id)).toMatchObject({ title: 'Моё', completedBy: 'bob' });
  });
});

describe('общее дело: правка дошла, ответ сервера потерялся, без связи — ещё одна', () => {
  it('второе название остаётся, хотя другой тем временем поправил заметку', async () => {
    const id = await shared();
    await answerLost(() => updateFamilyTask(F, id, { title: 'Молоко' }));
    await updateFamilyTask(F, id, { title: 'Молоко и хлеб' });
    await sleep(5);
    await bob.edit(id, { notes: 'от Боба' });
    await online();
    const want = { title: 'Молоко и хлеб', notes: 'от Боба' };
    expect(await mine(id)).toMatchObject(want);
    expect(await bob.task(id)).toMatchObject(want);
  });

  it('снятая отметка не возвращается', async () => {
    const id = await shared();
    await answerLost(async () => toggleFamilyTask(F, (await mine(id))!));
    await toggleFamilyTask(F, (await mine(id))!);
    await sleep(5);
    await bob.edit(id, { notes: 'от Боба' });
    await online();
    const want = { completedAt: null, completedBy: null, notes: 'от Боба' };
    expect(await mine(id)).toMatchObject(want);
    expect(await bob.task(id)).toMatchObject(want);
  });

  it('удалённое не воскресает: содержание другой не менял', async () => {
    const id = await shared();
    const seen: string[] = [];
    const off = chat.subscribeTaskKept((_f, _id, title) => seen.push(title));
    await answerLost(() => updateFamilyTask(F, id, { title: 'Молоко' }));
    await updateFamilyTask(F, id, { title: 'Молоко и хлеб' });
    await deleteFamilyTask(F, id);
    await bob.edit(id, { completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob' });
    await online();
    off();
    expect((await mine(id))?.deletedAt).toBeTruthy();
    expect((await bob.task(id)).deletedAt).toBeTruthy();
    expect(seen).toEqual([]);
  });
});

describe('общее дело: правка дошла, ответ потерялся, а другой вернул как было', () => {
  it('его «не сделано» остаётся и после перезапуска, пуш «выполнена» второй раз не уходит', async () => {
    const id = await shared();
    await answerLost(async () => toggleFamilyTask(F, (await mine(id))!));
    await sleep(5);
    await bob.edit(id, { completedAt: null, completedBy: null });
    chat.disconnectFamily(F); // приложение закрыли и открыли снова
    sent = [];
    await online();
    expect(await mine(id)).toMatchObject({ completedAt: null, completedBy: null });
    expect((await bob.task(id)).completedAt).toBeNull();
    expect(taskFrames(id)).toEqual([]);
  });

  it('возвращённый срок остаётся, а правка, которой он не видел, — тоже', async () => {
    const id = await shared({ dueDate: '2099-01-10' });
    await answerLost(() => updateFamilyTask(F, id, { dueDate: '2099-01-20' }));
    await updateFamilyTask(F, id, { notes: 'моя заметка' });
    await sleep(5);
    await bob.edit(id, { dueDate: '2099-01-10' });
    await online();
    const want = { dueDate: '2099-01-10', notes: 'моя заметка' };
    expect(await mine(id)).toMatchObject(want);
    expect(await bob.task(id)).toMatchObject(want);
  });

  it('сохранил форму, ничего не изменив, пока моя правка в пути: она остаётся', async () => {
    const id = await shared();
    PhoneWS.onTheWay = () => {
      PhoneWS.onTheWay = null;
      return sleep(5).then(() => bob.edit(id, {}));
    };
    await updateFamilyTask(F, id, { title: 'Моё' });
    await settled();
    await settled();
    expect((await mine(id))?.title).toBe('Моё');
    expect((await bob.task(id)).title).toBe('Моё');
  });

  it('связь моргнула, и та же история пришла второй раз: моя правка остаётся', async () => {
    const id = await shared();
    PhoneWS.last!.dead = true;
    await updateFamilyTask(F, id, { title: 'Моё' });
    offline();
    await sleep(5);
    await bob.edit(id, { notes: 'от Боба' });
    net = true;
    await sleep(5);
    PhoneWS.holdFrom = 'ready'; // история применилась, отправить своё не успели
    chat.connectFamily(F);
    await until(async () => (await mine(id))?.notes === 'от Боба', 'сведение');
    offline();
    PhoneWS.holdFrom = null;
    await online();
    expect(await mine(id)).toMatchObject({ title: 'Моё', notes: 'от Боба' });
    expect(await bob.task(id)).toMatchObject({ title: 'Моё', notes: 'от Боба' });
  });

  it('правка до него не дошла: его версия её не отменяет', async () => {
    const id = await shared();
    // Название — в мёртвый сокет: кадр ушёл, на сервере его нет.
    PhoneWS.last!.dead = true;
    await updateFamilyTask(F, id, { title: 'Моё' });
    offline();
    await sleep(5);
    await bob.edit(id, { notes: 'от Боба' });
    await online();
    expect(await bob.task(id)).toMatchObject({ title: 'Моё', notes: 'от Боба' });
    // Без связи, а он поставил отметку и снял: похоже на «вернул как было», но кадра не было вовсе.
    offline();
    await updateFamilyTask(F, id, { title: 'Моё второе' });
    await sleep(5);
    await bob.edit(id, { completedAt: '2026-12-27T10:00:00.000Z', completedBy: 'bob' });
    await bob.edit(id, { completedAt: null, completedBy: null });
    await online();
    expect((await mine(id))?.title).toBe('Моё второе');
    expect((await bob.task(id)).title).toBe('Моё второе');
  });
});

describe('общее дело: пустое «Сохранить»', () => {
  it('ничего не изменил — никому ничего не уходит, чужую неотправленную правку оно не отменит', async () => {
    const id = await shared();
    const t = (await mine(id))!;
    sent = [];
    await updateFamilyTask(F, id, {});
    await updateFamilyTask(F, id, { title: t.title, dueDate: null });
    await sleep(20);
    expect(taskFrames(id)).toEqual([]);
    expect(await mine(id)).toEqual(t);
  });
});

describe('общее дело: мою неотправленную правку заменили — об этом сказано, и её можно вернуть', () => {
  function replaced() {
    const seen: { id: string; title: string; mine: Partial<FamilyTask> }[] = [];
    const off = chat.subscribeTaskReplaced((_f, edits) => seen.push(...edits));
    return { seen, off };
  }
  /** Правка в «замороженный» сокет: числится ушедшей, на сервере её нет. */
  async function intoDeadSocket(edit: () => Promise<void>) {
    PhoneWS.last!.dead = true;
    await edit();
    offline();
    await sleep(5);
  }

  it('кадр пропал в мёртвом сокете, а другой нажал «Сохранить», ничего не изменив', async () => {
    const id = await shared();
    const r = replaced();
    await intoDeadSocket(() => updateFamilyTask(F, id, { title: 'Моё' }));
    await bob.edit(id, {});
    await online();
    expect(r.seen).toEqual([{ id, title: 'Купить хлеб', mine: { title: 'Моё' } }]);
    await updateFamilyTask(F, id, r.seen[0].mine); // «Вернуть»
    await settled();
    expect((await mine(id))?.title).toBe('Моё');
    expect((await bob.task(id)).title).toBe('Моё');
    r.off();
  });

  it('другой сменил название раньше меня, а отметку поставил позже: названо и моё название', async () => {
    const id = await shared();
    const r = replaced();
    offline();
    await bob.edit(id, { title: 'Боба' });
    await sleep(5);
    await updateFamilyTask(F, id, { title: 'Моё', notes: 'моя заметка' });
    await sleep(5);
    await bob.edit(id, { completedAt: '2026-12-27T11:00:00.000Z', completedBy: 'bob' });
    await online();
    expect(await mine(id)).toMatchObject({ title: 'Боба', notes: 'моя заметка', completedBy: 'bob' });
    expect(r.seen).toEqual([{ id, title: 'Боба', mine: { title: 'Моё' } }]);
    r.off();
  });

  it('несколько дел сразу — одним сообщением', async () => {
    const a = await shared();
    const b = await shared();
    const calls: string[][] = [];
    const off = chat.subscribeTaskReplaced((_f, edits) => calls.push(edits.map((e) => e.id).sort()));
    offline();
    for (const id of [a, b]) await updateFamilyTask(F, id, { notes: 'моя' });
    await sleep(5);
    for (const id of [a, b]) await bob.edit(id, { notes: 'Боба' });
    await online();
    expect(calls).toEqual([[a, b].sort()]);
    off();
  });

  it('другой и сменил название, и удалил: «Вернуть» возвращает дело с моим', async () => {
    const id = await shared();
    const r = replaced();
    offline();
    await updateFamilyTask(F, id, { title: 'Моё' });
    await sleep(5);
    await bob.edit(id, { title: 'Боба' });
    await bob.edit(id, { deletedAt: new Date().toISOString() });
    await online();
    expect((await mine(id))?.deletedAt).toBeTruthy();
    expect(r.seen).toHaveLength(1);
    await updateFamilyTask(F, id, r.seen[0].mine);
    await settled();
    expect(await bob.task(id)).toMatchObject({ title: 'Моё', deletedAt: null });
    r.off();
  });

  it('терять было нечего — молчит: сам вернул как было, выполнили оба, сдвинут порядок, сам удалил, правил сам на другом устройстве', async () => {
    const [back, both, order, removed, own] = [await shared(), await shared(), await shared(), await shared(), await shared()];
    const other = oldPhone((await cfg()).selfMemberId);
    for (const x of bob.items) other.items.push(x);
    const r = replaced();
    offline();
    await updateFamilyTask(F, back, { title: 'Моё' });
    await updateFamilyTask(F, back, { title: 'Купить хлеб' });
    await toggleFamilyTask(F, (await mine(both))!);
    await updateFamilyTask(F, order, { sortOrder: 1 });
    await updateFamilyTask(F, removed, { title: 'Моё' });
    await deleteFamilyTask(F, removed);
    await updateFamilyTask(F, own, { title: 'Моё' });
    await sleep(5);
    await bob.edit(back, { title: 'Боба' });
    await bob.edit(both, { completedAt: '2026-12-27T11:00:00.000Z', completedBy: 'bob' });
    await bob.edit(order, { sortOrder: 2 });
    await bob.edit(removed, { title: 'Боба' });
    await other.edit(own, { title: 'Моё позже' });
    await online();
    expect(r.seen).toEqual([]);
    r.off();
  });
});

describe('общее дело: один удалил, другой изменил', () => {
  function kept() {
    const seen: string[] = [];
    const off = chat.subscribeTaskKept((_f, _id, title) => seen.push(title));
    return { seen, off };
  }

  it('удалил я, без связи: дело остаётся с чужой правкой, и мне об этом говорят', async () => {
    const id = await shared();
    const k = kept();
    offline();
    await deleteFamilyTask(F, id);
    await bob.edit(id, { title: 'Купить хлеб и торт' });
    await online();
    expect(await mine(id)).toMatchObject({ title: 'Купить хлеб и торт', deletedAt: null });
    expect(await bob.task(id)).toMatchObject({ title: 'Купить хлеб и торт', deletedAt: null });
    expect(k.seen).toEqual(['Купить хлеб и торт']);
    k.off();
  });

  it('моё удаление уже у всех, но чужая правка без связи его отменила: мне об этом говорят', async () => {
    const id = await shared();
    const seen = await bob.task(id);
    const k = kept();
    await deleteFamilyTask(F, id);
    await settled();
    await bob.edit(id, { notes: 'и торт' }, seen);
    await until(async () => !(await mine(id))?.deletedAt, 'дело вернулось');
    expect(k.seen).toEqual(['Купить хлеб']);
    k.off();
  });

  it('то же после перезапуска приложения: кто удалял, помнит телефон, а не память', async () => {
    const id = await shared();
    const seen = await bob.task(id);
    const k = kept();
    await deleteFamilyTask(F, id);
    await settled();
    expect(await bob.task(id)).not.toHaveProperty('deletedHere'); // пометка наружу не едет
    chat.disconnectFamily(F);
    await bob.edit(id, { notes: 'и торт' }, seen);
    await online();
    expect((await mine(id))?.deletedAt).toBeNull();
    expect(k.seen).toEqual(['Купить хлеб']);
    k.off();
  });

  it('удалял не я: о вернувшемся деле говорят не мне', async () => {
    const id = await shared();
    const carol = oldPhone('carol');
    const seen = await bob.task(id);
    const k = kept();
    await bob.edit(id, { deletedAt: new Date().toISOString() });
    await until(async () => (await mine(id))?.deletedAt, 'удаление');
    await carol.edit(id, { notes: 'и торт' }, seen);
    await until(async () => !(await mine(id))?.deletedAt, 'дело вернулось');
    expect(k.seen).toEqual([]);
    k.off();
  });

  it('удалили другие: моя правка содержания не пропадает — дело остаётся у всех', async () => {
    const id = await shared();
    offline();
    await updateFamilyTask(F, id, { notes: 'и молоко' });
    await bob.edit(id, { deletedAt: '2026-12-27T10:00:00.000Z' });
    await online();
    expect(await mine(id)).toMatchObject({ notes: 'и молоко', deletedAt: null });
    expect(await bob.task(id)).toMatchObject({ notes: 'и молоко', deletedAt: null });
  });

  it('удалили другие, а я только отметил выполненной: дело удалено, пуш не уходит', async () => {
    const id = await shared();
    offline();
    await toggleFamilyTask(F, (await mine(id))!);
    await bob.edit(id, { deletedAt: '2026-12-27T10:00:00.000Z' });
    sent = [];
    await online();
    expect((await mine(id))?.deletedAt).toBeTruthy();
    expect((await bob.task(id)).deletedAt).toBeTruthy();
    expect(taskFrames(id)).toEqual([]);
  });
});

describe('общее дело на двух моих устройствах: остаётся сделанное позже', () => {
  /** Второе моё устройство: тот же участник. */
  const twin = async () => oldPhone((await cfg()).selfMemberId);

  it('удалил здесь без связи, позже дописал заметку на другом: дело остаётся с заметкой', async () => {
    const other = await twin();
    const id = await shared();
    offline();
    await deleteFamilyTask(F, id);
    await sleep(5);
    await other.edit(id, { notes: 'и торт' });
    await online();
    expect(await mine(id)).toMatchObject({ notes: 'и торт', deletedAt: null });
    expect(await other.task(id)).toMatchObject({ notes: 'и торт', deletedAt: null });
  });

  it('удалил на другом, позже дописал заметку здесь без связи: дело остаётся с заметкой', async () => {
    const other = await twin();
    const id = await shared();
    offline();
    await other.edit(id, { deletedAt: new Date().toISOString() });
    await sleep(5);
    await updateFamilyTask(F, id, { notes: 'и торт' });
    await online();
    expect(await mine(id)).toMatchObject({ notes: 'и торт', deletedAt: null });
    expect(await other.task(id)).toMatchObject({ notes: 'и торт', deletedAt: null });
  });

  it('удалил позже, чем дописал, — на любом из двух: дело удалено', async () => {
    const other = await twin();
    const a = await shared();
    const b = await shared();
    offline();
    await other.edit(a, { notes: 'и торт' });
    await updateFamilyTask(F, b, { notes: 'и торт' });
    await sleep(5);
    await deleteFamilyTask(F, a);
    await other.edit(b, { deletedAt: new Date().toISOString() });
    await online();
    for (const id of [a, b]) {
      expect((await mine(id))?.deletedAt).toBeTruthy();
      expect((await other.task(id)).deletedAt).toBeTruthy();
    }
  });
});

describe('восстановление из копии', () => {
  const texts = async () => (await db.familyMessages.where('familyId').equals(F).toArray()).map((m) => m.text);
  /** Копия снята, а после неё Боб написал и поправил дело — и это здесь уже видели. */
  async function copyThenBob() {
    const id = await shared();
    const copy = await exportBackup();
    await bob.write('во вторник');
    await bob.edit(id, { notes: 'от Боба' });
    await until(async () => (await mine(id))?.notes === 'от Боба' && (await texts()).includes('во вторник'), 'сделанное Бобом');
    return { id, copy };
  }

  it('сделанное другими после копии приходит снова, и моя правка его не стирает', async () => {
    const { id, copy } = await copyThenBob();
    await sleep(700); // курсор записан
    const states: string[] = [];
    const off = chat.subscribeConnection(F, (s) => states.push(s));
    await importBackup(copy);
    await settled();
    expect(await texts()).toContain('во вторник');
    expect((await mine(id))?.notes).toBe('от Боба');
    await updateFamilyTask(F, id, { title: 'Моё' });
    await settled();
    expect(await bob.task(id)).toMatchObject({ title: 'Моё', notes: 'от Боба' });
    // Подписки звонков и статуса держатся за тот же движок — он не пересоздан.
    expect(states).toEqual(['online', 'offline', 'connecting', 'online']);
    off();
  });

  it('связи в этот миг нет — придёт, когда вернётся: курсор из памяти прежний не возвращает', async () => {
    const { id, copy } = await copyThenBob();
    net = false;
    await importBackup(copy);
    await sleep(700); // отложенная запись курсора
    expect((await cfg()).lastSeq).toBe(0);
    await online();
    expect(await texts()).toContain('во вторник');
    expect((await mine(id))?.notes).toBe('от Боба');
  });
});

describe('сообщения, написанные без связи', () => {
  const texts = ['раз', 'два', 'три', 'четыре', 'пять', 'шесть'];

  it('приходят в порядке набора', async () => {
    await online();
    offline();
    for (const x of texts) {
      await chat.sendMessage(F, x);
      await sleep(3);
    }
    await online();
    expect(await bob.feed()).toEqual(texts);
  });

  it('написанное в секунду подключения не обгоняет очередь', async () => {
    await online();
    offline();
    for (const x of texts.slice(0, 5)) {
      await chat.sendMessage(F, x);
      await sleep(3);
    }
    net = true;
    await sleep(5);
    PhoneWS.holdFrom = 'ready'; // сокет открыт, история ещё едет
    chat.connectFamily(F);
    await until(() => sent.at(-1)?.type === 'hello' && PhoneWS.last?.readyState === 1, 'hello');
    await sleep(20);
    await chat.sendMessage(F, texts[5]);
    PhoneWS.last!.release();
    await settled();
    expect(await bob.feed()).toEqual(texts);
  });

  it('удаление без связи не отменяется прежней версией, чьё подтверждение потерялось', async () => {
    await online();
    // Кадр дошёл, а ответ — нет: сеть пропала сразу после отправки.
    PhoneWS.holdFrom = 'item';
    await chat.sendMessage(F, 'Код от сейфа 4815');
    await until(async () => (await bob.feed()).length === 1, 'сообщение у Боба');
    const [m] = await db.familyMessages.where('familyId').equals(F).toArray();
    offline();
    PhoneWS.holdFrom = null;
    await chat.deleteMessage(F, m.clientMsgId);
    await online();
    expect((await db.familyMessages.get(m.clientMsgId))?.deletedAt).toBeTruthy();
    expect(await bob.feed()).toEqual([]);
  });

  it('подтверждение отправки не засчитывается удалению, пропавшему в мёртвом сокете', async () => {
    await online();
    PhoneWS.holdFrom = 'item';
    await chat.sendMessage(F, 'Код от сейфа 4815');
    await until(async () => (await bob.feed()).length === 1, 'сообщение у Боба');
    const [m] = await db.familyMessages.where('familyId').equals(F).toArray();
    const ws = PhoneWS.last!;
    ws.send = (raw: string) => void sent.push(JSON.parse(raw) as Frame); // дальше сеть кадры не несёт
    await chat.deleteMessage(F, m.clientMsgId);
    ws.release(); // а ответ на само сообщение ещё дошёл
    await sleep(150);
    offline();
    await online();
    expect((await db.familyMessages.get(m.clientMsgId))?.deletedAt).toBeTruthy();
    expect(await bob.feed()).toEqual([]);
  });
});

describe('история ещё читается', () => {
  /** Долгая история: её расшифровка идёт дольше, чем сервер говорит ready. */
  async function longHistory() {
    const c = await cfg();
    for (let i = 0; i < 400; i++) {
      await room.ingest({ channel: 'msg', clientMsgId: `long-${i}`, ciphertext: await encFamily(c, { text: 'x'.repeat(2000), deletedAt: null }) }, 'bob');
    }
    PhoneWS.readyLag = 0;
  }

  it('очередь сообщений ждёт: дошедшее второй раз не уходит, удалённое тем временем — не возвращается', async () => {
    await online();
    await answerLost(async () => {
      await chat.sendMessage(F, 'Код от сейфа 4815');
      await sleep(3);
      await chat.sendMessage(F, 'Записал?');
      await until(async () => (await bob.feed()).length === 2, 'оба сообщения у Боба');
    });
    const code = (await db.familyMessages.where('familyId').equals(F).toArray()).find((m) => m.text.startsWith('Код'))!;
    const deleted = await encFamily(await cfg(), { text: '', deletedAt: new Date().toISOString() });
    await room.ingest({ channel: 'msg', clientMsgId: code.clientMsgId, edit: true, ciphertext: deleted }, (await cfg()).selfMemberId); // с другого моего устройства
    await longHistory();
    sent = [];
    await online();
    expect(sent.filter((f) => f.channel === 'msg')).toEqual([]);
    expect((await db.familyMessages.get(code.clientMsgId))?.deletedAt).toBeTruthy();
    expect((await bob.feed()).filter((x) => !x.startsWith('xxx'))).toEqual(['Записал?']);
  });
});

describe('база один раз не приняла пришедшее', () => {
  /** Ближайшая запись пришедшего срывается: база моргнула. */
  function failOnce() {
    const real = db.transaction.bind(db) as (...x: unknown[]) => unknown;
    let left = 1;
    vi.spyOn(db, 'transaction').mockImplementation(((...x: unknown[]) =>
      x[1] === db.familyMessages && left-- > 0 ? Promise.reject(new Error('сбой базы')) : real(...x)) as never);
  }

  it('история всё равно прочитана, и правки дел уходят, не дожидаясь нового подключения', async () => {
    const id = await shared();
    offline();
    await bob.write('привет');
    failOnce();
    await online();
    await updateFamilyTask(F, id, { title: 'Моё' });
    await settled();
    vi.mocked(db.transaction).mockRestore();
    expect((await bob.task(id)).title).toBe('Моё');
    expect((await db.familyMessages.where('familyId').equals(F).toArray()).map((m) => m.text)).toEqual(['привет']);
  });
});

describe('удалённое «у всех»', () => {
  it('уходит без содержимого — и сразу, и из очереди; на устройствах оно стирается', async () => {
    await online();
    const seenText = async () => {
      const c = await cfg();
      const out: string[] = [];
      for (const i of bob.items.filter((x) => x.channel === 'msg')) out.push(JSON.stringify(await decFamily(c, i.ciphertext)));
      return out;
    };
    await chat.sendMessage(F, 'Код от сейфа 4815');
    await chat.sendImage(F, 'data:image/jpeg;base64,AAAA');
    await settled();
    const [a, b] = (await db.familyMessages.where('familyId').equals(F).toArray()).sort((x, y) => x.seq! - y.seq!);
    bob.items.length = 0;
    await chat.deleteMessage(F, a.clientMsgId);
    await settled();
    offline();
    await chat.deleteMessage(F, b.clientMsgId);
    await online();
    const wire = await seenText();
    expect(wire).toHaveLength(2);
    for (const p of wire) expect(p).not.toMatch(/4815|base64/);
    for (const id of [a.clientMsgId, b.clientMsgId]) {
      expect(await db.familyMessages.get(id)).toMatchObject({ text: '', deletedAt: expect.any(String) });
      expect((await db.familyMessages.get(id))?.image ?? null).toBeNull();
    }
  });
});

describe('строка группы', () => {
  it('две записи в один миг не стирают друг друга', async () => {
    await Promise.all([patchFamilyConfig(F, { familyName: 'Дача 2027' }), patchFamilyConfig(F, { lastSeq: 7 })]);
    expect(await cfg()).toMatchObject({ familyName: 'Дача 2027', lastSeq: 7 });
  });
});

describe('название группы, введённое без связи', () => {
  const names = () => sent.filter((f) => f.type === 'rename').map((f) => f.name);

  it('доходит, когда связь вернулась, и не откатывается к серверному', async () => {
    await online();
    await chat.renameFamily(F, 'Дом');
    await until(() => room.roomName() === 'Дом', 'имя на сервере');
    offline();
    await chat.renameFamily(F, 'Дача 2027');
    sent = [];
    await online();
    expect(room.roomName()).toBe('Дача 2027');
    expect((await cfg()).familyName).toBe('Дача 2027');
    expect(names()).toEqual(['Дача 2027']);
    // Подтверждено — дальше чужое название принимаем как обычно и своё не шлём.
    offline();
    room.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', 'room_name', 'Гараж');
    sent = [];
    await online();
    expect((await cfg()).familyName).toBe('Гараж');
    expect(names()).toEqual([]);
  });

  it('личный чат без пометки переименовал собеседник — он остаётся личным', async () => {
    await db.family.update(F, { familyName: 'Личный чат', pair: undefined });
    await online();
    await bob.rename('Отпуск');
    await until(async () => (await cfg()).familyName === 'Отпуск', 'имя пришло');
    expect((await cfg()).pair).toBe(true);
  });

  it('о новом названии говорит строка в ленте — и без связи; то же название строки не добавляет', async () => {
    await online();
    offline();
    await chat.renameFamily(F, 'Дача 2027');
    await chat.renameFamily(F, 'Дача 2027 ');
    await online();
    const lines = (await db.familyMessages.where('familyId').equals(F).toArray()).filter((m) => m.system);
    expect(lines.map((m) => [m.sys, m.text])).toEqual([[{ kind: 'rename', name: 'Дача 2027' }, 'Группа теперь называется «Дача 2027»']]);
    // Прежняя версия вида «rename» не знает и показывает text как есть.
    const got = bob.items.filter((i) => i.channel === 'msg').at(-1)!;
    expect(await decFamily(await cfg(), got.ciphertext)).toMatchObject({ system: true, text: 'Группа теперь называется «Дача 2027»' });
  });

  it('чужое, разминувшееся с моим в пути, моё не перебивает; следующее чужое — принимается', async () => {
    await online();
    PhoneWS.onTheWay = (fr) => {
      if (fr.type !== 'rename') return undefined;
      PhoneWS.onTheWay = null;
      return bob.rename('Гараж');
    };
    await chat.renameFamily(F, `  ${'Д'.repeat(59)} и ещё длиннее `); // сервер обрежет до 60 знаков
    await sleep(100);
    expect((await cfg()).familyName).toBe('Д'.repeat(59));
    expect(room.roomName()).toBe('Д'.repeat(59));
    await bob.rename('Гараж');
    await until(async () => (await cfg()).familyName === 'Гараж', 'чужое название');
  });

  it('пропавшее в мёртвом сокете уходит снова', async () => {
    await online();
    PhoneWS.last!.dead = true;
    await chat.renameFamily(F, 'Дача 2027');
    offline();
    await online();
    expect(room.roomName()).toBe('Дача 2027');
    expect((await cfg()).familyName).toBe('Дача 2027');
  });
});
