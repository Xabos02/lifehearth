import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// «Бросаю»: дни без срыва считаются сами, отмечается только срыв. Сам счёт —
// в юнитах (src/lib/habits.test.ts). Сегодня — среда, 27 января 2027.

const at = (day: string) => new Date(`${day}T09:12:00`);
const row = (page: Page) => page.getByTestId('habit-row').filter({ hasText: 'Курение' });
const month = (page: Page) => page.getByTestId('habit-month');

/** Что лежит в базе: привычка и живые отметки. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const [h] = await db.habits.toArray();
    const logs = (await db.habitLogs.toArray()).filter((l) => !l.deletedAt).map((l) => [l.date, l.value]).sort();
    return { schedule: h.schedule, target: h.target, quitSince: h.quitSince, logs };
  });

/** «Курение» с 10 января: 17 дней без срыва. */
async function seed(page: Page, settings = {}) {
  await page.clock.setFixedTime(at('2027-01-27'));
  await openApp(page, '/more/habits', settings);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const at = '2027-01-10T09:00:00.000Z';
    await db.habits.put({
      id: 'q', createdAt: at, updatedAt: at, deletedAt: null, name: 'Курение', emoji: '🚭', color: '#5b7cfa', goalId: null, archivedAt: null,
      sortOrder: 0, schedule: { type: 'weekdays', weekdays: [] }, target: 1, unit: '', quitSince: '2027-01-10',
    });
  });
  await expect(row(page)).toContainText('17 дней без срыва · рекорд 17');
}

test('«Бросаю» заводится из формы, дальше счётчик растёт сам', async ({ page }) => {
  await page.clock.setFixedTime(at('2027-01-27'));
  await openApp(page, '/more/habits');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByPlaceholder('Например, «Отжимания»').fill('Курение');
  await sheet.getByRole('button', { name: 'Бросаю', exact: true }).click();
  await expect(sheet.getByText('Как часто')).toHaveCount(0);
  const since = sheet.getByLabel('С какого дня');
  await expect(since).toHaveValue('2027-01-27');
  // Завтра начать нельзя: считать было бы нечего.
  await since.fill('2027-01-28');
  await expect(sheet.getByRole('button', { name: 'Сохранить', exact: true })).toBeDisabled();
  // Год набрали двумя цифрами: считать две тысячи лет по дням — зависший раздел.
  await since.fill('0027-01-15');
  await expect(sheet.getByRole('button', { name: 'Сохранить', exact: true })).toBeDisabled();
  await since.fill('2027-01-25');
  await sheet.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row(page)).toContainText('2 дня без срыва · рекорд 2');
  expect(await stored(page)).toEqual({ schedule: { type: 'weekdays', weekdays: [] }, target: 1, quitSince: '2027-01-25', logs: [] });

  await page.clock.setFixedTime(at('2027-01-30'));
  await page.reload();
  await expect(row(page)).toContainText('5 дней без срыва · рекорд 5');
  // «Сегодня» о ней не просит.
  await page.goto('/');
  await expect(page.getByText('На сегодня задач нет')).toBeVisible();
  await expect(page.getByText('Курение')).toHaveCount(0);
});

test('срыв сегодня обнуляет счётчик, рекорд цел; промах убирается той же кнопкой', async ({ page }) => {
  await seed(page, { gender: 'male' });
  await row(page).getByRole('link').click();
  const root = page.locator('#root');
  await expect(root).toContainText('17дней без срыва');
  await expect(month(page)).toContainText('17 из 17 дней без срыва');
  await page.getByRole('button', { name: 'Сорвался' }).click();
  await expect(root).toContainText('0дней без срыва17рекорд');
  await expect(month(page)).toContainText('17 из 18 дней без срыва');
  await expect(month(page).getByRole('img', { name: 'Сегодня, Среда, 27 января, Срыв' })).toBeVisible();
  expect((await stored(page)).logs).toEqual([['2027-01-27', 0]]);

  // Кнопка сменила смысл под пальцем: второе касание подряд срыв не снимает.
  await page.getByRole('button', { name: 'Убрать сегодняшний срыв' }).click();
  expect((await stored(page)).logs).toEqual([['2027-01-27', 0]]);
  await page.clock.setFixedTime(new Date('2027-01-27T09:12:05'));
  await page.getByRole('button', { name: 'Убрать сегодняшний срыв' }).click();
  await expect(root).toContainText('17дней без срыва17рекорд');
  expect((await stored(page)).logs).toEqual([]);

  // Назавтра после срыва счёт идёт с нуля.
  await page.clock.setFixedTime(new Date('2027-01-27T09:12:10'));
  await page.getByRole('button', { name: 'Сорвался' }).click();
  await expect(root).toContainText('0дней без срыва');
  await page.clock.setFixedTime(at('2027-01-29'));
  await page.reload();
  await expect(root).toContainText('1день без срыва17рекорд');
});

test('забытый срыв ставится и убирается кружком прошлого дня, сегодняшний кружок не нажимается', async ({ page }) => {
  await seed(page);
  await row(page).getByRole('button', { name: 'Курение, Вчера, Отметить срыв' }).click();
  await expect(row(page)).toContainText('0 дней без срыва · рекорд 16');
  await expect(row(page).getByRole('img', { name: 'Курение, Сегодня, День ещё идёт' })).toBeVisible();
  await row(page).getByRole('button', { name: 'Курение, Вчера, Убрать срыв' }).click();
  await expect(row(page)).toContainText('17 дней без срыва · рекорд 17');

  await row(page).getByRole('link').click();
  await expect(page.getByRole('button', { name: 'Сорвалась' })).toBeVisible();
  await month(page).getByRole('button', { name: 'Пятница, 15 января, Отметить срыв' }).click();
  await expect(page.locator('#root')).toContainText('11дней без срыва11рекорд');
  await expect(month(page)).toContainText('16 из 17 дней без срыва');
  await expect(month(page).getByRole('img', { name: 'Суббота, 9 января, Привычки ещё не было' })).toBeVisible();

  // Правка: вид не меняется, заморозки нет, начало можно поправить.
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Как отмечать')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Заморозить' })).toHaveCount(0);
  await sheet.getByLabel('С какого дня').fill('2027-01-05');
  await sheet.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(month(page)).toContainText('21 из 22 дней без срыва');
  expect((await stored(page)).logs).toEqual([['2027-01-15', 0]]);
});

test('в архиве счётчик стоит на дне архива, а не падает в ноль', async ({ page }) => {
  await seed(page);
  await row(page).getByRole('link').click();
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'В архив', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.clock.setFixedTime(at('2027-01-30'));
  await page.reload();
  await expect(page.locator('#root')).toContainText('В архиве · Бросаю с 10 января 2027');
  await expect(page.locator('#root')).toContainText('17дней без срыва17рекорд');
  await expect(page.getByRole('button', { name: /^Сорвал/ })).toHaveCount(0);
  await page.goto('/more/habits');
  await page.getByRole('button', { name: /^Архив/ }).click();
  await expect(row(page)).toContainText('Бросаю с 10 января 2027 · рекорд 17');
});

test('обычную привычку в «Бросаю» не перевести: её пропуски стали бы днями без срыва', async ({ page }) => {
  await seed(page);
  const edit = async (fields: object) => {
    await page.evaluate(async (fields) => void (await (await import('/src/db/db.ts')).db.habits.update('q', fields)), fields);
    await page.goto('/more/habits?id=q');
    await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  };
  const quit = page.getByRole('dialog').getByRole('button', { name: 'Бросаю', exact: true });
  // Дни выбрали в прежней версии: привычка уже обычная, но вернуть её можно.
  await edit({ schedule: { type: 'daily' }, target: null });
  await expect(quit).toBeVisible();
  // И после правки названия тоже.
  await page.getByRole('dialog').getByPlaceholder('Например, «Отжимания»').fill('Курю');
  await page.getByRole('dialog').getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await stored(page)).quitSince).toBe('2027-01-10');
  await edit({ quitSince: undefined });
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Счётчик', exact: true })).toBeVisible();
  await expect(quit).toHaveCount(0);
});

test('срыв сегодня виден и в списке: счёт с нуля, кружок с крестиком', async ({ page }) => {
  await seed(page);
  await row(page).getByRole('link').click();
  await page.getByRole('button', { name: 'Сорвалась' }).click();
  await expect(page.getByRole('button', { name: 'Убрать сегодняшний срыв' })).toBeVisible();
  await page.goto('/more/habits');
  await expect(row(page)).toContainText('0 дней без срыва · рекорд 17');
  await expect(row(page).getByRole('img', { name: 'Курение, Сегодня, Срыв' }).locator('svg')).toHaveCount(1);
});

test('экран открыт с вечера — наутро счётчик прибавил день сам', async ({ page }) => {
  await seed(page);
  await page.clock.setFixedTime(at('2027-01-28'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(row(page)).toContainText('18 дней без срыва · рекорд 18');
});

test('в прежней версии ей выбрали дни — дальше она обычная, а день срыва отмечается с первого касания', async ({ page }) => {
  await seed(page);
  await row(page).getByRole('button', { name: 'Курение, Вчера, Отметить срыв' }).click();
  await expect(row(page)).toContainText('0 дней без срыва');
  await page.evaluate(async () => void (await (await import('/src/db/db.ts')).db.habits.update('q', { schedule: { type: 'daily' }, target: null })));
  await expect(row(page)).not.toContainText('без срыва');
  await row(page).getByRole('button', { name: 'Курение, Вчера, Выполнить' }).click();
  await expect(row(page).getByRole('button', { name: 'Курение, Вчера, Снять отметку' })).toBeVisible();
  expect((await stored(page)).logs).toEqual([['2027-01-26', null]]);
});

test('перед возвратом из архива форма говорит, что дни в нём засчитаются без срыва', async ({ page }) => {
  await seed(page);
  await page.evaluate(async () => void (await (await import('/src/db/db.ts')).db.habits.update('q', { archivedAt: new Date().toISOString() })));
  await page.clock.setFixedTime(at('2027-03-01'));
  await page.goto('/more/habits?id=q');
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Вернёте из архива — дни в нём засчитаются без срыва');
  // На въезде окна нажатия внутри него гасятся (Sheet.tsx).
  await page.waitForFunction(() => !document.getAnimations().some((a) => (a as CSSAnimation).animationName === 'sheet-up'));
  await page.getByRole('dialog').getByRole('button', { name: 'Вернуть из архива' }).click();
  await expect(page.locator('#root')).toContainText('50дней без срыва');
});
