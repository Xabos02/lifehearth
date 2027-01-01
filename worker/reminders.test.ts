// Напоминания и рассылка: сервер не должен зависать на чужом адресе и не
// должен принимать адрес куда попало (аудит 1.64.0: NEW-S-1, S5).
//
// Как это ломалось. Крон шлёт пуши по очереди и снимает строку только после
// ответа. У fetch не было срока: один адрес, который принимает соединение и
// молчит, держал цикл — и все напоминания после него не уходили, а строка
// оставалась и останавливала следующий запуск тоже. Поставить такой адрес мог
// кто угодно: /schedule принимал любой endpoint без авторизации.
//
// Ниже — и обратная беда: строка снималась после любой ошибки, и напоминание,
// на котором push-служба ответила 500, не приходило никогда.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { bytesToB64url } from './src/webpush.js';
import { d1, sqliteDb } from './d1Sqlite';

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

const worker = (await import('./src/index.js')).default as {
  fetch: (r: Request, e: unknown, c: unknown) => Promise<Response>;
  scheduled: (ev: unknown, e: unknown, c: { waitUntil(p: Promise<unknown>): void }) => Promise<void>;
};
const ORIGIN = 'https://xabos02.github.io';

/** Настоящая подписка браузера по форме: P-256 ключ и 16 байт auth, —
 *  иначе buildPushRequest упадёт до fetch и тест ничего не проверит. */
async function subscription(endpoint: string) {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  return { endpoint, keys: { p256dh: bytesToB64url(pub), auth: bytesToB64url(crypto.getRandomValues(new Uint8Array(16))) } };
}

async function vapidEnv() {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair;
  return {
    VAPID_PUBLIC: bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
    VAPID_PRIVATE: bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey))),
  };
}

/** Мок D1: отдаёт заданные строки на SELECT по push_subs. */
function makeDb(tables: { push_subs?: object[] } = {}) {
  const result = (sql: string) => ({
    async run() {
      return { meta: { changes: 1 } };
    },
    async all() {
      if (sql.includes('FROM push_subs')) return { results: tables.push_subs ?? [] };
      return { results: [] };
    },
    async first() {
      return null;
    },
  });
  return {
    prepare(sql: string) {
      return { ...result(sql), bind: () => result(sql) };
    },
  };
}

/** Подставной интернет: «tarpit» принимает соединение и молчит, пока запрос
 *  не оборвут; остальные push-службы отвечают 201. Сторож версии (github.io)
 *  получает 404 и ничего не делает. */
function stubNetwork() {
  const hits: string[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    hits.push(url);
    if (url.includes('tarpit')) {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    }
    return Promise.resolve(new Response(null, { status: url.startsWith(ORIGIN) ? 404 : 201 }));
  });
  // Настоящий срок — 10 с; в тесте ждать его незачем: важно, что он передан.
  const asked: number[] = [];
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    asked.push(ms);
    return realTimeout(20);
  });
  return { hits, asked };
}

/** Дождаться всех waitUntil, но не дольше limitMs: зависший цикл до правки
 *  иначе повесил бы весь прогон. */
async function settle(promises: Promise<unknown>[], limitMs = 1500) {
  await Promise.race([Promise.allSettled(promises), new Promise((r) => setTimeout(r, limitMs))]);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('крон напоминаний: зависший адрес не держит очередь (NEW-S-1)', () => {
  it('молчащий push-адрес обрывается по сроку и ждёт повтора, следующее напоминание уходит и снято', async () => {
    const { hits, asked } = stubNetwork();
    const { db, env } = await sqliteEnv();
    await addReminder(db, 'TARPIT', 1, 'https://fcm.googleapis.com/fcm/send/tarpit');
    await addReminder(db, 'REAL', 2, 'https://web.push.apple.com/real');
    await tick(env);

    expect(hits).toContain('https://web.push.apple.com/real');
    expect(asked).toContain(10_000);
    expect(left(db)).toEqual([{ task_id: 'TARPIT', attempts: 1 }]);
  });
});

describe('рассылка «вышло обновление»: зависший адрес не глушит остальных (NEW-S-1)', () => {
  it('молчащая подписка обрывается по сроку, живая получает пуш', async () => {
    const { hits, asked } = stubNetwork();
    const tarpit = await subscription('https://fcm.googleapis.com/fcm/send/tarpit');
    const real = await subscription('https://updates.push.services.mozilla.com/wpush/v2/real');
    const db = makeDb({
      push_subs: [
        { endpoint: tarpit.endpoint, sub: JSON.stringify(tarpit) },
        { endpoint: real.endpoint, sub: JSON.stringify(real) },
      ],
    });
    const kv = new Map<string, string>();
    const env = {
      ALLOW_ORIGIN: ORIGIN,
      UPDATE_TOKEN: 'secret',
      DB: db,
      REMINDERS: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v) },
      ...(await vapidEnv()),
    };
    const req = new Request('https://w.test/notify-update', {
      method: 'POST',
      headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Текст' }),
    });
    const res = await Promise.race([
      worker.fetch(req, env, { waitUntil() {} }),
      new Promise<null>((r) => setTimeout(() => r(null), 1500)),
    ]);
    expect(res, 'рассылка зависла на молчащем адресе').not.toBeNull();
    expect(await res!.json()).toMatchObject({ ok: true, sent: 1 });
    expect(hits).toContain(real.endpoint);
    expect(asked).toContain(10_000);
  });
});

/** Окружение на настоящем SQLite: проверяется SQL сервера, а не мок. */
async function sqliteEnv() {
  const db = sqliteDb();
  return { db, env: { ALLOW_ORIGIN: ORIGIN, DB: d1(db), ...(await vapidEnv()) } };
}

type Db = ReturnType<typeof sqliteDb>;

async function addReminder(db: Db, id: string, fireAt: number, endpoint = `https://web.push.apple.com/${id}`) {
  db.prepare('INSERT INTO reminders (task_id, fire_at, title, body, subscription) VALUES (?, ?, ?, ?, ?)').run(
    id, fireAt, '', '', JSON.stringify(await subscription(endpoint)),
  );
}

/** Один запуск крона, до конца. */
async function tick(env: unknown, on = worker) {
  const waits: Promise<unknown>[] = [];
  await on.scheduled({}, env, { waitUntil: (p) => void waits.push(p) });
  await settle(waits);
}

const left = (db: Db) => db.prepare('SELECT task_id, attempts FROM reminders ORDER BY fire_at').all();

async function post(env: unknown, path: string, body: unknown, contentType = 'application/json') {
  const res = await worker.fetch(
    new Request(`https://w.test${path}`, { method: 'POST', headers: { 'Content-Type': contentType }, body: JSON.stringify(body) }),
    env,
    { waitUntil() {} },
  );
  return res.status;
}

/** Адреса, которые браузеры реально выдают (Chrome, Safari и iOS, Firefox, Edge). */
const REAL_ENDPOINTS = [
  'https://fcm.googleapis.com/fcm/send/dQw4w9WgXcQ:APA91bH',
  'https://web.push.apple.com/QGuQyavXutnMH1Ag2o1Px6fbsIZ',
  'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABl',
  'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB',
];
/** Чужое: свой сервер, похожие имена, не https, нестандартный порт. */
const FOREIGN_ENDPOINTS = [
  'https://evil.example/push',
  'http://fcm.googleapis.com/fcm/send/x',
  'https://fcm.googleapis.com.evil.example/x',
  'https://evilpush.apple.com/x',
  'https://fcm.googleapis.com:8443/fcm/send/x',
  'https://user@fcm.googleapis.com/fcm/send/x',
  'not a url',
];

describe('/schedule: адрес только настоящей push-службы, тело только JSON (S5)', () => {
  it('чужой адрес — 400, строка не пишется; настоящие службы принимаются', async () => {
    const { db, env } = await sqliteEnv();
    const fireAt = Date.now() + 60_000;
    for (const endpoint of FOREIGN_ENDPOINTS) {
      expect(await post(env, '/schedule', { taskId: 't', fireAt, subscription: await subscription(endpoint) }), endpoint).toBe(400);
    }
    expect(db.prepare('SELECT COUNT(*) n FROM reminders').get()).toEqual({ n: 0 });
    for (const [i, endpoint] of REAL_ENDPOINTS.entries()) {
      expect(await post(env, '/schedule', { taskId: `t${i}`, fireAt, subscription: await subscription(endpoint) }), endpoint).toBe(200);
    }
    expect(db.prepare('SELECT COUNT(*) n FROM reminders').get()).toEqual({ n: REAL_ENDPOINTS.length });
  });

  it('из подписки хранится только адрес и ключи — лишние поля не попадают в базу', async () => {
    const { db, env } = await sqliteEnv();
    const sub = { ...(await subscription(REAL_ENDPOINTS[0])), junk: 'x'.repeat(10_000) };
    expect(await post(env, '/schedule', { taskId: 't', fireAt: Date.now() + 60_000, subscription: sub })).toBe(200);
    const row = db.prepare('SELECT subscription FROM reminders').get() as { subscription: string };
    expect(JSON.parse(row.subscription)).toEqual({ endpoint: sub.endpoint, keys: sub.keys });
  });

  it('не application/json — 415: чужая страница не пошлёт такое без preflight, строка не пишется', async () => {
    const { db, env } = await sqliteEnv();
    const body = { taskId: 't', fireAt: Date.now() + 60_000, subscription: await subscription(REAL_ENDPOINTS[0]) };
    expect(await post(env, '/schedule', body, 'text/plain')).toBe(415);
    expect(await post(env, '/push-register', { subscription: body.subscription }, 'text/plain')).toBe(415);
    expect(db.prepare('SELECT (SELECT COUNT(*) FROM reminders) + (SELECT COUNT(*) FROM push_subs) n').get()).toEqual({ n: 0 });
    expect(await post(env, '/schedule', body, 'application/json; charset=utf-8')).toBe(200);
  });

  it('срок давно в прошлом (0) — 400; расход часов до 10 минут — принят', async () => {
    const { env } = await sqliteEnv();
    const subscriptionOk = await subscription(REAL_ENDPOINTS[0]);
    expect(await post(env, '/schedule', { taskId: 'a', fireAt: 0, subscription: subscriptionOk })).toBe(400);
    expect(await post(env, '/schedule', { taskId: 'b', fireAt: Date.now() - 11 * 60_000, subscription: subscriptionOk })).toBe(400);
    expect(await post(env, '/schedule', { taskId: 'c', fireAt: Date.now() - 5 * 60_000, subscription: subscriptionOk })).toBe(200);
  });

  it('taskId не строкой — 400, строка не пишется', async () => {
    const { db, env } = await sqliteEnv();
    const rest = { fireAt: Date.now(), subscription: await subscription(REAL_ENDPOINTS[0]) };
    for (const taskId of [5, true, {}, ['a'], '', null]) expect(await post(env, '/schedule', { taskId, ...rest }), String(taskId)).toBe(400);
    expect(db.prepare('SELECT COUNT(*) AS n FROM reminders').get()).toEqual({ n: 0 });
  });
});

describe('/push-register: тот же список служб (S5)', () => {
  it('чужой адрес — 400 и не в рассылке; настоящий — в рассылке', async () => {
    const { db, env } = await sqliteEnv();
    for (const endpoint of FOREIGN_ENDPOINTS) {
      expect(await post(env, '/push-register', { subscription: await subscription(endpoint) }), endpoint).toBe(400);
    }
    expect(db.prepare('SELECT COUNT(*) n FROM push_subs').get()).toEqual({ n: 0 });
    expect(await post(env, '/push-register', { subscription: await subscription(REAL_ENDPOINTS[1]) })).toBe(200);
    expect(db.prepare('SELECT endpoint FROM push_subs').all()).toEqual([{ endpoint: REAL_ENDPOINTS[1] }]);
  });
});

/** Push-служба с заданными ответами по очереди (последний повторяется; 0 —
 *  обрыв связи) и заголовками, с которыми к ней пришли. */
function pushService(...answers: number[]) {
  const sent: { url: string; ttl: string }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(ORIGIN)) return new Response(null, { status: 404 });
    const status = answers[Math.min(sent.length, answers.length - 1)];
    sent.push({ url, ttl: (init?.headers as Record<string, string>).TTL });
    if (!status) throw new TypeError('network');
    return new Response(null, { status });
  });
  return sent;
}

describe('крон: напоминание не пропадает при ошибке push-службы', () => {
  it('ответ 500, потом 201: ушло со второй минуты, строка снята; живёт у службы сутки', async () => {
    const sent = pushService(500, 201);
    const { db, env } = await sqliteEnv();
    await addReminder(db, 'task', 1);
    await tick(env);
    expect(left(db)).toEqual([{ task_id: 'task', attempts: 1 }]);
    await tick(env);
    expect(sent.map((s) => s.ttl)).toEqual(['86400', '86400']);
    expect(left(db)).toEqual([]);
    await tick(env);
    expect(sent, 'доставленное второй раз не шлём').toHaveLength(2);
  });

  it.each([
    ['пустым', () => 'NULL'],
    ['нечитаемым', (i: number) => `CAST(x'ff${(65 + i).toString(16)}' AS TEXT)`],
  ])('строки с %s id (прежняя версия такие принимала) уходят из очереди, как любые другие', async (_, badId) => {
    const { db, env } = await sqliteEnv();
    for (const status of [201, 500]) {
      const sent = pushService(status);
      // Ровно столько, сколько крон берёт за раз: настоящая — уже вторая очередь.
      for (let i = 0; i < 20; i++) {
        await addReminder(db, 'broken', i);
        db.exec(`UPDATE reminders SET task_id = ${badId(i)} WHERE task_id = 'broken'`);
      }
      await addReminder(db, 'task', 100);
      await tick(env);
      await tick(env);
      expect(sent.map((s) => s.url), String(status)).toContain('https://web.push.apple.com/task');
      for (let i = 0; i < 31; i++) await tick(env);
      expect(left(db), String(status)).toEqual([]);
    }
  });

  it('обрыв связи и 429 — тоже повтор; «адрес мёртв» (404, 410) — снято сразу', async () => {
    const { db, env } = await sqliteEnv();
    for (const [status, rows] of [[0, 1], [429, 1], [404, 0], [410, 0]]) {
      db.exec('DELETE FROM reminders');
      pushService(status);
      await addReminder(db, 'task', 1);
      await tick(env);
      expect(left(db), String(status)).toHaveLength(rows);
    }
  });

  it('предел — тридцать попыток: дальше строка снимается, а не висит вечно', async () => {
    const sent = pushService(500);
    const { db, env } = await sqliteEnv();
    await addReminder(db, 'task', 1);
    for (let i = 0; i < 29; i++) await tick(env);
    expect(left(db)).toEqual([{ task_id: 'task', attempts: 29 }]);
    await tick(env);
    expect(left(db)).toEqual([]);
    await tick(env);
    expect(sent).toHaveLength(30);
  });

  const due = Date.now();
  const later = due + 3_600_000;
  it.each([
    ['отложили', [['/schedule', 'task', later]], { task_id: 'task', fire_at: later }],
    ['отменили и поставили заново', [['/cancel', 'task'], ['/schedule', 'task', later]], { task_id: 'task', fire_at: later }],
    ['отменили, а на то же время встала другая задача', [['/cancel', 'task'], ['/schedule', 'other', due]], { task_id: 'other', fire_at: due }],
  ] as const)('пока шёл ответ, напоминание %s — новое цело и при успехе, и при ошибке', async (_, steps, row) => {
    const { db, env } = await sqliteEnv();
    for (const status of [201, 500]) {
      db.exec('DELETE FROM reminders');
      await addReminder(db, 'task', due);
      const sub = await subscription('https://web.push.apple.com/task');
      vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        if (String(input).startsWith(ORIGIN)) return new Response(null, { status: 404 });
        // Уведомление уже на телефоне, ответ службы ещё в пути.
        for (const [path, taskId, fireAt] of steps) expect(await post(env, path, { taskId, fireAt, subscription: sub })).toBe(200);
        return new Response(null, { status });
      });
      await tick(env);
      expect(db.prepare('SELECT task_id, fire_at, attempts FROM reminders').all(), String(status)).toEqual([{ ...row, attempts: 0 }]);
    }
  });

  it('повторы не держат новых: сначала те, кого ещё не пробовали', async () => {
    const { db, env } = await sqliteEnv();
    for (let i = 0; i < 20; i++) await addReminder(db, `old${i}`, i + 1);
    db.exec('UPDATE reminders SET attempts = 3');
    await addReminder(db, 'fresh', 1000);
    const sent = pushService(500);
    await tick(env);
    expect(sent).toHaveLength(20);
    expect(sent[0].url).toContain('/fresh');
  });

  it('служба молчит по десять секунд — запуск кончается раньше следующего, остаток не тронут', async () => {
    const { db, env } = await sqliteEnv();
    for (let i = 0; i < 8; i++) await addReminder(db, `t${i}`, i + 1);
    let clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      if (String(input).startsWith(ORIGIN)) return new Response(null, { status: 404 });
      clock += 10_000;
      throw new DOMException('timeout', 'TimeoutError');
    });
    await tick(env);
    expect((left(db) as { attempts: number }[]).map((r) => r.attempts)).toEqual([1, 1, 1, 1, 1, 0, 0, 0]);
  });

  it('таймер «Фокуса» — как раньше: час у службы и одна попытка, опоздавшее «Ещё 5 минут» ни к чему', async () => {
    const sent = pushService(500);
    const { db, env } = await sqliteEnv();
    await addReminder(db, 'pomodoro-end:abc:pre', 1, 'https://web.push.apple.com/focus');
    await tick(env);
    expect(sent).toEqual([{ url: 'https://web.push.apple.com/focus', ttl: '3600' }]);
    expect(left(db)).toEqual([]);
  });
});

// Сервер выкладывается раньше сайта, а миграции сами не применяются: он встречает
// и прежнюю базу, и телефоны, которые ещё не обновились.
describe('выкладка: прежняя база и прежнее приложение', () => {
  /** База до 0008 — и воркер, который её ещё не видел (проверка колонки — раз на изолят). */
  async function before0008() {
    const db = sqliteDb();
    db.exec('ALTER TABLE reminders DROP COLUMN attempts');
    vi.resetModules();
    const fresh = (await import('./src/index.js')).default as typeof worker;
    return { db, env: { ALLOW_ORIGIN: ORIGIN, DB: d1(db), ...(await vapidEnv()) }, fresh };
  }

  it('без колонки: воркер добавляет её сам, поставленное раньше уходит и повторяется', async () => {
    const { db, env, fresh } = await before0008();
    db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)');
    await addReminder(db, 'task', 1);
    const sent = pushService(500, 201);
    await tick(env, fresh);
    expect(left(db)).toEqual([{ task_id: 'task', attempts: 1 }]);
    expect(db.prepare('SELECT name FROM d1_migrations').all()).toEqual([{ name: '0008_reminders_attempts.sql' }]);
    await tick(env, fresh);
    expect(sent).toHaveLength(2);
    expect(left(db)).toEqual([]);
  });

  it('/schedule и /cancel работают и до первого запуска крона', async () => {
    const { db, env } = await before0008();
    const body = { taskId: 'task', fireAt: Date.now() + 60_000, subscription: await subscription(REAL_ENDPOINTS[1]) };
    expect(await post(env, '/schedule', body)).toBe(200);
    expect(await post(env, '/schedule', { ...body, taskId: 'other' })).toBe(200);
    expect(db.prepare('SELECT task_id FROM reminders ORDER BY task_id').all()).toEqual([{ task_id: 'other' }, { task_id: 'task' }]);
    expect(await post(env, '/cancel', { taskId: 'task' })).toBe(200);
    expect(db.prepare('SELECT task_id FROM reminders').all()).toEqual([{ task_id: 'other' }]);
  });

  it('колонка не появилась (база недоступна) — строки целы, следующая минута пробует снова', async () => {
    const { db, env, fresh } = await before0008();
    await addReminder(db, 'task', 1);
    const sent = pushService(201);
    const real = env.DB;
    let down = true;
    env.DB = {
      ...real,
      prepare: (sql: string) => {
        if (down && sql.startsWith('ALTER')) throw new Error('D1 down');
        return real.prepare(sql);
      },
    };
    await tick(env, fresh);
    expect(sent).toHaveLength(0);
    expect(db.prepare('SELECT task_id FROM reminders').all()).toEqual([{ task_id: 'task' }]);
    down = false;
    await tick(env, fresh);
    expect(sent).toHaveLength(1);
    expect(left(db)).toEqual([]);
  });

  it('прежнее приложение, новый сервер: тот же запрос — и сутки жизни, и повтор', async () => {
    const { db, env } = await sqliteEnv();
    // Тело запроса дословно как у 1.112.0 (postSchedule).
    const body = { taskId: 'task', fireAt: Date.now(), title: '', body: 'e2e1:abc', subscription: await subscription(REAL_ENDPOINTS[1]) };
    expect(await post(env, '/schedule', body)).toBe(200);
    const sent = pushService(500, 201);
    await tick(env);
    await tick(env);
    expect(sent.map((s) => s.ttl)).toEqual(['86400', '86400']);
    expect(left(db)).toEqual([]);
  });
});

describe('крон: не больше 20 напоминаний за запуск, раньше — те, чей срок раньше (S5)', () => {
  it('25 наступивших: уходят 20 самых ранних, 5 остаются на следующую минуту', async () => {
    const { hits } = stubNetwork();
    const { db, env } = await sqliteEnv();
    const ins = db.prepare('INSERT INTO reminders (task_id, fire_at, title, body, subscription) VALUES (?, ?, ?, ?, ?)');
    // Вставка вразнобой: порядок отправки не должен зависеть от порядка вставки.
    for (const n of [25, 3, 17, 1, 22, 9, 14, 6, 20, 11, 24, 2, 18, 7, 13, 5, 21, 10, 16, 4, 23, 8, 15, 12, 19]) {
      ins.run(`T${n}`, n, '', '', JSON.stringify(await subscription(`https://fcm.googleapis.com/fcm/send/T${n}`)));
    }
    const waits: Promise<unknown>[] = [];
    await worker.scheduled({}, env, { waitUntil: (p) => void waits.push(p) });
    await settle(waits);

    expect(hits.filter((h) => h.includes('/fcm/send/'))).toHaveLength(20);
    expect(db.prepare('SELECT fire_at FROM reminders ORDER BY fire_at').all().map((r) => (r as { fire_at: number }).fire_at)).toEqual([21, 22, 23, 24, 25]);
  });
});
