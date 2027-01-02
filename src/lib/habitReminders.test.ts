// Напоминания о привычках: что стоит на сервере после каждого действия человека.
// Сервер подставной и ведёт себя как настоящий: одна строка на id, повторная
// постановка заменяет прежнюю.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Habit } from '../db/types';

/** Ложь — ключ не достался: текст уходит пустым (postSchedule в push.ts). */
const seal = vi.hoisted(() => ({ ok: true }));
vi.mock('./reminderSeal', () => ({
  sealReminderText: async (t: string, b: string, more: object) => {
    if (!seal.ok) throw new Error('нет ключа');
    return JSON.stringify({ t, b, ...more });
  },
}));

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
} as Storage;

const { db } = await import('../db/db');
const { create, remove, restore, update } = await import('../db/repo');
const { freezeHabit, toggleHabitDone, unfreezeHabit } = await import('../features/habits/habitRepo');
const { setRemindsHere, syncHabitReminders } = await import('./habitReminders');
const { retryPendingReminders } = await import('./push');
const { setConsentFlag } = await import('./consent');
const { addDaysKey, todayKey } = await import('./dates');

/** Строки на сервере: id → когда и что. */
const server = new Map<string, { at: string; text: string }>();
let calls: string[] = [];
/** Как отвечает сеть: 'lost' — сервер принял, а ответ не дошёл, 'stuck' — постановка висит без ответа,
 *  'killed' — приложение закрыли раньше, чем что-то ушло. */
let net: 'on' | 'off' | 'lost' | 'full' | 'stuck' | 'killed' = 'on';

globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(url)).pathname;
  const body = JSON.parse(String(init?.body ?? '{}'));
  calls.push(path);
  if (net === 'off') throw new TypeError('Failed to fetch');
  if (net === 'killed') return new Promise(() => {});
  if (net === 'stuck' && path === '/schedule') return new Promise((_, no) => init?.signal?.addEventListener('abort', () => no(init.signal!.reason)));
  if (net === 'full' && path === '/schedule') return new Response('{}', { status: 429 });
  if (path === '/schedule') server.set(body.taskId, { at: new Date(body.fireAt).toLocaleString('sv').slice(0, 16), text: body.body && JSON.parse(body.body).b });
  if (path === '/cancel') server.delete(body.taskId);
  if (net === 'lost') throw new TypeError('Load failed');
  return new Response('{"ok":true}', { status: 200 });
}) as typeof fetch;

const at = (time: string) => vi.setSystemTime(new Date(`${time}:00`));
const rows = () => [...server.values()].map((r) => `${r.at} ${r.text}`).sort();
const on = (day: string) => rows().filter((r) => r.startsWith(day));
/** Открыть приложение со связью: то же, что делает SyncRunner. */
async function open() {
  calls = [];
  await syncHabitReminders();
  await retryPendingReminders(async (ids) => (await db.tasks.bulkGet(ids)).filter((t) => t !== undefined));
  await new Promise((r) => setTimeout(r)); // снятия уходят, не задерживая остальное
  return calls;
}
async function habit(name: string, over: Partial<Habit> = {}): Promise<string> {
  const { id } = await create(db.habits, {
    name, emoji: '✅', color: '#5b7cfa', schedule: { type: 'daily' }, target: null, unit: '', goalId: null, archivedAt: null,
    sortOrder: Date.now(), remindAt: '20:00', ...over,
  });
  setRemindsHere(id, true);
  return id;
}
const mark = (id: string, done = true, day = todayKey()) => toggleHabitDone(id, day, done);

// Вторник.
const TODAY = '2027-01-12';

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(`${TODAY}T14:15`);
  localStorage.clear();
  localStorage.setItem('life-hub-push-sub', JSON.stringify({ endpoint: 'https://push.example/x' }));
  await Promise.all([db.habits.clear(), db.habitLogs.clear()]);
  server.clear();
  net = 'on';
  seal.ok = true;
});
afterEach(() => vi.useRealTimers());

describe('напоминания о привычках', () => {
  it('одно на час для всех привычек, на две недели вперёд; дальше — только разница', async () => {
    await habit('Зарядка', { sortOrder: 1 });
    await habit('Вода', { sortOrder: 2 });
    await habit('Чтение', { remindAt: '22:30' });
    await habit('Без часа', { remindAt: undefined });
    await open();
    expect(rows()).toHaveLength(28);
    expect(on(TODAY)).toEqual([`${TODAY} 20:00 Осталось: Зарядка, Вода`, `${TODAY} 22:30 Осталось: Чтение`]);
    // Завтра приложение не откроют — напоминание уже стоит.
    expect(on('2027-01-13')).toHaveLength(2);
    expect(on('2027-01-25')).toHaveLength(2);

    expect(await open()).toEqual([]);
    at('2027-01-13T09:00');
    expect(await open()).toEqual(['/schedule', '/schedule']);
    expect(on('2027-01-26')).toHaveLength(2);
  });

  it('отметили одну — текст короче, последнюю — сегодня тишина, сняли отметку — снова напомнит', async () => {
    const a = await habit('Зарядка', { sortOrder: 1 });
    const b = await habit('Вода', { sortOrder: 2 });
    await open();
    await mark(a);
    expect(await open()).toEqual(['/schedule']);
    expect(on(TODAY)).toEqual([`${TODAY} 20:00 Осталось: Вода`]);
    await mark(b);
    expect(await open()).toEqual(['/cancel']);
    expect(on(TODAY)).toEqual([]);
    expect(rows()).toHaveLength(13);
    await mark(b, false);
    await open();
    expect(on(TODAY)).toEqual([`${TODAY} 20:00 Осталось: Вода`]);
  });

  it('счётчик: меньше цели — ещё не сделано', async () => {
    const { setHabitValue } = await import('../features/habits/habitRepo');
    const id = await habit('Вода', { target: 8, unit: 'стаканов' });
    await setHabitValue(id, TODAY, 3);
    await open();
    expect(on(TODAY)).toHaveLength(1);
    await setHabitValue(id, TODAY, 8);
    await open();
    expect(on(TODAY)).toEqual([]);
  });

  it('по дням недели — только в свои дни; «N раз в неделю» молчит, когда норма закрыта, до понедельника', async () => {
    await habit('Бег', { schedule: { type: 'weekdays', weekdays: [3] }, remindAt: '07:00' });
    await open();
    expect(rows().map((r) => r.slice(0, 10))).toEqual(['2027-01-13', '2027-01-20']);

    const gym = await habit('Зал', { schedule: { type: 'timesPerWeek', times: 2 } });
    await mark(gym, true, '2027-01-11');
    await open();
    const gymDays = () => rows().filter((r) => r.includes('Зал')).map((r) => r.slice(8, 10));
    expect(gymDays().slice(0, 3)).toEqual(['12', '13', '14']);
    await mark(gym);
    await open();
    // Вторая отметка закрыла неделю: следующий звонок — в понедельник, 18-го.
    expect(gymDays()[0]).toBe('18');
    await mark(gym, false, '2027-01-11');
    await open();
    expect(gymDays()[0]).toBe('13');
  });

  it('«Бросаю», заморозка, архив и удаление молчат; вернули — напоминает снова', async () => {
    await habit('Курение', { schedule: { type: 'weekdays', weekdays: [] }, target: 1, quitSince: '2027-01-10' });
    const id = await habit('Зарядка');
    for (const [off, back] of [
      [() => freezeHabit(id), () => unfreezeHabit(id)],
      [() => update(db.habits, id, { archivedAt: new Date().toISOString() }), () => update(db.habits, id, { archivedAt: null })],
      [() => remove(db.habits, id), () => restore(db.habits, id)],
    ]) {
      await open();
      expect(rows()).toHaveLength(14);
      expect(rows().join()).not.toContain('Курение');
      await off();
      await open();
      expect(rows()).toEqual([]);
      await back();
    }
  });

  it('час прошёл: сегодня уже не ставим и второй раз не звоним, снимаем — только пока сервер мог не дослать', async () => {
    const a = await habit('Зарядка', { sortOrder: 1 });
    const b = await habit('Вода', { sortOrder: 2 });
    await open();
    at(`${TODAY}T20:05`);
    await mark(a);
    expect(await open()).toEqual([]); // прозвенело; «осталась вода» вторым звонком не нужна
    await mark(b);
    expect(await open()).toEqual(['/cancel']);
    at(`${TODAY}T21:00`);
    await mark(b, false);
    expect(await open()).toEqual([]);
    expect(rows().every((r) => r > '2027-01-13')).toBe(true);

    await habit('Поздно', { remindAt: '20:30' });
    await open();
    expect(rows().filter((r) => r.includes('Поздно'))[0]).toContain('2027-01-13');
  });

  it('за полминуты до срока текст уже не меняем: сервер мог отправить, и вышел бы второй звонок', async () => {
    const a = await habit('Зарядка', { sortOrder: 1 });
    await habit('Вода', { sortOrder: 2 });
    await open();
    vi.setSystemTime(new Date(`${TODAY}T19:59:40`));
    await mark(a);
    expect(await open()).toEqual([]);
  });

  it('приложение закрыли, не дождавшись снятия, — его доделает следующий запуск', async () => {
    const id = await habit('Зарядка');
    await open();
    await mark(id);
    net = 'killed';
    await syncHabitReminders();
    expect(on(TODAY)).toHaveLength(1);
    net = 'on';
    await open();
    expect(on(TODAY)).toEqual([]);
  });

  it('две вкладки разом — одна строка на час, а не две', async () => {
    let tail: Promise<unknown> = Promise.resolve();
    const locks = { request: (_: string, run: () => Promise<void>) => (tail = tail.then(run)) };
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    await habit('Зарядка');
    vi.resetModules();
    const second = await import('./habitReminders');
    await Promise.all([syncHabitReminders(), second.syncHabitReminders()]);
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    expect(rows()).toHaveLength(14);
  });

  it('без сети: поставлено — встанет, отмечено — снимется, когда связь вернётся', async () => {
    net = 'off';
    const id = await habit('Зарядка');
    await open();
    expect(rows()).toEqual([]);
    net = 'on';
    await open();
    expect(rows()).toHaveLength(14);

    net = 'off';
    await mark(id);
    await open();
    expect(on(TODAY)).toHaveLength(1); // сервер ещё не знает
    net = 'on';
    await open();
    expect(on(TODAY)).toEqual([]);
    expect(rows()).toHaveLength(13);
  });

  it('ответ потерялся — повтор ложится в ту же строку, а не вторым звонком', async () => {
    net = 'lost';
    const id = await habit('Зарядка');
    await open();
    expect(rows().length).toBeGreaterThan(0);
    net = 'on';
    await open();
    expect(rows()).toHaveLength(14);
    // И снять можно то, о чём ответа так и не было.
    net = 'lost';
    await update(db.habits, id, { remindAt: '21:00' });
    await open();
    net = 'on';
    await remove(db.habits, id);
    await open();
    expect(rows()).toEqual([]);
  });

  it('сеть зависла: сверка отпускает её и не держит снятие', async () => {
    const id = await habit('Зарядка');
    await open();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController();
      setTimeout(() => c.abort(), 5);
      return c.signal;
    });
    net = 'stuck';
    await habit('Чтение', { remindAt: '22:30' });
    void syncHabitReminders();
    await mark(id);
    await open();
    timeout.mockRestore();
    expect(on(TODAY)).toEqual([]);
    net = 'on';
    await open();
    expect(on(TODAY)).toEqual([`${TODAY} 22:30 Осталось: Чтение`]);
  });

  it('напоминает только то устройство, где включили; на другом час виден, звонка нет', async () => {
    const id = await habit('Зарядка');
    setRemindsHere(id, false);
    expect(await open()).toEqual([]);
    setRemindsHere(id, true);
    await open();
    expect(rows()).toHaveLength(14);
    setRemindsHere(id, false);
    await open();
    expect(rows()).toEqual([]);

    // Восстановили копию, снятую до того, как поставили час, а обмен вернул его обратно.
    setRemindsHere(id, true);
    await open();
    await update(db.habits, id, { remindAt: null });
    await open();
    expect(rows()).toEqual([]);
    await update(db.habits, id, { remindAt: '21:00' });
    await open();
    expect(rows()).toHaveLength(14);
  });

  it('перелёт: прежний срок, который теперь ночью, снят, хотя новый час уже прошёл', async () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = 'Europe/Moscow';
      vi.setSystemTime(new Date('2027-01-11T18:00:00Z'));
      await habit('Зарядка');
      await open();
      process.env.TZ = 'Asia/Vladivostok';
      vi.setSystemTime(new Date('2027-01-12T10:10:00Z')); // 20:10, по Москве до срока ещё семь часов
      await open();
      expect([...rows()][0]).toBe('2027-01-13 20:00 Осталось: Зарядка');
    } finally {
      process.env.TZ = zone;
      if (zone === undefined) delete process.env.TZ;
    }
  });

  it('длинный список режется по буквам: смайлик на границе не ломается', async () => {
    await habit(`${'а'.repeat(148)}🏃 бег`);
    await open();
    expect(on(TODAY)[0].endsWith('а🏃…')).toBe(true);
  });

  it('журнал не записался — не ставим: снять такие строки было бы нечем', async () => {
    await habit('Зарядка');
    const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Нет места', 'QuotaExceededError');
    });
    expect(await open()).toEqual([]);
    set.mockRestore();
    await open();
    expect(rows()).toHaveLength(14);
  });

  it('нет согласия или уведомлений — на сервер ничего; появились — встаёт всё', async () => {
    await habit('Зарядка');
    setConsentFlag(false);
    expect(await open()).toEqual([]);
    setConsentFlag(true);
    const sub = localStorage.getItem('life-hub-push-sub')!;
    localStorage.removeItem('life-hub-push-sub');
    expect(await open()).toEqual([]);
    localStorage.setItem('life-hub-push-sub', sub);
    await open();
    expect(rows()).toHaveLength(14);
    // Подписка сменилась (уведомления включили заново) — прежние строки ушли бы в никуда.
    localStorage.setItem('life-hub-push-sub', JSON.stringify({ endpoint: 'https://push.example/new' }));
    expect(await open()).toHaveLength(14);
    expect(rows()).toHaveLength(14);
  });

  it('много разных часов: стоят ближайшие, предел сервера на час не съеден', async () => {
    for (let h = 15; h < 24; h++) await habit(`П${h}`, { remindAt: `${h}:00` });
    await open();
    expect(rows()).toHaveLength(60);
    expect(on(TODAY)).toHaveLength(9);
    expect(rows().at(-1)! < addDaysKey(TODAY, 7)).toBe(true);
  });

  it('много правок за час: предел сервера остаётся делам, дальние дни доходят в следующий час', async () => {
    let sent = 0;
    // Попытки без сети не в счёт: сервер их не видел.
    net = 'off';
    await habit('П10', { sortOrder: 10 });
    for (let i = 0; i < 20; i++) await open();
    net = 'on';
    await open();
    expect(rows()).toHaveLength(14);
    for (let i = 11; i < 25; i++) {
      await habit(`П${i}`, { sortOrder: i });
      sent += (await open()).length;
    }
    expect(sent).toBeLessThan(120);
    // Ближайшие — точные сразу.
    expect(on(TODAY)[0]).toContain('П23, П24');
    expect(rows().at(-1)).not.toContain('П24');
    at(`${TODAY}T15:01`);
    await open();
    expect(rows()).toHaveLength(14);
    expect(rows().every((r) => r.endsWith('П23, П24'))).toBe(true);
  });

  // Последними: пауза после отказа живёт в памяти модуля.
  it('предел сервера: не стучимся без толку, через пять минут продолжаем', async () => {
    await habit('Зарядка');
    net = 'full';
    expect((await open()).length).toBeLessThanOrEqual(6);
    expect(await open()).toEqual([]);
    net = 'on';
    expect(await open()).toEqual([]);
    at(`${TODAY}T14:21`);
    await open();
    expect(rows()).toHaveLength(14);
  });

  it('текст не зашифровался: строка не готова, через пять минут встанет заново с текстом', async () => {
    at(`${TODAY}T15:15`);
    await habit('Зарядка');
    seal.ok = false;
    expect((await open()).length).toBeLessThanOrEqual(6);
    expect(await open()).toEqual([]);
    seal.ok = true;
    at(`${TODAY}T15:21`);
    await open();
    expect(rows()).toHaveLength(14);
    expect(rows().every((r) => r.endsWith('Осталось: Зарядка'))).toBe(true);
  });
});
