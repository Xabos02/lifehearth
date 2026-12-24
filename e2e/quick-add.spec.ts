import { test, expect, openApp, type Page } from './fixtures';

// Поле «Что нужно сделать?» — на «Сегодня», в «Задачах» — и «Захват»: набранное
// не теряется и не удваивается, а после добавления видно, куда ушла задача.

const field = (page: Page) => page.getByPlaceholder('Что нужно сделать?');
const titles = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.tasks.toArray()).filter((t) => !t.deletedAt).map((t) => t.title).sort();
  });

test('двойной тап по стрелке создаёт одну задачу, а набранное сразу за Enter остаётся', async ({ page }) => {
  await openApp(page, '/tasks');
  await field(page).fill('Купить хлеб');
  // Два нажатия подряд, быстрее записи в базу: между ними один кадр.
  await page.getByRole('button', { name: 'Добавить задачу' }).evaluate(async (el: HTMLElement) => {
    el.click();
    await new Promise((r) => requestAnimationFrame(r));
    el.click();
  });
  await expect(page.getByText('Купить хлеб')).toBeVisible();
  await expect(field(page)).toHaveValue('');
  expect(await titles(page)).toEqual(['Купить хлеб']);

  // Запись придержана: пока она идёт, человек уже пишет следующую.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const add = db.tasks.add.bind(db.tasks);
    const put = db.tasks.put.bind(db.tasks);
    const wait = () => new Promise((r) => setTimeout(r, 500));
    db.tasks.add = (async (...a: Parameters<typeof add>) => { await wait(); return add(...a); }) as never;
    db.tasks.put = (async (...a: Parameters<typeof put>) => { await wait(); return put(...a); }) as never;
  });
  await field(page).fill('Первая');
  await field(page).press('Enter');
  await field(page).pressSequentially('Вторая');
  await expect(page.getByText('Первая')).toBeVisible();
  await expect(field(page)).toHaveValue('Вторая');
});

test('с «Сегодня» приложение говорит, на какой день встала задача', async ({ page }) => {
  await openApp(page, './');
  await field(page).fill('Полить цветы');
  await field(page).press('Enter');
  await expect(page.getByText('Задача добавлена на сегодня')).toBeVisible();
  await field(page).fill('Позвонить маме завтра в 10');
  await field(page).press('Enter');
  await expect(page.getByText('Задача добавлена: завтра · в 10:00')).toBeVisible();
});
