import type { Browser, Page } from '@playwright/test';
import { expect, openApp, test, WORKER_MATCH } from './fixtures';
import { makeServer, randomRawKey } from './syncServer';

// Привычка напоминает о себе, пока не отмечена (lichnoe-1). Что и когда стоит на
// сервере — в юнитах (src/lib/habitReminders.test.ts); здесь форма, кнопки и два
// устройства. Сервер подставной, время страницы — вторник, 12 января 2027, 14:15.

const DAY = '2027-01-12';

/** Включённые уведомления и строки напоминаний на сервере: id → срок. */
async function start(page: Page, { push = true, sync }: { push?: boolean; sync?: ReturnType<typeof makeServer> } = {}) {
  const rows = new Map<string, string>();
  const seen: string[] = [];
  const net = { on: true };
  await page.context().route(WORKER_MATCH, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (!net.on) return route.abort('internetdisconnected');
    if (pathname === '/schedule' || pathname === '/cancel') {
      const body = route.request().postDataJSON();
      if (pathname === '/cancel') rows.delete(body.taskId);
      else rows.set(body.taskId, new Date(body.fireAt).toLocaleString('sv').slice(0, 16));
      seen.push(JSON.stringify(body));
    } else if (sync) return sync.handle(route);
    return route.fulfill({ json: { ok: true }, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.clock.install({ time: new Date(2027, 0, 12, 14, 15, 20) });
  await page.addInitScript((on) => {
    let allowed = on;
    Object.defineProperty(Notification, 'permission', { get: () => (allowed ? 'granted' : 'default') });
    Object.defineProperty(navigator, 'standalone', { get: () => true });
    Notification.requestPermission = async () => ((allowed = true), 'granted');
    const sub = { endpoint: 'https://push.example/x' };
    if (on) localStorage.setItem('life-hub-push-sub', JSON.stringify(sub));
    const reg = { pushManager: { getSubscription: async () => null, subscribe: async () => sub }, getNotifications: async () => [] };
    Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve(reg) });
  }, push);
  await openApp(page, '/more/habits');
  return { days: () => [...rows.values()].sort(), seen, net };
}

const sheet = (page: Page) => page.getByRole('dialog');
const time = (page: Page) => sheet(page).getByLabel('Напомнить в');
const save = async (page: Page) => {
  await sheet(page).getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
};
const today = (page: Page, name: string) => page.getByTestId('habit-row').filter({ hasText: name }).getByRole('button', { name: /Сегодня/ });
const edit = async (page: Page, name: string) => {
  await page.getByTestId('habit-row').filter({ hasText: name }).getByRole('link').click();
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
};
async function add(page: Page, name: string, at?: string) {
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await sheet(page).getByPlaceholder('Например, «Отжимания»').fill(name);
  if (at) await time(page).fill(at);
}

test('час в форме — напоминание на две недели; отметили до срока — сегодня тишина, сняли — снова стоит', async ({ page }) => {
  const { days, seen } = await start(page);
  await add(page, 'Зарядка');
  await expect(sheet(page).getByText('Час не выбран, напоминания нет.')).toBeVisible();
  await time(page).fill('20:00');
  await expect(sheet(page).getByText('Напомню, только если ещё не отмечено.')).toBeVisible();
  await save(page);
  await expect.poll(() => days().length).toBe(14);
  expect(days()[0]).toBe(`${DAY} 20:00`);
  // Час — да, названия — нет.
  expect(seen.join()).not.toContain('Зарядка');

  await today(page, 'Зарядка').click();
  await expect.poll(() => days()[0]).toBe('2027-01-13 20:00');
  await today(page, 'Зарядка').click();
  await expect.poll(() => days()[0]).toBe(`${DAY} 20:00`);

  // Тап по уведомлению при открытом приложении. Начатая форма остаётся на экране.
  const tap = () => page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-url', url: '/more/habits' } })));
  await page.goto('/tasks');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  await page.getByLabel('Название').fill('Купить подарок');
  await tap();
  await page.clock.runFor(500);
  await expect(page.getByLabel('Название')).toHaveValue('Купить подарок');
  await save(page);
  await tap();
  await edit(page, 'Зарядка');
  await expect(sheet(page).getByRole('button', { name: 'Не напоминать здесь' })).toHaveCount(0); // обмена нет — и другого устройства нет
  await expect(time(page)).toHaveValue('20:00');
  await sheet(page).getByRole('button', { name: 'Убрать', exact: true }).click();
  await expect(time(page)).toHaveValue('');
  await save(page);
  await expect.poll(days).toEqual([]);
});

test('без сети: час и отметка доходят, когда связь вернётся', async ({ page }) => {
  const { days, net } = await start(page);
  const online = async () => {
    net.on = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
  };
  net.on = false;
  await add(page, 'Зарядка', '20:00');
  await save(page);
  await page.clock.runFor(300);
  expect(days()).toEqual([]);
  await online();
  await expect.poll(async () => (await page.clock.runFor(200), days().length)).toBe(14);

  net.on = false;
  await today(page, 'Зарядка').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('life-hub-reminder-retry'))).toContain('-');
  expect(days()[0]).toBe(`${DAY} 20:00`);
  await online();
  await expect.poll(async () => (await page.clock.runFor(200), days()[0])).toBe('2027-01-13 20:00');
});

test('уведомления выключены: честно сказано, «Включить» рядом — и час сработает', async ({ page }) => {
  const { days } = await start(page, { push: false });
  await add(page, 'Зарядка', '20:00');
  await expect(sheet(page).getByText('Уведомления выключены — не напомню')).toBeVisible();
  await save(page);
  expect(days()).toEqual([]);
  await edit(page, 'Зарядка');
  await sheet(page).getByRole('button', { name: 'Включить', exact: true }).click();
  await expect(sheet(page).getByText('Напомню, только если ещё не отмечено.')).toBeVisible();
  await expect.poll(() => days().length).toBe(14);
});

test('«Бросаю» часа не просит, заморозка снимает напоминания, разморозка возвращает', async ({ page }) => {
  const { days } = await start(page);
  await add(page, 'Курение', '20:00');
  await sheet(page).getByRole('button', { name: 'Бросаю', exact: true }).click();
  await expect(time(page)).toHaveCount(0);
  await save(page);
  await add(page, 'Зарядка', '20:00');
  await save(page);
  await expect.poll(() => days().length).toBe(14);
  await edit(page, 'Зарядка');
  await sheet(page).getByRole('button', { name: 'Заморозить', exact: true }).click();
  await expect.poll(days).toEqual([]);
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await expect(sheet(page).getByText('Пока привычка заморожена или в архиве, не напомню.')).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Разморозить', exact: true }).click();
  await expect.poll(() => days().length).toBe(14);
});

test('два устройства: звонит только то, где включили; отметка с другого снимает, когда телефон откроют', async ({ browser }) => {
  const sync = makeServer();
  const key = randomRawKey();
  const device = async (browser: Browser) => {
    const page = await (await browser.newContext()).newPage();
    const own = await start(page, { sync });
    await page.evaluate(async (key) => {
      const [{ db }, { importKeyRaw }] = await Promise.all([import('/src/db/db.ts'), import('/src/lib/crypto.ts')]);
      await db.sync.put({
        id: 'config', accountId: 'acc-test', authToken: 'tok-test', key: await importKeyRaw(key), enabled: true,
        lastPullAt: '', lastPushAt: '', lastSyncedAt: '', knownTables: [],
      });
    }, key);
    const exchange = async () => {
      // Правка «в ту же миллисекунду» не отправляется, а круг мог уже идти.
      await page.clock.runFor(1000);
      await expect.poll(() => page.evaluate(async () => (await import('/src/lib/sync.ts')).runSync())).toBeTruthy();
    };
    return { page, exchange, ...own };
  };
  const phone = await device(browser);
  const mac = await device(browser);

  await add(phone.page, 'Зарядка', '20:00');
  await save(phone.page);
  await expect.poll(() => phone.days().length).toBe(14);
  await phone.exchange();
  await mac.exchange();
  await expect(mac.page.getByTestId('habit-row')).toContainText('Зарядка');
  await today(mac.page, 'Зарядка').click();
  await mac.exchange();
  expect(mac.days()).toEqual([]);
  expect(phone.days()[0]).toBe(`${DAY} 20:00`);
  await phone.exchange();
  await expect.poll(() => phone.days()[0]).toBe('2027-01-13 20:00');

  // На втором устройстве час виден, и можно включить его и здесь.
  await edit(mac.page, 'Зарядка');
  await expect(time(mac.page)).toHaveValue('20:00');
  await expect(sheet(mac.page).getByText('На этом устройстве не напомню.')).toBeVisible();
  await save(mac.page);
  await mac.page.clock.runFor(300);
  expect(mac.days()).toEqual([]);
  await mac.page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await sheet(mac.page).getByRole('button', { name: 'Напоминать здесь', exact: true }).click();
  await save(mac.page);
  await expect.poll(() => mac.days().length).toBe(13);
  // И выключить только здесь: час и напоминания телефона остаются.
  await mac.page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await sheet(mac.page).getByRole('button', { name: 'Не напоминать здесь', exact: true }).click();
  await save(mac.page);
  await expect.poll(mac.days).toEqual([]);
  await mac.exchange();
  await phone.exchange();
  await phone.page.clock.runFor(300);
  expect(phone.days()).toHaveLength(13);
  await Promise.all([phone, mac].map((d) => d.page.context().close()));
});
