import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// «Итог недели» (канва design/week-review, вариант Б): строка на «Сегодня» по
// часам, плитки с прошлой неделей рядом, «Не закрыто» и «Переехало». Сам счёт —
// weekSummary.test.ts, правила переезда — taskDates.test.ts, здесь — экран.

// Воскресенье 17 января 2027: неделя 11–17, прошлая 4–10.
const SUN = '2027-01-17';
type Row = { title: string; dueDate?: string | null; done?: string; recurrence?: object };

async function open(page: Page, at: string, path: string, rows: Row[], settings = {}) {
  await page.clock.setFixedTime(new Date(at));
  await openApp(page, '/home', { gender: 'male', ...settings });
  await page.evaluate(async (rows) => {
    const { db } = await import('/src/db/db.ts');
    const now = '2026-12-01T09:00:00.000Z';
    await db.tasks.bulkPut(rows.map(({ done, ...r }, i) => ({
      id: `t${i}`, createdAt: now, updatedAt: now, deletedAt: null, notes: '', projectId: null, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, checklist: [], recurrence: null, tags: [], sortOrder: i,
      completedAt: done ? new Date(done).toISOString() : null, ...r,
    })) as never[]);
  }, rows);
  await page.goto(path);
}

const line = (page: Page) => page.getByRole('link', { name: /^Итог недели/ });
const list = (page: Page, title: string) => page.locator('section').filter({ has: page.getByRole('heading', { name: new RegExp(`^${title} ·`) }) });
const titles = (page: Page, title: string) => list(page, title).locator('[data-task-id]');
const tile = (page: Page, name: string) => page.locator('a.card').filter({ hasText: new RegExp(`^${name}`) });
const stored = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return Object.fromEntries((await db.tasks.toArray()).map((t) => [t.title, `${t.dueDate} ${t.completedAt} ${JSON.stringify(t.movedWeeks ?? null)}`]));
  });
/** Минута прошла: приложение перечитывает часы. */
async function clockTo(page: Page, at: string) {
  await page.clock.setFixedTime(new Date(at));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

const WEEK: Row[] = [
  { title: 'В воскресенье ночью', done: '2027-01-10T23:50:00' },
  { title: 'В понедельник ночью', done: '2027-01-11T00:30:00' },
  { title: 'В среду', done: '2027-01-13T12:00:00' },
  { title: 'Давнее', dueDate: '2027-01-06' },
  { title: 'На субботу', dueDate: '2027-01-16' },
  { title: 'Каждую субботу', dueDate: '2027-01-16', recurrence: { type: 'weekly', interval: 1, weekdays: [6] } },
  { title: 'На будущее', dueDate: '2027-01-20' },
];

test('строка на «Сегодня»: с 18:00 воскресенья, до открытия итога, не дольше понедельника', async ({ page }) => {
  await open(page, `${SUN}T17:58:00`, '/', WEEK);
  await expect(page.locator('[data-task-id]').first()).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await clockTo(page, `${SUN}T18:00:00`);
  await expect(line(page)).toContainText('11–17 января');

  // Понедельник — ещё стоит, вторник — уже нет.
  await clockTo(page, '2027-01-18T23:59:00');
  await expect(line(page)).toContainText('11–17 января');
  await clockTo(page, '2027-01-19T00:01:00');
  await expect(line(page)).toHaveCount(0);

  // Открыли — вернулись на «Сегодня», строки нет, и после перезапуска тоже.
  await clockTo(page, '2027-01-18T09:00:00');
  await line(page).click();
  await expect(page.getByRole('heading', { name: '11–17 января' })).toBeVisible();
  await page.getByRole('link', { name: 'Назад: Сегодня' }).click();
  await expect(page.locator('[data-task-id]').first()).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-task-id]').first()).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  // Следующее воскресенье — снова.
  await clockTo(page, '2027-01-24T18:30:00');
  await expect(line(page)).toContainText('18–24 января');
});

test('за пустую неделю строка не зовёт, а из «Статистики» итог открыт всегда', async ({ page }) => {
  await open(page, `${SUN}T19:00:00`, '/', [{ title: 'На сегодня когда-нибудь', dueDate: null }]);
  await expect(page.getByText('На сегодня задач нет')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await page.goto('/stats');
  await line(page).click();
  await expect(page.getByText('За эту неделю записей нет')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Назад: Статистика' })).toBeVisible();
});

test('плитки: граница недели, прошлая неделя рядом, листание, пустых и скрытых разделов нет', async ({ page }) => {
  await open(page, `${SUN}T18:20:00`, '/stats/week', WEEK);
  await expect(tile(page, 'Задачи')).toContainText(/^Задачи2неделей раньше\s—\s1/);
  for (const name of ['Спорт', 'Привычки', 'Энергия', 'Обучение', 'Отложено', 'Общие задачи', 'Цели']) await expect(tile(page, name)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Неделей позже' })).toBeDisabled();

  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const base = { createdAt: '', updatedAt: '', deletedAt: null };
    await db.workouts.put({ ...base, id: 'w', date: '2027-01-05', type: 'run', minutes: 30 } as never);
    await db.energyLogs.put({ ...base, id: 'e', date: '2027-01-12', level: 4 } as never);
  });
  await expect(tile(page, 'Спорт')).toHaveText(/^Спорт0\sиз\s3было\s1\sиз\s3$/);
  await expect(tile(page, 'Энергия')).toHaveText(/^Энергия4,0 из 5$/);

  await page.getByRole('button', { name: 'Неделей раньше' }).click();
  await expect(page.getByRole('heading', { name: '4–10 января' })).toBeVisible();
  await expect(tile(page, 'Задачи')).toContainText(/^Задачи1/);
  // Сходили в раздел и вернулись — на той же неделе.
  await tile(page, 'Спорт').click();
  await expect(page.getByRole('heading', { name: 'Здоровье' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: '4–10 января' })).toBeVisible();

  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.settings.update('app', { navConfig: { bottom: [], hidden: ['health'] } });
  });
  await expect(tile(page, 'Спорт')).toHaveCount(0);
  await expect(tile(page, 'Задачи')).toBeVisible();
});

test('до воскресенья незакрытого нет; «Перенести всё» двигает разовые на понедельник, «Вернуть» — назад', async ({ page }) => {
  await open(page, '2027-01-16T12:00:00', '/stats/week', WEEK);
  await expect(page.getByText('неделя ещё идёт')).toBeVisible();
  await expect(list(page, 'Не закрыто')).toHaveCount(0);

  await clockTo(page, `${SUN}T18:20:00`);
  await expect(titles(page, 'Не закрыто')).toHaveCount(3);
  // «Пропущено» поставило бы дело на сегодня и спорило бы с переносом.
  await expect(page.getByRole('button', { name: 'Пропущено — не выполнено' })).toHaveCount(0);
  const before = await stored(page);

  // Двойной тап: второе касание попадает туда, где уже стоит чужая галочка.
  const button = page.getByRole('button', { name: 'Перенести всё на понедельник' });
  await button.scrollIntoViewIfNeeded();
  const box = (await button.boundingBox())!;
  await page.evaluate(async ([x, y]) => {
    const tap = () => document.elementFromPoint(x, y)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const button = document.elementFromPoint(x, y)!.closest('button')!;
    tap();
    while (button.isConnected) await new Promise(requestAnimationFrame);
    tap();
  }, [box.x + 27, box.y + 22]);
  await expect(page.getByRole('status')).toContainText(/Перенесено на понедельник:\s2/);
  await expect(titles(page, 'Не закрыто')).toHaveText([/^Каждую субботу/]);
  await expect(titles(page, 'Переехало')).toHaveText([/^Давнее/, /^На субботу/]);
  expect(await stored(page)).toEqual({
    ...before,
    Давнее: '2027-01-18 null [{"from":"2027-01-04","to":"2027-01-11"}]',
    'На субботу': '2027-01-18 null [{"from":"2027-01-11","to":"2027-01-11"}]',
  });
  // Стояло незакрытым и в прошлой неделе — там оно тоже переехало.
  await page.getByRole('button', { name: 'Неделей раньше' }).click();
  await expect(titles(page, 'Переехало')).toHaveText([/^Давнее/]);

  await page.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await expect(titles(page, 'Не закрыто')).toHaveText([/^Давнее/]);
  expect(await stored(page)).toEqual(before);
});

test('перенос не кнопкой: срок в форме задачи и «Завтра» тоже попадают в «Переехало»', async ({ page }) => {
  await open(page, `${SUN}T18:20:00`, '/stats/week', WEEK);
  await titles(page, 'Не закрыто').filter({ hasText: 'На субботу' }).click();
  await page.getByLabel('Срок', { exact: true }).fill('2027-01-22');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(titles(page, 'Переехало')).toHaveText([/^На субботу/]);

  // Свайп влево открывает «Завтра», а завтра уже понедельник.
  const row = titles(page, 'Не закрыто').filter({ hasText: 'Давнее' });
  await row.scrollIntoViewIfNeeded();
  const box = (await row.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 250, y);
  await page.mouse.down();
  for (const x of [220, 180, 120, 60]) await page.mouse.move(box.x + x, y);
  await page.mouse.up();
  await page.getByRole('button', { name: 'Завтра', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Перенесено на завтра');
  await expect(titles(page, 'Переехало')).toHaveCount(2);
});
