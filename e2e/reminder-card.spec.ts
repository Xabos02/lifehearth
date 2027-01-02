import type { Locator, Page } from '@playwright/test';
import { expect, seedFamilyChats, seedReminder, test, WORKER_MATCH } from './fixtures';

// Тап по напоминанию открывает саму задачу: отметить или отложить в одно
// касание. Сервер подставной, время страницы — 14 декабря, 14:15 (seedReminder).

const IN_HOUR = new Date('2026-12-14T15:15:20').getTime();

type Sent = { path: string; body: { taskId: string; fireAt?: number } };

/** Приложение с включёнными уведомлениями и задачей r1 на сегодня, 14:15.
 *  Отдаёт то, что ушло на сервер. */
async function start(page: Page, { task = {}, path = '/', net = true, delay = 0 }: { task?: object; path?: string; net?: boolean; delay?: number } = {}) {
  const sent: Sent[] = [];
  await page.context().route(WORKER_MATCH, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (!net) return route.abort('internetdisconnected');
    if (pathname === '/schedule' || pathname === '/cancel') sent.push({ path: pathname, body: route.request().postDataJSON() });
    if (delay) await new Promise((r) => setTimeout(r, delay));
    return route.fulfill({ json: { ok: true }, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await seedReminder(page, task);
  await page.goto(path);
  // Мост слушает сервис-воркер только после первого рендера.
  await expect(page.locator('#app-frame')).toBeVisible();
  await page.waitForLoadState('networkidle');
  return sent;
}

/** Тап по уведомлению при открытом приложении (push-sw.js). */
const tap = (page: Page, id: string) =>
  page.evaluate((id) => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-url', url: `/?remind=${id}` } }));
  }, id);
const card = (page: Page, name = 'Забрать документы') => page.getByRole('dialog', { name });
/** Карточка доехала: на въезде шторка нажатия не слушает, а кнопки ещё едут. */
const settled = async (dialog: Locator) => {
  await expect(dialog).toBeVisible();
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return dialog;
};
const button = (page: Page, name: RegExp) => card(page).getByRole('button', { name });
const row = (page: Page, table: 'tasks' | 'familyTasks', id: string) =>
  page.evaluate(async ([table, id]) => {
    const { db } = await import('/src/db/db.ts');
    return db.table(table).get(id);
  }, [table, id] as const);

test('приложение закрыто: тап открывает карточку задачи, «Готово» отмечает, «Вернуть» возвращает', async ({ page }) => {
  await start(page, { path: '/?remind=r1' });
  await expect(card(page)).toContainText('Сегодня · 14:15');
  await expect(card(page)).toContainText('Окно 4, до шести');
  // Адрес чистый: обновление страницы карточку не вернёт.
  await expect.poll(() => page.evaluate(() => location.search)).toBe('');
  await button(page, /^Готово/).click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByText('Сделано', { exact: true })).toBeVisible();
  // Карточки нет — плашка на своём обычном слое, над шторками (PROTOCOL.md §5.2).
  await expect(page.getByRole('status').filter({ hasText: 'Сделано' })).toHaveCSS('z-index', '60');
  expect((await row(page, 'tasks', 'r1')).completedAt).toBeTruthy();
  await page.getByRole('button', { name: 'Вернуть' }).click();
  await expect.poll(async () => (await row(page, 'tasks', 'r1')).completedAt).toBeNull();
});

test('приложение открыто: карточка встаёт поверх, начатая форма цела', async ({ page }) => {
  await start(page, { path: '/tasks' });
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача' }).click();
  const title = page.getByRole('dialog').getByRole('textbox').first();
  await title.fill('Недописанная');
  await tap(page, 'r1');
  await expect(card(page)).toBeVisible();
  expect(await page.evaluate(() => location.pathname)).toBe('/tasks');
  await card(page).getByRole('button', { name: 'Закрыть' }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(title).toHaveValue('Недописанная');
});

test('«Через час»: напоминание через час, сама задача прежняя', async ({ page }) => {
  const sent = await start(page);
  await tap(page, 'r1');
  const before = await row(page, 'tasks', 'r1');
  await expect(button(page, /^Через час/)).toContainText('15:15');
  await button(page, /^Через час/).click();
  await expect(page.getByText('Отложено · сегодня в 15:15')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ path: '/schedule', body: { taskId: 'r1' } });
  expect(Math.abs(sent[0].body.fireAt! - IN_HOUR)).toBeLessThan(60_000);
  expect(await row(page, 'tasks', 'r1')).toEqual(before);
});

test('«Вечером» — в 19:00, а после шести вечера кнопки нет', async ({ page }) => {
  const sent = await start(page);
  await tap(page, 'r1');
  await button(page, /^Вечером/).click();
  await expect(page.getByText('Отложено · сегодня в 19:00')).toBeVisible();
  expect(sent[0].body.fireAt).toBe(new Date('2026-12-14T19:00:00').getTime());
  await page.clock.setSystemTime(new Date('2026-12-14T18:30:00'));
  await tap(page, 'r1');
  await expect(button(page, /^Через час/)).toBeVisible();
  await expect(button(page, /^Вечером/)).toHaveCount(0);
});

test('«Завтра» переносит задачу вместе с напоминанием', async ({ page }) => {
  const sent = await start(page);
  await tap(page, 'r1');
  await button(page, /^Завтра/).click();
  await expect(page.getByText('Перенесено на завтра · напоминание в 14:15')).toBeVisible();
  expect((await row(page, 'tasks', 'r1')).dueDate).toBe('2026-12-15');
  expect(sent).toMatchObject([{ path: '/schedule', body: { fireAt: new Date('2026-12-15T14:15:00').getTime() } }]);
});

test('карточка простояла через полночь: «Завтра» — от нового дня', async ({ page }) => {
  const sent = await start(page);
  await tap(page, 'r1');
  await expect(button(page, /^Завтра/)).toBeVisible();
  // Часы ушли, а карточка ещё не перерисовалась (она делает это раз в 15 секунд).
  await page.clock.setSystemTime(new Date('2026-12-15T08:00:00'));
  await button(page, /^Завтра/).click();
  await expect(page.getByText('Перенесено на завтра · напоминание в 14:15')).toBeVisible();
  expect((await row(page, 'tasks', 'r1')).dueDate).toBe('2026-12-16');
  expect(sent.at(-1)!.body.fireAt).toBe(new Date('2026-12-16T14:15:00').getTime());
});

test('«Завтра» в воскресенье уводит дело на другую неделю — «Итог недели» об этом узнаёт', async ({ page }) => {
  await start(page);
  await tap(page, 'r1');
  await expect(button(page, /^Завтра/)).toBeVisible();
  await page.clock.setSystemTime(new Date('2026-12-20T08:00:00'));
  await button(page, /^Завтра/).click();
  await expect(page.getByText('Перенесено на завтра · напоминание в 14:15')).toBeVisible();
  expect(await row(page, 'tasks', 'r1')).toMatchObject({ dueDate: '2026-12-21', movedWeeks: [{ from: '2026-12-14', to: '2026-12-14' }] });
});

test('«Вечером» на карточке, простоявшей до ночи, не притворяется отложенным', async ({ page }) => {
  const sent = await start(page);
  await tap(page, 'r1');
  await expect(button(page, /^Вечером/)).toBeVisible();
  await page.clock.setSystemTime(new Date('2026-12-14T19:05:00'));
  await button(page, /^Вечером/).click();
  await expect(button(page, /^Вечером/)).toHaveCount(0);
  await expect(button(page, /^Через час/)).toContainText('20:05');
  expect(sent).toEqual([]);
});

/** Вторая задача с таким же напоминанием. */
const addSecond = (page: Page, over: object = {}) =>
  page.evaluate(async (over) => {
    const { db } = await import('/src/db/db.ts');
    await db.tasks.put({ ...(await db.tasks.get('r1'))!, id: 'r2', title: 'Полить цветы', ...over });
  }, over);

test('два напоминания подряд: двойной тап по «Готово» отмечает только верхнюю задачу', async ({ page }) => {
  // Без движения шторка не гасит второй тап — самый строгий случай.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await start(page);
  await addSecond(page);
  await tap(page, 'r1');
  await expect(card(page)).toBeVisible();
  await tap(page, 'r2');
  const flowers = await settled(card(page, 'Полить цветы'));
  await expect(page.getByRole('dialog')).toHaveCount(1);
  const { x, y, width, height } = (await flowers.getByRole('button', { name: /^Готово/ }).boundingBox())!;
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await page.waitForTimeout(150);
  await page.touchscreen.tap(x + width / 2, y + height / 2);
  await expect.poll(async () => (await row(page, 'tasks', 'r2')).completedAt).toBeTruthy();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await row(page, 'tasks', 'r1')).completedAt).toBeNull();
});

for (const [when, late] of [
  ['ещё висит', false],
  ['появилась уже поверх следующей карточки', true],
] as const) {
  test(`плашка первой задачи ${when} — кнопки второй нажимаются`, async ({ page }) => {
    await start(page);
    await addSecond(page);
    await tap(page, 'r1');
    await settled(card(page));
    if (late) {
      // Телефон задумался: следующее напоминание открыли раньше, чем записалась отметка.
      await button(page, /^Готово/).evaluate((el: HTMLElement) => {
        el.click();
        navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-url', url: '/?remind=r2' } }));
      });
    } else {
      await button(page, /^Готово/).click();
      await expect(page.getByText('Сделано', { exact: true })).toBeVisible();
      await tap(page, 'r2');
    }
    const flowers = await settled(card(page, 'Полить цветы'));
    await expect(page.getByText('Сделано', { exact: true })).toHaveCount(1);
    // Именно касание по месту: обычный click() дождался бы, пока плашка уйдёт.
    const { x, y, width, height } = (await flowers.getByRole('button', { name: /^Завтра/ }).boundingBox())!;
    await page.touchscreen.tap(x + width / 2, y + height / 2);
    await expect(page.getByText('Перенесено на завтра · напоминание в 14:15')).toBeVisible();
    expect((await row(page, 'tasks', 'r2')).dueDate).toBe('2026-12-15');
    expect((await row(page, 'tasks', 'r1')).completedAt).toBeTruthy();
  });
}

// Срок сегодня — «Завтра» переносит и его; впереди («за день») — только напоминание.
for (const [due, dueDate] of [
  ['сегодня', '2026-12-14'],
  ['завтра', '2026-12-15'],
]) {
  test(`двойное касание «Завтра» при медленном ответе не возвращает первую задачу: срок второй — ${due}`, async ({ page }) => {
    await start(page, { delay: 1500 });
    await addSecond(page, { dueDate, remindBefore: due === 'завтра' ? 1440 : 0 });
    await tap(page, 'r1');
    await settled(card(page));
    await button(page, /^Готово/).click();
    await expect(page.getByText('Сделано', { exact: true })).toBeVisible();
    await tap(page, 'r2');
    const flowers = await settled(card(page, 'Полить цветы'));
    const { x, y, width, height } = (await flowers.getByRole('button', { name: /^Завтра/ }).boundingBox())!;
    await page.touchscreen.tap(x + width / 2, y + height / 2);
    // Карточка ушла, сервер ещё молчит — второе касание того же места.
    await expect(flowers).toHaveCount(0);
    await page.touchscreen.tap(x + width / 2, y + height / 2);
    await expect(page.getByText(/^(Перенесено на завтра · напоминание|Отложено · завтра)/)).toBeVisible();
    expect((await row(page, 'tasks', 'r1')).completedAt).toBeTruthy();
  });
}

test('два касания «Готово» разом: у повторяющейся один следующий круг', async ({ page }) => {
  await start(page, { task: { recurrence: { type: 'daily', interval: 1 } } });
  await tap(page, 'r1');
  await settled(card(page));
  await button(page, /^Готово/).evaluate((el: HTMLElement) => {
    el.click();
    el.click();
  });
  await expect(page.getByRole('status').getByText('Повторится завтра')).toBeVisible();
  expect(
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.tasks.toArray()).map((t) => t.dueDate).sort();
    }),
  ).toEqual(['2026-12-14', '2026-12-15']);
});

test('«Готово» и сразу «Через час»: о сделанном не напомнит', async ({ page }) => {
  const sent = await start(page);
  await tap(page, 'r1');
  await (await settled(card(page))).evaluate((el) => {
    const press = (name: string) => [...el.querySelectorAll('button')].find((b) => b.textContent!.startsWith(name))!.click();
    press('Готово');
    press('Через час');
  });
  await expect(page.getByText('Сделано', { exact: true })).toBeVisible();
  await expect.poll(() => sent.map((s) => s.path)).toEqual(['/cancel']);
  expect((await row(page, 'tasks', 'r1')).completedAt).toBeTruthy();
});

test('задачу заморозили без сети: связь вернулась — напоминание снято, а не поставлено заново', async ({ page }) => {
  const sent = await start(page, { task: { dueDate: '2026-12-15', frozenAt: '2026-12-14T10:00:00.000Z' } });
  await page.evaluate(() => {
    localStorage.setItem('life-hub-reminder-retry', '["r1"]');
    window.dispatchEvent(new Event('online'));
  });
  await expect.poll(() => sent.map((s) => s.path)).toEqual(['/cancel']);
});

test('без сети — честно говорит об этом и ставит, когда связь вернулась', async ({ page }) => {
  await start(page, { net: false });
  await tap(page, 'r1');
  await button(page, /^Через час/).click();
  await expect(page.getByText(/^Не удалось отложить напоминание\./)).toBeVisible();
  const again = page.waitForRequest((r) => r.url().endsWith('/schedule'));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const { fireAt } = (await again).postDataJSON() as { fireAt: number };
  expect(Math.abs(fireAt - IN_HOUR)).toBeLessThan(60_000);
});

test('сообщение о неудаче видно и поверх следующей карточки', async ({ page }) => {
  await start(page, { net: false });
  await addSecond(page);
  await tap(page, 'r1');
  await button(page, /^Через час/).click();
  await tap(page, 'r2');
  await settled(card(page, 'Полить цветы'));
  const toast = page.getByRole('status').filter({ hasText: /^Не удалось отложить напоминание\./ });
  await expect(toast).toHaveCSS('z-index', '60'); // шторка — 50
});

test('без сети «Завтра» говорит и о переносе, и о напоминании', async ({ page }) => {
  await start(page, { net: false });
  await tap(page, 'r1');
  await button(page, /^Завтра/).click();
  await expect(page.getByText(/^Перенесено на завтра, но без напоминания\./)).toBeVisible();
  expect((await row(page, 'tasks', 'r1')).dueDate).toBe('2026-12-15');
});

test('семейная задача: «Завтра» переносит её у всех, «Открыть задачу» ведёт в общие задачи', async ({ page }) => {
  const sent = await start(page);
  await seedFamilyChats(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.familyTasks.update('t2', { dueDate: '2026-12-14', remindBefore: 1440 });
  });
  await tap(page, 't2');
  const wheels = card(page, 'Забрать колёса');
  await expect(wheels).toContainText('Семья · Сегодня');
  await wheels.getByRole('button', { name: /^Завтра/ }).click();
  await expect(page.getByText('Перенесено на завтра · напоминание в 09:00')).toBeVisible();
  expect((await row(page, 'familyTasks', 't2')).dueDate).toBe('2026-12-15');
  expect(new Set(sent.map((s) => `${s.path} ${s.body.fireAt}`))).toEqual(
    new Set([`/schedule ${new Date('2026-12-15T09:00:00').getTime()}`]),
  );
  await tap(page, 't2');
  await wheels.getByRole('button', { name: 'Открыть задачу' }).click();
  await expect.poll(() => page.evaluate(() => location.pathname + location.search)).toBe('/more/family?g=f1&t=tasks');
});

test('семейная задача: «Готово» отмечает её, «Вернуть» возвращает', async ({ page }) => {
  const sent = await start(page);
  await seedFamilyChats(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.familyTasks.update('t2', { dueDate: '2026-12-14', dueTime: '14:15', remindBefore: 0 });
  });
  await tap(page, 't2');
  await card(page, 'Забрать колёса').getByRole('button', { name: /^Готово/ }).click();
  await expect(page.getByText('Сделано', { exact: true })).toBeVisible();
  expect((await row(page, 'familyTasks', 't2')).completedAt).toBeTruthy();
  await expect.poll(() => sent.map((s) => `${s.path} ${s.body.taskId}`)).toEqual(['/cancel t2']);
  await page.getByRole('button', { name: 'Вернуть' }).click();
  await expect.poll(async () => (await row(page, 'familyTasks', 't2')).completedAt).toBeNull();
});

test('«Открыть задачу» — форма этой задачи', async ({ page }) => {
  await start(page);
  await tap(page, 'r1');
  await button(page, /^Открыть задачу/).click();
  const title = page.getByRole('dialog').getByRole('textbox').first();
  await expect(title).toHaveValue('Забрать документы');
  // Пришло следующее — набранное в форме под его карточкой цело.
  await title.fill('Забрать документы и копии');
  await addSecond(page);
  await tap(page, 'r2');
  await card(page, 'Полить цветы').getByRole('button', { name: 'Закрыть' }).click();
  await expect(card(page, 'Полить цветы')).toHaveCount(0);
  await expect(title).toHaveValue('Забрать документы и копии');
});

for (const [what, task, text] of [
  ['удалена', { deletedAt: '2026-12-14T10:00:00.000Z' }, 'Этой задачи уже нет'],
  ['уже сделана', { completedAt: '2026-12-14T10:00:00.000Z' }, 'Задача уже сделана'],
  ['заморожена', { frozenAt: '2026-12-14T10:00:00.000Z' }, 'Задача заморожена'],
] as const) {
  test(`задача ${what} — короткое сообщение вместо карточки`, async ({ page }) => {
    await start(page, { task, path: '/?remind=r1' });
    await expect(page.getByText(text)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

for (const [what, task, sub] of [
  ['задачу перенесли вперёд', { dueDate: '2026-12-20' }, true],
  ['уведомления на телефоне выключены', {}, false],
] as const) {
  test(`${what} — откладывать нечего`, async ({ page }) => {
    await start(page, { task });
    if (!sub) await page.evaluate(() => localStorage.removeItem('life-hub-push-sub'));
    await tap(page, 'r1');
    await expect(button(page, /^Готово/)).toBeVisible();
    await expect(button(page, /^Через час/)).toHaveCount(0);
  });
}
