// Движок семейного чата: WebSocket поверх надёжного хранилища (DO).
// Источник истины — сервер (монотонный seq). WS лишь ускоряет: при любом
// разрыве на (ре)коннекте hello{lastSeq} → backfill добирает всё без дыр.
// Исходящие копятся в outbox (pending) и переотправляются при готовности.
//
// МНОГОГРУППОВОСТЬ: на каждую семью (familyId) — свой экземпляр FamilyEngine
// (своё соединение, курсор, presence, reads). Реестр engines держит их все
// живыми одновременно — две группы синкаются и шлют пуши параллельно.

import { db } from '../../db/db';
import { noteUndecrypted } from './undecrypted';
import { decryptBatch } from './decryptBatch';
import type { FamilyConfig, FamilyMessage, FamilySystemEvent, FamilyTask, FamilyMember } from '../../db/types';
import { getPushSubscription, pushEndpoint } from '../push';
import { getFamilyConfig, patchFamilyConfig, listFamilyConfigs, markPair } from './familyState';
import { assembleFile, splitDataUrl } from './fileTransfer';
import { PRESET_COLORS } from '../colors';
import { systemEventText } from './systemMessage';
import { confirmTask, contentDiffers, mergeTask, unsentAt } from './taskMerge';
import { t } from '../i18n';
import { importBoxPrivate, importBoxPublic, openFrom, sha256hex } from '../crypto';
import {
  WORKER_URL,
  adoptSealedKey,
  encFamily,
  publishBoxPub,
  recoverAccess,
  registerMember,
} from './familyKeys';
import { reconnectDelay } from './reconnectDelay';
import { enqueueSignal, freshSignals, type QueuedSignal } from './signalQueue';

import { WORKER_WS_URL as WS_URL } from '../workerUrl';
import { hasConsent } from '../consent';
const PING_MS = 25_000;
// Срок ответа на проверочный пинг при возврате в приложение (см. probe).
const PROBE_MS = 5_000;

/** Запрос при подключении не висит дольше 10 с. Пока он висит, connect()
 *  закрыт для повторов — на заглохшей сети это минута без связи, а значит и
 *  без звонков. Старый Safari без AbortSignal.timeout живёт как раньше. */
export function connectDeadline(): { signal?: AbortSignal } {
  return typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(10_000) } : {};
}
// Сколько после моей правки общего дела чужая версия с прежним значением — ещё
// разминувшаяся с ней в пути, а не решение другого вернуть как было.
// ponytail: на глаз — кадр туда и обратно по плохой связи; точно сказало бы
// только время правки каждого поля в самой записи, а это новый формат обмена.
const OVERLAP_MS = 10_000;
// Сколько символов dataURL безопасно уходит одним WS-фреймом. Лимит фрейма —
// 1 МиБ, а полезная нагрузка раздувается шифрованием и JSON примерно в 1,33
// раза; 600 КиБ символов оставляют запас.
const SINGLE_FRAME_LIMIT = 600 * 1024;

type ConnState = 'offline' | 'connecting' | 'online';
// 'key' — личный конверт с новым ключом группы после исключения участника.
// Единственный канал, который НЕ зашифрован общим ключом: в этом весь смысл.
type Channel = 'msg' | 'task' | 'member' | 'key';

// Сигнал звонка (WebRTC): эфемерный, проходит через WS, в БД не пишется.
// 'accepted' — «трубку сняли», уходит по нажатию, раньше ответа.
export type SignalKind = 'offer' | 'answer' | 'ice' | 'decline' | 'hangup' | 'busy' | 'cancel' | 'accepted' | 'ringing';
export interface SignalFrame {
  from: string | null;
  to: string | null;
  call: string | null;
  kind: SignalKind;
  data: string | null; // шифротекст SDP/ICE (семейный ключ)
}
type RawItem = { seq: number; channel: Channel; itemId: string; senderMemberId: string | null; createdAt: string; ciphertext: string };

function stripMeta<T extends { id: string; seq: number; familyId?: string; pendingNotify?: unknown; unsent?: unknown; deletedHere?: unknown }>(row: T) {
  const { id, seq, familyId, pendingNotify, unsent, deletedHere, ...rest } = row;
  void id;
  void seq;
  void familyId;
  void pendingNotify; // локальные пометки доставки, чужим устройствам они не нужны
  void unsent;
  void deletedHere;
  return rest;
}

/** E2E-payload сообщения из строки Dexie — отправляющий конец провода. */
export function msgPayload(m: FamilyMessage): object {
  // Удалённое «у всех» — без содержимого: иначе текст, фото и цитата так и
  // лежали бы на сервере и у каждого участника, только спрятанные.
  if (m.deletedAt) return { text: '', deletedAt: m.deletedAt };
  return {
    text: m.text,
    deletedAt: m.deletedAt ?? null,
    image: m.image ?? null,
    audio: m.audio ?? null,
    audioDur: m.audioDur,
    system: m.system ?? false,
    sys: m.sys ?? null,
    replyTo: m.replyTo ?? null,
    reaction: m.reaction ?? null,
    editedAt: m.editedAt ?? null,
    file: m.file ?? null,
    fileChunk: m.fileChunk ?? null,
    // fileData сюда сознательно НЕ входит: манифест едет лёгким сообщением,
    // содержимое — отдельными чанками, каждый по себе укладывается в 1 МиБ.
  };
}

/** Когда сообщение последний раз правили; '' — не трогали. Удаление «у всех»
 *  окончательно: оно новее любой правки, когда бы ту ни сделали. */
function changedAt(m: { editedAt?: unknown; deletedAt?: unknown }): string {
  if (m.deletedAt) return '~'; // в строках — после любой даты
  return typeof m.editedAt === 'string' ? m.editedAt : '';
}

/** Строка Dexie из расшифрованного payload — принимающий конец провода.
 *  Жёсткий белый список полей: незнакомое поле от нового клиента молча
 *  отбрасывается (поэтому у типизированных сообщений text всегда заполнен).
 *  localFileData — своё собранное содержимое файла: put() заменяет строку
 *  целиком, и echo собственного манифеста иначе стёрло бы его в гонке с ack. */
function inlineOnly(v: unknown, re: RegExp): string | null {
  return typeof v === 'string' && re.test(v) ? v : null;
}

/** Файл чата из кусков — только data:. Куски шлёт любой держатель ключа
 *  группы, а файл уходит в <audio src> (длинное голосовое) и в ссылку
 *  скачивания: внешний адрес загрузился бы сам, javascript: исполнился бы в
 *  приложении. Отдельно от assembleFile: её зовут и свои вложения заметок и
 *  задач, у которых куски не обязаны быть data:. */
export function assembleChatFile(chunks: { idx: number; data: string }[], total: number): string | undefined {
  const out = assembleFile(chunks, total);
  return out !== undefined && /^data:/i.test(out) ? out : undefined;
}

/** Цвет участника или общей задачи — только hex, как его ставит приложение.
 *  Он уходит в style.background, а 'url(https://…)' — законное значение
 *  background: трекинг-пиксель от любого, у кого есть ключ группы. */
export function hexColor(v: unknown): string | null {
  return typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : null;
}

export function msgRowFromWire(
  familyId: string,
  it: { itemId: string; seq: number; senderMemberId: string | null; createdAt: string },
  p: Record<string, unknown>,
  localFileData: string | null,
): FamilyMessage {
  return {
    clientMsgId: it.itemId,
    familyId,
    seq: it.seq,
    senderMemberId: it.senderMemberId ?? '',
    createdAt: it.createdAt,
    text: String(p.text ?? ''),
    // Только встроенные data: — так их шлёт приложение. Адрес снаружи
    // (https://…) телефон получателя запросил бы сам при показе: трекинг-
    // пиксель с отметкой о прочтении от любого, у кого есть ключ группы.
    image: inlineOnly(p.image, /^data:image\//i),
    audio: inlineOnly(p.audio, /^data:audio\//i),
    audioDur: typeof p.audioDur === 'number' ? p.audioDur : undefined,
    system: Boolean(p.system),
    sys: (p.sys as FamilyMessage['sys']) ?? null,
    replyTo: (p.replyTo as FamilyMessage['replyTo']) ?? null,
    reaction: (p.reaction as FamilyMessage['reaction']) ?? null,
    editedAt: (p.editedAt as string | null) ?? null,
    status: 'acked',
    deletedAt: (p.deletedAt as string | null) ?? null,
    file: (p.file as FamilyMessage['file']) ?? null,
    fileChunk: (p.fileChunk as FamilyMessage['fileChunk']) ?? null,
    fileData: p.deletedAt ? null : localFileData,
  };
}

// === Один экземпляр на семью ===
class FamilyEngine {
  readonly familyId: string;
  private ws: WebSocket | null = null;
  private state: ConnState = 'offline';
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  // Сколько попыток подряд не дали соединения. Держит паузу между ними —
  // см. reconnectDelay. Обнуляется, как только сервер сказал ready.
  private reconnectAttempt = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  // Бросить текущий сокет как мёртвый и сразу начать новый. Событие закрытия
  // у мёртвого соединения может прийти очень нескоро — его не ждём.
  private dropSocket: (() => void) | null = null;
  // Ждём ли ответ на последний пинг. Признак «замороженного» сокета: он
  // OPEN, отправка не падает, но собеседника на том конце уже нет.
  private awaitingPong = false;
  private connecting = false; // фаза fetch-ticket (ws ещё null) — guard от гонки
  private wantConnected = false;

  // Курсор lastSeq: держим в памяти, пишем в db.family с дебаунсом — иначе
  // запись на КАЖДЫЙ item бэкфилла дёргает useLiveQuery-подписчиков (фриз).
  private maxSeqSeen = 0;
  private seqFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private restarts = 0; // прочитанное до перезапуска (pauseForRestore) курсор не двигает

  private onlineIds: string[] = [];
  private reads: Record<string, number> = {};
  private lastReadSeqMem = 0;

  // Очередь неотправленных сообщений этого соединения уже ушла: новое можно
  // слать сразу. До того оно ждёт в очереди (см. trySendFrame, resendOutbox).
  private outboxSent = false;
  private outboxMore = false; // пока очередь уходила, добавилось ещё

  // Правки общих дел, ушедшие в сокет и ещё не вернувшиеся эхом: шифротекст →
  // дело. По шифротексту (он всякий раз новый) эхо отличается от чужой версии.
  private tasksInFlight = new Map<string, string>();
  // Какими были поля дел до моих правок, подтверждённых в этом соединении, и
  // когда их подтвердили, — см. OVERLAP_MS.
  private replaced = new Map<string, number>();

  // Пришедшее применяется строго по очереди, и общие дела уходят только после
  // истории этого соединения — см. resendOutbox.
  private applied: Promise<void> = Promise.resolve();
  private historyApplied = false;

  private itemBuf: RawItem[] = [];
  private itemFlush: ReturnType<typeof setTimeout> | null = null;

  private connListeners = new Set<(s: ConnState) => void>();
  private presenceListeners = new Set<(ids: string[]) => void>();
  private readsListeners = new Set<(r: Record<string, number>) => void>();
  private signalListeners = new Set<(f: SignalFrame) => void>();
  private signalQueue: QueuedSignal[] = []; // сигналы звонка, ждущие сокета
  private typingListeners = new Set<(memberId: string) => void>();
  private lastTypingSentAt = 0; // троттл исходящего «печатает…»
  private lastSeen: Record<string, string> = {}; // memberId → ISO последнего выхода из сети
  private lastSeenListeners = new Set<(m: Record<string, string>) => void>();

  constructor(familyId: string) {
    this.familyId = familyId;
  }

  private cfg() {
    return getFamilyConfig(this.familyId);
  }

  // --- подписки/геттеры ---
  connectionState(): ConnState {
    return this.state;
  }
  subscribeConnection(fn: (s: ConnState) => void): () => void {
    this.connListeners.add(fn);
    fn(this.state);
    return () => this.connListeners.delete(fn);
  }
  /** Чем кончилась попытка подключения: true — на связи, false — не вышло.
   *  Идущую попытку дожидаемся, а не судим по состоянию на эту секунду:
   *  «подключение…» после возврата в приложение — ещё не «нет связи». */
  connectionSettled(): Promise<boolean> {
    return new Promise((resolve) => {
      const l = (s: ConnState) => {
        if (s === 'connecting') return;
        this.connListeners.delete(l);
        resolve(s === 'online');
      };
      if (this.state === 'connecting') this.connListeners.add(l);
      else l(this.state);
    });
  }
  onlineMembers(): string[] {
    return this.onlineIds;
  }
  subscribePresence(fn: (ids: string[]) => void): () => void {
    this.presenceListeners.add(fn);
    fn(this.onlineIds);
    return () => this.presenceListeners.delete(fn);
  }
  subscribeReads(fn: (r: Record<string, number>) => void): () => void {
    this.readsListeners.add(fn);
    fn(this.reads);
    return () => this.readsListeners.delete(fn);
  }
  subscribeSignals(fn: (f: SignalFrame) => void): () => void {
    this.signalListeners.add(fn);
    return () => this.signalListeners.delete(fn);
  }
  subscribeTyping(fn: (memberId: string) => void): () => void {
    this.typingListeners.add(fn);
    return () => this.typingListeners.delete(fn);
  }
  /** «Печатает…»: эфемерный броадкаст, троттл 2.5 с. Не буферится — если WS
   *  закрыт, просто молчим (индикатор не стоит реконнекта). */
  sendTyping(): void {
    const now = Date.now();
    if (now - this.lastTypingSentAt < 2500) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.lastTypingSentAt = now;
    this.ws.send('{"type":"typing"}');
  }
  subscribeLastSeen(fn: (m: Record<string, string>) => void): () => void {
    this.lastSeenListeners.add(fn);
    fn(this.lastSeen);
    return () => this.lastSeenListeners.delete(fn);
  }
  /** Отправить сигнал звонка адресату (to = memberId). */
  sendSignal(frame: { to: string; call: string; kind: SignalKind; data: string | null }): void {
    if (this.trySendFrame({ type: 'signal', ...frame })) return;
    // Сокет переподключается — кадр ждёт его в очереди (signalQueue.ts).
    this.signalQueue = enqueueSignal(this.signalQueue, frame, Date.now());
    void this.connect();
  }

  /** Отдать накопленные сигналы звонка — на ready, первыми, до переписки. */
  private flushSignals() {
    const pending = freshSignals(this.signalQueue, Date.now());
    this.signalQueue = [];
    for (const f of pending) {
      if (!this.trySendFrame({ type: 'signal', ...f })) {
        this.signalQueue = enqueueSignal(this.signalQueue, f, Date.now());
      }
    }
  }

  private setState(s: ConnState) {
    if (s === this.state) return;
    this.state = s;
    this.connListeners.forEach((l) => l(s));
  }
  private setPresence(ids: string[]) {
    this.onlineIds = ids;
    this.presenceListeners.forEach((l) => l(ids));
  }
  private setLastSeen(map: unknown) {
    if (!map || typeof map !== 'object') return;
    this.lastSeen = { ...this.lastSeen, ...(map as Record<string, string>) };
    this.lastSeenListeners.forEach((l) => l(this.lastSeen));
  }
  private notifyReads() {
    this.readsListeners.forEach((l) => l(this.reads));
  }
  private setReadFor(memberId: string, seq: number) {
    if ((this.reads[memberId] ?? 0) >= seq) return;
    this.reads = { ...this.reads, [memberId]: seq };
    this.notifyReads();
  }
  private setAllReads(arr: { memberId: string; seq: number }[]) {
    const next = { ...this.reads };
    let changed = false;
    for (const r of arr) {
      if ((next[r.memberId] ?? 0) < r.seq) {
        next[r.memberId] = r.seq;
        changed = true;
      }
    }
    if (changed) {
      this.reads = next;
      this.notifyReads();
    }
  }

  /** Heartbeat с проверкой ответа.
   *
   *  Мобильная сеть умеет «замораживать» соединение: сокет остаётся в
   *  состоянии OPEN, отправка не падает, а на том конце уже никого нет.
   *  Раньше мы в такой сокет исправно слали пинги и считали связь живой —
   *  сообщения молча не доходили, пока человек сам не перезапустит
   *  приложение. Теперь: нет ответа к следующему пингу — рвём соединение
   *  сами, и обычный механизм переподключения поднимает рабочее. */
  private startPing(sock: WebSocket) {
    this.stopPing();
    this.awaitingPong = false;
    this.pingTimer = setInterval(() => {
      if (sock.readyState !== WebSocket.OPEN) return;
      if (this.probeTimer) return; // пинг пробы ещё в пути — его судит проба
      if (this.awaitingPong) {
        // Предыдущий пинг остался без ответа — соединение мёртвое.
        this.dropSocket?.();
        return;
      }
      this.awaitingPong = true;
      sock.send('{"t":"ping"}');
    }, PING_MS);
  }

  /** «Жив ли сокет» — прямо сейчас, не дожидаясь сторожа. OPEN ещё не
   *  значит живой: после фона iOS или смены сети он молча мёртв, а сторож
   *  заметит это через 25–50 с — дольше, чем звонит входящий, и всё, что
   *  ушло в такой сокет (ответ на звонок), пропадает. Зовётся из connect():
   *  возврат в приложение, появление сети, начало звонка. */
  private probe(sock: WebSocket) {
    if (this.probeTimer) return;
    this.awaitingPong = true;
    try {
      sock.send('{"t":"ping"}');
    } catch {
      /* уже закрывается — новое поднимет обработчик закрытия */
    }
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      if (this.ws !== sock || !this.awaitingPong) return;
      this.dropSocket?.();
      void this.connect(); // сразу, без паузы переподключения: идёт звонок или возврат в приложение
    }, PROBE_MS);
  }
  private stopPing() {
    this.awaitingPong = false;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
  }

  // Попытка забрать свой ключ с сервера — не чаще раза в минуту: пачки идут
  // потоком, и без ограничения одна испорченная история устроила бы шквал
  // запросов. Возвращает true, если ключ действительно сменился.
  private lastKeyRecoverAt = 0;
  private async tryRecoverKey(): Promise<FamilyConfig | null> {
    const now = Date.now();
    if (now - this.lastKeyRecoverAt < 60_000) return null;
    this.lastKeyRecoverAt = now;
    try {
      return (await recoverAccess(this.familyId, connectDeadline())) ? ((await this.cfg()) ?? null) : null;
    } catch {
      return null; // офлайн — попробуем на следующей пачке
    }
  }

  private bumpSeq(seq: number) {
    if (seq > this.maxSeqSeen) this.maxSeqSeen = seq;
    if (this.seqFlushTimer) return;
    const from = this.restarts;
    this.seqFlushTimer = setTimeout(() => {
      this.seqFlushTimer = null;
      void this.cfg().then((c) => {
        if (c && from === this.restarts && this.maxSeqSeen > c.lastSeq) void patchFamilyConfig(this.familyId, { lastSeq: this.maxSeqSeen });
      });
    }, 600);
  }

  private apply(items: RawItem[], live = false): Promise<void> {
    const from = this.restarts;
    const run = async () => {
      const c = await this.cfg();
      if (!c) return;
      await this.applyBatch(c, items, live);
      const maxSeq = items.reduce((mx, i) => Math.max(mx, i.seq), c.lastSeq);
      if (from === this.restarts && maxSeq > c.lastSeq) this.bumpSeq(maxSeq);
    };
    // Базу на телефоне изредка срывает на одной записи — пробуем ещё раз. Иначе
    // следующая пачка увела бы курсор мимо сорванной, а правки дел ждали бы
    // нового подключения.
    const twice = () => run().catch(run);
    return (this.applied = this.applied.then(twice, twice));
  }

  // Пакетное применение бэкфилла И живого потока: расшифровка ВНЕ транзакции,
  // запись — в ОДНОЙ транзакции (один wake useLiveQuery вместо сотен).
  // live=true — сообщения пришли в реальном времени (не бэкфилл истории):
  // чужой видимый текст/фото/голос дёргает слушателей звука уведомления.
  private async applyBatch(c: FamilyConfig, items: RawItem[], live = false) {
    // Конверт с новым ключом разбираем ДО остального: он приходит в том же
    // потоке, что и сообщения, зашифрованные уже новой эпохой. Возьмись мы за
    // них раньше — расшифровать было бы нечем, и пачка ушла бы в мусор.
    const mine = items.filter((it) => it.channel === 'key' && it.itemId === c.selfMemberId);
    for (const it of mine) {
      if (await adoptSealedKey(this.familyId, it.ciphertext)) {
        c = (await this.cfg()) ?? c; // конфиг переписан: дальше работаем новым ключом
      }
    }
    // Записи канала ключей уже разобраны выше — остальное расшифровываем
    // пачкой, с одной попыткой забрать свой ключ, если он сменился.
    const batch = await decryptBatch(
      c,
      items.filter((it) => it.channel !== 'key'),
      () => this.tryRecoverKey(),
    );
    const decoded = batch.decoded;
    c = batch.config;
    // Что не поддалось и после обновления ключа — считаем и показываем в чате
    // строкой: честнее пустоты, за которой не видно даже факта потери.
    noteUndecrypted(this.familyId, batch.failed.filter((it) => it.channel === 'msg').length);
    // fileId'ы, которых коснулась эта пачка (пришёл чанк или манифест) — после
    // транзакции по каждому пробуем собрать файл заново.
    const touchedFileIds = new Set<string>();
    // Сообщения, которых на устройстве ещё не было, — только о них звук.
    // Правка и удаление старого приходят той же записью с новым seq, и
    // раньше звенели, как новое сообщение.
    const fresh = new Set<string>();
    // Дела, где после сведения осталось своё, ещё не дошедшее до сервера.
    const unsentTasks = new Set<string>();
    const kept: FamilyTask[] = []; // удалил этот телефон, а чужая правка их вернула
    const replaced: ReplacedEdit[] = []; // моя правка уступила чужой
    await db.transaction('rw', db.familyMessages, db.familyTasks, db.familyMembers, async () => {
      for (const { it, p } of decoded) {
        if (it.channel === 'msg') {
          const local = await db.familyMessages.get(it.itemId);
          // Версия — verSeq у правленого, иначе seq.
          const ver = local?.verSeq ?? local?.seq;
          if (local && ver != null && it.seq <= ver) continue;
          // Здесь лежит своя правка или удаление новее пришедшей версии — это
          // эхо прежней. Берём из него только место в ленте, правка ещё уйдёт.
          if (local?.status === 'pending' && changedAt(local) > changedAt(p)) {
            await db.familyMessages.update(it.itemId, local.seq == null ? { seq: it.seq } : { verSeq: it.seq });
            continue;
          }
          if (!local) fresh.add(it.itemId);
          const row = msgRowFromWire(this.familyId, it, p, local?.fileData ?? null);
          // Правка уже показанного сообщения остаётся на его месте: сервер
          // выдаёт ей новый seq, и раньше она уезжала в конец ленты, снова
          // считалась непрочитанной и становилась последней в списке чатов.
          // Место — прежний seq, версия — verSeq.
          if (local?.seq != null) {
            row.seq = local.seq;
            row.verSeq = it.seq;
          }
          if (row.file) touchedFileIds.add(row.file.fileId);
          if (row.fileChunk) touchedFileIds.add(row.fileChunk.fileId);
          await db.familyMessages.put(row);
        } else if (it.channel === 'task') {
          const local = await db.familyTasks.get(it.itemId);
          const echo = this.tasksInFlight.delete(it.ciphertext);
          if (local && it.seq <= local.seq) continue;
          // Следом едет ещё одна моя отправка — сверимся по её эху. Раньше
          // нельзя: чужая версия между ними сняла бы правку, которая в пути.
          if (echo && local?.seq === 0 && this.isTaskInFlight(it.itemId)) continue;
          // unsent в чужой записи — след версии, которая не умела его вырезать
          // (откат приложения): здесь он описывал бы не мои правки. deletedHere —
          // тоже только своё: пометку несём, пока дело удалено.
          let row: FamilyTask = { ...(p as unknown as FamilyTask), color: hexColor(p.color), id: it.itemId, familyId: this.familyId, seq: it.seq, unsent: undefined, deletedHere: local?.deletedAt ? local.deletedHere : undefined };
          // Одно «выполнено» или перенос — не то, ради чего дело остаётся: если
          // они разминулись с удалением, тот телефон удалит дело снова сам.
          // Прежняя версия (1.111.2) не удалит — дело вернётся без подсказки.
          const changed = local?.deletedAt && local.deletedHere && it.senderMemberId !== c.selfMemberId && contentDiffers(local, row);
          const key = (f: string, v: unknown) => JSON.stringify([it.itemId, f, v ?? null]);
          if (local && echo) {
            row = confirmTask(local, row, it.createdAt);
            for (const [f, u] of Object.entries(local.unsent ?? {})) for (const v of u!.own ? [u!.was, ...u!.own] : []) this.replaced.set(key(f, v), Date.now());
          } else if (local?.seq === 0 && local.unsent) {
            const self = it.senderMemberId === c.selfMemberId;
            const merged = mergeTask(local, row, {
              at: it.createdAt,
              self,
              inFlight: this.isTaskInFlight(it.itemId),
              replaced: (f, v) => Date.now() - (this.replaced.get(key(f, v)) ?? 0) < OVERLAP_MS,
            });
            row = merged.row;
            if (merged.lost && !self) replaced.push({ id: row.id, title: row.title, mine: merged.lost });
          }
          if (row.unsent) unsentTasks.add(row.id);
          if (changed && !row.deletedAt) kept.push(row);
          await db.familyTasks.put(row);
        } else if (it.channel === 'member') {
          const local = await db.familyMembers.get(it.itemId);
          if (!local || it.seq > local.seq) await db.familyMembers.put({ ...(p as unknown as FamilyMember), color: hexColor(p.color) ?? PRESET_COLORS[0], id: it.itemId, familyId: this.familyId, seq: it.seq });
        }
      }
    });
    for (const task of kept) taskKeptListeners.forEach((l) => l(this.familyId, task.id, task.title));
    if (replaced.length) taskReplacedListeners.forEach((l) => l(this.familyId, replaced));
    // На живой связи своё остаётся, когда чужая правка разминулась с моей в пути:
    // на сервере лежит моя версия, без неё. Шлём сведённую — но не раньше, чем
    // вернётся эхо последней отправки. Историю подключения досылает resendOutbox.
    if (live) {
      for (const id of unsentTasks) if (!this.isTaskInFlight(id)) await this.sendTask(id);
    }
    // Сборка ВНЕ транзакции: и бэкфилл, и живой поток проходят здесь — только
    // это место пишет fileData собранного файла в манифест.
    for (const fileId of touchedFileIds) await this.assembleIfPossible(fileId);
    if (
      live &&
      decoded.some(
        ({ it, p }) =>
          it.channel === 'msg' &&
          fresh.has(it.itemId) &&
          it.senderMemberId &&
          it.senderMemberId !== c.selfMemberId &&
          !p.system &&
          !p.reaction &&
          !p.deletedAt &&
          !p.fileChunk, // кусок файла — служебная запись, звук уведомления не нужен
      )
    ) {
      incomingListeners.forEach((l) => l(this.familyId));
    }
  }

  /** Пробует собрать файл по fileId из уже сохранённых в db чанков и манифеста.
   *  undefined от assembleFile — нормальное состояние: либо ещё не все чанки
   *  доехали, либо (для старой истории) часть уже вытеснена ретеншном сервера. */
  private async assembleIfPossible(fileId: string): Promise<void> {
    const manifest = await db.familyMessages
      .where('familyId')
      .equals(this.familyId)
      .filter((m) => m.file?.fileId === fileId)
      .first();
    if (!manifest?.file || manifest.fileData) return;
    const chunkRows = await db.familyMessages
      .where('familyId')
      .equals(this.familyId)
      .filter((m) => m.fileChunk?.fileId === fileId)
      .toArray();
    const assembled = assembleChatFile(
      chunkRows.map((r) => ({ idx: r.fileChunk!.idx, data: r.fileChunk!.data })),
      manifest.file.chunksTotal,
    );
    if (assembled !== undefined) await db.familyMessages.update(manifest.clientMsgId, { fileData: assembled });
  }

  // Микро-очередь живых item: пачка за 50мс применяется одной транзакцией.
  private queueItem(m: RawItem) {
    this.itemBuf.push(m);
    if (this.itemFlush) return;
    this.itemFlush = setTimeout(() => {
      this.itemFlush = null;
      const batch = this.itemBuf;
      this.itemBuf = [];
      void this.apply(batch, true);
    }, 50);
  }

  /** Неотправленные сообщения — в порядке, в каком их написали: сервер нумерует
   *  по приходу, и этот порядок останется у всех навсегда. База отдаёт строки по
   *  ключу, а ключ случайный. Написанное, пока очередь уходит, встаёт в её хвост. */
  private async resendMessages(sock: WebSocket, c: FamilyConfig) {
    const done = new Set<string>();
    do {
      this.outboxMore = false;
      const pending = await db.familyMessages
        .where('familyId')
        .equals(this.familyId)
        .filter((m) => m.status === 'pending')
        .toArray();
      pending.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
      for (const m of pending) {
        const version = `${m.clientMsgId} ${m.editedAt} ${m.deletedAt}`;
        if (done.has(version)) continue;
        done.add(version);
        const ciphertext = await encFamily(c, msgPayload(m));
        if (this.ws !== sock) return;
        sock.send(JSON.stringify({
          type: 'send',
          channel: 'msg',
          clientMsgId: m.clientMsgId,
          senderMemberId: m.senderMemberId,
          createdAt: m.createdAt,
          edit: true, // при реконнекте могут быть правки/удаления — пропускаем дедуп
          silent: (m.system ?? false) || Boolean(m.reaction) || Boolean(m.fileChunk),
          ciphertext,
        }));
      }
    } while (this.outboxMore);
  }

  private isTaskInFlight(id: string): boolean {
    return [...this.tasksInFlight.values()].includes(id);
  }

  /** Отправить дело как есть в базе. Отметку «выполнена», не подтверждённую
   *  сервером, помечаем снова — иначе она доедет молча. Флаг снимет эхо записи
   *  (applyBatch), а не сама отправка: сокет бывает мёртвым, оставаясь открытым. */
  private async sendTask(id: string) {
    const task = await db.familyTasks.get(id);
    if (task) await this.sendItem('task', id, stripMeta(task), task.pendingNotify, unsentAt(task));
  }

  // Переотправка неподтверждённого (pending msg + task/member с seq=0).
  private async resendOutbox() {
    const sock = this.ws;
    if (!sock || sock.readyState !== WebSocket.OPEN) return;
    const c = await this.cfg();
    if (!c) return;
    // Сначала — история: в ней бывает и само сообщение, уже дошедшее, и его
    // удаление с другого моего устройства. Не применилась — шлём всё равно.
    await this.applied.catch(() => {});
    try {
      await this.resendMessages(sock, c);
    } finally {
      // И при сбое: иначе новые сообщения ждали бы следующего подключения.
      if (this.ws === sock) this.outboxSent = true;
    }
    // Дела — только после истории: чужая правка, сделанная, пока нас не было,
    // лежит в ней, и версия, отправленная раньше сведения, накрыла бы её у всех.
    // История не применилась — не шлём вовсе: что там у других, неизвестно.
    try {
      await this.applied;
    } catch {
      return;
    }
    if (this.ws !== sock) return;
    this.historyApplied = true;
    for (const t of (await db.familyTasks.where('familyId').equals(this.familyId).toArray()).filter((x) => x.seq === 0)) {
      await this.sendTask(t.id);
    }
    for (const mem of (await db.familyMembers.where('familyId').equals(this.familyId).toArray()).filter((x) => x.seq === 0)) {
      sock.send(JSON.stringify({ type: 'send', channel: 'member', itemId: mem.id, senderMemberId: c.selfMemberId, ciphertext: await encFamily(c, stripMeta(mem)) }));
    }
  }

  async connect() {
    // Без согласия на внешнее (задача 34) — ни сокета, ни повторов. Единая
    // дверь движка: раннер, отправка из чата, звонок, создание и вход в группу.
    // Группа, ключи и очередь исходящих на месте — уйдут после «Принимаю».
    if (!hasConsent()) return;
    this.wantConnected = true;
    // Guard выставляем СИНХРОННО (до любого await): иначе два почти
    // одновременных connect() (visibilitychange+focus при возврате в PWA) оба
    // пройдут проверку и откроют по сокету на одну группу.
    if (this.connecting) return;
    // Уже открыт — проверяем, что живой (см. probe), а не верим на слово. Но
    // только после ready: до него сервер ещё шлёт историю, и ответ на пинг
    // встаёт за ней в очередь — на медленной сети не уложился бы в срок, и
    // проверка рвала бы рабочее соединение по кругу.
    if (this.ws?.readyState === WebSocket.OPEN) {
      if (this.state === 'online') this.probe(this.ws);
      return;
    }
    if (this.ws?.readyState === WebSocket.CONNECTING) return;
    this.connecting = true;
    this.setState('connecting');
    try {
      // let, а не const: после восстановления доступа (смена ключа группы)
      // конфиг перечитывается, и дальше нужен уже новый — со свежим токеном.
      let c = await this.cfg();
      // Движок мог быть снят с реестра (выход/выключение группы), пока читали
      // конфиг. Если так — НЕ открываем сокет: его некому будет закрыть
      // (getEngine создаст новый экземпляр), а зомби писал бы бэкфилл в только
      // что очищенную группу. engines.get(...)===this — инвариант «я актуальный».
      if (!c || !c.enabled || !this.wantConnected || engines.get(this.familyId) !== this) {
        this.connecting = false;
        this.setState('offline');
        return;
      }
      // Нас исключили — переподключаться незачем и нечем. Локальная переписка
      // остаётся: стирать человеку его же историю за то, что его убрали из
      // группы, — лишнее. То же, если сервер не признаёт наш ключ (unverifiedAt).
      if (c.removedAt || c.groupDeletedAt || c.unverifiedAt) {
        this.wantConnected = false;
        this.connecting = false;
        this.setState('offline');
        return;
      }
      this.lastReadSeqMem = Math.max(this.lastReadSeqMem, c.lastReadSeq ?? 0);
      // Публичный ключ — на сервер ДО тикета, на каждом подключении. Задачу
      // на подтверждение личности сервер задаёт по уже известному ему ключу:
      // устройство, которое регистрировалось бы после ready, первое
      // соединение получало бы без привязки к участнику, а такому соединению
      // сервер не доверяет ни авторство, ни профиль (аудит 18.11, S3).
      // Конфиг перечитываем: долго не открывавшееся устройство заводит пару
      // ключей прямо здесь, и без перечитывания тикет просили бы без неё.
      await registerMember(this.familyId, connectDeadline());
      c = (await this.cfg()) ?? c;
      await refreshDevice().catch(() => {}); // уйдёт в hello — см. refreshDevice
      let { res: tr, rejected } = await this.fetchTicket(c);
      // 401 после смены ключа группы — обычное дело: пока нас не было, кого-то
      // исключили, и токен сменился. Новый лежит в личном конверте.
      if (tr.status === 401 && (await recoverAccess(this.familyId, connectDeadline()))) {
        const fresh = await this.cfg();
        if (fresh) {
          c = fresh;
          ({ res: tr, rejected } = await this.fetchTicket(fresh));
        }
      }
      // 409 на задачу, которую наш ключ не открыл, — пара разошлась с
      // закреплённой, и тикета не будет никогда. Повторы раз в минуту ничего не
      // дадут, а «не в сети» ничего не объясняет: помечаем, баннер скажет, что
      // делать. Голый 409 (задача не дошла — моргнула сеть) — обычный повтор.
      if (tr.status === 409 && rejected) {
        await patchFamilyConfig(this.familyId, { unverifiedAt: new Date().toISOString() });
        this.wantConnected = false;
        this.connecting = false;
        this.setState('offline');
        return;
      }
      if (tr.status === 403) {
        await patchFamilyConfig(this.familyId, { removedAt: new Date().toISOString() });
        this.wantConnected = false;
        this.connecting = false;
        this.setState('offline');
        return;
      }
      // 410 — группа удалена владельцем (надгробие на сервере). В отличие от
      // 403 тут некого исключать: помечаем удалённой и больше не подключаемся.
      if (tr.status === 410) {
        await patchFamilyConfig(this.familyId, { groupDeletedAt: new Date().toISOString() });
        this.wantConnected = false;
        this.connecting = false;
        this.setState('offline');
        return;
      }
      if (!tr.ok) throw new Error('ticket');
      const { ticket, bound } = (await tr.json()) as { ticket: string; bound?: boolean };
      // Сервер подтвердил нашу пару ключей — отмечаем и отдаём синку: моё
      // другое устройство, чья пара разошлась с закреплённой, переймёт эту
      // (sync.ts, applyFamilyShare). Один раз: дальше отметка уже стоит.
      if (bound && !c.boxVerifiedAt) {
        const now = new Date().toISOString();
        void patchFamilyConfig(this.familyId, { boxVerifiedAt: now, updatedAt: now });
      }
      // Курсор — на сейчас, а не до сетевых запросов выше: его могло сбросить
      // восстановление из копии.
      c.lastSeq = (await this.cfg())?.lastSeq ?? c.lastSeq;
      // Ещё раз после сетевой задержки тикета — окно, в котором мог случиться leave.
      if (!this.wantConnected || engines.get(this.familyId) !== this) {
        this.connecting = false;
        this.setState('offline');
        return;
      }
      const sock = new WebSocket(`${WS_URL}/family/ws?familyId=${c.familyId}&ticket=${ticket}`);
      this.ws = sock;
      this.outboxSent = false;
      this.historyApplied = false;
      this.tasksInFlight.clear(); // что не вернулось из прежнего сокета, уже не вернётся
      this.replaced.clear();
      sock.onopen = () => {
        if (this.ws !== sock) return; // нас уже заменили — этот сокет осиротел
        this.connecting = false;
        sock.send(JSON.stringify({ type: 'hello', lastSeq: c.lastSeq, memberId: c.selfMemberId, device: deviceHash }));
      };
      sock.onmessage = async (ev) => {
        if (this.ws !== sock) return; // событие осиротевшего сокета — игнор
        const m = JSON.parse(ev.data as string);
        if (m.t === 'pong') {
          this.awaitingPong = false; // связь подтверждена
          return;
        }
        if (m.type === 'backfill') {
          if (m.items?.length) await this.apply(m.items);
        } else if (m.type === 'ready') {
          this.reconnectAttempt = 0; // связь есть — следующий разрыв начинает счёт заново
          this.setState('online');
          if (Array.isArray(m.online)) this.setPresence(m.online);
          this.setLastSeen(m.lastSeen);
          if (Array.isArray(m.reads)) {
            this.setAllReads(m.reads);
            // Своё прочтение сервер помнит по участнику, а не по устройству.
            // Без него новое устройство считало непрочитанной всю историю,
            // а прочитанное на телефоне висело бейджем на маке.
            const mine = (m.reads as { memberId: string; seq: number }[]).find((r) => r.memberId === c.selfMemberId);
            if (mine) this.adoptRead(mine.seq);
            // И наоборот: прочитанное без связи сервер не знает — кадр 'seen'
            // без сокета не уходит, и отправитель не видел галочек.
            if (this.lastReadSeqMem > (mine?.seq ?? 0)) this.trySendFrame({ type: 'seen', seq: this.lastReadSeqMem });
          }
          void this.adoptName(String(m.name ?? ''), true);
          this.startPing(sock);
          if (away) this.sendAway(); // новый сокет поднялся в фоне
          this.flushSignals(); // сигналы звонка — первыми: звонок ждёт их секунды, а не минуты
          // Ключ на сервере уже зарегистрирован — до тикета, см. connect().
          await publishBoxPub(this.familyId);
          await this.resendOutbox();
          await this.registerPush(c);
        } else if (m.type === 'presence') {
          this.setPresence(Array.isArray(m.online) ? m.online : []);
          this.setLastSeen(m.lastSeen);
        } else if (m.type === 'name') {
          void this.adoptName(String(m.name ?? ''));
        } else if (m.type === 'read') {
          if (m.memberId && typeof m.seq === 'number') {
            this.setReadFor(m.memberId, m.seq);
            if (m.memberId === c.selfMemberId) this.adoptRead(m.seq); // прочитал на другом своём устройстве
          }
        } else if (m.type === 'item') {
          this.queueItem(m); // батчим — пачка item за 50мс применяется одной транзакцией
        } else if (m.type === 'ack' && m.clientMsgId) {
          // Ответ не говорит, какую версию сервер принял: правка или удаление
          // могли уйти следом и пропасть. Их подтверждает только эхо записи
          // (applyBatch), и до него они остаются в очереди.
          await db.familyMessages.update(m.clientMsgId, (row) => {
            if (changedAt(row)) return;
            if (row.seq == null) row.seq = m.seq as number;
            row.status = 'acked';
          });
        } else if (m.type === 'signal') {
          this.signalListeners.forEach((l) => l(m as SignalFrame));
        } else if (m.type === 'typing' && typeof m.memberId === 'string') {
          this.typingListeners.forEach((l) => l(m.memberId));
        } else if (m.type === 'removed' && typeof m.memberId === 'string') {
          const mem = await db.familyMembers.get(m.memberId);
          if (mem && !mem.removedAt) {
            await db.familyMembers.update(m.memberId, { removedAt: new Date().toISOString() });
          }
        }
      };
      const gone = (code?: number) => {
        if (this.ws !== sock) return; // закрылся осиротевший сокет — актуальный не трогаем
        // 4403 — сервер закрыл соединение исключённому. Реконнект бессмыслен:
        // токен уже сменили, а нового ключа нам не положат.
        if (code === 4403) {
          this.wantConnected = false;
          void patchFamilyConfig(this.familyId, { removedAt: new Date().toISOString() });
        }
        // 4404 — владелец удалил группу целиком. Тоже не переподключаемся,
        // но причина другая, и баннер должен сказать правду, а не «вас исключили».
        if (code === 4404) {
          this.wantConnected = false;
          void patchFamilyConfig(this.familyId, { groupDeletedAt: new Date().toISOString() });
        }
        this.ws = null;
        this.dropSocket = null;
        this.connecting = false;
        this.stopPing();
        this.setPresence([]);
        this.setState('offline');
        this.scheduleReconnect();
      };
      sock.onclose = (ev: CloseEvent) => gone(ev.code);
      sock.onerror = () => sock.close();
      this.dropSocket = () => {
        try {
          sock.close();
        } catch {
          /* уже закрывается */
        }
        gone();
      };
    } catch {
      this.connecting = false;
      this.setState('offline');
      this.scheduleReconnect();
    }
  }

  /** Одноразовый тикет на WebSocket. memberId в запросе — чтобы сервер отсёк
   *  исключённого сразу, не дожидаясь, пока до него дойдёт смена токена.
   *
   *  Перед тикетом сервер задаёт задачу: присылает случайное слово,
   *  запечатанное личным ключом участника. Открыть его может только тот, у
   *  кого есть парный приватный ключ, — и тикет тогда ПРИВЯЗЫВАЕТСЯ к этому
   *  участнику. Без привязки любой из группы (токен есть у всех) мог назваться
   *  чужим memberId в hello и получать адресованные тому сигналы звонка.
   *
   *  Для человека не меняется ничего: ни одного нового экрана, кода или
   *  подтверждения — всё внутри подключения. Без ответа на задачу тикета нет
   *  (сервер отвечает 409): «запасной путь» без привязки, где участник
   *  называл себя сам, позволял любому писать от чужого имени (аудит 18.11,
   *  S3). Чтобы задача была всегда, ключ регистрируется до тикета (connect).
   *
   *  rejected — задача пришла, а наш ключ её не открыл (см. solveChallenge). */
  private async fetchTicket(c: FamilyConfig): Promise<{ res: Response; rejected: boolean }> {
    const base = `familyId=${c.familyId}&memberId=${encodeURIComponent(c.selfMemberId)}`;
    const auth = { Authorization: `Bearer ${c.familyToken}` };
    const solved = await this.solveChallenge(c, base, auth).catch(() => null);
    const answer = solved === 'rejected' ? null : solved;
    const res = await fetch(`${WORKER_URL}/family/ticket?${base}`, {
      method: 'POST',
      headers: answer ? { ...auth, 'Content-Type': 'application/json' } : auth,
      ...(answer ? { body: JSON.stringify(answer) } : {}),
      ...connectDeadline(),
    });
    return { res, rejected: solved === 'rejected' };
  }

  /** Ответ на задачу сервера — доказательство «я и есть этот участник» для
   *  любого запроса от его имени: тикета, подписки на уведомления, отписки.
   *  memberId в теле запроса сервер на веру не берёт — назваться чужим может
   *  каждый, у кого есть токен группы (аудит 18.11, S6). Осечка — null, а не
   *  исключение: решает сервер, вызывающий просто идёт без ответа. */
  private proof(c: FamilyConfig): Promise<{ challengeId: string; nonce: string } | null> {
    const base = `familyId=${c.familyId}&memberId=${encodeURIComponent(c.selfMemberId)}`;
    return this.solveChallenge(c, base, { Authorization: `Bearer ${c.familyToken}` })
      .then((a) => (a === 'rejected' ? null : a))
      .catch(() => null);
  }

  /** Открыть присланный сервером конверт своим ключом. null — задача не
   *  выдана (у сервера нет нашего публичного ключа или нет связи); 'rejected'
   *  — выдана, но наш ключ её не открывает: пара на устройстве не та, что
   *  закреплена за участником на сервере. */
  private async solveChallenge(
    c: FamilyConfig,
    base: string,
    auth: Record<string, string>,
  ): Promise<{ challengeId: string; nonce: string } | 'rejected' | null> {
    if (!c.boxPriv) return null;
    const res = await fetch(`${WORKER_URL}/family/challenge?${base}`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: c.selfMemberId }),
      ...connectDeadline(),
    });
    if (!res.ok) return null; // сервер ещё не умеет задачи — идём прежним путём
    const { challenge } = (await res.json()) as {
      challenge: { challengeId: string; ephPub: string; sealed: string } | null;
    };
    if (!challenge) return null;
    try {
      const { nonce } = await openFrom<{ nonce: string }>(
        await importBoxPublic(challenge.ephPub),
        await importBoxPrivate(c.boxPriv),
        challenge.sealed,
      );
      return { challengeId: challenge.challengeId, nonce };
    } catch {
      return 'rejected';
    }
  }

  // Регистрируем push-подписку этого участника в DO — чтобы получать
  // уведомления о сообщениях, когда приложение закрыто (WS мёртв).
  async registerPush(c?: FamilyConfig) {
    const cfg = c ?? (await this.cfg());
    if (!cfg) return;
    const sub = getPushSubscription();
    if (!sub) return;
    try {
      // memberId остаётся для сервера прежней версии; нынешний верит только
      // ответу на задачу (см. proof).
      const answer = await this.proof(cfg);
      await fetch(`${WORKER_URL}/family/push-sub?familyId=${cfg.familyId}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.familyToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId: cfg.selfMemberId, subscription: sub, ...(answer ?? {}) }),
      });
      // Подписку могли завести уже после hello (включили уведомления) — сервер
      // узнаёт устройство этого сокета из кадра away/back.
      await refreshDevice();
      this.sendAway();
    } catch {
      /* офлайн — переедет при следующем ready */
    }
  }

  /** Отписаться от уведомлений группы. Зовётся при выходе — до того, как
   *  локальные данные (а с ними токен) будут стёрты. */
  async unregisterPush(c?: FamilyConfig) {
    const cfg = c ?? (await this.cfg());
    // Снимаем подписку этого устройства, а не всех устройств участника: вышли
    // из группы здесь — остальные его устройства уведомления получают дальше.
    // Своей подписки нет (на маке не включали уведомления) — снимать нечего.
    // Запрос без адреса сервер понял бы как прежнюю версию приложения и снял
    // бы подписки ВСЕХ устройств участника, iPhone в том числе.
    const endpoint = pushEndpoint();
    if (!cfg || !endpoint) return;
    try {
      const answer = await this.proof(cfg);
      await fetch(`${WORKER_URL}/family/push-unsub?familyId=${cfg.familyId}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.familyToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId: cfg.selfMemberId, endpoint, ...(answer ?? {}) }),
      });
    } catch {
      /* нет сети — уведомления перестанут доходить сами, когда истечёт
         подписка; повторять здесь нечего, группа уже покинута */
    }
  }

  private scheduleReconnect() {
    if (!this.wantConnected || this.reconnectTimer) return;
    const wait = reconnectDelay(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, wait);
  }

  disconnect() {
    this.wantConnected = false;
    this.connecting = false;
    this.reconnectAttempt = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPing();
    this.setPresence([]);
    this.ws?.close();
    this.ws = null;
    this.dropSocket = null;
    this.setState('offline');
  }

  /** Остановиться перед восстановлением из копии: курсор в базе сбросится, и
   *  то, что пришло до этого, не должно вернуть его назад. Дальше — connect(). */
  pauseForRestore() {
    this.disconnect();
    this.restarts += 1;
    this.maxSeqSeen = 0;
    this.itemBuf = [];
    if (this.seqFlushTimer) clearTimeout(this.seqFlushTimer);
    this.seqFlushTimer = null;
  }

  /** true — кадр ушёл в сокет; false — сети не было, ждём resendOutbox.
   *  Сообщение ждёт и при открытом сокете, пока не ушла очередь: иначе
   *  написанное в секунду подключения обогнало бы написанное раньше. Общее дело —
   *  пока не применена история: иначе ушло бы поверх непрочитанной чужой правки. */
  private trySendFrame(frame: { type: string; channel?: Channel; [k: string]: unknown }): boolean {
    if (frame.channel === 'msg' && !this.outboxSent) {
      this.outboxMore = true;
      return false;
    }
    if (frame.channel === 'task' && !this.historyApplied) return false;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame));
      return true;
    }
    return false; // оставляем в БД — уйдёт на ближайшем ready через resendOutbox
  }

  // Полный E2E-payload сообщения — единая точка сборки (msgPayload) на все
  // пути отправки: sendMessage / edit / delete / resendOutbox шифруют одно и
  // то же, поля не теряются. Вынесена из класса чистой функцией — вместе с
  // зеркальной msgRowFromWire это ОБА конца провода, и их контракт держит
  // юнит-тест (см. systemMessage.test.ts): поле, забытое на любом конце,
  // молча потерялось бы у получателя.

  async sendMessage(text: string, replyTo?: FamilyMessage['replyTo']): Promise<void> {
    const body = text.trim();
    if (!body) return;
    const c = await this.cfg();
    if (!c) return;
    const clientMsgId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const row: FamilyMessage = { clientMsgId, familyId: this.familyId, seq: null, senderMemberId: c.selfMemberId, createdAt, text: body, replyTo: replyTo ?? null, status: 'pending', deletedAt: null };
    await db.familyMessages.put(row);
    this.trySendFrame({ type: 'send', channel: 'msg', clientMsgId, senderMemberId: c.selfMemberId, createdAt, ciphertext: await encFamily(c, msgPayload(row)) });
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) void this.connect();
  }

  /** Реакция на сообщение: отдельная append-only запись (не правка чужого
   *  сообщения — E2E-целостность и никаких гонок при одновременных реакциях).
   *  Последняя реакция участника на target побеждает; emoji '' — снятие. */
  async sendReaction(targetId: string, emoji: string): Promise<void> {
    const c = await this.cfg();
    if (!c) return;
    const clientMsgId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const row: FamilyMessage = { clientMsgId, familyId: this.familyId, seq: null, senderMemberId: c.selfMemberId, createdAt, text: '', reaction: { targetId, emoji }, status: 'pending', deletedAt: null };
    await db.familyMessages.put(row);
    this.trySendFrame({ type: 'send', channel: 'msg', clientMsgId, senderMemberId: c.selfMemberId, createdAt, silent: true, ciphertext: await encFamily(c, msgPayload(row)) });
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) void this.connect();
  }

  async editMessage(clientMsgId: string, newText: string): Promise<void> {
    const text = newText.trim();
    if (!text) return;
    const c = await this.cfg();
    if (!c) return;
    const m = await db.familyMessages.get(clientMsgId);
    if (!m) return;
    const editedAt = new Date().toISOString();
    await db.familyMessages.update(clientMsgId, { text, editedAt, status: 'pending' });
    const ciphertext = await encFamily(c, msgPayload({ ...m, text, editedAt }));
    this.trySendFrame({ type: 'send', channel: 'msg', clientMsgId, senderMemberId: m.senderMemberId, createdAt: m.createdAt, edit: true, ciphertext });
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) void this.connect();
  }

  async deleteMessage(clientMsgId: string): Promise<void> {
    const c = await this.cfg();
    if (!c) return;
    const m = await db.familyMessages.get(clientMsgId);
    if (!m) return;
    const deletedAt = new Date().toISOString();
    await db.familyMessages.update(clientMsgId, { deletedAt, status: 'pending' });
    const ciphertext = await encFamily(c, msgPayload({ ...m, deletedAt }));
    this.trySendFrame({ type: 'send', channel: 'msg', clientMsgId, senderMemberId: m.senderMemberId, createdAt: m.createdAt, edit: true, ciphertext });
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) void this.connect();
  }

  /** Отправить картинку (сжатый JPEG dataURL) как сообщение-картинку. */
  async sendImage(dataUrl: string): Promise<void> {
    const c = await this.cfg();
    if (!c) return;
    const clientMsgId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    await db.familyMessages.put({ clientMsgId, familyId: this.familyId, seq: null, senderMemberId: c.selfMemberId, createdAt, text: '', image: dataUrl, status: 'pending', deletedAt: null });
    this.trySendFrame({ type: 'send', channel: 'msg', clientMsgId, senderMemberId: c.selfMemberId, createdAt, ciphertext: await encFamily(c, { text: '', deletedAt: null, image: dataUrl }) });
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) void this.connect();
  }

  /** Отправить голосовое сообщение (аудио dataURL + длительность, сек). */
  /** Отправить голосовое.
   *
   *  Короткая запись уезжает одним сообщением. Длинная — частями, тем же
   *  проверенным путём, что и файлы: минута-две речи после base64 и шифрования
   *  перестаёт помещаться в лимит одного WS-фрейма (1 МиБ), сервер такое
   *  сообщение не принимает, и оно навсегда зависает в очереди, пытаясь
   *  уехать при каждом переподключении, — то есть одна длинная запись
   *  заклинивала весь чат. Длительность едет в манифесте, поэтому у
   *  получателя остаётся обычный плеер, а не карточка файла. */
  async sendAudio(dataUrl: string, durationSec: number): Promise<void> {
    const c = await this.cfg();
    if (!c) return;
    if (dataUrl.length > SINGLE_FRAME_LIMIT) {
      await this.sendFile(
        { name: t('Голосовое сообщение'), mime: 'audio/mp4', size: dataUrl.length, dataUrl },
        durationSec,
      );
      return;
    }
    const clientMsgId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    await db.familyMessages.put({ clientMsgId, familyId: this.familyId, seq: null, senderMemberId: c.selfMemberId, createdAt, text: '', audio: dataUrl, audioDur: durationSec, status: 'pending', deletedAt: null });
    this.trySendFrame({ type: 'send', channel: 'msg', clientMsgId, senderMemberId: c.selfMemberId, createdAt, ciphertext: await encFamily(c, { text: '', deletedAt: null, audio: dataUrl, audioDur: durationSec }) });
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) void this.connect();
  }

  /** Отправить произвольный файл (dataURL целиком уже на руках — сжатие/чтение
   *  делает UI). Режем на чанки не длиннее CHUNK_RAW_BYTES символов dataURL и
   *  шлём их отдельными silent-сообщениями (как реакции — без пуша на каждый
   *  кусок), затем — манифест: единственное сообщение с пушем и превью «Файл».
   *  fileData манифеста заполняем сразу: у отправителя файл и так на руках,
   *  ждать собственных чанков обратно смысла нет. */
  async sendFile(
    file: { name: string; mime: string; size: number; dataUrl: string },
    audioDur?: number,
  ): Promise<void> {
    const c = await this.cfg();
    if (!c) return;
    const fileId = crypto.randomUUID();
    const parts = splitDataUrl(file.dataUrl);
    const base = Date.now();
    for (let idx = 0; idx < parts.length; idx++) {
      const clientMsgId = crypto.randomUUID();
      // +idx мс — только чтобы порядок pending-сообщений (сортировка по
      // createdAt) шёл чанк-за-чанком перед манифестом; сами чанки не рендерятся.
      const createdAt = new Date(base + idx).toISOString();
      const row: FamilyMessage = {
        clientMsgId,
        familyId: this.familyId,
        seq: null,
        senderMemberId: c.selfMemberId,
        createdAt,
        text: '',
        fileChunk: { fileId, idx, total: parts.length, data: parts[idx] },
        status: 'pending',
        deletedAt: null,
      };
      await db.familyMessages.put(row);
      this.trySendFrame({
        type: 'send',
        channel: 'msg',
        clientMsgId,
        senderMemberId: c.selfMemberId,
        createdAt,
        silent: true,
        ciphertext: await encFamily(c, msgPayload(row)),
      });
    }
    const manifestId = crypto.randomUUID();
    const manifestCreatedAt = new Date(base + parts.length).toISOString();
    const manifestRow: FamilyMessage = {
      clientMsgId: manifestId,
      familyId: this.familyId,
      seq: null,
      senderMemberId: c.selfMemberId,
      createdAt: manifestCreatedAt,
      text: '',
      file: { fileId, name: file.name, mime: file.mime, size: file.size, chunksTotal: parts.length },
      fileData: file.dataUrl,
      // Голосовое, приехавшее частями: длительность отличает его от обычного
      // вложения — получатель рисует плеер, а не карточку файла.
      audioDur,
      status: 'pending',
      deletedAt: null,
    };
    await db.familyMessages.put(manifestRow);
    this.trySendFrame({
      type: 'send',
      channel: 'msg',
      clientMsgId: manifestId,
      senderMemberId: c.selfMemberId,
      createdAt: manifestCreatedAt,
      ciphertext: await encFamily(c, msgPayload(manifestRow)),
    });
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) void this.connect();
  }

  /** Системное сообщение (например, «X присоединился») — по центру, без пузыря.
   *  Принимает типизированное событие: kind+params уезжают в payload и
   *  раскрываются в строку у каждого зрителя на его языке; text заполняется
   *  на языке отправителя — fallback для старых клиентов и старой истории.
   *  silent: сервер не шлёт пуш «Новое сообщение» (журнал звонков и прочая
   *  служебка не должны дублировать собственные пуши звонка). */
  async sendSystemMessage(sys: FamilySystemEvent): Promise<void> {
    const c = await this.cfg();
    if (!c) return;
    const clientMsgId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const row: FamilyMessage = { clientMsgId, familyId: this.familyId, seq: null, senderMemberId: c.selfMemberId, createdAt, text: systemEventText(sys), sys, system: true, status: 'pending', deletedAt: null };
    await db.familyMessages.put(row);
    this.trySendFrame({ type: 'send', channel: 'msg', clientMsgId, senderMemberId: c.selfMemberId, createdAt, silent: true, ciphertext: await encFamily(c, msgPayload(row)) });
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) void this.connect();
  }

  async renameFamily(name: string): Promise<void> {
    const trimmed = name.trim().slice(0, 60).trim(); // как у сервера: иначе не узнать своё в ответе
    if (!trimmed) return;
    const c = await this.cfg();
    if (!c) return;
    await patchFamilyConfig(this.familyId, { familyName: trimmed, unsentName: trimmed }); // оптимистично
    this.trySendFrame({ type: 'rename', name: trimmed });
    if (trimmed !== c.familyName) await this.sendSystemMessage({ kind: 'rename', name: trimmed });
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) void this.connect();
  }

  /** Название с сервера. Своё, введённое без связи, оно не перебивает: при
   *  подключении (resend) своё уходит ещё раз, пока сервер его не повторит. */
  private async adoptName(name: string, resend = false): Promise<void> {
    let unsent: string | undefined;
    await db.family.update(this.familyId, (c) => {
      if (c.unsentName && c.unsentName === c.familyName && c.unsentName !== name) unsent = c.unsentName;
      else if (name) {
        // Старый личный чат узнаём по названию — запоминаем, пока оно прежнее.
        if (markPair(c).pair) c.pair = true;
        c.familyName = name;
        delete c.unsentName;
      }
    });
    if (unsent && resend) this.trySendFrame({ type: 'rename', name: unsent });
  }

  markSeen(seq: number): void {
    if (seq <= 0) return;
    this.trySendFrame({ type: 'seen', seq });
    this.adoptRead(seq);
  }

  /** Отметка прочтения на этом устройстве — без кадра серверу. */
  private adoptRead(seq: number): void {
    if (seq > this.lastReadSeqMem) {
      this.lastReadSeqMem = seq;
      void patchFamilyConfig(this.familyId, { lastReadSeq: seq });
    }
  }

  sendAway(): void {
    this.trySendFrame({ type: away ? 'away' : 'back', device: deviceHash });
  }

  /** Возвращает, ушёл ли кадр прямо сейчас: вызывающий решает, помечать ли повтор.
   *  createdAt — когда правку сделали; без него сервер ставит время прихода. */
  async sendItem(channel: 'task' | 'member', itemId: string, payload: object, notify?: 'done', createdAt?: string): Promise<boolean> {
    const c = await this.cfg();
    if (!c) return false;
    // notify идёт открытым полем: содержимое зашифровано, и сервер иначе не может
    // отличить «задачу выполнили» от любой другой правки. Тип события — всё, что
    // он узнаёт; ни названия задачи, ни имени в нём нет.
    const ciphertext = await encFamily(c, payload);
    const sent = this.trySendFrame({ type: 'send', channel, itemId, senderMemberId: c.selfMemberId, ...(createdAt ? { createdAt } : {}), ...(notify ? { notify } : {}), ciphertext });
    if (sent && channel === 'task') {
      this.tasksInFlight.set(ciphertext, itemId);
      // Помним и после перезапуска: ответа ещё нет, а кадр мог дойти (mergeTask).
      await db.familyTasks.update(itemId, (row) => {
        const gone = Object.values(row.unsent ?? {}).filter((u) => !u!.sent && createdAt && u!.at <= createdAt);
        for (const u of gone) u!.sent = true;
        return gone.length > 0;
      });
    }
    if (!sent) void this.connect();
    return sent;
  }
}

// Слушатели живых входящих сообщений (для звука уведомления в приложении).
const incomingListeners = new Set<(familyId: string) => void>();
export function subscribeIncoming(fn: (familyId: string) => void): () => void {
  incomingListeners.add(fn);
  return () => incomingListeners.delete(fn);
}

// Слушатели «удалённое дело осталось: его изменил другой» (подсказка с «Удалить»).
const taskKeptListeners = new Set<(familyId: string, taskId: string, title: string) => void>();
export function subscribeTaskKept(fn: (familyId: string, taskId: string, title: string) => void): () => void {
  taskKeptListeners.add(fn);
  return () => taskKeptListeners.delete(fn);
}

/** Моя неотправленная правка, уступившая чужой: какими были мои поля. */
export interface ReplacedEdit {
  id: string;
  title: string;
  mine: Partial<FamilyTask>;
}
// Слушатели «вашу правку заменили» (подсказка с «Вернуть»). Пачкой: плашка на
// экране одна, и из нескольких подряд человек увидел бы только последнюю.
const taskReplacedListeners = new Set<(familyId: string, edits: ReplacedEdit[]) => void>();
export function subscribeTaskReplaced(fn: (familyId: string, edits: ReplacedEdit[]) => void): () => void {
  taskReplacedListeners.add(fn);
  return () => taskReplacedListeners.delete(fn);
}

// «Приложение в фоне» — для звонков (ставит CallRunner). Свёрнутое на iOS
// заморожено: входящий само не покажет и не зазвонит, а сокет ещё до 40 с
// выглядит для сервера живым. С пометкой сервер сразу звонит пушами.
let away = false;
export function setAway(v: boolean): void {
  if (away === v) return;
  away = v;
  for (const [, e] of engines) e.sendAway();
}

// Какое это устройство для сервера — sha256 адреса его push-подписки. По нему
// сервер не шлёт пуш туда, где приложение открыто на виду, и шлёт остальным
// устройствам того же участника: открытый мак больше не глушит iPhone. Сам
// адрес в каждый кадр не кладём — для сверки хватает хэша. Без подписки — null.
let deviceEndpoint: string | null = null;
let deviceHash: string | null = null;
async function refreshDevice(): Promise<void> {
  const ep = pushEndpoint();
  if (!ep) {
    deviceEndpoint = deviceHash = null;
  } else if (ep !== deviceEndpoint) {
    deviceHash = await sha256hex(ep);
    deviceEndpoint = ep;
  }
}

// === Реестр движков (по одному на семью) ===
const engines = new Map<string, FamilyEngine>();
function getEngine(familyId: string): FamilyEngine {
  let e = engines.get(familyId);
  if (!e) {
    e = new FamilyEngine(familyId);
    engines.set(familyId, e);
  }
  return e;
}

/** Поднять/синхронизировать соединения для ВСЕХ включённых групп. Снимает
 *  движки исчезнувших групп, поднимает новые. Идемпотентно. */
export async function connectAllFamilies(): Promise<void> {
  const cfgs = await listFamilyConfigs();
  const enabled = new Set(cfgs.filter((c) => c.enabled).map((c) => c.familyId));
  for (const [fid, e] of engines) {
    if (!enabled.has(fid)) {
      e.disconnect();
      engines.delete(fid);
    }
  }
  for (const fid of enabled) void getEngine(fid).connect();
}

/** Остановить группы на время восстановления из копии. Движки остаются: на них
 *  подписки звонков и статуса. Поднимает их снова connectAllFamilies. */
export function pauseAllFamilies(): void {
  for (const [, e] of engines) e.pauseForRestore();
}

export function disconnectAllFamilies(): void {
  for (const [, e] of engines) e.disconnect();
  engines.clear();
}

/** Зарегистрировать push-подписку этого устройства во ВСЕХ группах (после
 *  включения уведомлений), не дожидаясь следующего WS-ready по каждой. */
export async function registerAllFamilyPush(): Promise<void> {
  const cfgs = await listFamilyConfigs();
  for (const c of cfgs.filter((x) => x.enabled)) await getEngine(c.familyId).registerPush(c);
}

// --- Тонкие обёртки по familyId (UI работает с конкретной группой) ---
export function connectFamily(familyId: string): void {
  void getEngine(familyId).connect();
}
export function disconnectFamily(familyId: string): void {
  const e = engines.get(familyId);
  if (e) {
    e.disconnect();
    engines.delete(familyId);
  }
}
export function connectionState(familyId: string) {
  return getEngine(familyId).connectionState();
}
export function subscribeConnection(familyId: string, fn: (s: ConnState) => void): () => void {
  return getEngine(familyId).subscribeConnection(fn);
}
export function connectionSettled(familyId: string): Promise<boolean> {
  return getEngine(familyId).connectionSettled();
}
export function onlineMembers(familyId: string): string[] {
  return getEngine(familyId).onlineMembers();
}
export function subscribePresence(familyId: string, fn: (ids: string[]) => void): () => void {
  return getEngine(familyId).subscribePresence(fn);
}
export function subscribeReads(familyId: string, fn: (r: Record<string, number>) => void): () => void {
  return getEngine(familyId).subscribeReads(fn);
}
export function subscribeLastSeen(familyId: string, fn: (m: Record<string, string>) => void): () => void {
  return getEngine(familyId).subscribeLastSeen(fn);
}
export function sendMessage(familyId: string, text: string, replyTo?: FamilyMessage['replyTo']): Promise<void> {
  return getEngine(familyId).sendMessage(text, replyTo);
}
export function sendReaction(familyId: string, targetId: string, emoji: string): Promise<void> {
  return getEngine(familyId).sendReaction(targetId, emoji);
}
export function sendTyping(familyId: string): void {
  getEngine(familyId).sendTyping();
}
export function subscribeTyping(familyId: string, fn: (memberId: string) => void): () => void {
  return getEngine(familyId).subscribeTyping(fn);
}
export function sendImage(familyId: string, dataUrl: string): Promise<void> {
  return getEngine(familyId).sendImage(dataUrl);
}
export function sendAudio(familyId: string, dataUrl: string, durationSec: number): Promise<void> {
  return getEngine(familyId).sendAudio(dataUrl, durationSec);
}
export function sendFile(familyId: string, file: { name: string; mime: string; size: number; dataUrl: string }): Promise<void> {
  return getEngine(familyId).sendFile(file);
}
export function sendSystemMessage(familyId: string, sys: FamilySystemEvent): Promise<void> {
  return getEngine(familyId).sendSystemMessage(sys);
}
export function editMessage(familyId: string, clientMsgId: string, newText: string): Promise<void> {
  return getEngine(familyId).editMessage(clientMsgId, newText);
}
export function deleteMessage(familyId: string, clientMsgId: string): Promise<void> {
  return getEngine(familyId).deleteMessage(clientMsgId);
}
export function renameFamily(familyId: string, name: string): Promise<void> {
  return getEngine(familyId).renameFamily(name);
}
export function unregisterFamilyPush(familyId: string): Promise<void> {
  return getEngine(familyId).unregisterPush();
}
export function markSeen(familyId: string, seq: number): void {
  getEngine(familyId).markSeen(seq);
}
export function sendItem(familyId: string, channel: 'task' | 'member', itemId: string, payload: object, notify?: 'done', createdAt?: string): Promise<boolean> {
  return getEngine(familyId).sendItem(channel, itemId, payload, notify, createdAt);
}
export function subscribeSignals(familyId: string, fn: (f: SignalFrame) => void): () => void {
  return getEngine(familyId).subscribeSignals(fn);
}
export function sendSignal(
  familyId: string,
  frame: { to: string; call: string; kind: SignalKind; data: string | null },
): void {
  getEngine(familyId).sendSignal(frame);
}
