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
const { decFamily, ensureBoxKeys, registerMember } = await import('./familyKeys');
const { getFamilyConfig, patchFamilyConfig } = await import('./familyState');
const chat = await import('./familyChat');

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
    void room.webSocketMessage(this.server, raw);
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
  attach(memberId, (raw) => {
    const f = JSON.parse(raw) as Frame & Item;
    if (f.type === 'item') items.push(f);
  });
  return {
    items,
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
