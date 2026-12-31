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

import { setConsentFlag } from './consent';
import { cancelReminder, reconcileIncomingReminder, retryPendingReminders, scheduleReminder, snoozeAt, snoozeReminder, type ReminderTask } from './push';
import { pendingReminderRetries, queueReminderRetry } from './reminderQueue';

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
/** Медленная сеть: на каждый запрос отвечает тест, в каком порядке захочет. */
const slow = () => {
  const calls: { path: string; ok(): void; fail(): void }[] = [];
  globalThis.fetch = ((url: string) =>
    new Promise<Response>((resolve, reject) => {
      calls.push({ path: new URL(url).pathname, ok: () => resolve(new Response('{"ok":true}')), fail: () => reject(new Error('обрыв')) });
    })) as typeof fetch;
  return calls;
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

  it.each([
    ['завтра вечером — «1 день», хотя до него 37 часов', '2026-09-12T22:00', '2026-09-11T09:00:00', 'Через 1\u00A0день · 22:00'],
    ['послезавтра утром — «2 дня», хотя до него 35 часов', '2026-09-12T07:00', '2026-09-10T20:00:00', 'Через 2\u00A0дня · 07:00'],
  ])('дни считает по календарю: %s', async (_, due, when, text) => {
    const [dueDate, dueTime] = due.split('T');
    await snoozeReminder(task({ dueDate, dueTime, remindBefore: 2880 }), at(when));
    expect(sent[0].body.body).toBe(`Сдать отчёт | ${text}`);
  });

  it('в ночь перевода часов сутки длиннее — «Уже пора» за 25 часов не говорит', async () => {
    vi.stubEnv('TZ', 'Europe/Berlin');
    try {
      await snoozeReminder(task({ dueDate: '2026-10-25', dueTime: '23:45', remindBefore: 2880 }), at('2026-10-25T00:20:00'));
    } finally {
      vi.unstubAllEnvs();
    }
    expect(sent[0].body.body).toBe('Сдать отчёт | Через 1\u00A0день · 23:45');
  });

  it.each([
    ['час', { dueTime: '18:30' }, '2026-09-10T15:30:00'],
    ['запас', { remindBefore: 60 }, '2026-09-10T16:15:00'],
  ])('сменили %s — отложенное отменено, напомнит по-новому', async (_, change, when) => {
    const before = task({ dueTime: '17:15', remindBefore: 180 });
    await snoozeReminder(before, NOW + 3_600_000);
    await scheduleReminder({ ...before, ...change });
    expect(sent[1]).toMatchObject({ path: '/schedule', body: { fireAt: at(when) } });
  });

  it.each([
    ['перенесли на 16:00', snoozeAt('evening', task()), task(), { dueTime: '16:00' }],
    ['«Завтра», потом вернули на сегодня', at('2026-09-11T14:15:00'), task({ dueDate: '2026-09-11' }), { dueDate: '2026-09-10', dueTime: '16:00' }],
  ])('отменённое новым сроком не возвращается, когда и тот прошёл: %s', async (_, when, before, change) => {
    await snoozeReminder(before, when);
    const after = { ...before, ...change };
    await scheduleReminder(after);
    vi.setSystemTime(at('2026-09-10T16:30:00'));
    await scheduleReminder({ ...after, title: 'Сдать отчёт в банк' });
    expect(sent.map((s) => s.path)).toEqual(['/schedule', '/schedule', '/cancel']);
  });

  it('«Завтра» нажали по ошибке и вернули срок на сегодня — завтра не напомнит', async () => {
    const moved = task({ dueDate: '2026-09-11' });
    await snoozeReminder(moved, at('2026-09-11T14:15:00'));
    vi.setSystemTime(NOW + 60_000);
    await scheduleReminder(task());
    expect(sent.map((s) => s.path)).toEqual(['/schedule', '/cancel']);
  });

  it('то же у дела «за день», когда срок вернули на другом устройстве', async () => {
    const before = task({ remindBefore: 1440 });
    const moved = { ...before, dueDate: '2026-09-11' };
    await snoozeReminder(moved, at('2026-09-11T09:00:00'));
    vi.setSystemTime(NOW + 60_000);
    await reconcileIncomingReminder(moved, before);
    expect(sent.map((s) => s.path)).toEqual(['/schedule', '/cancel']);
  });

  it.each([
    ['на завтра, а напоминать надо было сегодня', { remindBefore: 1440 }, '2026-09-11', 'Через 23\u00A0ч · 14:15'],
    ['просроченную — на сегодня', { dueDate: '2026-09-09' }, '2026-09-10', 'Уже пора · 14:15'],
  ])('срок перенесли вперёд, но напоминать по нему поздно, — отложенное цело: %s', async (_, extra, dueDate, text) => {
    const before = task(extra);
    await snoozeReminder(before, NOW + 3_600_000);
    vi.setSystemTime(NOW + 60_000);
    await scheduleReminder({ ...before, dueDate });
    expect(sent[1]).toMatchObject({ path: '/schedule', body: { fireAt: NOW + 3_600_000, body: `Сдать отчёт | ${text}` } });
  });

  it.each([
    ['свой час впереди — напомнит по нему, вернули — снова в отложенное', '09:12', '2026-09-10T14:15:00'],
    ['отложили за полночь — перенос его не снимает', '23:10', '2026-09-11T00:10:00'],
  ])('просроченную перенесли на сегодня и нажали «Вернуть»: %s', async (_, now, moved) => {
    vi.setSystemTime(at(`2026-09-10T${now}:00`));
    const late = task({ dueDate: '2026-09-08' });
    const when = snoozeAt('hour', late);
    await snoozeReminder(late, when);
    await scheduleReminder({ ...late, dueDate: '2026-09-10' });
    await scheduleReminder(late);
    expect(sent.map((s) => s.body.fireAt)).toEqual([when, at(moved), when]);
  });

  it.each([
    ['здесь', (_: ReminderTask, after: ReminderTask) => scheduleReminder(after)],
    ['на другом устройстве', reconcileIncomingReminder],
  ])('сдвинули на день раньше по ошибке и вернули %s — отложенное снова в силе', async (_, edit) => {
    const early = task({ dueDate: '2026-09-09' });
    await snoozeReminder(task(), NOW + 3_600_000);
    vi.setSystemTime(NOW + 60_000);
    await edit(task(), early);
    await edit(early, task());
    expect(sent.map((s) => [s.path, s.body.fireAt])).toEqual([
      ['/schedule', NOW + 3_600_000],
      ['/cancel', undefined],
      ['/schedule', NOW + 3_600_000],
    ]);
  });

  it('«за неделю»: срок сдвинули на день раньше, но он ещё впереди — отложенное цело', async () => {
    const week = task({ dueDate: '2026-09-13', remindBefore: 10080 });
    await snoozeReminder(week, NOW + 3_600_000);
    await scheduleReminder({ ...week, dueDate: '2026-09-12' });
    expect(sent.at(-1)).toMatchObject({ path: '/schedule', body: { fireAt: NOW + 3_600_000 } });
  });

  it('на паузе согласия убрали напоминание и поставили такое же — отложенное забыто', async () => {
    await snoozeReminder(task(), NOW + 3_600_000);
    vi.setSystemTime(NOW + 60_000);
    setConsentFlag(false);
    await scheduleReminder(task({ remindBefore: null }));
    await scheduleReminder(task());
    setConsentFlag(true);
    await retryPendingReminders(async () => [task()]);
    expect(sent.map((s) => s.path)).toEqual(['/schedule', '/cancel']);
  });

  it('час сменили у просроченной — отложенное цело, хотя день срока уже прошёл', async () => {
    const late = task({ dueDate: '2026-09-09' });
    await snoozeReminder(late, NOW + 3_600_000);
    await scheduleReminder({ ...late, dueTime: '16:00' });
    expect(sent.map((s) => [s.path, s.body.fireAt])).toEqual(Array(2).fill(['/schedule', NOW + 3_600_000]));
  });

  it('час сменили так, что напоминать по-новому уже поздно, — отложенное цело и говорит о новом часе', async () => {
    const before = task({ dueTime: '17:15', remindBefore: 180 });
    await snoozeReminder(before, NOW + 3_600_000);
    vi.setSystemTime(NOW + 60_000);
    // Правка с другого устройства, потом ещё одна — так же пишет и семейная задача.
    await reconcileIncomingReminder(before, { ...before, dueTime: '16:15' });
    await scheduleReminder({ ...before, dueTime: '16:00' });
    expect(sent.slice(1)).toMatchObject([
      { path: '/schedule', body: { fireAt: NOW + 3_600_000, body: 'Сдать отчёт | Через 1\u00A0ч · 16:15' } },
      { path: '/schedule', body: { fireAt: NOW + 3_600_000, body: 'Сдать отчёт | Через 45\u00A0мин · 16:00' } },
    ]);
    await scheduleReminder({ ...before, remindBefore: null }); // напоминание выключили совсем
    await scheduleReminder(before); // и включили снова: отложенное уже забыто
    expect(sent.slice(3).map((s) => s.path)).toEqual(['/cancel', '/cancel']);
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

describe('очередь повтора на плохой связи', () => {
  it.each([
    ['перенесли', () => scheduleReminder(task({ dueDate: '2026-09-11' }))],
    ['сделали', () => cancelReminder('t1', true)],
  ])('задачу %s, а ответ на прежний запрос пришёл последним — новый остаётся в очереди', async (_, change) => {
    const calls = slow();
    const first = scheduleReminder(task({ dueTime: '16:00' }));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const second = change();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[1].fail();
    await second;
    calls[0].ok();
    await first;
    expect(pendingReminderRetries()).toEqual(['t1']);
  });

  it('две правки: первая дошла, вторая нет — вторая ждёт повтора', async () => {
    const calls = slow();
    const first = scheduleReminder(task({ dueTime: '16:00' }));
    const second = scheduleReminder(task({ dueDate: '2026-09-11' }));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[0].ok();
    await first;
    // И пока ответа нет: приложение могут закрыть, не дождавшись неудачи.
    expect(pendingReminderRetries()).toEqual(['t1']);
    calls[1].fail();
    await second;
    expect(pendingReminderRetries()).toEqual(['t1']);
  });

  it('пока повторяется одна задача, другую перенесли — ставится новый срок, а не прочитанный в начале', async () => {
    const rows: Record<string, ReminderTask> = { t1: task({ dueTime: '16:00' }), t2: task({ id: 't2', dueTime: '17:00' }) };
    queueReminderRetry('t1');
    queueReminderRetry('t2');
    const calls = slow();
    const retry = retryPendingReminders(async (ids) => ids.map((id) => rows[id]));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    rows.t2 = { ...rows.t2, dueTime: '18:00' };
    online();
    calls[0].ok();
    await retry;
    expect(sent).toMatchObject([{ path: '/schedule', body: { taskId: 't2', fireAt: at('2026-09-10T18:00:00') } }]);
  });

  it.each([
    ['сделали', undefined],
    ['оставили без напоминания', task({ id: 't2', remindBefore: null })],
  ])('задачу %s без сети — её снятие уходит первым: ответа на постановку могут не дождаться', async (_, t2) => {
    const rows: Record<string, ReminderTask | undefined> = { t1: task({ dueTime: '16:00' }), t2, t3: task({ id: 't3' }) };
    // t3 отложена: свой срок прошёл, но её ставят, а не снимают.
    await snoozeReminder(rows.t3!, NOW + 3_600_000);
    for (const id of ['t1', 't3', 't2']) queueReminderRetry(id);
    const calls = slow();
    void retryPendingReminders(async (ids) => ids.flatMap((id) => rows[id] ?? []));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].path).toBe('/cancel');
  });

  it('пока снималась одна задача, отметку с другой сняли — её напоминание остаётся', async () => {
    const rows: Record<string, ReminderTask> = {};
    queueReminderRetry('t1');
    queueReminderRetry('t2');
    const calls = slow();
    const retry = retryPendingReminders(async (ids) => ids.flatMap((id) => rows[id] ?? []));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    online();
    rows.t2 = task({ id: 't2', dueTime: '18:00' });
    calls[0].ok();
    await retry;
    expect(sent).toMatchObject([{ path: '/schedule', body: { taskId: 't2' } }]);
  });

  it('пока повторяется одна задача, другую отложили — отложенное не снимается', async () => {
    // t1 сделали без сети: снятия уходят первыми, и t2 с прошедшим сроком — среди них.
    const rows: Record<string, ReminderTask> = { t2: task({ id: 't2' }) };
    queueReminderRetry('t1');
    queueReminderRetry('t2');
    const calls = slow();
    const retry = retryPendingReminders(async (ids) => ids.flatMap((id) => rows[id] ?? []));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    online();
    const next = { ...rows.t2, dueDate: '2026-09-11' };
    await snoozeReminder(next, at('2026-09-11T14:15:00'), async () => void (rows.t2 = next));
    calls[0].ok();
    await retry;
    expect(new Set(sent.map((s) => `${s.path} ${s.body.fireAt}`))).toEqual(new Set([`/schedule ${at('2026-09-11T14:15:00')}`]));
  });
});
