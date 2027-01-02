// Напоминания о привычках: в выбранный час — «Осталось: зарядка, вода».
//
// Одно уведомление на час, а не на привычку: сервер шлёт 20 в минуту на всех и
// принимает 200 постановок в час с адреса — на дела и привычки вместе. Повтора у
// него нет, поэтому телефон держит там запас на две недели и сверяет его с базой
// при каждой правке и при каждом открытии: лишнее снимает, недостающее ставит.
//
// Сверка читает базу, а не слушает кнопки: отметка из «Сегодня», ассистента, с
// другого устройства, заморозка, архив и «Вернуть» работают одинаково.
import { liveQuery } from 'dexie';
import { db } from '../db/db';
import type { Habit, HabitLog } from '../db/types';
import { addDaysKey, todayKey, toKey, weekStartKey } from './dates';
import { todayHabits } from './habits';
import { t } from './i18n';
import { cancelReminder, getPushSubscription, postSchedule } from './push';

/** На сколько дней вперёд и не больше скольких напоминаний: запас из десяти
 *  разных часов не должен съесть предел сервера у дел. */
const DAYS = 14;
const MAX = 60;
/** Столько постановок в час, дальше — только на ближайшие двое суток, остальные
 *  ждут следующего часа. Правка часа меняет текст сразу на все дни, и вечер
 *  настройки съел бы предел, общий с делами, «Фокусом» и вторым телефоном. */
const HOURLY = 80;
const NEAR_MS = 48 * 3_600_000;
/** Сколько запросов разом: между пачками сверка идёт заново, и отметка, сделанная
 *  посреди долгой постановки, снимает своё сразу, а не после всех. */
const BATCH = 6;
/** Столько после срока сервер ещё может слать: push-служба ответила ошибкой, и он
 *  пробует раз в минуту (SEND_ATTEMPTS в worker/src/index.js). */
const SENDING_MS = 30 * 60_000;
/** Дольше ответа не ждём: зависший запрос держал бы все следующие сверки, а дойдя
 *  после снятия — прозвенел бы об отмеченном. */
const TIMEOUT_MS = 10_000;

// Оба списка — этого устройства, поэтому не в базе: подписка на уведомления у
// каждого своя.
/** Привычки, о которых напоминает это устройство: час общий, звонит он там, где
 *  его включили. */
const HERE_KEY = 'life-hub-habit-remind-here';
/** Что стоит на сервере: «день час» → id строки, срок и что в ней. sig пуст, пока
 *  ответа нет: строка там может и быть — повтор ляжет в неё же, а не второй. */
const PLACED_KEY = 'life-hub-habit-reminders';
type Placed = Record<string, { id: string; at: number; sig: string }>;
/** Сколько поставлено за этот час: сервер считает часами по кругу, считаем так же. */
const SPENT_KEY = 'life-hub-habit-reminders-hour';

function read<T>(key: string, empty: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? empty;
  } catch {
    return empty;
  }
}
/** Ложь — не записалось: приватный режим или кончилось место. */
function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const remindsHere = (habitId: string): boolean => read<string[]>(HERE_KEY, []).includes(habitId);
export function setRemindsHere(habitId: string, on: boolean): void {
  const rest = read<string[]>(HERE_KEY, []).filter((id) => id !== habitId);
  write(HERE_KEY, on ? [...rest, habitId] : rest);
}

/** Чему стоять на сервере: «день час» → срок и текст, ближайшие первыми. */
function plan(habits: Habit[], logs: HabitLog[], now: number): Map<string, { at: number; text: string }> {
  const slots = new Map<string, { at: number; names: string[] }>();
  for (let i = 0; i < DAYS; i++) {
    const day = addDaysKey(toKey(new Date(now)), i);
    for (const { habit, done } of todayHabits(habits, logs, day)) {
      const at = new Date(`${day}T${habit.remindAt}:00`).getTime();
      // Часа нет — at не число, и сравнение ложно.
      if (done || !(at > now - SENDING_MS)) continue;
      const key = `${day} ${habit.remindAt}`;
      const slot = slots.get(key) ?? { at, names: [] };
      slots.set(key, { at, names: [...slot.names, habit.name.replace(/\s+/g, ' ')] });
    }
  }
  return new Map(
    [...slots]
      .sort(([, a], [, b]) => a.at - b.at)
      .slice(0, MAX)
      .map(([key, { at, names }]) => {
        const list = [...names.join(', ')]; // по буквам: иначе смайлик на границе разрежет пополам
        return [key, { at, text: t('Осталось: {list}', { list: list.length > 150 ? `${list.slice(0, 149).join('')}…` : list.join('') }) }];
      }),
  );
}

/** Живые привычки и отметки этой недели: прежние на «просит ли отметки» не влияют. */
async function load(): Promise<[Habit[], HabitLog[]]> {
  const [habits, logs] = await Promise.all([
    db.habits.toArray(),
    db.habitLogs.where('date').aboveOrEqual(weekStartKey(todayKey())).toArray(),
  ]);
  return [habits.filter((h) => !h.deletedAt), logs.filter((l) => !l.deletedAt)];
}

/** Сервер ответил «предел», текст не зашифровался или журнал не записался: до этого
 *  времени не ставим, снимать можно. Повтор каждую минуту отнимал бы предел у дел. */
let pausedUntil = 0;
const PAUSE_MS = 5 * 60_000;

async function pass(): Promise<void> {
  for (;;) {
    const sub = getPushSubscription() as { endpoint?: string } | null;
    const placed = read<Placed>(PLACED_KEY, {});
    if (!sub || (!read<string[]>(HERE_KEY, []).length && !Object.keys(placed).length)) return;
    const [habits, logs] = await load();
    const now = Date.now();
    const want = plan(habits.filter((h) => remindsHere(h.id)), logs, now);

    for (const [key, { id, at }] of Object.entries(placed)) {
      const w = want.get(key);
      // Сменился пояс: новый час уже прошёл, а прежний срок — ночью. Такую строку снимаем.
      if (w && (w.at === at || w.at > now)) continue;
      delete placed[key];
      // В очередь повтора снятие встаёт само, и id больше не понадобится: вернётся
      // напоминание — с новым, и запоздалое снятие его не заденет.
      if (at > now - SENDING_MS) void cancelReminder(id, true);
    }
    // Хвост адреса — в подписи: уведомления включили заново, и прежние строки
    // сервер слал бы в никуда.
    const sigOf = (w: { at: number; text: string }) => `${w.at} ${sub.endpoint?.slice(-12)} ${w.text}`;
    const hour = Math.floor(now / 3_600_000);
    const last = read(SPENT_KEY, { hour, n: 0 });
    const spent = last.hour === hour ? last.n : 0;
    const next = now < pausedUntil ? [] : [...want].filter(([key, w]) => {
      if (spent >= HOURLY && w.at > now + NEAR_MS) return false;
      const old = placed[key];
      // Сервер шлёт и за полминуты до срока: новый текст стал бы вторым звонком.
      return w.at > now + (old?.sig ? 30_000 : 0) && old?.sig !== sigOf(w);
    }).slice(0, BATCH);
    for (const [key, { at }] of next) placed[key] = { id: placed[key]?.id ?? crypto.randomUUID(), at, sig: '' };
    // Журнал не записался — не ставим: снять строку без её номера было бы нечем.
    if (!write(PLACED_KEY, placed) || !next.length) return;

    let n = spent;
    const sent = await Promise.all(
      next.map(async ([key, w]) => {
        const day = key.slice(0, 10);
        const more = { url: 'more/habits', day, late: t('Привычки за вчера') };
        const answer = await postSchedule(placed[key].id, w.at, t('Привычки'), w.text, more, AbortSignal.timeout?.(TIMEOUT_MS)).catch(() => null);
        if (answer) n++;
        if (answer && (answer.res.status === 429 || !answer.sealed)) pausedUntil = now + PAUSE_MS;
        const ok = Boolean(answer?.res.ok && answer.sealed);
        if (ok) placed[key].sig = sigOf(w);
        return ok;
      }),
    );
    write(SPENT_KEY, { hour, n });
    if (!write(PLACED_KEY, placed)) pausedUntil = now + PAUSE_MS;
    // Не дошло — до следующей минуты, возврата в приложение или появления сети.
    if (sent.includes(false)) return;
  }
}

let queue: Promise<void> = Promise.resolve();
let waiting = false;

/** Сверить напоминания с базой. По одной сверке за раз и на все вкладки: две разом
 *  завели бы на один час две строки — два звонка. */
export function syncHabitReminders(): Promise<void> {
  if (waiting) return queue;
  waiting = true;
  const run = () => {
    waiting = false;
    return pass();
  };
  queue = queue.then(() => (navigator.locks ? navigator.locks.request(PLACED_KEY, run) : run())).catch(() => {
    waiting = false;
  });
  return queue;
}

/** Сверять при каждой правке привычек и отметок — своей и пришедшей обменом. */
export function watchHabitReminders(): () => void {
  const sub = liveQuery(load).subscribe({ next: () => void syncHabitReminders(), error: () => {} });
  return () => sub.unsubscribe();
}
