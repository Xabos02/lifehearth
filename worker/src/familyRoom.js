// FamilyRoom — Durable Object: одна комната на семью. Источник истины для
// семейных данных (чат + задачи + профили). DO видит ТОЛЬКО шифротекст —
// содержимое зашифровано общим семейным ключом на устройствах.
//
// Надёжность: каждая запись получает монотонный seq (AUTOINCREMENT) ДО рассылки.
// WebSocket — лишь ускоритель; при разрыве клиент догружает всё since lastSeq
// (backfill) — ни одно сообщение/задача не теряется. Каналы 'msg'|'member'|'task'
// в одном seq-потоке. Для msg дедуп по client_msg_id (exactly-once в БД).

import { DurableObject } from 'cloudflare:workers';
import { buildPushRequest } from './webpush.js';

const TICKET_TTL_MS = 30_000;
const CALL_PENDING_TTL_MS = 47_000; // 45с ринга (RING_TIMEOUT_MS в familyCall.ts) + буфер: после этого недобитый дозвон = «пропущенный»
// Сокет без пинга дольше этого — уже не «онлайн» для звонка. Клиент пингует
// раз в 25 с; приложение в фоне (iOS его замораживает) пинговать перестаёт,
// а соединение на стороне сервера живёт ещё долго. Раньше приглашение в
// такой сокет считалось доставленным — и пуш «Входящий звонок» не уходил.
const SOCKET_STALE_MS = 40_000;
// Серия «Входящий звонок»: пока звонящий зовёт, а приложение собеседника
// закрыто или в фоне, пуш повторяется — каждый звучит, как звонок у телефона.
// Один пуш звякал раз и замолкал (Влад 20.11: «чтобы я слышал звонок»).
// Такт серии — на повторах приглашения (каждые 2.5 с): звонящий перестал
// звать (ответили, отменил, его приложение умерло) — серия кончилась сама.
// ponytail: 5 с на глаз — чаще баннеры наезжают друг на друга, реже теряется
// ощущение звонка; после 40 с не шлём — пуш не успел бы до конца дозвона (45 с).
const CALL_PUSH_EVERY_MS = 5_000;
const CALL_PUSH_UNTIL_MS = 40_000;
// Пометку «отвечен» держим дольше любого разговора; старые чистит следующая.
const CALL_ANSWERED_KEEP_MS = 12 * 3600_000;
const BACKFILL_PAGE = 500;
const MSG_RETENTION_DAYS = 180;
const MSG_RETENTION_MAX = 5000;
const PRUNE_EVERY = 50; // прунить раз в N вставок сообщений

const IV_BYTES = 12;
const BOX_CURVE = { name: 'ECDH', namedCurve: 'P-256' };
/** Задача на подтверждение личности живёт минуту: этого хватает на медленную
 *  сеть и мало на то, чтобы её где-то перехватить и переиспользовать. */
const CHALLENGE_TTL_MS = 60_000;

function b64urlToBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Запечатать данные так, чтобы открыл только владелец boxPub.
 *
 *  Тот же конверт, что участники раскладывают друг другу с ключом группы
 *  (ECDH P-256 → AES-256-GCM, base64url(IV+шифротекст)), — но отправитель
 *  здесь эфемерный: серверу незачем иметь постоянный ключ, ему нужно ровно
 *  один раз спросить «а ты правда тот, кем представляешься». Формат совпадает
 *  с lib/crypto.ts на клиенте, иначе openFrom его не откроет. */
async function sealForMember(boxPubB64, data) {
  const theirPub = await crypto.subtle.importKey('raw', b64urlToBytes(boxPubB64), BOX_CURVE, false, []);
  const eph = await crypto.subtle.generateKey(BOX_CURVE, true, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'ECDH', public: theirPub },
    eph.privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data))),
  );
  const combined = new Uint8Array(iv.length + ct.length);
  combined.set(iv, 0);
  combined.set(ct, iv.length);
  return {
    ephPub: bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey))),
    sealed: bytesToB64url(combined),
  };
}

async function sha256hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Участник соединения, если его личность подтверждена задачей при выдаче
 *  тикета, иначе null. Заявленное в кадре имя в расчёт не идёт нигде: ни для
 *  авторства, ни для «в сети», ни для адресных сигналов звонка. */
function boundMember(ws) {
  const att = ws.deserializeAttachment();
  return att?.bound && att.memberId ? att.memberId : null;
}

/** Какое устройство за сокетом: sha256 адреса его подписки на пуши, как его
 *  прислало приложение в hello или away/back. По нему сервер не шлёт пуш тому
 *  устройству, где приложение открыто на виду, — и шлёт остальным. Сам адрес
 *  в сокет не кладём: хэша для сверки хватает. */
function deviceOf(msg) {
  return typeof msg.device === 'string' && /^[0-9a-f]{64}$/.test(msg.device) ? { device: msg.device } : {};
}

export class FamilyRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Пинг отвечается без пробуждения объекта, а время последнего пинга по
    // каждому сокету видно — по нему звонок отличает живое приложение от
    // замороженного (см. SOCKET_STALE_MS и isFresh).
    if (typeof ctx.setWebSocketAutoResponse === 'function') {
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
    }
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS items (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        channel TEXT NOT NULL,
        item_id TEXT NOT NULL,
        client_msg_id TEXT,
        sender_member_id TEXT,
        created_at TEXT,
        ciphertext TEXT NOT NULL,
        UNIQUE(channel, item_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_items_cmid ON items(client_msg_id) WHERE client_msg_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS members (
        member_id TEXT PRIMARY KEY,
        push_sub TEXT,
        last_seen_seq INTEGER DEFAULT 0,
        joined_at TEXT
      );
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    `);
    // last_online_at и колонки исключения добавляем отдельными ALTER: у уже
    // существующих DO таблица members создана без них (CREATE TABLE IF NOT
    // EXISTS колонку не добавит).
    for (const col of ['last_online_at TEXT', 'box_pub TEXT', 'removed_at TEXT']) {
      try {
        this.sql.exec(`ALTER TABLE members ADD COLUMN ${col}`);
      } catch {
        /* колонка уже есть */
      }
    }
    // Подписки на пуши — по устройствам, а не одна на участника. Одну
    // (members.push_sub) перезаписывало каждое его устройство при каждом
    // подключении, и уведомления уходили туда, что подключилось последним:
    // открытый на маке LifeHearth забирал себе звонки, iPhone молчал (20.11).
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS push_subs (
        endpoint TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        sub TEXT NOT NULL,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_push_subs_member ON push_subs(member_id);
    `);
    // Прежняя подписка участника переезжает в новую таблицу один раз: колонку
    // за собой чистим, и следующему запуску переносить нечего.
    for (const r of this.sql.exec('SELECT member_id, push_sub FROM members WHERE push_sub IS NOT NULL').toArray()) {
      try {
        const endpoint = JSON.parse(r.push_sub)?.endpoint;
        if (typeof endpoint === 'string' && endpoint) {
          this.sql.exec(
            'INSERT OR IGNORE INTO push_subs (endpoint, member_id, sub, updated_at) VALUES (?, ?, ?, ?)',
            endpoint,
            r.member_id,
            r.push_sub,
            new Date().toISOString(),
          );
        }
      } catch {
        /* битая запись — её устройство подпишется заново при следующем подключении */
      }
      this.sql.exec('UPDATE members SET push_sub = NULL WHERE member_id = ?', r.member_id);
    }
    this.insertsSincePrune = 0;
  }

  // Кто сейчас онлайн: участники всех живых соединений с подтверждённой
  // личностью. Заявленному имени не верим: назвавшись чужим, участник делал
  // того «в сети», и пуши ему переставали уходить (аудит 18.11, S6).
  onlineMemberIds() {
    const ids = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      const id = boundMember(ws);
      if (id) ids.add(id);
    }
    return [...ids];
  }

  broadcastPresence() {
    const frame = JSON.stringify({ type: 'presence', online: this.onlineMemberIds(), lastSeen: this.lastSeenMap() });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(frame);
      } catch {
        /* сокет закрывается */
      }
    }
  }

  // === Авторизация семейным токеном (TOFU, как личный authAccount) ===
  async checkToken(token) {
    if (!token) return false;
    const hash = await sha256hex(token);
    const row = this.sql.exec('SELECT v FROM meta WHERE k=?', 'token_hash').toArray()[0];
    if (!row) {
      this.sql.exec('INSERT INTO meta (k, v) VALUES (?, ?)', 'token_hash', hash);
      return true;
    }
    return row.v === hash;
  }

  metaGet(k) {
    return this.sql.exec('SELECT v FROM meta WHERE k=?', k).toArray()[0]?.v ?? null;
  }

  metaSet(k, v) {
    this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', k, v);
  }

  isRemoved(memberId) {
    if (!memberId) return false;
    const r = this.sql
      .exec('SELECT removed_at FROM members WHERE member_id=?', memberId)
      .toArray()[0];
    return Boolean(r?.removed_at);
  }

  /** Владелец группы — тот, кто её создал. Доказательство владения: секрет,
   *  который есть только у него (в приглашение не попадает). Сервер хранит
   *  хеш; TOFU, как и с токеном — первый заявивший становится владельцем.
   *
   *  Зачем отдельный секрет, а не общий токен: токен есть у всех, включая
   *  того, кого исключают. С ним любой участник мог бы сменить токен группы
   *  на свой и запереть остальных снаружи — не прочитать переписку, но
   *  сломать её всем. */
  async checkOwner(secret) {
    if (!secret) return false;
    const stored = this.metaGet('owner_secret_hash');
    if (!stored) return false;
    return stored === (await sha256hex(secret));
  }

  json(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    // Запоминаем familyId этой комнаты один раз — нужен для адресных пуш-тегов,
    // чтобы уведомления разных групп на одном устройстве не схлопывались.
    const fid = url.searchParams.get('familyId');
    if (fid && !this.sql.exec('SELECT v FROM meta WHERE k=?', 'family_id').toArray()[0]) {
      this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', 'family_id', fid);
    }
    const auth = request.headers.get('Authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : url.searchParams.get('token') || '';

    // WebSocket upgrade — проверяем одноразовый тикет (браузерный WS не шлёт заголовки)
    if (path.endsWith('/ws')) {
      // Удалённая группа не открывает сокет даже по тикету, выданному до
      // удаления: иначе в пустую комнату снова начали бы писать, и стёртая
      // переписка наполнялась бы заново.
      if (this.metaGet('deleted') === '1') return new Response('deleted', { status: 410 });
      const ticket = url.searchParams.get('ticket');
      const pass = ticket ? this.consumeTicket(ticket) : null;
      // Сокет — только по тикету с подтверждённой личностью. Тикет без неё
      // (выданный прежней версией в последние полминуты до выката) не годится:
      // соединение, где участник лишь назвался, давало писать от чужого имени.
      if (!pass?.memberId) return new Response('unauthorized', { status: 401 });
      // Тикет живёт полминуты, и взятый за секунду до исключения иначе открыл
      // бы сокет уже исключённому (ревью 18.11).
      if (this.isRemoved(pass.memberId)) return new Response('removed', { status: 403 });
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      // Личность подтверждена задачей — записываем её В СОЕДИНЕНИЕ сразу, до
      // единого кадра от клиента. Дальше ни hello, ни поле в кадре её не
      // меняют: по ней ставится автор, доставляются адресные сигналы звонка и
      // отмечается прочтение.
      pair[1].serializeAttachment({ memberId: pass.memberId, bound: true });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    // Конверты с новым ключом группы — БЕЗ авторизации, и это намеренно.
    // После исключения участника токен группы меняется, и тот, кто был офлайн,
    // приходит со старым: авторизоваться ему нечем, а новый токен лежит как раз
    // в его конверте. Без этой двери он остался бы заперт снаружи вместе с
    // исключённым. Отдавать конверты безопасно: каждый зашифрован личным ключом
    // адресата, и посторонний не откроет ни одного. Знать при этом надо и
    // familyId, и memberId — оба случайные uuid.
    if (path.endsWith('/keys') && request.method === 'GET') {
      const member = url.searchParams.get('member') || '';
      const row = this.sql
        .exec('SELECT ciphertext FROM items WHERE channel=? AND item_id=?', 'key', member)
        .toArray()[0];
      if (!row || this.isRemoved(member)) return this.json({ sealed: null });
      return this.json({ sealed: row.ciphertext });
    }

    // Исключённого отсекаем ДО проверки токена — иначе он получал бы 401,
    // неотличимый от «токен устарел, забери новый конверт», и его приложение
    // молча переподключалось бы вечно, так и не сказав человеку, что случилось.
    // Отдельный код 403 — единственный способ показать ему внятное сообщение.
    // Утечки здесь нет: чтобы спросить, надо знать и familyId, и memberId.
    if (this.isRemoved(url.searchParams.get('memberId'))) {
      return this.json({ error: 'removed' }, 403);
    }

    // Группа удалена владельцем: старый токен больше не действует, а по нему
    // пересоздать пустую группу нельзя. 410 — отличимый от 403 («вас
    // исключили»), чтобы клиент показал честное «группа удалена».
    if (this.metaGet('deleted') === '1') {
      return this.json({ error: 'deleted' }, 410);
    }

    // Остальное — Bearer-токен
    if (!(await this.checkToken(token))) return this.json({ error: 'unauthorized' }, 401);

    // Задача на подтверждение личности: сервер запечатывает случайное слово
    // ключом участника. Открыть его может только тот, у кого есть парный
    // приватный ключ, — то есть сам участник. Человек об этом не знает и
    // ничего не делает: всё происходит внутри подключения.
    if (path.endsWith('/challenge') && request.method === 'POST') {
      const { memberId } = await request.json();
      if (!memberId) return this.json({ error: 'bad request' }, 400);
      if (this.isRemoved(memberId)) return this.json({ error: 'removed' }, 403);
      const row = this.sql.exec('SELECT box_pub FROM members WHERE member_id=?', memberId).toArray()[0];
      // Ключа нет — участник ещё не регистрировался. Приложение регистрирует
      // ключ до тикета, так что сюда попадает только сборка, которая ключей не
      // заводила: задачи нет, и тикета ей не будет (см. /ticket).
      if (!row?.box_pub) return this.json({ challenge: null });
      const nonce = crypto.randomUUID();
      const challengeId = crypto.randomUUID();
      this.sql.exec(
        'INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)',
        `chal:${challengeId}`,
        JSON.stringify({ memberId, nonce, exp: Date.now() + CHALLENGE_TTL_MS }),
      );
      try {
        const { ephPub, sealed } = await sealForMember(row.box_pub, { nonce });
        return this.json({ challenge: { challengeId, ephPub, sealed } });
      } catch {
        // Ключ участника не читается (битая запись, чужой формат) — не запираем
        // человека снаружи из-за нашей же криптографии.
        this.sql.exec('DELETE FROM meta WHERE k=?', `chal:${challengeId}`);
        return this.json({ challenge: null });
      }
    }

    if (path.endsWith('/ticket') && request.method === 'POST') {
      // Тикет — только с ответом на задачу, и он ПРИВЯЗАН к участнику: дальше
      // сервер знает, кто на том конце сокета. Раньше без ответа выдавался
      // «обычный» тикет, где участник сам называл себя в hello, — и любой из
      // группы (токен есть у всех) писал от имени другого (аудит 18.11, S3).
      // 409, а не 401 и не 403: 401 клиент понимает как «токен сменился» и
      // идёт за конвертом, 403 — как «вас исключили».
      const memberId = this.takeChallenge(await request.json().catch(() => null));
      if (!memberId) return this.json({ error: 'unverified' }, 409);
      if (this.isRemoved(memberId)) return this.json({ error: 'removed' }, 403);
      const ticket = crypto.randomUUID();
      this.sql.exec(
        'INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)',
        `ticket:${ticket}`,
        JSON.stringify({ exp: Date.now() + TICKET_TTL_MS, memberId }),
      );
      return this.json({ ticket, bound: true });
    }

    // Регистрация участника: публичный ключ для адресных конвертов. TOFU —
    // первый заявленный ключ закрепляется за memberId навсегда, иначе любой с
    // токеном подменил бы чужой ключ и получил бы адресованный тому конверт.
    if (path.endsWith('/register') && request.method === 'POST') {
      const { memberId, boxPub, ownerSecretHash } = await request.json();
      if (!memberId || !boxPub) return this.json({ error: 'bad request' }, 400);
      if (this.isRemoved(memberId)) return this.json({ error: 'removed' }, 403);
      this.sql.exec(
        'INSERT INTO members (member_id, box_pub, joined_at) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET box_pub = COALESCE(members.box_pub, excluded.box_pub)',
        memberId,
        boxPub,
        new Date().toISOString(),
      );
      // Владелец закрепляется один раз — за тем, кто создал группу. Приглашённые
      // секрета не знают и заявку не пришлют.
      let owner = this.metaGet('owner_member_id');
      if (!owner && ownerSecretHash) {
        this.metaSet('owner_member_id', memberId);
        this.metaSet('owner_secret_hash', ownerSecretHash);
        owner = memberId;
      }
      return this.json({ ok: true, owner, isOwner: owner === memberId });
    }

    // Исключить участника. Пускает только владелец — по своему секрету.
    // Здесь же меняется токен группы: без этого исключённый вошёл бы заново
    // под новым memberId, ведь токен у него на руках.
    if (path.endsWith('/remove') && request.method === 'POST') {
      const { memberId, newTokenHash } = await request.json();
      if (!(await this.checkOwner(request.headers.get('X-Family-Owner')))) {
        return this.json({ error: 'forbidden' }, 403);
      }
      if (!memberId || !newTokenHash) return this.json({ error: 'bad request' }, 400);
      if (memberId === this.metaGet('owner_member_id')) {
        return this.json({ error: 'owner cannot be removed' }, 400);
      }
      this.sql.exec(
        "UPDATE members SET removed_at = ?, push_sub = NULL WHERE member_id = ?",
        new Date().toISOString(),
        memberId,
      );
      // Подписки всех его устройств, а не одного: иначе второй телефон
      // исключённого звенел бы звонками группы дальше.
      this.sql.exec('DELETE FROM push_subs WHERE member_id = ?', memberId);
      // Конверт исключённого выкидываем: иначе он бы забрал из него новый ключ.
      this.sql.exec('DELETE FROM items WHERE channel=? AND item_id=?', 'key', memberId);
      this.metaSet('token_hash', newTokenHash);
      // Сначала — всем, кто в сети, что участник исключён: после закрытия
      // кадр уже некуда доставить.
      this.broadcastFrame({ type: 'removed', memberId });
      // Рвём ВСЕ соединения комнаты, а не только его. Каждое открыто по
      // старому токену, а токен только что сменился. Раньше закрывались одни
      // его сокеты, и запасное соединение, открытое заранее под другим
      // именем, оставалось в группе невидимкой и писало дальше (аудит 18.11,
      // S2). Исключённому — 4403 («исключён»), остальным — 4401: приложение
      // переподключится через несколько секунд с новым токеном из своего
      // конверта, как после обычного разрыва сети.
      for (const ws of this.ctx.getWebSockets()) {
        const kicked = ws.deserializeAttachment()?.memberId === memberId;
        try {
          ws.close(kicked ? 4403 : 4401, kicked ? 'removed' : 'rekey');
        } catch {
          /* уже закрыт */
        }
      }
      return this.json({ ok: true });
    }

    // Удалить группу целиком. Пускает только владелец — по своему секрету.
    // Группа исчезает для всех: живым соединениям рвём сокет кодом 4404
    // («удалена», отличимым от 4403 «исключён»), офлайн-участникам оставляем
    // надгробие, чтобы вернувшийся со старым токеном не пересоздал пустую
    // группу (checkToken на пустой комнате сработал бы как TOFU).
    if (path.endsWith('/delete') && request.method === 'POST') {
      if (!(await this.checkOwner(request.headers.get('X-Family-Owner')))) {
        return this.json({ error: 'forbidden' }, 403);
      }
      // Надгробие ДО стирания таблиц: порядок важен, иначе в окне между
      // wipe и metaSet чужой /ticket заново зарегистрировал бы токен.
      this.metaSet('deleted', '1');
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(4404, 'deleted');
        } catch {
          /* уже закрыт */
        }
      }
      this.sql.exec('DELETE FROM items');
      this.sql.exec('DELETE FROM members');
      this.sql.exec('DELETE FROM push_subs');
      // Невыкупленные тикеты и незавершённые дозвоны — тоже: будильник по
      // дозвону иначе отправил бы «пропущенный звонок» уже из удалённой группы.
      this.sql.exec("DELETE FROM meta WHERE k LIKE 'ticket:%' OR k LIKE 'callpend:%'");
      return this.json({ ok: true });
    }

    if (path.endsWith('/messages') && request.method === 'GET') {
      const since = Number(url.searchParams.get('since') || 0);
      const page = this.backfill(since);
      return this.json(page);
    }

    // Через HTTP — только конверты с ключом группы, и только от владельца.
    // Раньше сюда принималась любая запись с автором из тела запроса: любой
    // участник подделывал сообщения от чужого имени и подменял чужой профиль
    // своим публичным ключом — и после исключения получал новый ключ группы
    // (аудит 18.11, S1, S3). Сообщения, задачи и профили идут сокетом, где
    // личность подтверждена.
    if (path.endsWith('/send') && request.method === 'POST') {
      if (!(await this.checkOwner(request.headers.get('X-Family-Owner')))) {
        return this.json({ error: 'forbidden' }, 403);
      }
      const body = await request.json();
      if (body?.channel !== 'key') return this.json({ error: 'forbidden' }, 403);
      return this.json(await this.ingest(body, this.metaGet('owner_member_id')));
    }

    // ICE-серверы для звонков: STUN всегда бесплатен; TURN-креды генерим из
    // Cloudflare Realtime, если заданы секреты (иначе остаёмся на STUN).
    if (path.endsWith('/turn') && request.method === 'GET') {
      return this.json(await this.iceServers());
    }

    // Чья подписка — решает ответ на задачу, а не memberId в теле. Раньше
    // любой из группы подменял чужую своей или снимал её: человек переставал
    // узнавать о сообщениях и звонках, пока сам не откроет приложение (аудит
    // 18.11, S6). Подписка — устройства: у участника их столько, сколько
    // устройств, и уведомление уходит на каждое (см. pushMember).
    if (path.endsWith('/push-sub') && request.method === 'POST') {
      const body = await request.json();
      const memberId = this.takeChallenge(body);
      if (!memberId) return this.json({ error: 'unverified' }, 409);
      if (this.isRemoved(memberId)) return this.json({ error: 'removed' }, 403);
      const endpoint = body.subscription?.endpoint;
      if (typeof endpoint !== 'string' || !endpoint) return this.json({ error: 'bad request' }, 400);
      const now = new Date().toISOString();
      this.sql.exec(
        'INSERT INTO members (member_id, joined_at) VALUES (?, ?) ON CONFLICT(member_id) DO NOTHING',
        memberId,
        now,
      );
      // Адрес подписки — устройство. Переехал к другому участнику (на этом
      // устройстве вошли заново) — переезжает и подписка.
      this.sql.exec(
        'INSERT INTO push_subs (endpoint, member_id, sub, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET member_id=excluded.member_id, sub=excluded.sub, updated_at=excluded.updated_at',
        endpoint,
        memberId,
        JSON.stringify(body.subscription),
        now,
      );
      // ponytail: 10 устройств на участника с запасом; лишние — давно не
      // подключавшиеся. Без потолка один участник набивал бы подписками
      // каждый звонок и сообщение группы — сервер шифрует пуш на каждую.
      this.sql.exec(
        'DELETE FROM push_subs WHERE member_id=? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE member_id=? ORDER BY updated_at DESC LIMIT 10)',
        memberId,
        memberId,
      );
      return this.json({ ok: true });
    }

    // Отписка от уведомлений группы при выходе из неё. Без этой двери
    // телефон вышедшего продолжал звенеть «Входящий звонок» и «Новое
    // сообщение»: сервер по-прежнему считал его офлайн-участником и слал
    // пуши. Локальная чистка данных на устройстве этот канал не закрывала.
    if (path.endsWith('/push-unsub') && request.method === 'POST') {
      // Снять подписку может только её хозяин — по ответу на задачу, как и
      // поставить (см. /push-sub).
      const body = await request.json();
      const memberId = this.takeChallenge(body);
      if (!memberId) return this.json({ error: 'unverified' }, 409);
      // Из группы выходят на одном устройстве — снимается подписка этого
      // устройства, остальные его устройства звонят дальше. Без адреса
      // (приложение прежней версии) — все подписки участника, как раньше:
      // остальные устройства подпишутся снова при следующем подключении.
      const ep = typeof body.endpoint === 'string' && body.endpoint ? body.endpoint : null;
      const where = 'FROM push_subs WHERE member_id=? AND endpoint=COALESCE(?, endpoint)';
      const had = this.sql.exec(`SELECT COUNT(*) AS n ${where}`, memberId, ep).toArray()[0].n;
      this.sql.exec(`DELETE ${where}`, memberId, ep);
      // cleared говорит вызывающему, была ли подписка снята на самом деле —
      // без этого «200 OK» неотличим от «ничего не сделал».
      return this.json({ ok: true, cleared: had > 0 });
    }

    return this.json({ error: 'not found' }, 404);
  }

  /** Проверить и погасить тикет. Возвращает null, если тикет негоден, иначе
   *  `{ memberId }` — участник, чью личность подтвердила задача (или null,
   *  если тикет обычный, без подтверждения).
   *
   *  Значение раньше было просто временем жизни числом; сборки, чьи тикеты
   *  выданы до этой правки, читаются тем же кодом — иначе при выкате у всех,
   *  кто держал тикет в руках, соединение оборвалось бы на ровном месте. */
  consumeTicket(ticket) {
    const key = `ticket:${ticket}`;
    const row = this.sql.exec('SELECT v FROM meta WHERE k=?', key).toArray()[0];
    if (!row) return null;
    this.sql.exec('DELETE FROM meta WHERE k=?', key); // одноразовый
    let exp = Number(row.v);
    let memberId = null;
    if (Number.isNaN(exp)) {
      try {
        const parsed = JSON.parse(row.v);
        exp = Number(parsed.exp);
        memberId = parsed.memberId ?? null;
      } catch {
        return null;
      }
    }
    return exp > Date.now() ? { memberId } : null;
  }

  /** Погасить задачу на подтверждение личности и вернуть участника, чью
   *  личность подтвердил ответ, или null. Задача одноразовая: и верный, и
   *  неверный ответ её гасят. Через это проходит всё, что делается от имени
   *  участника по HTTP: тикет на сокет и подписка на уведомления. */
  takeChallenge(body) {
    if (!body?.challengeId || !body?.nonce) return null;
    const key = `chal:${body.challengeId}`;
    const raw = this.metaGet(key);
    if (!raw) return null;
    this.sql.exec('DELETE FROM meta WHERE k=?', key);
    const chal = JSON.parse(raw);
    return chal.exp > Date.now() && chal.nonce === body.nonce ? chal.memberId : null;
  }

  /** Почему участник who не вправе сделать эту запись; null — вправе.
   *
   *  Раньше сервер принимал любую запись от любого, у кого есть токен, — а
   *  токен есть у всех участников. Отсюда подмена чужого профиля (имя, цвет,
   *  публичный ключ — и через него новый ключ группы после исключения) и
   *  тихая правка чужих сообщений (аудит 18.11, S1, F10, F3). */
  denyWrite(who, { channel, itemId, clientMsgId }) {
    // Профиль пишет сам участник. Чужой — только владелец: он ставит
    // исключённому пометку «исключён».
    if (channel === 'member') return itemId === who || who === this.metaGet('owner_member_id') ? null : 'forbidden';
    // Правка и удаление — только своего сообщения: автор исходной строки
    // должен совпасть. Новое сообщение (строки ещё нет) пишет кто угодно.
    if (channel === 'msg') {
      const row = clientMsgId
        ? this.sql.exec('SELECT sender_member_id FROM items WHERE client_msg_id=?', clientMsgId).toArray()[0]
        : null;
      return row && row.sender_member_id !== who ? 'forbidden' : null;
    }
    // Задачи общие — правит любой участник. Конверты с ключом группы — только
    // владелец и только по HTTP (см. /send).
    return channel === 'task' ? null : 'forbidden';
  }

  // === Запись (идемпотентная по client_msg_id для msg; новый seq для версии task/member) ===
  // author — кого сервер записывает автором. Его называет сервер по
  // подтверждённой личности, поле senderMemberId из запроса не читается.
  async ingest({ channel, itemId, clientMsgId, createdAt, ciphertext, edit, silent, notify }, author) {
    const senderMemberId = author || null;
    if (!channel || !ciphertext || (channel === 'msg' && !clientMsgId) || (channel !== 'msg' && !itemId)) {
      return { error: 'bad request' };
    }
    const id = channel === 'msg' ? clientMsgId : itemId;
    const created = createdAt || new Date().toISOString();

    // Дедуп ретрая ОТПРАВКИ (не редактирования): тот же client_msg_id и !edit →
    // вернуть исходный seq. edit=true пропускает дедуп → правка/удаление получают
    // новый seq (новая версия побеждает по seq на клиентах).
    if (channel === 'msg' && !edit) {
      const dup = this.sql.exec('SELECT seq FROM items WHERE client_msg_id=?', clientMsgId).toArray()[0];
      if (dup) return { seq: dup.seq, channel, itemId: id, clientMsgId, duplicate: true };
    }
    // Новая ли это задача (для пуша «новая задача») — проверяем ДО удаления
    // прежней версии: остальные правки задачи молчат, кроме отмеченного клиентом
    // notify (см. ниже).
    const existed = Boolean(this.sql.exec('SELECT 1 FROM items WHERE channel=? AND item_id=? LIMIT 1', channel, id).toArray()[0]);
    const isNewTask = channel === 'task' && !existed;

    // task/member мутируемы: новая версия = новый seq, старая строка по item_id заменяется.
    this.sql.exec('DELETE FROM items WHERE channel=? AND item_id=?', channel, id);
    this.sql.exec(
      'INSERT INTO items (channel, item_id, client_msg_id, sender_member_id, created_at, ciphertext) VALUES (?,?,?,?,?,?)',
      channel,
      id,
      channel === 'msg' ? clientMsgId : null,
      senderMemberId || null,
      created,
      ciphertext,
    );
    const seq = this.sql.exec('SELECT last_insert_rowid() AS s').toArray()[0].s;
    const item = { seq, channel, itemId: id, clientMsgId: clientMsgId || null, senderMemberId: senderMemberId || null, createdAt: created, ciphertext };

    this.broadcast(item);
    if (channel === 'msg') {
      // silent — служебные сообщения (журнал звонков и т.п.): в ленту пишем,
      // пушом «Новое сообщение» не дублируем (у звонка свои пуши). Правка и
      // удаление уже известного сообщения — не новость: без пуша. Сообщение,
      // впервые пришедшее с edit (ушло при переподключении), — новое.
      if (!silent && !existed) this.ctx.waitUntil(this.pushOffline(item, senderMemberId, 'msg'));
      if (++this.insertsSincePrune >= PRUNE_EVERY) {
        this.insertsSincePrune = 0;
        this.prune();
      }
    } else if (isNewTask) {
      this.ctx.waitUntil(this.pushOffline(item, senderMemberId, 'task'));
    } else if (channel === 'task' && notify === 'done') {
      // Содержимое задачи шифруется end-to-end, поэтому «выполнена» сервер сам
      // распознать не может — клиент помечает это событие открытым флагом.
      // Флаг несёт только тип события: ни названия, ни имени в него не попадает.
      this.ctx.waitUntil(this.pushOffline(item, senderMemberId, 'task-done'));
    }
    return { seq, channel, itemId: id, clientMsgId: clientMsgId || null };
  }

  backfill(since) {
    const rows = this.sql
      .exec(
        'SELECT seq, channel, item_id, client_msg_id, sender_member_id, created_at, ciphertext FROM items WHERE seq > ? ORDER BY seq LIMIT ?',
        since,
        BACKFILL_PAGE + 1,
      )
      .toArray();
    const hasMore = rows.length > BACKFILL_PAGE;
    const page = (hasMore ? rows.slice(0, BACKFILL_PAGE) : rows).map((r) => ({
      seq: r.seq,
      channel: r.channel,
      itemId: r.item_id,
      clientMsgId: r.client_msg_id,
      senderMemberId: r.sender_member_id,
      createdAt: r.created_at,
      ciphertext: r.ciphertext,
    }));
    const nextSince = page.length ? page[page.length - 1].seq : since;
    return { items: page, hasMore, nextSince };
  }

  headSeq() {
    const row = this.sql.exec('SELECT MAX(seq) AS m FROM items').toArray()[0];
    return row?.m || 0;
  }

  broadcast(item) {
    const frame = JSON.stringify({ type: 'item', ...item });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(frame);
      } catch {
        /* сокет закрывается */
      }
    }
  }

  // === WebSocket (Hibernation API) ===
  async webSocketMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      ws.close(1003, 'bad frame');
      return;
    }
    const att = ws.deserializeAttachment();
    if (msg.t === 'ping') {
      // Сюда пинг доходит, только если автоответ недоступен (см. конструктор):
      // тогда время пинга кладём в сокет сами.
      if (att) ws.serializeAttachment({ ...att, at: Date.now() });
      ws.send('{"t":"pong"}'); // heartbeat — держит соединение живым
      return;
    }
    // Дальше всё — от имени участника, и участник этот — тот, чью личность
    // подтвердила задача при выдаче тикета (attachment). Заявленному в кадре
    // не верим нигде. Соединение без подтверждения (открытое прежней версией
    // до выката) закрываем кодом, после которого приложение переподключится
    // уже с подтверждением: держать его значило бы пускать «назвавшихся».
    const who = boundMember(ws);
    if (!who) {
      ws.close(4401, 'unverified');
      return;
    }
    // Исключённый мог открыть сокет по тикету, взятому за секунду до
    // исключения, — и слать кадры, даже не здороваясь. Проверка на каждом
    // кадре, а не только в hello.
    if (this.isRemoved(who)) {
      ws.close(4403, 'removed');
      return;
    }
    if (msg.type === 'hello') {
      // hello — один раз на сокет. Повтор не меняет ничего, а раньше им
      // соединение без подтверждения переназывалось кем угодно (аудит 18.11,
      // S2); история при этом тоже уходила заново.
      if (att.hello) return;
      // tellsDevice — приложение знает про устройства и шлёт device всегда (null —
      // подписки нет). Прежняя версия поля не шлёт вовсе — см. visibleDevices.
      ws.serializeAttachment({ ...att, ...deviceOf(msg), tellsDevice: 'device' in msg, hello: true, at: Date.now() });
      this.sql.exec(
        'INSERT INTO members (member_id, joined_at) VALUES (?, ?) ON CONFLICT(member_id) DO NOTHING',
        who,
        new Date().toISOString(),
      );
      let since = Number(msg.lastSeq || 0);
      for (;;) {
        const page = this.backfill(since);
        ws.send(JSON.stringify({ type: 'backfill', ...page }));
        since = page.nextSince;
        if (!page.hasMore) break;
      }
      ws.send(JSON.stringify({
        type: 'ready',
        headSeq: this.headSeq(),
        online: this.onlineMemberIds(),
        name: this.roomName(),
        reads: this.allReads(),
        lastSeen: this.lastSeenMap(),
      }));
      this.broadcastPresence(); // остальным — что этот участник вошёл
      return;
    }
    if (msg.type === 'send') {
      // АВТОРА СТАВИТ СЕРВЕР, А НЕ ОТПРАВИТЕЛЬ: участник из attachment, а не
      // senderMemberId из кадра. Содержимое зашифровано групповым ключом, и
      // ключ у всех участников, так что от своих криптография не защищает —
      // защищает подтверждённая личность соединения.
      const denied = this.denyWrite(who, msg);
      if (denied) {
        // Не ack: на ack приложение помечает сообщение доставленным, и
        // отказ выглядел бы как успех. Неизвестный кадр оно пропускает, а
        // запись остаётся в очереди неотправленного.
        ws.send(JSON.stringify({ type: 'nack', clientMsgId: msg.clientMsgId || null, itemId: msg.itemId || null, error: denied }));
        return;
      }
      const res = await this.ingest(msg, who);
      ws.send(JSON.stringify({ type: 'ack', clientMsgId: msg.clientMsgId || null, itemId: res.itemId, seq: res.seq }));
      return;
    }
    if (msg.type === 'rename' && typeof msg.name === 'string') {
      const name = msg.name.trim().slice(0, 60);
      if (name) {
        this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', 'room_name', name);
        this.broadcastFrame({ type: 'name', name });
      }
      return;
    }
    if (msg.type === 'seen' && typeof msg.seq === 'number') {
      this.sql.exec(
        'UPDATE members SET last_seen_seq = MAX(COALESCE(last_seen_seq, 0), ?) WHERE member_id = ?',
        msg.seq,
        who,
      );
      this.broadcastFrame({ type: 'read', memberId: who, seq: msg.seq });
      return;
    }
    // «Печатает…» — эфемерный броадкаст остальным. В БД не пишется, офлайнам
    // не доставляется (индикатор живёт секунды — пуш ему не нужен).
    if (msg.type === 'typing') {
      const frame = JSON.stringify({ type: 'typing', memberId: who });
      for (const sock of this.ctx.getWebSockets()) {
        if (sock === ws) continue;
        try {
          sock.send(frame);
        } catch {
          /* сокет закрывается */
        }
      }
      return;
    }
    // Приложение ушло в фон / вернулось. Свёрнутое на iOS заморожено: кадр
    // примет, а входящий не покажет и не зазвонит — звонить ему будет пуш.
    // Без пометки сервер считал бы его живым до 40 с после пинга (SOCKET_STALE_MS),
    // и звонок, пришедший в это время, проходил бы в тишине.
    // Тот же кадр несёт устройство (device): подписку на пуши приложение могло
    // завести уже после hello.
    if (msg.type === 'away' || msg.type === 'back') {
      ws.serializeAttachment({ ...att, ...deviceOf(msg), away: msg.type === 'away' });
      return;
    }
    // Сигналинг звонков (WebRTC): эфемерный релей — НЕ пишем в БД. data —
    // шифротекст (SDP/ICE, зашифрован семейным ключом). Адресуется конкретному
    // участнику (to). Если адресата нет онлайн и это приглашение (offer) —
    // шлём пуш-нудж «открой приложение, чтобы ответить».
    if (msg.type === 'signal') {
      const from = who;
      const frame = JSON.stringify({
        type: 'signal',
        from,
        to: msg.to ?? null,
        call: msg.call ?? null,
        kind: msg.kind ?? null,
        data: msg.data ?? null,
      });
      let delivered = false;
      for (const sock of this.ctx.getWebSockets()) {
        if (sock === ws) continue;
        if (msg.to && boundMember(sock) !== msg.to) continue;
        try {
          sock.send(frame);
          // Замороженный сокет кадр примет и промолчит — это не доставка. Как и
          // свёрнутое приложение: на iOS оно спит, входящий не покажет и не
          // зазвонит, хотя пинговало только что (см. 'away').
          if (this.isFresh(sock) && !sock.deserializeAttachment()?.away) delivered = true;
        } catch {
          /* сокет закрывается */
        }
      }
      // Доставка в сокет покрывает только своё устройство. Раньше открытый на
      // маке LifeHearth считал звонок доставленным, и iPhone в кармане того же
      // участника пуша не получал (Влад, 20.11). Теперь пуш звонит каждому его
      // устройству, где приложение не открыто на виду (hiddenSubs).
      // На одно доставленное приглашение «звонит» сервер не говорит: «свежим»
      // он считает сокет до 40 с после последнего пинга, и телефон, только что
      // потерявший сеть, дал бы звонящему гудки, хотя у него не звонит ничего.
      // Живое приложение собеседника скажет «звонит» само, показав входящий.
      if (msg.kind === 'offer' && msg.to && (!delivered || (await this.hiddenSubs(msg.to)).length)) {
        // Серия пушей, а не пуш на каждый повтор: trackPendingCall отдаёт TTL
        // очередного пуша только раз в CALL_PUSH_EVERY_MS, остальные повторы
        // приглашения (каждые 2.5 с) пуш не дублируют.
        // Уведомление принято службой пушей — у собеседника звонит: говорим
        // звонящему «звонит» от его имени, у него пойдут гудки. Открытое
        // приложение собеседника скажет это само. Повторы приглашения получают
        // «звонит» снова — одиночный кадр мог потеряться.
        const ttl = this.trackPendingCall(msg.to, msg.call, from);
        if (ttl) {
          this.ctx.waitUntil(
            this.pushCall(msg.to, msg.call, ttl, from).then((ok) => {
              if (!ok) return;
              this.markCallPushed(msg.call);
              this.sendRinging(ws, from, msg.to, msg.call);
            }),
          );
        } else if (this.callPushed(msg.call)) {
          this.sendRinging(ws, from, msg.to, msg.call);
        }
      }
      // Звонящий отменил (в т.ч. по таймауту «не ответили») — устройствам, куда
      // звонил пуш, «пропущенный звонок». Признак — живая страховка дозвона:
      // её нет, если пушей не было (звонок видели в открытом приложении), если
      // отказали или «пропущенный» уже послал alarm; ответили на другом
      // устройстве — она с пометкой «отвечен».
      const pend = msg.kind === 'cancel' && msg.to ? this.pendingOf(msg.call) : null;
      if (pend && !pend.answered) {
        this.ctx.waitUntil(this.pushMissedCall(msg.to, msg.call, from));
      }
      // Трубку сняли или отклонили на одном устройстве — остальные устройства
      // того же участника (синхронизация копирует его на все) перестают
      // звонить. От имени звонящего: для них это его «отбой». Раньше
      // отклонённый на телефоне звонок продолжал звонить на маке до 45 с.
      if ((msg.kind === 'accepted' || msg.kind === 'decline') && from && msg.call) {
        const stop = JSON.stringify({ type: 'signal', from: msg.to ?? null, to: from, call: msg.call, kind: 'cancel', data: null });
        for (const sock of this.ctx.getWebSockets()) {
          if (sock === ws || boundMember(sock) !== from) continue;
          try {
            sock.send(stop);
          } catch {
            /* сокет закрывается */
          }
        }
      }
      // Любой сигнал, кроме offer, снимает страховку alarm'а: cancel — missed
      // уже ушёл строкой выше; answer/accepted/decline/busy/hangup — адресат уже
      // в приложении, «пропущенный» не нужен. Доставленный offer её больше не
      // снимает: иначе сокет, то живой, то замолчавший, давал бы новый пуш
      // «Входящий звонок» на каждое замолкание. «Звонит» — тоже нет: его шлёт
      // и приложение, до которого сервер не достучался по свежести (вкладка в
      // фоне с редкими пингами), и снятая страховка давала бы новый пуш на
      // каждый повтор приглашения, а alarm — ни одного «пропущенного».
      // «ice» — тоже нет: поздние кандидаты звонящего (после потолка сбора)
      // идут и до ответа, и снятая страховка начинала серию пушей заново.
      // Ответ страховку не снимает, а помечает «отвечен»: переподключение
      // посреди разговора шлёт приглашения снова, и собеседник без сокета
      // получал бы серию «Входящий звонок» прямо в разговоре.
      if (msg.call && msg.kind !== 'offer' && msg.kind !== 'ringing' && msg.kind !== 'ice') {
        if (msg.kind === 'accepted' || msg.kind === 'answer') this.markCallAnswered(msg.call);
        else this.sql.exec('DELETE FROM meta WHERE k=?', `callpend:${msg.call}`);
      }
      return;
    }
  }

  /** Пинговал ли сокет недавно — то есть стоит ли за ним живое приложение. */
  isFresh(ws) {
    const pinged = this.ctx.getWebSocketAutoResponseTimestamp?.(ws)?.getTime() ?? 0;
    const since = ws.deserializeAttachment()?.at ?? 0;
    return Date.now() - Math.max(pinged, since) < SOCKET_STALE_MS;
  }

  roomName() {
    const r = this.sql.exec('SELECT v FROM meta WHERE k=?', 'room_name').toArray()[0];
    return r ? r.v : null;
  }

  allReads() {
    return this.sql
      .exec('SELECT member_id, last_seen_seq FROM members WHERE last_seen_seq IS NOT NULL')
      .toArray()
      .map((r) => ({ memberId: r.member_id, seq: r.last_seen_seq }));
  }

  // Время последнего выхода из сети по участникам (для «был(а) в сети …»).
  lastSeenMap() {
    const out = {};
    for (const r of this.sql
      .exec('SELECT member_id, last_online_at FROM members WHERE last_online_at IS NOT NULL')
      .toArray()) {
      out[r.member_id] = r.last_online_at;
    }
    return out;
  }

  broadcastFrame(obj) {
    const f = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(f);
      } catch {
        /* сокет закрывается */
      }
    }
  }

  webSocketClose(ws) {
    const id = boundMember(ws);
    if (id) {
      this.sql.exec('UPDATE members SET last_online_at = ? WHERE member_id = ?', new Date().toISOString(), id);
    }
    try {
      ws.close();
    } catch {
      /* уже закрыт */
    }
    this.broadcastPresence(); // участник ушёл — обновить статус у остальных
  }

  // === Web Push устройствам, где приложение не на виду (сигнал, не транспорт) ===
  // Раньше участник с любым сокетом считался «в сети», и пуш не уходил ни на
  // одно его устройство: открытый мак глушил iPhone, а свёрнутое приложение
  // (iOS его замораживает, сокет живёт ещё долго) молчало о новых сообщениях.
  async pushOffline(item, senderMemberId, kind = 'msg') {
    // Заголовок нейтральный, без названия группы. Название лежит на сервере
    // открытым текстом и попадает в уведомление на экран блокировки — то есть
    // видно любому, кто взял телефон в руки, и известно тому, кто держит
    // сервер. «Ремонт на Пушкина» или фамилия семьи — это утечка, ради которой
    // не стоит различать группы в шторке.
    // Тег с familyId остаётся: он не осмыслен для стороннего наблюдателя, но
    // не даёт уведомлениям двух групп схлопнуться в одно.
    const familyId = this.familyIdMeta();
    const name = 'Семья';
    // Тег у каждого типа события свой: с общим тегом «задача выполнена» затирала
    // бы уведомление о новой задаче, и человек не узнал бы, что ему её поставили.
    const KIND = {
      msg: { body: 'Новое сообщение', tag: 'family-chat:' },
      task: { body: 'Новая общая задача', tag: 'family-task:' },
      'task-done': { body: 'Общая задача выполнена', tag: 'family-task-done:' },
    };
    const k = KIND[kind] || KIND.msg;
    const payload = { title: name, body: k.body, family: true, familyId, tag: k.tag + (familyId || 'all') };
    // Своему же автору — ни на одно его устройство.
    const members = this.sql
      .exec('SELECT DISTINCT member_id FROM push_subs WHERE member_id != ?', senderMemberId || '')
      .toArray();
    // TTL сутки: телефон без сети узнает о сообщении, когда сеть вернётся
    // (с часом пуш пропадал, если связи не было дольше).
    await Promise.all(members.map((m) => this.pushMember(m.member_id, payload, 86_400)));
  }

  /** Хэши устройств участника, где приложение открыто на виду: сокет живой
   *  (пинговал недавно) и не помечен «в фоне». Такому устройству пуш не нужен
   *  — входящий покажет и зазвонит само приложение. null — на виду приложение
   *  прежней версии: своего устройства оно не называет, и, как раньше, его
   *  живой сокет прикрывает все устройства участника. Иначе до своего
   *  обновления оно получало бы «Входящий звонок» поверх открытого экрана. */
  visibleDevices(memberId) {
    const out = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      if (boundMember(ws) !== memberId || !this.isFresh(ws)) continue;
      const att = ws.deserializeAttachment();
      if (att.away) continue;
      if (!att.tellsDevice) return null;
      if (att.device) out.add(att.device);
    }
    return out;
  }

  /** Подписки участника, кроме устройств с приложением на виду. Сокет, где
   *  не включали уведомления (device: null), ничьих подписок не покрывает:
   *  иначе мак без уведомлений снова глушил бы iPhone. */
  async hiddenSubs(memberId) {
    const visible = this.visibleDevices(memberId);
    if (!visible) return [];
    const out = [];
    for (const r of this.sql.exec('SELECT endpoint, sub FROM push_subs WHERE member_id=?', memberId).toArray()) {
      if (visible.size && visible.has(await sha256hex(r.endpoint))) continue;
      try {
        out.push({ endpoint: r.endpoint, sub: JSON.parse(r.sub) });
      } catch {
        this.sql.exec('DELETE FROM push_subs WHERE endpoint=?', r.endpoint); // не читается — не отправится никогда
      }
    }
    return out;
  }

  /** Пуш на каждое устройство участника, где приложение не на виду. true —
   *  хоть одно уведомление принято службой пушей. Подписку, которой служба
   *  больше не знает (404/410: удалили приложение, отозвали разрешение, iOS
   *  сняла подписку), удаляем — иначе каждый пуш стучался бы в неё вечно. */
  async pushMember(memberId, payload, ttl) {
    const subs = await this.hiddenSubs(memberId);
    const sent = await Promise.all(
      subs.map(async (s) => {
        const status = await this.sendPushTo(s.sub, payload, ttl);
        if (status === 404 || status === 410) this.sql.exec('DELETE FROM push_subs WHERE endpoint=?', s.endpoint);
        return status >= 200 && status < 300;
      }),
    );
    return sent.includes(true);
  }

  // ICE-серверы. STUN бесплатен и безлимитен. TURN (relay для сетей за
  // симметричным NAT/VPN, где P2P не пробивается), по приоритету:
  //   1) Cloudflare Realtime (секреты TURN_KEY_*; 1000 ГБ/мес, нужна подписка);
  //   2) Metered.ca (секреты METERED_DOMAIN + METERED_API_KEY; 20 ГБ/мес
  //      бесплатно, без карты);
  //   3) без секретов — только STUN (анонимный Open Relay мёртв — проверено).
  // Медиа шифруется SRTP — ретранслятор содержимого не видит.
  //
  // Без ретранслятора в ответе лежит и причина (turnError): раньше «нет
  // секретов», «Cloudflare ответил 401» и «Cloudflare недоступен» выглядели на
  // телефоне одинаково — «сервер вернул только STUN». Только статус, без
  // адреса запроса: в адресе Metered лежит ключ.
  async iceServers() {
    // Один STUN, а не два: браузер опрашивает ВСЕ сконфигурированные серверы,
    // и лишний удлиняет сбор кандидатов (предупреждение в документации
    // Nextcloud Talk; у Firefox известны зависания сбора на 12-13 секунд).
    // Google-STUN убран — Cloudflare отдаёт свой в том же ответе.
    const servers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
    let turnError = 'not-configured';
    const keyId = this.env.TURN_KEY_ID;
    const apiToken = this.env.TURN_KEY_API_TOKEN;
    if (keyId && apiToken) {
      try {
        const r = await fetch(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
            // TTL с запасом «дольше самого длинного звонка» (рекомендация
            // Cloudflare): протухшие посреди разговора креды — это отказ
            // ретранслятора ровно в момент, когда он нужен для восстановления.
            body: JSON.stringify({ ttl: 28800 }),
          },
        );
        if (r.ok) {
          const data = await r.json();
          if (data.iceServers) {
            servers.push(...orderTurn(data.iceServers));
            return { iceServers: servers };
          }
          turnError = 'cloudflare: empty';
        } else {
          turnError = `cloudflare: HTTP ${r.status}`;
        }
      } catch {
        turnError = 'cloudflare: network'; // пробуем Metered ниже
      }
    }
    const meteredDomain = this.env.METERED_DOMAIN;
    const meteredKey = this.env.METERED_API_KEY;
    if (meteredDomain && meteredKey) {
      try {
        const r = await fetch(
          `https://${meteredDomain}/api/v1/turn/credentials?apiKey=${meteredKey}`,
        );
        if (r.ok) {
          const list = await r.json();
          if (Array.isArray(list) && list.length) {
            servers.push(...list);
            return { iceServers: servers };
          }
          turnError = 'metered: empty';
        } else {
          turnError = `metered: HTTP ${r.status}`;
        }
      } catch {
        turnError = 'metered: network'; // остаёмся на STUN
      }
    }
    return { iceServers: servers, turnError };
  }

  // Пуш о входящем звонке — каждому устройству участника, где приложение не
  // на виду (закрыто, в фоне или его сокет замолчал). Серия — такт решает
  // trackPendingCall; у всех пушей серии один tag (Android заменяет карточку,
  // iOS — нет). Исход решает alarm/cancel («пропущенный» с тем же tag).
  // from — номер звонящего: имя по нему телефон подставит сам из своей базы
  // (push-sw.js), сервер имён не знает — они зашифрованы семейным ключом.
  async pushCall(toMemberId, callId, ttl = 40, fromMemberId = null) {
    return this.pushMember(toMemberId, {
      // Без названия группы: экран блокировки виден любому, кто рядом, а само
      // название хранится на сервере открытым текстом — двойная утечка ради
      // строки, которую всё равно видно уже в приложении.
      title: 'Входящий звонок',
      body: 'Откройте, чтобы ответить',
      family: true,
      familyId: this.familyIdMeta(),
      call: true,
      from: fromMemberId,
      tag: 'family-call:' + (callId || this.familyIdMeta() || 'all'),
    }, ttl); // TTL в пределах ринга (45 с): опоздавший «звонит» после его конца не нужен
  }

  // «Пропущенный звонок»: тот же tag — на Android заменяет карточку «звонит».
  async pushMissedCall(toMemberId, callId, fromMemberId = null) {
    await this.pushMember(toMemberId, {
      title: 'Пропущенный звонок',
      body: 'Откройте приложение',
      family: true,
      familyId: this.familyIdMeta(),
      missed: true,
      from: fromMemberId,
      tag: 'family-call:' + (callId || this.familyIdMeta() || 'all'),
    }, 3600);
  }

  familyIdMeta() {
    return this.sql.exec('SELECT v FROM meta WHERE k=?', 'family_id').toArray()[0]?.v || '';
  }

  // Страховка от «вечной карточки звонит»: если приложение звонящего умрёт до
  // таймаута ринга (свернул PWA — iOS убивает фон), cancel не придёт и missed
  // некому послать. Запоминаем НАЧАЛО дозвона и alarm'ом добиваем сами.
  // Заодно такт серии «Входящий звонок»: возвращает TTL пуша (с), если он
  // сейчас положен — первое приглашение или CALL_PUSH_EVERY_MS с прошлого, —
  // иначе 0. Отметку ставим сразу, до отправки: следующий повтор приглашения
  // придёт раньше, чем служба пушей ответит.
  trackPendingCall(toMemberId, callId, fromMemberId = null) {
    if (!callId) return 0;
    const k = `callpend:${callId}`;
    const now = Date.now();
    this.ctx.waitUntil(this.ctx.storage.setAlarm(now + CALL_PENDING_TTL_MS + 3000));
    const row = this.sql.exec('SELECT v FROM meta WHERE k=?', k).toArray()[0];
    let p = null;
    try {
      p = row ? JSON.parse(row.v) : null;
    } catch {
      return 0; // битая запись — серию не начинаем; alarm её подчистит
    }
    if (p?.answered) return 0; // приглашение переподключения, а не дозвон
    if (!p) {
      this.sql.exec('INSERT INTO meta (k, v) VALUES (?, ?)', k, JSON.stringify({ to: toMemberId, from: fromMemberId, at: now, lastPush: now }));
      return 40;
    }
    const age = now - (p.at || now);
    if (age > CALL_PUSH_UNTIL_MS || now - (p.lastPush ?? p.at ?? 0) < CALL_PUSH_EVERY_MS) return 0;
    this.sql.exec('UPDATE meta SET v=? WHERE k=?', JSON.stringify({ ...p, lastPush: now }), k);
    // Повтор нужен сейчас или никогда — и не дольше конца дозвона: опоздавший
    // «звонит» лёг бы поверх «пропущенного».
    return Math.max(1, Math.min(10, Math.floor((CALL_PENDING_TTL_MS - 2000 - age) / 1000)));
  }

  async alarm() {
    const rows = this.sql.exec("SELECT k, v FROM meta WHERE k LIKE 'callpend:%'").toArray();
    let nextInMs = null;
    for (const r of rows) {
      let p;
      try {
        p = JSON.parse(r.v);
      } catch {
        this.sql.exec('DELETE FROM meta WHERE k=?', r.k);
        continue;
      }
      const age = Date.now() - (p.at || 0);
      if (p.answered) continue; // разговор, а не дозвон — «пропущенного» нет
      if (age >= CALL_PENDING_TTL_MS) {
        this.sql.exec('DELETE FROM meta WHERE k=?', r.k);
        await this.pushMissedCall(p.to, r.k.slice('callpend:'.length), p.from ?? null);
      } else {
        const rem = CALL_PENDING_TTL_MS - age;
        nextInMs = nextInMs == null ? rem : Math.min(nextInMs, rem);
      }
    }
    // Ещё не протухшие дозвоны (перекрывающиеся звонки) — перевзводим будильник.
    if (nextInMs != null) await this.ctx.storage.setAlarm(Date.now() + nextInMs + 1000);
  }

  /** Пуш одной подписке. Возвращает HTTP-статус службы пушей (201 — принято,
   *  404/410 — подписки больше нет) или 0, если до службы не дошло. */
  async sendPushTo(sub, payload, ttl) {
    const vapid = {
      publicKey: this.env.VAPID_PUBLIC,
      privateKey: this.env.VAPID_PRIVATE,
      subject: this.env.VAPID_SUBJECT || 'mailto:noreply@life-hub.app',
    };
    if (!vapid.privateKey) return 0;
    try {
      const { endpoint, headers, body } = await buildPushRequest({
        subscription: sub,
        payload: JSON.stringify(payload),
        vapid,
        ttl,
        urgency: 'high',
      });
      const r = await fetch(endpoint, { method: 'POST', headers, body });
      return r.status;
    } catch {
      return 0; // подписка не собралась или сеть — попробуем на следующем пуше
    }
  }

  /** Дозвону с этим callId ушёл пуш — отметка в записи страховки (callpend). */
  markCallPushed(callId) {
    const k = `callpend:${callId}`;
    const row = this.sql.exec('SELECT v FROM meta WHERE k=?', k).toArray()[0];
    if (!row) return; // страховку уже сняли: звонок кончился
    try {
      const p = JSON.parse(row.v);
      if (p.answered) return; // ответили, пока служба пушей отвечала
      this.sql.exec('UPDATE meta SET v=? WHERE k=?', JSON.stringify({ ...p, pushed: true }), k);
    } catch {
      /* битая запись — без отметки повторы просто не скажут «звонит» */
    }
  }

  /** Трубку сняли: запись страховки остаётся пометкой на весь разговор —
   *  приглашения переподключения не звонят пушами, alarm «пропущенный» не шлёт.
   *  Есть и у звонка, дошедшего до живого приложения (записи до ответа не было). */
  markCallAnswered(callId) {
    for (const r of this.sql.exec("SELECT k, v FROM meta WHERE k LIKE 'callpend:%'").toArray()) {
      try {
        const p = JSON.parse(r.v);
        if (p.answered && Date.now() - p.at >= CALL_ANSWERED_KEEP_MS) this.sql.exec('DELETE FROM meta WHERE k=?', r.k);
      } catch {
        /* битую запись разберёт alarm */
      }
    }
    this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', `callpend:${callId}`, JSON.stringify({ answered: true, at: Date.now() }));
  }

  callPushed(callId) {
    return Boolean(this.pendingOf(callId)?.pushed);
  }

  /** Запись страховки дозвона (callpend) или null. */
  pendingOf(callId) {
    const row = callId ? this.sql.exec('SELECT v FROM meta WHERE k=?', `callpend:${callId}`).toArray()[0] : null;
    try {
      return row ? JSON.parse(row.v) : null;
    } catch {
      return null;
    }
  }

  /** «У собеседника звонит» — звонящему, от имени собеседника. */
  sendRinging(ws, caller, callee, callId) {
    try {
      ws.send(JSON.stringify({ type: 'signal', from: callee, to: caller, call: callId, kind: 'ringing', data: null }));
    } catch {
      /* сокет звонящего закрывается — повтор приглашения спросит снова */
    }
  }

  prune() {
    const cutoff = new Date(Date.now() - MSG_RETENTION_DAYS * 86400_000).toISOString();
    this.sql.exec('DELETE FROM items WHERE channel=? AND created_at < ?', 'msg', cutoff);
    // сверх лимита по количеству — оставить только последние MSG_RETENTION_MAX
    const total = this.sql.exec("SELECT COUNT(*) AS c FROM items WHERE channel='msg'").toArray()[0].c;
    if (total > MSG_RETENTION_MAX) {
      this.sql.exec(
        "DELETE FROM items WHERE channel='msg' AND seq NOT IN (SELECT seq FROM items WHERE channel='msg' ORDER BY seq DESC LIMIT ?)",
        MSG_RETENTION_MAX,
      );
    }
  }
}

/**
 * Порядок TURN-адресов решает, дозвонится ли человек с мобильного интернета.
 * Логика повторяет src/lib/family/callTuning.ts (orderTurnUrls) — там же
 * подробное обоснование и тесты. Дублируется намеренно: воркер собирается
 * отдельно от приложения и импортировать из src не может.
 */
function orderTurn(ice) {
  const list = Array.isArray(ice) ? ice : [ice];
  return list.map((s) => {
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter(
      (u) => typeof u === 'string' && !/:53(\?|$)/.test(u),
    );
    // Запасные порты Cloudflare (443/udp, 80/tcp) — см. orderTurnUrls.
    for (const u of [...urls]) {
      const m = /^turn:(turn\.cloudflare\.com):3478\?transport=(udp|tcp)$/.exec(u);
      if (!m) continue;
      const alt = `turn:${m[1]}:${m[2] === 'udp' ? 443 : 80}?transport=${m[2]}`;
      if (!urls.includes(alt)) urls.push(alt);
    }
    const rank = (u) => {
      if (u.startsWith('turns:') && u.includes(':443')) return 0;
      if (u.startsWith('turns:')) return 1;
      if (u.startsWith('turn:') && u.includes('udp')) return 2;
      if (u.startsWith('turn:')) return 3;
      return 4;
    };
    const ordered = [...urls].sort((a, b) => rank(a) - rank(b));
    if (!ordered.some((u) => u.startsWith('turns:') && u.includes(':443'))) {
      const anyTls = ordered.find((u) => u.startsWith('turns:'));
      if (anyTls) ordered.unshift(anyTls.replace(/:\d+/, ':443'));
    }
    return { ...s, urls: ordered };
  });
}
