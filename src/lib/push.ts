// Клиент Web Push: запрос разрешения, подписка, постановка/снятие напоминаний
// на Worker. Реальные пуши приходят только в установленном PWA на iOS 16.4+.

import { differenceInCalendarDays } from 'date-fns';
import { sealReminderText, type SealedMore } from './reminderSeal';
import type { Task } from '../db/types';
import { addDaysKey, fromKey, toKey } from './dates';
// Алиас: в этом файле t — общепринятое имя задачи в параметрах.
import { getLang, t as tr } from './i18n';
import { plural } from './plural';

import {
  clearReminderRetry,
  clearSnooze,
  pendingReminderRetries,
  queueReminderRetry,
  setSnooze,
  snoozedUntil,
  switchSnooze,
} from './reminderQueue';

import { WORKER_URL } from './workerUrl';
import { askConsent, hasConsent } from './consent';
// Публичный VAPID-ключ (пара к секрету воркера). Безопасно держать в коде.
const VAPID_PUBLIC =
  'BCi0yalmrjjC4elVs1vwAzGASoESrlpDA5ImcuB-u6kOVQf00Zc-GIK79WIBe7sQp5Y3_IBD96l8JEpccCj9Ws8';
const SUB_KEY = 'life-hub-push-sub';

export type ReminderTask = Pick<Task, 'id' | 'title' | 'dueDate' | 'dueTime' | 'remindBefore'>;

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

export function pushSupported(): boolean {
  return (
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  );
}

/** true — стоит в режиме приложения (иначе на iOS пуши не работают). */
export function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

/** iOS/iPadOS — только там web push требует установки на «Домой». На десктопе
 *  (Mac/Windows) и Android пуши работают и в обычной вкладке. iPadOS 13+
 *  маскируется под Mac — отличаем его по числу тач-точек. */
export function isIOS(): boolean {
  const ua = navigator.userAgent;
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua))
  );
}

export function pushEnabled(): boolean {
  return pushSupported() && Notification.permission === 'granted' && !!storedSub();
}

/** Уведомления включали, но согласия на внешнее нет (задача 34): подписка
 *  цела, телефон просто ничего не ставит и не регистрирует. Уже лежащее на
 *  сервере приходит — так решил Влад 25.09: пуш приведёт к «Принимаю». */
export function pushPaused(): boolean {
  return (
    pushSupported() &&
    Notification.permission === 'granted' &&
    !!localStorage.getItem(SUB_KEY) &&
    !hasConsent()
  );
}

/** Подписка для запросов на сервер. Без согласия её нет — на этом стоят все
 *  двери: постановка и снятие напоминаний, «Фокус», повтор очереди, семейная
 *  регистрация пушей. */
function storedSub(): unknown | null {
  if (!hasConsent()) return null;
  const raw = localStorage.getItem(SUB_KEY);
  return raw ? (JSON.parse(raw) as unknown) : null;
}

/** Текущая push-подписка (для регистрации в семейном DO). */
export function getPushSubscription(): unknown | null {
  return storedSub();
}

/** Адрес push-подписки этого устройства — и без согласия: по нему семейный
 *  сервер снимает подписку именно этого устройства при выходе из группы, а
 *  снятие ничего нового наружу не отдаёт. null — подписки на устройстве нет. */
export function pushEndpoint(): string | null {
  try {
    const ep = (JSON.parse(localStorage.getItem(SUB_KEY) ?? 'null') as { endpoint?: unknown } | null)?.endpoint;
    return typeof ep === 'string' && ep ? ep : null;
  } catch {
    return null;
  }
}

/** Запрос разрешения + подписка. Возвращает причину отказа для UI. */
export async function enablePush(): Promise<{ ok: boolean; reason?: string }> {
  if (!pushSupported()) return { ok: false, reason: 'unsupported' };
  // Без согласия — сначала окно. С согласием путь прежний, без лишнего await:
  // запрос разрешения iOS показывает только в жесте.
  if (!hasConsent() && !(await askConsent('push'))) return { ok: false, reason: 'consent' };
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return { ok: false, reason: 'denied' };
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC) as BufferSource,
      });
    }
    localStorage.setItem(SUB_KEY, JSON.stringify(sub));
    void registerGlobalPush(sub); // в глобальный список — для рассылки об обновлении
    // Напоминания дел, записанных, пока уведомления были выключены: час есть — есть
    // и напоминание (autoRemind). Раньше их переставляли только «Настройки», а
    // включённое из «Фокуса» и «Семьи» о них молчало. До «Семьи»: её сервер может
    // не отвечать, а приложение — закрыться раньше.
    void import('../db/db')
      .then(({ db }) => db.tasks.toArray())
      .then((all) => scheduleReminders(all.filter((t) => !t.deletedAt && !t.completedAt && !t.frozenAt)))
      .catch(() => {})
      // После дел: предел постановок на сервере у них общий.
      .then(() => import('./habitReminders'))
      .then((m) => m.syncHabitReminders())
      .catch(() => {});
    // И во все группы «Семьи» — из любого места, где включили (настройки,
    // «Фокус», баннер в «Семье»). Раньше это делал только баннер, а при живом
    // соединении регистрация ждала следующего переподключения: включил в
    // настройках, свернул — сообщения семьи не приходили. Импорт ленивый:
    // familyChat сам берёт подписку отсюда.
    await import('./family/familyChat').then((m) => m.registerAllFamilyPush()).catch(() => {});
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: String(e) };
  }
}

/** Само-восстановление подписки. Если уведомления уже разрешены и push-подписка
 *  существует — тихо до-регистрируем её в глобальном списке (для пуша «вышло
 *  обновление») и обновляем localStorage. Вызывается при старте приложения,
 *  чтобы НЕ зависеть от ручного «перевключить уведомления» после деплоя: тот,
 *  кто хоть раз включил уведомления, остаётся в списке рассылки сам собой. */
export async function ensurePushRegistered(): Promise<void> {
  if (!hasConsent() || !pushSupported() || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    localStorage.setItem(SUB_KEY, JSON.stringify(sub));
    await registerGlobalPush(sub);
  } catch {
    /* SW ещё не готов / офлайн — попробуется при следующем запуске */
  }
}

/** Регистрирует подписку в глобальный список на Worker (для пуша «вышло обновление»). */
async function registerGlobalPush(sub: unknown): Promise<void> {
  try {
    await fetch(`${WORKER_URL}/push-register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub }),
    });
  } catch {
    /* офлайн — зарегистрируется при следующем включении */
  }
}

/** Во сколько напоминать о задаче, у которой есть день, но нет времени.
 *
 *  Раньше такой задаче напоминание было недоступно вовсе: считать время
 *  срабатывания не от чего. А «на день» — самый частый способ поставить срок:
 *  «завтра сдать отчёт» пишется без часа. Утро — единственный ответ, который
 *  не надо спрашивать: напоминание приходит к началу дня, а не среди ночи и
 *  не когда день уже прошёл. */
export const ALLDAY_REMIND_TIME = '09:00';

/** Дело с часом напоминает само, ровно в срок: записали его строкой, «Захватом»
 *  или через ассистента — колокольчик ставить не надо. Раньше времени или никогда —
 *  выбирают в самом деле. */
export const autoRemind = (dueTime: string | null): number | null => (dueTime ? 0 : null);

/** Абсолютное время срабатывания (epoch ms) или null, если задача не годится.
 *
 *  Экспортируется ради юнитов: тут арифметика дат и подстановка утреннего часа
 *  — ровно то место, где ошибка не видна глазом и всплывает уведомлением не в
 *  тот день. */
export function reminderFireAt(t: Omit<ReminderTask, 'id' | 'title'>): number | null {
  if (!t.dueDate || t.remindBefore == null) return null;
  // Локальный разбор: 'YYYY-MM-DDTHH:mm:00' трактуется как местное время.
  const start = new Date(`${t.dueDate}T${t.dueTime || ALLDAY_REMIND_TIME}:00`).getTime();
  if (Number.isNaN(start)) return null;
  return start - t.remindBefore * 60_000;
}

/** Напоминание ещё впереди. */
export const remindsAhead = (t: Omit<ReminderTask, 'id' | 'title'>): boolean => (reminderFireAt(t) ?? 0) > Date.now();

/** Что обещать делу с часом до сохранения: «напомню» — только когда это правда.
 *  Об уведомлениях, которые выключены, говорит своя строка (PushOff). */
export function remindNote(t: Pick<Task, 'dueDate' | 'dueTime'>, on: boolean): string | null {
  if (!t.dueDate || !t.dueTime) return null;
  if (!remindsAhead({ ...t, remindBefore: autoRemind(t.dueTime) })) return tr('время уже прошло');
  return on ? tr('напомню') : null;
}

/** «Через сколько» словами. Минуты годятся до часа, часы — до суток, дальше
 *  дни: «Через 1440 мин» — это не текст уведомления, это отчёт машины. */
function leftText(min: number): string {
  const en = getLang() === 'en';
  if (min >= 1440) {
    const d = Math.round(min / 1440);
    return en ? `${d}\u00A0d` : `${d}\u00A0${plural(d, ['день', 'дня', 'дней'])}`;
  }
  if (min >= 60) {
    const h = Math.round(min / 60);
    return en ? `${h}\u00A0h` : `${h}\u00A0ч`;
  }
  return en ? `${min}\u00A0min` : `${min}\u00A0мин`;
}

/** Вторая строка уведомления: сколько осталось и к какому времени. У задачи
 *  без часа времени нет — и обещать его в тексте нельзя. */
function bodyFor(t: ReminderTask): string {
  const before = t.remindBefore ?? 0;
  if (before === 0) {
    return t.dueTime ? tr('Уже пора · {time}', { time: t.dueTime }) : tr('Сегодня');
  }
  const left = leftText(before);
  return t.dueTime
    ? tr('Через {left} · {time}', { left, time: t.dueTime })
    : tr('Через {left}', { left });
}

/** Вторая строка отложенного: «Через 30 мин» считалось от срока, а придёт оно в
 *  другое время. День срока уже позади — строки нет: «Сегодня» было бы неправдой. */
function snoozedBody(t: ReminderTask, at: number): string {
  const days = differenceInCalendarDays(fromKey(t.dueDate!), at);
  if (days < 0) return '';
  const left = t.dueTime ? Math.round((reminderFireAt({ ...t, remindBefore: 0 })! - at) / 60_000) : days * 1440;
  // От суток — дни по календарю: до завтрашнего вечера бывает и 37 часов, но это
  // «1 день», а не «2». Не меньше одного: в ночь перевода часов в сутках 25.
  return bodyFor({ ...t, remindBefore: left < 1440 ? Math.max(0, left) : Math.max(1, days) * 1440 });
}

/** Отложенное с карточки, если оно ещё в силе (reminderQueue.ts). */
function snoozeOf(t: ReminderTask): number | null {
  const own = reminderFireAt(t);
  return own == null ? null : snoozedUntil(t, own < Date.now());
}

/** Последний запрос по каждой задаче. Правок подряд бывает две, а очередь
 *  повтора помнит только задачу: ответ на первый запрос снимал бы с неё и
 *  второй, который ещё в пути или не дошёл. */
const lastRequest = new Map<string, symbol>();
function startRequest(id: string): symbol {
  const mine = Symbol();
  lastRequest.set(id, mine);
  return mine;
}

/** Единственная дверь в /schedule. Текст — только шифротекстом (reminderSeal.ts):
 *  сервер хранит его до срока и видеть не должен. Не вышло зашифровать — уходит
 *  пустым (уведомление придёт нейтральным «Напоминание», но не открытым), и
 *  sealed=false: напоминание задачи остаётся в очереди повтора. more — что ещё
 *  прочтёт push-sw.js, тоже закрытым. */
export async function postSchedule(
  id: string,
  fireAt: number,
  title: string,
  body: string,
  more?: SealedMore,
  signal?: AbortSignal,
): Promise<{ res: Response; sealed: boolean }> {
  const text = await sealReminderText(title, body, more).catch(() => '');
  const res = await fetch(`${WORKER_URL}/schedule`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskId: id, fireAt, title: '', body: text, subscription: storedSub() }),
    signal,
  });
  return { res, sealed: text !== '' };
}

/** Последняя постановка упёрлась в почасовой предел сервера (SCHEDULES_PER_HOUR). */
let full = false;

/** Ставит/обновляет напоминание задачи на Worker (или снимает, если не годится).
 *  true — сервер его принял. */
export async function scheduleReminder(t: ReminderTask): Promise<boolean> {
  const snoozed = snoozeOf(t);
  // Новый срок отменил отложенное — выключить: когда пройдёт и новый срок,
  // правка названия иначе вернула бы отменённое. Убрали напоминание совсем —
  // забыть, и на паузе тоже.
  if (reminderFireAt(t) == null) clearSnooze(t.id);
  else switchSnooze(t.id, snoozed != null);
  if (!storedSub()) {
    // На паузе без согласия — в очередь повтора: после «Принимаю» SyncRunner
    // поставит то, что человек успел завести или передвинуть.
    if (!hasConsent() && localStorage.getItem(SUB_KEY)) queueReminderRetry(t.id);
    return false; // пуши не включены — нечего ставить
  }
  const fireAt = snoozed ?? reminderFireAt(t);
  if (fireAt == null || fireAt < Date.now()) {
    // Снять только на сервере: выключенное отложенное ещё вернётся вместе с
    // прежним сроком.
    await sendCancel(t.id);
    return false;
  }
  // Тон уведомлений: без эмодзи, коротко и по делу (title — название задачи).
  const body = snoozed ? snoozedBody(t, snoozed) : bodyFor(t);
  // В очередь — до запроса, а не после неудачи: нажали «Через час» и убрали
  // телефон — iOS замораживает приложение с запросом на полпути, и неудачи не
  // увидел бы никто.
  queueReminderRetry(t.id);
  const mine = startRequest(t.id);
  try {
    const { res, sealed } = await postSchedule(t.id, fireAt, t.title, body);
    full = res.status === 429;
    // Проверяем ответ, а не только отсутствие исключения: сервер мог ответить
    // отказом, и тогда напоминания тоже нет.
    if (!res.ok) throw new Error(`schedule ${res.status}`);
    // Ушло без текста (сбой базы ключа) — стоит, но нейтральное; повтор
    // запечатает название, когда база оживёт.
    if (!sealed) throw new Error('schedule: not sealed');
    if (lastRequest.get(t.id) === mine) clearReminderRetry(t.id);
    // Пока ответ шёл, дело отметили или поправили. Сервер мог принять запросы не по
    // порядку — повтор перечитает дело и снимет или поставит верное.
    else queueReminderRetry(t.id);
    return true;
  } catch {
    // Осталась в очереди. Раньше здесь стояло молчание с обещанием «переедет при
    // следующем сохранении» — но переезжать было некому: повтор случался, только
    // если человек снова откроет эту же задачу и сохранит её. Напоминание,
    // заведённое в метро, не срабатывало никогда.
    return false;
  }
}

/** Во сколько «Вечером» — как у «вечером» в быстром вводе (nlDate.ts). */
const EVENING_REMIND_TIME = '19:00';

export type Snooze = 'hour' | 'evening' | 'tomorrow';

/** Когда напомнит кнопка карточки. t — задача уже с новым сроком, если кнопка
 *  его переносит («Завтра» у сегодняшней и просроченной). */
export function snoozeAt(kind: Snooze, t: ReminderTask, now = Date.now()): number {
  if (kind === 'hour') return now + 3_600_000;
  const today = toKey(new Date(now));
  if (kind === 'evening') return new Date(`${today}T${EVENING_REMIND_TIME}:00`).getTime();
  const tomorrow = addDaysKey(today, 1);
  // Своё напоминание задачи, если оно и так завтра; иначе («за день», «за
  // неделю») — утро, но не позже срока.
  const own = reminderFireAt(t);
  if (own != null && toKey(new Date(own)) === tomorrow) return own;
  const early = t.dueDate === tomorrow && t.dueTime && t.dueTime < ALLDAY_REMIND_TIME ? t.dueTime : ALLDAY_REMIND_TIME;
  return new Date(`${tomorrow}T${early}:00`).getTime();
}

/** Отложить напоминание. false — до сервера не дошло, ждёт повтора в очереди.
 *  save — записать новый срок задачи, если кнопка его переносит: строго после
 *  отметки «отложено» и до запроса. Семейная задача при записи сама ставит
 *  напоминание (syncReminder), и без отметки сняла бы его как прошедшее. */
export async function snoozeReminder(t: ReminderTask, at: number, save?: () => Promise<unknown>): Promise<boolean> {
  setSnooze(t, at);
  await save?.();
  // Ещё раз: пока срок записывался, повтор очереди мог прочитать прежний и снять
  // отметку — так бывает, когда согласие дали прямо с карточки.
  setSnooze(t, at);
  // Дольше пяти секунд с ответом человеку не тянем; сам запрос продолжается.
  return Promise.race([scheduleReminder(t), new Promise<boolean>((r) => setTimeout(() => r(false), 5000))]);
}

/** elsewhere — напоминание могло поставить ДРУГОЕ устройство: у задачи оно
 *  было (remindBefore), а ставит его тот телефон, что тронул задачу последним,
 *  или телефон другого участника семьи. Тогда снимать надо и с устройства без
 *  своей подписки: раньше мак без уведомлений закрывал задачу, а напоминание
 *  айфона о сделанном деле приходило. Задача без напоминания на сервер не
 *  ходит: иначе сервер узнавал бы время каждой отметки.
 *
 *  Не дошло (нет сети) — в очередь повтора: retryPendingReminders снимет,
 *  когда связь вернётся, раз задача уже не ждёт напоминания. */
export async function cancelReminder(taskId: string, elsewhere = false): Promise<void> {
  clearSnooze(taskId);
  return sendCancel(taskId, elsewhere);
}

async function sendCancel(taskId: string, elsewhere = false): Promise<void> {
  const mine = startRequest(taskId);
  clearReminderRetry(taskId);
  // Без согласия снятие не уходит (цена паузы, названная Владу: напомнит о
  // сделанном на паузе), но и не теряется: id — в очередь, и после
  // «Принимаю» повтор снимет напоминание задачи, которой больше нет. Иначе
  // выполненная на паузе задача напомнила бы о себе и через неделю.
  if (!hasConsent()) {
    if (elsewhere || localStorage.getItem(SUB_KEY)) queueReminderRetry(taskId);
    return;
  }
  if (!elsewhere && !storedSub()) return;
  // В очередь — до запроса, как постановка: приложение закрыли или оно обновилось, не
  // дождавшись ответа, — и напоминание о сделанном снять было бы уже некому. Сигналов
  // «Фокуса» (без elsewhere) это не касается: повтор снял бы следующий круг.
  if (elsewhere) queueReminderRetry(taskId);
  try {
    const res = await fetch(`${WORKER_URL}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId }),
    });
    if (!res.ok) throw new Error(`cancel ${res.status}`);
    if (lastRequest.get(taskId) === mine) clearReminderRetry(taskId);
  } catch {
    queueReminderRetry(taskId);
  }
}

type SyncedTask = ReminderTask & Partial<Pick<Task, 'completedAt' | 'deletedAt' | 'frozenAt'>>;

/** Задача пришла синхронизацией с другого устройства — свести её напоминание.
 *
 *  Напоминание на сервере одно на задачу и стоит на подписке того телефона,
 *  который его поставил. Правку с устройства без уведомлений (мак) сервер
 *  раньше не видел: задачу закрыли — напоминание о сделанном приходило;
 *  перенесли — приходило в старое время. Телефон с уведомлениями, получив
 *  правку, сам снимает напоминание или ставит заново — на себя. Без своей
 *  подписки здесь делать нечего. */
export async function reconcileIncomingReminder(before: SyncedTask | undefined, after: SyncedTask): Promise<void> {
  if (!storedSub()) return;
  const wants = (x: SyncedTask | undefined) =>
    !!x && x.remindBefore != null && !!x.dueDate && !x.completedAt && !x.deletedAt && !x.frozenAt;
  if (!wants(after)) {
    if (wants(before)) await cancelReminder(after.id, true);
    return;
  }
  const same =
    wants(before) &&
    before!.title === after.title &&
    before!.dueDate === after.dueDate &&
    (before!.dueTime ?? null) === (after.dueTime ?? null) &&
    before!.remindBefore === after.remindBefore;
  // Время прошло и до правки, и после — своего напоминания на сервере уже нет.
  // Лежать там может только отложенное с другого телефона («Завтра» у дела с
  // напоминанием «за день»), и снять его значило бы потерять. Своё отложенное
  // ставим заново (в нём срок словами, а срок сменился) или снимаем.
  const past = (x: SyncedTask | undefined) => ((x && reminderFireAt(x)) ?? 0) < Date.now();
  if (same || (past(before) && past(after) && ![before, after].some((x) => x && snoozeOf(x)))) return;
  await scheduleReminder(after);
}

/** Поставить пуш по произвольному id на абсолютное время (не задача — напр. помодоро). */
export async function schedulePush(
  id: string,
  fireAt: number,
  title: string,
  body: string,
): Promise<void> {
  if (!storedSub() || fireAt <= Date.now()) return;
  try {
    await postSchedule(id, fireAt, title, body);
  } catch {
    /* офлайн */
  }
}

/** Снять пуш по произвольному id. Без согласия — ничего и без очереди:
 *  «Фокус» сам переставит свой пуш после «Принимаю» (PomodoroProvider), а
 *  отложенное снятие спорило бы с этой постановкой. */
export async function cancelPush(id: string): Promise<void> {
  if (!hasConsent()) return;
  return cancelReminder(id);
}

/** Повторить постановку напоминаний, которые не удалось поставить раньше.
 *
 *  Вызывается при возвращении в приложение и при появлении сети. Задачи
 *  читаются из базы заново: пока напоминание ждало повтора, срок могли
 *  передвинуть или задачу выполнить, и ставить нужно то, что есть сейчас, а не
 *  то, что было в момент неудачи. */
export async function retryPendingReminders(
  load: (ids: string[]) => Promise<ReminderTask[]>,
): Promise<number> {
  const ids = pendingReminderRetries();
  // Пока нет согласия, очередь ждёт «Принимаю» целиком: ни снятий, ни
  // постановок (storedSub без согласия пуст — иначе живые задачи ушли бы из
  // очереди как «без подписки»).
  if (!ids.length || !hasConsent()) return 0;
  let done = 0;
  const read = async (id: string) => (await load([id])).find((x) => x.id === id);
  const send = async (id: string, t: ReminderTask | undefined) => {
    // Задачу, которая напоминания больше не ждёт (удалили, выполнили, пока не
    // было сети), — снять и на сервере: отмена могла не дойти. Удалось — сама
    // уходит из очереди; нет — останется до следующего раза.
    if (!t) return cancelReminder(id, true);
    // Без своей подписки ставить нечего — живую задачу из очереди убираем.
    if (!storedSub()) return clearReminderRetry(id);
    await scheduleReminder(t);
    if (!pendingReminderRetries().includes(id)) done++;
  };
  // По одной, и задача читается перед самой отправкой: на медленной сети очередь
  // идёт секунды, и задачу за это время успевают перенести, отложить или вернуть.
  // Снятия — первыми: приложение могут убрать, не дождавшись и первого ответа, и
  // телефон напомнил бы о сделанном. И разом: у привычки их 14, по одному они
  // держали бы ближайшее дело секунды.
  const waiting: string[] = [];
  const gone: Promise<void>[] = [];
  for (const id of ids) {
    const t = await read(id);
    if (t && (snoozeOf(t) ?? reminderFireAt(t) ?? 0) >= Date.now()) waiting.push(id);
    else gone.push(send(id, t));
  }
  await Promise.all(gone);
  // Предел исчерпан — остальные ждут следующего раза: иначе длинный список
  // стучался бы в сервер целиком каждую минуту до конца часа.
  full = false;
  for (const id of waiting) {
    // Уже поставлено, пока шли по списку: пачка («Захват») отправила своё сама, а
    // дубли съели бы предел у следующего дела.
    if (!pendingReminderRetries().includes(id)) continue;
    await send(id, await read(id));
    if (full) break;
  }
  return done;
}

/** Поставить напоминания делам: только что записанным или всем, когда включили
 *  уведомления. Разом, а не по очереди: id встаёт в очередь повтора до запроса, и
 *  телефон, убранный сразу после «Сохранить», ничего не теряет. Ближайшие —
 *  первыми: сервер принимает 200 в час с одного адреса. Прошедшее и дела без
 *  напоминания на сервер не ходят: снимать там нечего. */
export async function scheduleReminders(tasks: ReminderTask[]): Promise<void> {
  const at = (t: ReminderTask) => snoozeOf(t) ?? reminderFireAt(t) ?? 0;
  const ahead = tasks.filter((t) => at(t) > Date.now()).sort((a, b) => at(a) - at(b));
  await Promise.all(ahead.map(scheduleReminder));
}

/** «Вернуть» сразу после сохранения: дел уже нет, а постановки (sent) ещё могут
 *  быть в пути. Снимаем после них — иначе сервер примет их не по порядку и
 *  напомнит об убранном. В очередь — сразу: приложение могут закрыть раньше, и поздний
 *  ответ на постановку (startRequest) дело из неё уже не вычеркнет. */
export async function cancelReminders(tasks: ReminderTask[], sent: Promise<void>): Promise<void> {
  const ids = tasks.filter((t) => t.remindBefore != null).map((t) => t.id);
  for (const id of ids) {
    startRequest(id);
    queueReminderRetry(id);
  }
  await sent;
  await Promise.all(ids.map((id) => cancelReminder(id, true)));
}
