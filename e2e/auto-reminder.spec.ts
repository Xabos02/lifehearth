import type { Page } from '@playwright/test';
import { expect, openApp, seedSyncAccount, test, WORKER_MATCH } from './fixtures';

// Дело с часом напоминает само (den-2): написали «завтра в 10» — колокольчик
// ставить не надо. Сервер подставной, время страницы — вторник, 12 января 2027, 14:15.

type Sent = { path: string; id: string; at?: string; open: string };
const DAY = '2027-01-12';

/** push: 'on' — уведомления включены; 'off' — ещё не спрашивали, разрешат по кнопке. */
async function start(page: Page, path: string, push: 'on' | 'off' = 'on') {
  const sent: Sent[] = [];
  const net = { on: true };
  await page.context().route(WORKER_MATCH, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (!net.on) return route.abort('internetdisconnected');
    if (pathname === '/schedule' || pathname === '/cancel') {
      const { taskId, fireAt, title, body } = route.request().postDataJSON();
      const at = fireAt && new Date(fireAt).toLocaleString('sv').slice(0, 16);
      // «Фокус» при запуске снимает свой сигнал — это не про дела.
      if (!taskId.startsWith('pomodoro')) sent.push({ path: pathname, id: taskId, at, open: `${title}${body ?? ''}` });
    }
    return route.fulfill({ json: { ok: true }, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.clock.install({ time: new Date(2027, 0, 12, 14, 15, 20) });
  // Разрешение headless-Chromium не даёт — подставляем до скриптов приложения.
  await page.addInitScript((on) => {
    let allowed = on;
    Object.defineProperty(Notification, 'permission', { get: () => (allowed ? 'granted' : 'default') });
    // Устройство в тестах — iPhone: там уведомления есть только у установленного.
    Object.defineProperty(navigator, 'standalone', { get: () => true });
    Notification.requestPermission = async () => ((allowed = true), 'granted');
    const sub = { endpoint: 'https://push.example/x' };
    if (on) localStorage.setItem('life-hub-push-sub', JSON.stringify(sub));
    const reg = { pushManager: { getSubscription: async () => null, subscribe: async () => sub }, getNotifications: async () => [] };
    Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve(reg) });
  }, push === 'on');
  await openApp(page, path);
  return { sent, net };
}

const tasks = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.tasks.toArray())
      .filter((t) => !t.deletedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(({ id, title, dueTime, remindBefore }) => ({ id, title, dueTime, remindBefore }));
  });
const quick = (page: Page) => page.getByPlaceholder('Что нужно сделать?');
const add = async (page: Page, text: string) => {
  await quick(page).fill(text);
  await quick(page).press('Enter');
  await expect(quick(page)).toHaveValue('');
};

test('быстрый ввод: «напомню» видно заранее, напоминание встаёт ровно в срок, отметка раньше срока его снимает', async ({ page }) => {
  const { sent } = await start(page, '/tasks');
  await quick(page).fill('Позвонить маме завтра в 10');
  await expect(page.getByText('завтра · в 10:00 · напомню')).toBeVisible();
  await expect(page.getByText(/не напомню/)).toHaveCount(0);
  await quick(page).press('Enter');
  await expect.poll(() => sent.length).toBe(1);
  const [{ id }] = await tasks(page);
  // Час — да, названия открытым текстом — нет.
  expect(sent[0]).toMatchObject({ path: '/schedule', id, at: '2027-01-13 10:00' });
  expect(sent[0].open).not.toContain('маме');
  const row = page.locator('[data-task-id]', { hasText: 'Позвонить маме' });
  await expect(row.getByLabel('Напоминание включено')).toBeVisible();

  await row.getByRole('button', { name: 'Выполнить' }).click();
  await expect.poll(() => sent.at(-1)).toMatchObject({ path: '/cancel', id });
});

test('без часа — как раньше, без напоминания; час уже прошёл — сказано сразу, сервер не трогаем', async ({ page }) => {
  const { sent } = await start(page, './');
  await add(page, 'Полить цветы завтра');
  await quick(page).fill('Созвон сегодня в 9');
  await expect(page.getByText('сегодня · в 09:00 · время уже прошло')).toBeVisible();
  await quick(page).press('Enter');
  await add(page, 'Проверить духовку через 5 минут');
  await expect.poll(() => sent).toMatchObject([{ path: '/schedule', at: `${DAY} 14:20` }]);
  expect((await tasks(page)).map((t) => [t.title, t.remindBefore]).sort()).toEqual([
    ['Полить цветы', null],
    ['Проверить духовку', 0],
    ['Созвон', 0], // перенесут на завтра — напомнит
  ]);

  // Написали и отвлеклись: минута прошла — обещания больше нет.
  await quick(page).fill('Позвонить сегодня в 14:17');
  await expect(page.getByText('сегодня · в 14:17 · напомню')).toBeVisible();
  await page.clock.runFor(3 * 60_000);
  await expect(page.getByText('сегодня · в 14:17 · время уже прошло')).toBeVisible();
});

test('уведомления выключены: честно сказано, «Включить» рядом — и записанное раньше тоже напомнит', async ({ page }) => {
  const { sent } = await start(page, '/tasks', 'off');
  await add(page, 'Врач в пятницу в 9');
  await quick(page).fill('Позвонить маме завтра');
  await expect(page.getByText('завтра', { exact: true })).toBeVisible();
  await expect(page.getByText(/не напомню/)).toHaveCount(0); // часа нет — и говорить не о чем
  await quick(page).fill('Позвонить маме завтра в 10');
  await expect(page.getByText('завтра · в 10:00', { exact: true })).toBeVisible();
  await expect(page.getByText('Уведомления выключены — не напомню')).toBeVisible();
  expect(sent).toEqual([]);

  await page.getByRole('button', { name: 'Включить', exact: true }).click();
  await expect(page.getByText('завтра · в 10:00 · напомню')).toBeVisible();
  await expect(page.getByText(/не напомню/)).toHaveCount(0);
  await expect(quick(page)).toHaveValue('Позвонить маме завтра в 10');
  await expect.poll(() => sent).toMatchObject([{ path: '/schedule', at: '2027-01-15 09:00' }]);
});

const LIST = `- Молоко, хлеб и сыр
- Забрать посылку завтра до 18:00
- Позвонить в сервис в пятницу в 10
- Оплатить счёт сегодня в 9`;
const shared = (text: string) => `/share?text=${encodeURIComponent(text)}`;
const item = (page: Page, title: string) => page.getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: title }) });

test('«Захват»: каждое дело списка со своим часом напомнит само, «Вернуть» снимает все', async ({ page }) => {
  const { sent } = await start(page, shared(LIST));
  await expect(item(page, 'Забрать посылку')).toContainText('завтра · в 18:00 · напомню');
  await expect(item(page, 'Оплатить счёт')).toContainText('сегодня · в 09:00 · время уже прошло');
  await expect(item(page, 'Молоко')).toContainText('без срока');
  // Дело с галочкой снято — обещать нечего.
  await page.getByRole('checkbox', { name: 'Позвонить в сервис' }).click();
  await expect(item(page, 'Позвонить в сервис')).not.toContainText('напомню');
  await page.getByRole('checkbox', { name: 'Позвонить в сервис' }).click();

  await page.getByRole('button', { name: /^В задачи/ }).click();
  await expect.poll(() => sent.map((s) => `${s.path} ${s.at}`)).toEqual(['/schedule 2027-01-13 18:00', '/schedule 2027-01-15 10:00']);
  const placed = sent.map((s) => s.id);
  await page.waitForTimeout(600); // касание в то же место раньше не считается
  await page.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await expect.poll(() => sent.filter((s) => s.path === '/cancel').map((s) => s.id)).toEqual(expect.arrayContaining(placed));
  expect(await tasks(page)).toEqual([]);
});

test('«Захват» без сети: напоминание встаёт, когда сеть появится', async ({ page }) => {
  const { sent, net } = await start(page, shared('Позвонить маме завтра в 10'));
  await expect(page.getByRole('button', { name: /завтра · в 10:00 · напомню$/ })).toBeVisible();
  net.on = false;
  await page.getByRole('button', { name: /^В задачи/ }).click();
  await expect(page.getByText('Создано', { exact: true })).toBeVisible();
  const [{ id }] = await tasks(page);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('life-hub-reminder-retry'))).toBe(JSON.stringify([id]));
  expect(sent).toEqual([]);

  net.on = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(async () => (await page.clock.runFor(200), sent)).toMatchObject([{ path: '/schedule', id, at: '2027-01-13 10:00' }]);
});

test('«Захват» без уведомлений: одна строка на весь список, и только если в нём есть час', async ({ page }) => {
  await start(page, shared(LIST), 'off');
  const off = page.getByText('Уведомления выключены — не напомню');
  await expect(off).toHaveCount(1);
  // Видна до «В задачи» и на самом маленьком экране: под списком её закрывали кнопки.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 568 });
  const seen = (el: Element) => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
  };
  expect(await off.evaluate(seen)).toBe(true);
  expect(await page.getByRole('button', { name: 'Включить', exact: true }).evaluate(seen)).toBe(true);
  await page.setViewportSize(size);
  await expect(item(page, 'Забрать посылку')).not.toContainText('напомню');
  for (const title of ['Забрать посылку', 'Позвонить в сервис']) await page.getByRole('checkbox', { name: title }).click();
  await expect(off).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Забрать посылку' }).click();
  await page.getByRole('button', { name: 'Включить', exact: true }).click();
  await expect(item(page, 'Забрать посылку')).toContainText('завтра · в 18:00 · напомню');
  await expect(off).toHaveCount(0);
});

test('ассистент: новое дело с часом — «напомню» в карточке ответа; выключены — строка и «Включить»', async ({ page }) => {
  const sse = (events: string[]) => [...events, 'data: [DONE]', ''].join('\n\n');
  const args = JSON.stringify({ title: 'Позвонить маме', due: '2027-01-13', time: '10:00' });
  const bodies: string[] = [];
  await page.route('**/ai/chat', (route) => {
    bodies.push(route.request().postData() ?? '');
    const round = bodies.length % 2
      ? [
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'create_task', arguments: args } }] }, finish_reason: null }] })}`,
          'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
        ]
      : ['data: {"choices":[{"delta":{"content":"Записал."},"finish_reason":"stop"}]}'];
    return route.fulfill({ contentType: 'text/event-stream', body: sse(round) });
  });
  const { sent } = await start(page, '/more/ai', 'off');
  // Свой /ai/chat должен перехватывать раньше общей заглушки сервера — она на контексте.
  await seedSyncAccount(page);
  await page.getByRole('button', { name: 'Доступ к данным' }).click();
  const cards = page.locator('[data-ai-actions]');
  for (const n of [1, 2]) {
    await page.getByPlaceholder('Сообщение…').fill('завтра в 10 позвонить маме');
    await page.getByRole('button', { name: 'Отправить' }).click();
    await expect(cards).toHaveCount(n);
  }
  const card = cards.last();
  await expect(card).toContainText('Уведомления выключены — не напомню');
  // Модель знает то же, что человек, и не обещает лишнего.
  expect(JSON.parse(bodies[1]).messages.find((m: { role: string }) => m.role === 'tool').content).toContain('уведомления на этом устройстве выключены');

  await card.getByRole('button', { name: 'Включить', exact: true }).click();
  await expect(card).toContainText('Новая задача · напомню');
  await expect(cards.first()).toContainText('Новая задача · напомню'); // и в прежних ответах
  const placed = { path: '/schedule', at: '2027-01-13 10:00' };
  await expect.poll(() => sent).toMatchObject([placed, placed]);
  await card.getByRole('button', { name: 'Отменить' }).click();
  await expect(card).not.toContainText('напомню');
  await expect.poll(() => sent.at(-1)?.path).toBe('/cancel');
});

const openForm = async (page: Page) => {
  await page.getByText('Врач', { exact: true }).click();
  return page.getByRole('dialog');
};
const remove = async (page: Page) => (await openForm(page)).getByRole('button', { name: /Удалить/ }).last().click();
const paths = (sent: Sent[]) => sent.map((s) => s.path);

test('удалили и вернули — напоминание снова стоит: из формы, свайпом и из «Корзины»', async ({ page }) => {
  const { sent } = await start(page, '/tasks');
  await add(page, 'Врач завтра в 9');
  const row = page.locator('[data-task-id]', { hasText: 'Врач' });
  const back = ['/schedule', '/cancel', '/schedule'];
  await expect.poll(() => paths(sent)).toEqual(['/schedule']);
  await remove(page);
  await page.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await expect.poll(() => paths(sent)).toEqual(back);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const box = (await row.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 250, y);
  await page.mouse.down();
  for (let x = 240; x >= 60; x -= 20) await page.mouse.move(box.x + x, y);
  await page.mouse.up();
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await page.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await expect.poll(() => paths(sent)).toEqual([...back, '/cancel', '/schedule']);

  await remove(page);
  await expect.poll(() => tasks(page)).toEqual([]);
  await page.goto('/more/trash');
  await page.getByRole('button', { name: 'Восстановить' }).click();
  await expect.poll(() => paths(sent)).toEqual([...back, '/cancel', '/schedule', '/cancel', '/schedule']);
  expect(sent.at(-1)!.at).toBe('2027-01-13 09:00');
});

test('вернули, пока снятие в пути, и сразу отметили — не прозвенит', async ({ page }) => {
  const { sent } = await start(page, '/tasks');
  await add(page, 'Врач завтра в 9');
  await expect.poll(() => paths(sent)).toEqual(['/schedule']);
  let arrive = () => {};
  const slow = new Promise<void>((r) => (arrive = r));
  await page.context().route(/\/cancel$/, async (route) => (await slow, route.fallback()));
  await remove(page);
  await page.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await page.locator('[data-task-id]', { hasText: 'Врач' }).getByRole('button', { name: 'Выполнить' }).click();
  await expect.poll(() => page.evaluate(async () => (await (await import('/src/db/db.ts')).db.tasks.toArray())[0].completedAt)).toBeTruthy();
  arrive();
  await expect.poll(() => paths(sent)).toEqual(['/schedule', '/cancel', '/cancel']);
  await page.waitForTimeout(300);
  expect(sent).toHaveLength(3);
});

test('замороженное дело: «Сохранить» в форме напоминания не ставит, разморозили — встаёт', async ({ page }) => {
  const { sent } = await start(page, '/tasks');
  await add(page, 'Врач завтра в 9');
  await page.getByRole('button', { name: 'Заморозить задачи' }).click();
  await page.getByRole('dialog').getByText('Врач', { exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Заморозить/ }).click();
  await expect.poll(() => paths(sent)).toEqual(['/schedule', '/cancel']);
  await page.getByText('Врач', { exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(sent).toHaveLength(2);
  await page.getByRole('button', { name: 'Разморозить задачу' }).click();
  await expect.poll(() => paths(sent)).toEqual(['/schedule', '/cancel', '/schedule']);
});
