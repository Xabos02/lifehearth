import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// «Через час», «Вечером», «Завтра» с карточки напоминания. Ошибка здесь не
// видна на экране: она всплывёт уведомлением не в то время или не всплывёт
// совсем, — поэтому и время, и то, что уходит на сервер, проверяются прямо.

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
} as Storage;

// Текст уходит шифротекстом; здесь важно, какой он, а не как закрыт.
vi.mock('./reminderSeal', () => ({ sealReminderText: async (title: string, body: string) => `${title} | ${body}` }));

import { cancelReminder, reconcileIncomingReminder, retryPendingReminders, scheduleReminder, snoozeAt, snoozeReminder, type ReminderTask } from './push';
import { pendingReminderRetries } from './reminderQueue';

const at = (iso: string) => new Date(iso).getTime();
const NOW = at('2026-09-10T14:15:00');
const task = (extra: Partial<ReminderTask> = {}): ReminderTask => ({
  id: 't1',
  title: 'Сдать отчёт',
  dueDate: '2026-09-10',
  dueTime: '14:15',
  remindBefore: 0,
  ...extra,
});

let sent: { path: string; body: Record<string, unknown> }[];
const online = () => {
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
    return new Response('{"ok":true}');
  }) as typeof fetch;
};
const offline = () => {
  globalThis.fetch = (() => Promise.reject(new Error('офлайн'))) as typeof fetch;
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  localStorage.clear();
  localStorage.setItem('life-hub-push-sub', JSON.stringify({ endpoint: 'https://push/x' }));
  sent = [];
  online();
});
afterEach(() => void vi.useRealTimers());

describe('когда напомнит кнопка', () => {
  it('«Через час» и «Вечером»', () => {
    expect(snoozeAt('hour', task())).toBe(NOW + 3_600_000);
    expect(snoozeAt('evening', task())).toBe(at('2026-09-10T19:00:00'));
  });

  it.each([
    ['перенесённая на завтра — в своё время', { dueDate: '2026-09-11' }, '2026-09-11T14:15:00'],
    ['с запасом «за 30 мин» — за 30 минут', { dueDate: '2026-09-11', remindBefore: 30 }, '2026-09-11T13:45:00'],
    ['без часа — утром', { dueDate: '2026-09-11', dueTime: null }, '2026-09-11T09:00:00'],
    ['«за день», срок завтра — утром, а не сегодня', { dueDate: '2026-09-11', remindBefore: 1440 }, '2026-09-11T09:00:00'],
    ['дело раньше утра — к самому делу', { dueDate: '2026-09-11', dueTime: '07:30', remindBefore: 1440 }, '2026-09-11T07:30:00'],
    ['«за неделю» — завтра утром', { dueDate: '2026-09-17', remindBefore: 10080 }, '2026-09-11T09:00:00'],
  ])('«Завтра»: %s', (_, extra, when) => {
    expect(snoozeAt('tomorrow', task(extra))).toBe(at(when));
  });
});

describe('отложенное напоминание', () => {
  it('ставится на своё время, и сервер получает те же поля, что раньше', async () => {
    expect(await snoozeReminder(task(), NOW + 3_600_000)).toBe(true);
    expect(sent).toEqual([
      {
        path: '/schedule',
        body: {
          taskId: 't1',
          fireAt: NOW + 3_600_000,
          title: '',
          body: 'Сдать отчёт | Уже пора · 14:15',
          subscription: { endpoint: 'https://push/x' },
        },
      },
    ]);
    expect(pendingReminderRetries()).toEqual([]);
  });

  it.each([
    ['дело через два часа', { dueTime: '17:15', remindBefore: 180 }, 'Через 2\u00A0ч · 17:15'],
    ['дело через шесть дней', { dueDate: '2026-09-16', dueTime: null, remindBefore: 10080 }, 'Через 6\u00A0дней'],
    ['день дела уже прошёл — «Сегодня» было бы неправдой', { dueDate: '2026-09-09', dueTime: null }, ''],
  ])('говорит, сколько осталось от нового времени: %s', async (_, extra, text) => {
    await snoozeReminder(task(extra), NOW + 3_600_000);
    expect(sent[0].body.body).toBe(`Сдать отчёт | ${text}`);
  });

  it('правка названия его не снимает, а новый срок — отменяет', async () => {
    await snoozeReminder(task(), NOW + 3_600_000);
    await scheduleReminder(task({ title: 'Сдать отчёт в банк' }));
    expect(sent[1]).toMatchObject({ path: '/schedule', body: { fireAt: NOW + 3_600_000 } });
    await scheduleReminder(task({ dueDate: '2026-09-12' }));
    expect(sent[2]).toMatchObject({ path: '/schedule', body: { fireAt: at('2026-09-12T14:15:00') } });
  });

  it('задачу отметили — отложенного больше нет', async () => {
    await snoozeReminder(task(), NOW + 3_600_000);
    await cancelReminder('t1', true);
    vi.setSystemTime(NOW + 60_000);
    await scheduleReminder(task()); // отметку сняли: срок прошёл, напоминать не о чем
    expect(sent.map((s) => s.path)).toEqual(['/schedule', '/cancel', '/cancel']);
  });

  it('без сети — ждёт в очереди и встаёт на то же время, а не снимается как прошедшее', async () => {
    offline();
    expect(await snoozeReminder(task(), NOW + 3_600_000)).toBe(false);
    expect(pendingReminderRetries()).toEqual(['t1']);
    online();
    vi.setSystemTime(NOW + 20 * 60_000);
    await retryPendingReminders(async () => [task()]);
    expect(sent).toMatchObject([{ path: '/schedule', body: { fireAt: NOW + 3_600_000 } }]);
    expect(pendingReminderRetries()).toEqual([]);
  });

  it('сервер отказал — не успех: ждёт в очереди', async () => {
    globalThis.fetch = (async () => new Response('{}', { status: 429 })) as typeof fetch;
    expect(await snoozeReminder(task(), NOW + 3_600_000)).toBe(false);
    expect(pendingReminderRetries()).toEqual(['t1']);
  });

  it('повтор очереди снял отметку, пока записывался срок, — напоминание всё равно встаёт', async () => {
    // Согласие дали прямо с карточки: «Принимаю» запускает и повтор, а тот
    // читает ещё прежний срок и считает напоминание прошедшим.
    const next = task({ dueDate: '2026-09-11', remindBefore: 1440 });
    const when = at('2026-09-11T09:00:00');
    expect(await snoozeReminder(next, when, () => cancelReminder('t1'))).toBe(true);
    expect(sent.at(-1)).toMatchObject({ path: '/schedule', body: { fireAt: when } });
  });

  it('другой телефон отложил дело «за день» на завтра — этот его напоминание не снимает', async () => {
    vi.setSystemTime(NOW + 60_000);
    const before = task({ remindBefore: 1440 });
    await reconcileIncomingReminder(before, { ...before, dueDate: '2026-09-11' });
    await reconcileIncomingReminder(undefined, { ...before, dueDate: '2026-09-11' });
    expect(sent).toEqual([]);
    // А своё, ещё не прошедшее, снимает: дело сдвинули с завтра на прошедший час.
    await reconcileIncomingReminder(task({ dueDate: '2026-09-11' }), task());
    expect(sent.map((s) => s.path)).toEqual(['/cancel']);
  });

  it('встаёт в очередь до запроса: телефон могут убрать, не дождавшись ответа', async () => {
    let queued: string[] = [];
    globalThis.fetch = (async () => {
      queued = pendingReminderRetries();
      return new Response('{"ok":true}');
    }) as typeof fetch;
    await snoozeReminder(task(), NOW + 3_600_000);
    expect(queued).toEqual(['t1']);
  });

  it('новый срок записывается, когда отложенное уже помечено', async () => {
    // Семейная задача при записи сама ставит напоминание (syncReminder): в
    // 14:15 «Завтра» с напоминанием «за день» сняло бы его как прошедшее.
    const next = task({ dueDate: '2026-09-11', remindBefore: 1440 });
    await snoozeReminder(next, at('2026-09-11T09:00:00'), () => scheduleReminder(next));
    expect(sent.map((s) => [s.path, s.body.fireAt])).toEqual([
      ['/schedule', at('2026-09-11T09:00:00')],
      ['/schedule', at('2026-09-11T09:00:00')],
    ]);
  });
});
