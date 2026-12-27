// Телефоны новой версии друг с другом: у каждого своя база и свои модули.
//
// В offline.integration.test.ts второй участник написан вручную: он ничего не
// сводит и не досылает. Встречная досылка двух настоящих телефонов и два
// устройства одного человека видны только здесь — на них и ломалось.
//
// Сервер настоящий (worker/src/familyRoom.js поверх node:sqlite), подменены
// сеть и сокет. Телефоны загружаются один раз, на каждый тест — новая группа.

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import Dexie from 'dexie';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => Promise<unknown> | unknown, what: string) {
  for (let i = 0; i < 500; i++) {
    if (await cond()) return;
    await sleep(10);
  }
  throw new Error(`не дождались: ${what}`);
}

// --- комната ---
interface ServerSocket {
  att: Record<string, unknown> | null;
  send: (raw: string) => void;
  close: () => void;
  serializeAttachment: (a: Record<string, unknown>) => void;
  deserializeAttachment: () => Record<string, unknown> | null;
}
interface Room {
  fetch: (r: Request) => Promise<Response>;
  consumeTicket: (ticket: string) => { memberId: string } | null;
  webSocketMessage: (ws: unknown, raw: string) => Promise<void>;
}
type Frame = Record<string, unknown> & { type?: string };
let F = '';
let room: Room;
let sockets: ServerSocket[] = [];
/** Кадры, дошедшие до сервера. */
let arrived: Frame[] = [];

function bootRoom() {
  const sdb = new DatabaseSync(':memory:');
  sockets = [];
  arrived = [];
  const sql = {
    exec(query: string, ...params: unknown[]) {
      if (params.length === 0 && /;\s*\S/.test(query.trim())) {
        sdb.exec(query);
        return { toArray: () => [] };
      }
      const st = sdb.prepare(query);
      const rows = /^\s*SELECT/i.test(query) ? st.all(...(params as never[])) : (st.run(...(params as never[])), []);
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

// --- телефон ---
interface Phone {
  host: string;
  me: string;
  /** Есть ли сеть; доходят ли до телефона ответы сервера; задержка кадра, мс. */
  on: boolean;
  deaf: boolean;
  lag: number;
  sock: PhoneWS | null;
  toasts: string[];
  db: typeof import('../../db/db').db;
  chat: typeof import('./familyChat');
  repo: typeof import('./familyRepo');
  keys: typeof import('./familyKeys');
}
const phones: Phone[] = [];
const byUrl = (url: string) => phones.find((p) => p.host === new URL(url).host)!;

class PhoneWS {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  private phone: Phone;
  private server: ServerSocket;
  private up: Promise<unknown> = Promise.resolve();
  private down: Promise<unknown> = Promise.resolve();
  constructor(url: string) {
    const phone = byUrl(url);
    this.phone = phone;
    phone.sock = this;
    const { memberId } = room.consumeTicket(new URL(url).searchParams.get('ticket')!)!;
    const s: ServerSocket = {
      att: { memberId, bound: true },
      send: (raw) => {
        this.down = this.down.then(() => sleep(phone.lag)).then(() => {
          if (this.readyState === 1 && !phone.deaf) this.onmessage?.({ data: raw });
        });
      },
      close: () => this.close(),
      serializeAttachment: (a) => void (s.att = a),
      deserializeAttachment: () => s.att,
    };
    this.server = s;
    sockets.push(s);
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(raw: string) {
    this.up = this.up.then(() => sleep(this.phone.lag)).then(() => {
      if (this.readyState !== 1) return;
      arrived.push(JSON.parse(raw) as Frame);
      return room.webSocketMessage(this.server, raw);
    });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    sockets = sockets.filter((x) => x !== this.server);
    setTimeout(() => this.onclose?.({ code: 1006 }));
  }
}

/** Телефон со своей базой и своими модулями. */
async function load(name: string): Promise<Phone> {
  vi.resetModules();
  const host = `${name}.test`;
  vi.stubEnv('VITE_WORKER_URL', `https://${host}`);
  Dexie.dependencies.indexedDB = new IDBFactory() as never;
  const p: Phone = {
    host, me: '', on: true, deaf: false, lag: 0, sock: null, toasts: [],
    db: (await import('../../db/db')).db,
    chat: await import('./familyChat'),
    repo: await import('./familyRepo'),
    keys: await import('./familyKeys'),
  };
  await p.db.open();
  p.chat.subscribeTaskKept((_f, _id, title) => p.toasts.push(`осталась: ${title}`));
  p.chat.subscribeTaskReplaced((_f, edits) => p.toasts.push(`заменили: ${edits.map((e) => e.title).join(', ')}`));
  phones.push(p);
  return p;
}

let a: Phone; // мой iPhone
let mac: Phone; // мой же Мак
let b: Phone; // другой участник

beforeAll(async () => {
  a = await load('a');
  mac = await load('mac');
  b = await load('b');
  vi.unstubAllEnvs();
}, 30_000);

beforeEach(async () => {
  F = crypto.randomUUID();
  bootRoom();
  vi.stubGlobal('WebSocket', PhoneWS);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!byUrl(String(input)).on) throw new TypeError('Failed to fetch');
    return room.fetch(new Request(String(input), init));
  });
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const [me, other, ownerSecret] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  let box = {};
  for (const p of phones) {
    Object.assign(p, { me: p === b ? other : me, on: true, deaf: false, lag: 0, toasts: [] });
    await p.db.family.put({
      id: F, familyId: F, familyToken: 'group-token', familyKey: key, familyName: 'Наши', selfMemberId: p.me,
      lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: new Date().toISOString(),
      keyEpoch: 0, keyRing: { '0': key }, ownerMemberId: me,
      ...(p === b ? {} : { ownerSecret, ...box }),
    });
    const c = await p.keys.ensureBoxKeys((await p.db.family.get(F))!);
    if (p === a) box = { boxPub: c.boxPub, boxPriv: c.boxPriv };
    await p.keys.registerMember(F);
  }
});

afterEach(async () => {
  for (const p of phones) p.chat.disconnectFamily(F);
  await sleep(5);
  vi.unstubAllGlobals();
});

const task = async (p: Phone, id: string) => (await p.db.familyTasks.get(id))!;
const edit = (p: Phone, id: string, changes: Partial<FamilyTask>) => p.repo.updateFamilyTask(F, id, changes);

async function online(...ps: Phone[]) {
  for (const p of ps) {
    Object.assign(p, { on: true, deaf: false });
    p.chat.connectFamily(F);
  }
  await settled();
}
async function offline(p: Phone) {
  p.on = false;
  p.sock?.close();
  await sleep(5);
}
/** Всё своё подтверждено у каждого, кто на связи, и новых кадров нет. */
async function settled() {
  let quiet = 0;
  let frames = -1;
  await until(async () => {
    let busy = frames !== arrived.length;
    frames = arrived.length;
    for (const p of phones.filter((x) => x.on && x.sock)) {
      busy ||= p.chat.connectionState(F) !== 'online';
      busy ||= (await p.db.familyTasks.where('familyId').equals(F).toArray()).some((t) => t.seq === 0);
      busy ||= (await p.db.familyMessages.where('familyId').equals(F).toArray()).some((m) => m.status === 'pending');
    }
    quiet = busy ? 0 : quiet + 1;
    return quiet > 12; // микро-пачка живых записей — 50 мс
  }, 'все подтвердили своё и затихли');
}

/** Общее дело, которое видят все, кто на связи. */
async function shared(): Promise<string> {
  const t = (await a.repo.createFamilyTask(F, { title: 'Купить хлеб' }))!;
  await settled();
  return t.id;
}

describe('общее дело на двух телефонах новой версии', () => {
  it('без связи правили разные поля — оба телефона вернулись с обеими правками', async () => {
    await online(a, b);
    const id = await shared();
    await offline(a);
    await offline(b);
    await edit(a, id, { title: 'Молоко' });
    await edit(b, id, { notes: 'два литра', dueDate: '2099-01-10' });
    await online(a, b);
    for (const p of [a, b]) {
      expect(await task(p, id)).toMatchObject({ title: 'Молоко', notes: 'два литра', dueDate: '2099-01-10' });
      expect(p.toasts).toEqual([]);
    }
  });

  it('одно поле дважды подряд, ответ на первую правку потерялся — остаётся вторая', async () => {
    await online(a, b);
    const id = await shared();
    a.deaf = true;
    await edit(a, id, { title: 'Молоко' });
    await until(async () => (await task(b, id)).title === 'Молоко', 'первая правка у другого');
    await offline(a);
    await edit(a, id, { title: 'Молоко и хлеб' });
    await sleep(5);
    await edit(b, id, { notes: 'два литра' });
    await online(a);
    for (const p of [a, b]) {
      expect(await task(p, id)).toMatchObject({ title: 'Молоко и хлеб', notes: 'два литра' });
      expect(p.toasts).toEqual([]);
    }
  });

  it('правки разминулись на живой связи — остаются обе, и телефоны затихают', async () => {
    await online(a, b);
    const id = await shared();
    a.lag = 30;
    b.lag = 45;
    arrived = [];
    await Promise.all([edit(a, id, { title: 'Молоко' }), edit(b, id, { notes: 'два литра' })]);
    await settled();
    for (const p of [a, b]) {
      expect(await task(p, id)).toMatchObject({ title: 'Молоко', notes: 'два литра' });
      expect(p.toasts).toEqual([]);
    }
    expect(arrived.length, 'досылка не ходит по кругу').toBeLessThanOrEqual(4);
  });

  it('я удалил, а чужое «выполнено» разминулось с удалением: дело удалено, «осталась» не говорим', async () => {
    await online(a, b);
    const id = await shared();
    b.lag = 60;
    await Promise.all([a.repo.deleteFamilyTask(F, id), b.repo.toggleFamilyTask(F, await task(b, id))]);
    await settled();
    for (const p of [a, b]) {
      expect((await task(p, id)).deletedAt).toBeTruthy();
      expect(p.toasts).toEqual([]);
    }
  });

  it('два моих устройства: разные поля сходятся, в одном остаётся сделанное позже — у всех', async () => {
    await online(a, mac, b);
    const id = await shared();
    await offline(mac);
    await edit(mac, id, { title: 'с Мака', notes: 'два литра' });
    await sleep(5);
    await edit(a, id, { title: 'с iPhone, позже' });
    await settled();
    await online(mac);
    for (const p of [a, mac, b]) {
      expect(await task(p, id)).toMatchObject({ title: 'с iPhone, позже', notes: 'два литра' });
      expect(p.toasts).toEqual([]);
    }
  });
});

describe('сообщение, удалённое «у всех»', () => {
  const said = async (p: Phone) =>
    (await p.db.familyMessages.where('familyId').equals(F).toArray()).filter((m) => !m.deletedAt).map((m) => m.text);
  async function sent(): Promise<string> {
    await online(a, mac, b);
    await a.chat.sendMessage(F, 'Код 4815');
    await settled();
    return (await a.db.familyMessages.where('familyId').equals(F).toArray())[0].clientMsgId;
  }

  it('не возвращается, если его исправили на другом моём устройстве, где удаления ещё не видно', async () => {
    const id = await sent();
    await offline(mac);
    await a.chat.deleteMessage(F, id);
    await settled();
    await mac.chat.editMessage(F, id, 'Код 4815!');
    await online(mac);
    for (const p of [a, mac, b]) expect(await said(p)).toEqual([]);
  });

  it('удалил без связи, а на другом моём устройстве его потом исправили: удалено у всех', async () => {
    const id = await sent();
    await offline(a);
    await a.chat.deleteMessage(F, id);
    await sleep(5);
    await mac.chat.editMessage(F, id, 'Код 4815!');
    await settled();
    await online(a);
    for (const p of [a, mac, b]) expect(await said(p)).toEqual([]);
  });
});
