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

test('«каждый понедельник» — повтор виден до сохранения, а после галочки дело встаёт на следующий', async ({ page }) => {
  const tasks = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.tasks.toArray())
        .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))
        .map((t) => ({ title: t.title, due: t.dueDate!, done: !!t.completedAt, recurrence: t.recurrence }));
    });
  const weekly = { type: 'weekly', interval: 1, weekdays: [1] };

  await openApp(page, '/tasks');
  await field(page).fill('Каждый раз забываю ключи');
  await expect(page.getByText('каждую неделю')).toHaveCount(0);
  await field(page).fill('Каждый понедельник вынести мусор');
  await expect(page.getByText(/, пн · каждую неделю$/)).toBeVisible();
  await field(page).press('Enter');
  const row = page.locator('[data-task-id]', { hasText: 'Вынести мусор' });
  await row.getByRole('button', { name: 'Выполнить' }).click();
  await expect.poll(async () => (await tasks()).length).toBe(2);
  const [first, next] = await tasks();
  expect(first).toMatchObject({ title: 'Вынести мусор', done: true });
  expect(next).toMatchObject({ title: 'Вынести мусор', done: false, recurrence: weekly });
  expect((Date.parse(next.due) - Date.parse(first.due)) / 864e5).toBe(7);

  // «Захват» разбирает так же — и тоже говорит о повторе заранее.
  await page.goto('/share?text=' + encodeURIComponent('каждый понедельник полить цветы'));
  await expect(page.getByText(/, пн · каждую неделю$/)).toBeVisible();
  await page.getByRole('button', { name: 'В задачи' }).click();
  await expect(page.getByText('Создано', { exact: true })).toBeVisible();
  expect(await tasks()).toContainEqual({ title: 'полить цветы', due: first.due, done: false, recurrence: weekly });
});

test('недописанное в «Задачах» и в «Захвате» переживает уход и перезагрузку, у каждого своё', async ({ page }) => {
  await openApp(page, '/tasks');
  await field(page).fill('Недописанная');
  await page.locator('[data-tab="notes"]').click();
  await page.locator('[data-tab="tasks"]').click();
  await expect(field(page)).toHaveValue('Недописанная');

  await page.goto('/share');
  const capture = page.getByPlaceholder('Что сохранить?');
  await expect(capture).toHaveValue('');
  await capture.fill('Мысль на бегу');
  await page.reload();
  await expect(capture).toHaveValue('Мысль на бегу');
  // Присланное из другого приложения важнее старого черновика.
  await page.goto('/share?text=' + encodeURIComponent('Ссылка'));
  await expect(capture).toHaveValue('Ссылка');
  await page.getByRole('button', { name: 'В задачи' }).click();
  await expect(capture).toHaveValue('');
  await page.goto('/share');
  await expect(capture).toHaveValue('');
  await page.goto('/tasks');
  await expect(field(page)).toHaveValue('Недописанная');
});
