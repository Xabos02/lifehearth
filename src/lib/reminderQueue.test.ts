// Напоминания, которые не удалось поставить: очередь и повтор.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Юниты идут без браузерного окружения, а очередь живёт в localStorage:
// она привязана к устройству, как и подписка на уведомления. Подставляем
// минимальную реализацию — проверяем свою логику, а не чужую.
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
import {
  clearReminderRetry,
  pendingReminderRetries,
  queueReminderRetry,
} from './reminderQueue';

describe('очередь повторов напоминаний', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('запоминает задачу без напоминания и отдаёт её обратно', () => {
    queueReminderRetry('t1');
    expect(pendingReminderRetries()).toEqual(['t1']);
  });

  it('не копит дубли: одна задача — одна запись', () => {
    queueReminderRetry('t1');
    queueReminderRetry('t1');
    expect(pendingReminderRetries()).toEqual(['t1']);
  });

  it('снимается с очереди, когда напоминание поставлено или снято', () => {
    queueReminderRetry('t1');
    queueReminderRetry('t2');
    clearReminderRetry('t1');
    expect(pendingReminderRetries()).toEqual(['t2']);
  });

  it('не растёт без предела при долгом офлайне', () => {
    for (let i = 0; i < 1100; i++) queueReminderRetry(`t${i}`);
    const ids = pendingReminderRetries();
    expect(ids.length).toBeLessThanOrEqual(1000);
    // Хранятся последние: они актуальнее.
    expect(ids).toContain('t1099');
  });

  it('переживает мусор в хранилище, а не падает', () => {
    localStorage.setItem('life-hub-reminder-retry', 'не json');
    expect(pendingReminderRetries()).toEqual([]);
    queueReminderRetry('t1');
    expect(pendingReminderRetries()).toEqual(['t1']);
  });
});

describe('повтор постановки', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('ставит напоминание заново и снимает задачу с очереди', async () => {
    localStorage.setItem('life-hub-push-sub', JSON.stringify({ endpoint: 'https://push/x' }));
    const calls: string[] = [];
    globalThis.fetch = ((url: RequestInfo | URL) => {
      calls.push(String(url));
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    }) as typeof fetch;

    const { retryPendingReminders } = await import('./push');
    queueReminderRetry('t1');

    const done = await retryPendingReminders(async () => [
      {
        id: 't1',
        title: 'Позвонить в банк',
        dueDate: '2099-01-01',
        dueTime: '14:30',
        remindBefore: 15,
      },
    ]);

    expect(done).toBe(1);
    expect(calls.some((u) => u.includes('/schedule'))).toBe(true);
    expect(pendingReminderRetries()).toEqual([]);
  });

  it('задачу, которая напоминания больше не ждёт, снимает на сервере и из очереди', async () => {
    // Удалили или выполнили без сети — отмена могла не дойти. Работает и на
    // устройстве без своей подписки: напоминание ставил другой телефон.
    const calls: string[] = [];
    globalThis.fetch = ((url: RequestInfo | URL) => {
      calls.push(new URL(String(url)).pathname);
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    }) as typeof fetch;

    const { retryPendingReminders } = await import('./push');
    queueReminderRetry('исчезла');

    await retryPendingReminders(async () => []); // живой задачи с таким id нет

    expect(calls).toEqual(['/cancel']);
    expect(pendingReminderRetries()).toEqual([]);
  });

  it('пока нет согласия, повтор не трогает очередь — ни снятий, ни «без подписки»', async () => {
    // Без согласия storedSub пуст; раньше живые задачи ушли бы из очереди как
    // «без подписки», и после «Принимаю» ставить было бы нечего.
    const calls: string[] = [];
    globalThis.fetch = ((url: RequestInfo | URL) => {
      calls.push(String(url));
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    }) as typeof fetch;
    localStorage.setItem('life-hub-push-sub', JSON.stringify({ endpoint: 'https://push/x' }));
    const { retryPendingReminders } = await import('./push');
    const { setConsentFlag } = await import('./consent');
    setConsentFlag(false);
    try {
      queueReminderRetry('живая');
      queueReminderRetry('исчезла');
      await retryPendingReminders(async () => [
        { id: 'живая', title: 'Позвонить', dueDate: '2099-01-01', dueTime: '14:30', remindBefore: 15 },
      ]);
      expect(calls).toEqual([]);
      expect(pendingReminderRetries().sort()).toEqual(['живая', 'исчезла'].sort());
    } finally {
      setConsentFlag(true);
    }
  });

  it('отмена без сети встаёт в очередь, а не теряется', async () => {
    globalThis.fetch = (() => Promise.reject(new Error('офлайн'))) as typeof fetch;
    const { cancelReminder } = await import('./push');
    await cancelReminder('t1', true);
    expect(pendingReminderRetries()).toEqual(['t1']);
  });

  it('если сети всё ещё нет — задача остаётся в очереди', async () => {
    localStorage.setItem('life-hub-push-sub', JSON.stringify({ endpoint: 'https://push/x' }));
    globalThis.fetch = (() => Promise.reject(new Error('офлайн'))) as typeof fetch;

    const { retryPendingReminders } = await import('./push');
    queueReminderRetry('t1');

    const done = await retryPendingReminders(async () => [
      { id: 't1', title: 'Позвонить', dueDate: '2099-01-01', dueTime: '14:30', remindBefore: 15 },
    ]);

    expect(done).toBe(0);
    expect(pendingReminderRetries()).toEqual(['t1']);
  });
});

describe('постановка напоминания при сбое', () => {
  const task = {
    id: 't1',
    title: 'Позвонить в банк',
    dueDate: '2099-01-01',
    dueTime: '14:30',
    remindBefore: 15,
  };

  beforeEach(() => {
    store.clear();
    vi.resetModules();
    localStorage.setItem('life-hub-push-sub', JSON.stringify({ endpoint: 'https://push/x' }));
  });

  it('нет сети — задача попадает в очередь повторов', async () => {
    globalThis.fetch = (() => Promise.reject(new Error('офлайн'))) as typeof fetch;
    const { scheduleReminder } = await import('./push');

    await scheduleReminder(task);

    expect(pendingReminderRetries()).toEqual(['t1']);
  });

  it('сервер ответил отказом — тоже в очередь: напоминания нет', async () => {
    // Без проверки ответа отказ выглядел бы как успех: исключения нет, значит
    // «поставили». А напоминания при этом не существует.
    globalThis.fetch = (() => Promise.resolve(new Response('', { status: 500 }))) as typeof fetch;
    const { scheduleReminder } = await import('./push');

    await scheduleReminder(task);

    expect(pendingReminderRetries()).toEqual(['t1']);
  });

  it('удачная постановка снимает задачу с очереди', async () => {
    queueReminderRetry('t1');
    globalThis.fetch = (() =>
      Promise.resolve(new Response('{"ok":true}', { status: 200 }))) as typeof fetch;
    const { scheduleReminder } = await import('./push');

    await scheduleReminder(task);

    expect(pendingReminderRetries()).toEqual([]);
  });

  it('ушло без текста (база ключа не открылась) — задача остаётся в очереди', async () => {
    // Сервер принял, но текст не запечатан: придёт нейтральное «Напоминание».
    // Повтор запечатает название, когда база ключа оживёт.
    const idb = globalThis.indexedDB;
    globalThis.indexedDB = { open: () => { throw new Error('IDB down'); } } as unknown as IDBFactory;
    const sent: { body: string }[] = [];
    globalThis.fetch = ((_u: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    }) as typeof fetch;
    try {
      const { scheduleReminder } = await import('./push');
      await scheduleReminder(task);
    } finally {
      globalThis.indexedDB = idb;
    }
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toBe('');
    expect(pendingReminderRetries()).toEqual(['t1']);
  });
});

describe('снятие напоминания общей задачи', () => {
  beforeEach(() => {
    store.clear(); // подписки на этом телефоне нет: уведомления не включали
    vi.resetModules();
  });

  it('уходит на сервер и без своей подписки, а личное — нет', async () => {
    // Напоминание семейной задачи ставил телефон другого участника. Раньше
    // отметка «выполнена» с телефона без уведомлений до сервера не доходила,
    // и автор получал напоминание о сделанном деле.
    const calls: string[] = [];
    globalThis.fetch = ((url: RequestInfo | URL) => {
      calls.push(String(url));
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    }) as typeof fetch;
    const { cancelReminder } = await import('./push');

    await cancelReminder('t1');
    expect(calls).toEqual([]);
    await cancelReminder('t1', true);
    expect(calls.map((u) => new URL(u).pathname)).toEqual(['/cancel']);
  });
});

describe('задача пришла синхронизацией с другого устройства', () => {
  const base = { id: 't1', title: 'Позвонить в банк', dueDate: '2099-01-01', dueTime: '14:30', remindBefore: 15 };
  let calls: string[];
  beforeEach(() => {
    store.clear();
    vi.resetModules();
    calls = [];
    globalThis.fetch = ((url: RequestInfo | URL) => {
      calls.push(new URL(String(url)).pathname);
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    }) as typeof fetch;
  });
  const withSub = () => localStorage.setItem('life-hub-push-sub', JSON.stringify({ endpoint: 'https://push/x' }));

  it('выполнили на маке без уведомлений — телефон снимает напоминание', async () => {
    withSub();
    const { reconcileIncomingReminder } = await import('./push');
    await reconcileIncomingReminder(base, { ...base, completedAt: '2026-09-25T10:00:00.000Z' });
    expect(calls).toEqual(['/cancel']);
  });

  it('перенесли время — телефон ставит напоминание заново, на новое время', async () => {
    withSub();
    const { reconcileIncomingReminder } = await import('./push');
    await reconcileIncomingReminder(base, { ...base, dueTime: '16:00' });
    expect(calls).toEqual(['/schedule']);
  });

  it('правка без отношения к напоминанию (заметки) — на сервер не ходит', async () => {
    withSub();
    const { reconcileIncomingReminder } = await import('./push');
    await reconcileIncomingReminder(base, { ...base });
    expect(calls).toEqual([]);
  });

  it('задача без напоминания — на сервер не ходит', async () => {
    withSub();
    const { reconcileIncomingReminder } = await import('./push');
    const plain = { ...base, remindBefore: null };
    await reconcileIncomingReminder(plain, { ...plain, completedAt: '2026-09-25T10:00:00.000Z' });
    expect(calls).toEqual([]);
  });

  it('устройство без уведомлений ничего не сводит', async () => {
    const { reconcileIncomingReminder } = await import('./push');
    await reconcileIncomingReminder(base, { ...base, completedAt: '2026-09-25T10:00:00.000Z' });
    expect(calls).toEqual([]);
  });
});

// Дело с часом напоминает само (den-2): «Захват» ставит сразу много.
describe('напоминания пачке новых дел', () => {
  const H = 3_600_000;
  const pad = (n: number) => String(n).padStart(2, '0');
  const due = (at: number) => {
    const d = new Date(at);
    return { dueDate: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, dueTime: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
  };
  /** Дело n — через n минут. */
  const list = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({
      id: `t${from + i}`, title: 'Дело', ...due(Date.now() + (from + i) * 60_000), remindBefore: 0,
    }));

  let calls: string[];
  let placed: Set<string>;
  let accept: () => Response | Promise<Response>;
  beforeEach(() => {
    store.clear();
    vi.resetModules();
    // Настоящее шифрование заканчивает пачку вразнобой, и порядок запросов плавал бы.
    vi.doMock('./reminderSeal', () => ({ sealReminderText: async () => 'e2e1:x' }));
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-12T09:00:10') });
    localStorage.setItem('life-hub-push-sub', JSON.stringify({ endpoint: 'https://push/x' }));
    calls = [];
    placed = new Set();
    accept = () => new Response('{}');
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const { taskId } = JSON.parse(String(init.body)) as { taskId: string };
      const path = new URL(url).pathname;
      calls.push(`${path} ${taskId}`);
      if (path === '/cancel') {
        placed.delete(taskId);
        return new Response('{}');
      }
      const res = await accept();
      if (res.ok) placed.add(taskId);
      return res;
    }) as typeof fetch;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('./reminderSeal');
  });

  it('ближайшие первыми; без часа, без напоминания и прошедшие на сервер не ходят', async () => {
    const { autoRemind, scheduleReminders } = await import('./push');
    expect([autoRemind('10:00'), autoRemind(null)]).toEqual([0, null]);
    const [a, b] = list(1, 2);
    await scheduleReminders([
      b,
      { ...a, id: 'без часа', dueTime: null, remindBefore: autoRemind(null) },
      { ...a, id: 'прошло', ...due(Date.now() - H) },
      a,
    ]);
    expect(calls).toEqual(['/schedule t1', '/schedule t2']);
    expect(pendingReminderRetries()).toEqual([]);
  });

  it('обещает «напомню» только о том, что впереди, и только с уведомлениями', async () => {
    const { remindNote } = await import('./push');
    const later = due(Date.now() + H);
    expect(remindNote(later, true)).toBe('напомню');
    expect(remindNote(later, false)).toBeNull();
    expect(remindNote(due(Date.now() - H), true)).toBe('время уже прошло');
    expect(remindNote({ ...later, dueTime: null }, true)).toBeNull();
  });

  it('больше предела сервера: ближайшие 200 встают, остальные — в следующий час, без стука каждую минуту', async () => {
    const tasks = list(1, 260);
    let left = 200;
    accept = () => (left-- > 0 ? new Response('{}') : new Response('{}', { status: 429 }));
    const { retryPendingReminders, scheduleReminders } = await import('./push');
    await scheduleReminders([...tasks].reverse());
    expect(placed.size).toBe(200);
    expect(placed.has('t200')).toBe(true);
    expect(pendingReminderRetries()).toHaveLength(60);

    const load = async (ids: string[]) => tasks.filter((t) => ids.includes(t.id));
    calls = [];
    await retryPendingReminders(load);
    expect(calls).toEqual(['/schedule t201']);

    left = 200; // новый час
    await retryPendingReminders(load);
    expect(placed.size).toBe(260);
    expect(pendingReminderRetries()).toEqual([]);
  });

  it('длинный список без сети не выпадает из очереди', async () => {
    const tasks = list(1, 260);
    accept = () => Promise.reject(new Error('офлайн'));
    const { retryPendingReminders, scheduleReminders } = await import('./push');
    await scheduleReminders(tasks);
    expect(placed.size).toBe(0);
    accept = () => new Response('{}');
    await retryPendingReminders(async (ids) => tasks.filter((t) => ids.includes(t.id)));
    expect(placed.size).toBe(260);
  });

  it('«Вернуть», пока постановки в пути: снятие уходит после них', async () => {
    let arrive = () => {};
    const slow = new Promise<void>((r) => (arrive = r));
    accept = () => slow.then(() => new Response('{}'));
    const { cancelReminders, scheduleReminders } = await import('./push');
    const tasks = list(1, 3);
    const undone = cancelReminders(tasks, scheduleReminders(tasks));
    // Приложение закроют прямо сейчас — снимет повтор очереди.
    expect(pendingReminderRetries()).toEqual(['t1', 't2', 't3']);
    arrive();
    await undone;
    expect(placed.size).toBe(0);
    expect(pendingReminderRetries()).toEqual([]);
  });

  it('«Вернуть» при плохой связи: один ответ пришёл, второй завис, приложение закрыли — снимет повтор', async () => {
    accept = () => (calls.at(-1) === '/schedule t1' ? new Response('{}') : new Promise<Response>(() => {}));
    const { cancelReminders, scheduleReminders } = await import('./push');
    const tasks = list(1, 2);
    void cancelReminders(tasks, scheduleReminders(tasks));
    await vi.waitFor(() => expect([...placed]).toEqual(['t1']));
    await vi.waitFor(() => expect(calls).toContain('/schedule t2'));
    expect(pendingReminderRetries()).toEqual(['t1', 't2']);

    vi.resetModules(); // открыли заново: дела уже в «Корзине»
    await (await import('./push')).retryPendingReminders(async () => []);
    expect(placed.size).toBe(0);
    expect(pendingReminderRetries()).toEqual([]);
  });

  it('снятие не дождалось ответа — остаётся в очереди; опоздавшая постановка — тоже', async () => {
    const [task] = list(1, 1);
    let arrive = () => {};
    const slow = new Promise<void>((r) => (arrive = r));
    accept = () => slow.then(() => new Response('{}'));
    const { cancelReminder, retryPendingReminders, scheduleReminder } = await import('./push');
    const sent = scheduleReminder(task);
    await vi.waitFor(() => expect(calls).toEqual(['/schedule t1']));
    const off = cancelReminder('t1', true); // отметили, пока постановка в пути
    expect(pendingReminderRetries()).toEqual(['t1']);
    await off;
    arrive();
    await sent;
    expect([...placed]).toEqual(['t1']); // сервер принял их не по порядку
    await retryPendingReminders(async () => []);
    expect(placed.size).toBe(0);
    expect(pendingReminderRetries()).toEqual([]);
  });

  it('повтор посреди пачки не шлёт второй раз то, что уже встало', async () => {
    const tasks = list(1, 60);
    accept = () => new Promise((r) => setTimeout(() => r(new Response('{}')), 20));
    const { retryPendingReminders, scheduleReminders } = await import('./push');
    await Promise.all([scheduleReminders(tasks), retryPendingReminders(async (ids) => tasks.filter((t) => ids.includes(t.id)))]);
    expect(placed.size).toBe(60);
    expect(calls.length).toBeLessThan(65);
  });
});
