import type { Page } from '@playwright/test';
import { test, expect, openApp, collectErrors } from './fixtures';
import { addDaysKey } from '../src/lib/dates';

// «Женские дни»: «Не считать этот цикл» из обзора года и свои симптомы.
//
// Данные под это лежали в базе с самого начала (cycleOverrides, cycleSymptoms),
// а экранов не было: цикл, сбившийся из-за болезни, тянул среднее и прогноз, и
// вычеркнуть его было нечем. Арифметику держат юниты (cycleRepo.test), здесь —
// что человек доходит до результата и возвращается обратно.

const TODAY = '2026-07-25';

/** Менструации по пять дней с такими расстояниями между началами; последняя — текущая. */
async function seedCycles(page: Page, from: string, lengths: number[]) {
  const starts = [from];
  for (const len of lengths) starts.push(addDaysKey(starts[starts.length - 1], len));
  const dates = starts.flatMap((s) => [0, 1, 2, 3, 4].map((i) => addDaysKey(s, i)));
  await page.evaluate(async (dates) => {
    const { db } = await import('/src/db/db.ts');
    const repo = await import('/src/lib/cycle/cycleRepo.ts');
    const ts = new Date().toISOString();
    await repo.ensureCycleSetup();
    await db.cycleDays.bulkPut(
      dates.map((date) => ({
        date, bleeding: 'medium' as const, isBleedingDay: 1 as const, symptomKeys: [],
        createdAt: ts, updatedAt: ts, source: 'user' as const,
      })),
    );
    await repo.rebuildCycles();
  }, dates);
}

const average = (page: Page) => page.locator('section.card').filter({ hasText: 'День цикла' });

test('сбившийся цикл не считается: среднее и отчёт — без него, «Снова считать» возвращает', async ({ page }) => {
  const errors = collectErrors(page);
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00`));
  await openApp(page, '/more/cycle');
  await seedCycles(page, '2026-03-12', [28, 28, 44, 28]);
  await openApp(page, '/more/cycle');
  await expect(average(page).getByText('32 дня', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Обзор за год', exact: true }).click();
  const row = page.getByTestId('year-cycle').filter({ hasText: '44 дня' });
  await row.click();
  const sheet = page.getByRole('dialog', { name: 'Цикл с 7 мая' });
  await sheet.getByRole('button', { name: 'Болезнь', exact: true }).click();
  await sheet.getByRole('button', { name: 'Не считать этот цикл', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row).toContainText('не учитывается — болезнь');
  // Остальные — как были.
  await expect(page.getByText(/не учитывается/)).toHaveCount(1);

  await page.goto('/more/cycle');
  await expect(average(page).getByText('28 дней', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Отчёт для врача', exact: true }).click();
  await expect(page.getByText('Исключён из статистики — болезнь', { exact: true })).toBeVisible();

  await page.goto('/more/cycle/year');
  await row.click();
  await expect(sheet.getByText('Цикл не учитывается: болезнь. Отметки остались на месте.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Снова считать', exact: true }).click();
  await expect(page.getByText(/не учитывается/)).toHaveCount(0);
  await page.goto('/more/cycle');
  await expect(average(page).getByText('32 дня', { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});

// Секция «Статистика» показывалась, пока есть неисключённый цикл, а с ней и
// единственная ссылка на обзор года: исключив все, вернуть их было бы негде.
test('исключены все циклы — дорога к «Снова считать» остаётся', async ({ page }) => {
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00`));
  await openApp(page, '/more/cycle');
  await seedCycles(page, '2026-06-12', [28]);
  await page.goto('/more/cycle/year');
  await page.getByTestId('year-cycle').click();
  await page.getByRole('button', { name: 'Не считать этот цикл', exact: true }).click();
  await expect(page.getByTestId('year-cycle')).toContainText('не учитывается — исключён вручную');

  await page.goto('/more/cycle');
  await page.getByRole('link', { name: 'Обзор за год', exact: true }).click();
  await page.getByTestId('year-cycle').click();
  await page.getByRole('button', { name: 'Снова считать', exact: true }).click();
  await expect(page.getByTestId('year-cycle')).not.toContainText('не учитывается');
});

test('свой симптом: добавить, переименовать, убрать — прошлые отметки целы', async ({ page }) => {
  const errors = collectErrors(page);
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00`));
  await openApp(page, '/more/cycle');
  const day = page.getByRole('dialog');
  const today = page.getByRole('button', { name: 'Отметить сегодня', exact: true });
  const own = (name: string) => day.getByRole('button', { name: new RegExp(`^${name}`) });
  const save = day.getByRole('button', { name: 'Сохранить', exact: true });

  // Набрали и сразу «Сохранить», мимо «Добавить», — симптом записан и отмечен.
  await today.click();
  await day.getByRole('button', { name: '+ Свой симптом', exact: true }).click();
  await day.getByLabel('Название симптома').fill('Звон в ушх');
  await save.click();
  await expect(day).toHaveCount(0);
  await today.click();
  await expect(own('Звон в ушх')).toHaveAttribute('aria-pressed', 'true');
  // Второй — через «Добавить»: сразу отмечен, поле свернулось.
  await day.getByRole('button', { name: '+ Свой симптом', exact: true }).click();
  await day.getByLabel('Название симптома').fill('Сладкое');
  await day.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(own('Сладкое')).toHaveAttribute('aria-pressed', 'true');
  await expect(day.getByLabel('Название симптома')).toHaveCount(0);
  await save.click();
  await expect(day).toHaveCount(0);

  // Встроенный под своим именем не двоится: прежняя степень и соседние
  // несохранённые отметки на месте.
  await today.click();
  for (let i = 0; i < 3; i++) await own('Усталость').click();
  await day.getByRole('button', { name: '+ Свой симптом', exact: true }).click();
  await day.getByLabel('Название симптома').fill('усталость');
  await expect(day.getByText('Такой симптом уже есть — «Добавить» отметит его')).toBeVisible();
  await day.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(own('Усталость')).toHaveCount(1);
  await expect(own('Усталость')).toContainText('сильно');
  await expect(own('Сладкое')).toHaveAttribute('aria-pressed', 'true');
  await save.click();
  await expect(day).toHaveCount(0);
  expect(await page.evaluate(async (d) => {
    const { db } = await import('/src/db/db.ts');
    return (await db.cycleDays.get(d))?.symptoms?.map((s) => [s.key.split('_')[0], s.severity]);
  }, TODAY)).toEqual([['custom', 1], ['custom', 1], ['fatigue', 3]]);

  // Опечатка исправляется в настройках раздела — и в прошлых отметках тоже.
  await page.getByRole('link', { name: 'Настройки раздела' }).click();
  await page.getByRole('button', { name: 'Звон в ушх', exact: true }).click();
  await page.getByLabel('Название', { exact: true }).fill('Сладкое');
  await expect(page.getByText('Такой симптом уже есть')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Сохранить', exact: true })).toBeDisabled();
  await page.getByLabel('Название', { exact: true }).fill('Звон в ушах');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Звон в ушах', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Звон в ушах', exact: true }).click();
  await page.getByRole('button', { name: 'Убрать симптом', exact: true }).click();
  await page.getByTestId('confirm-sheet').getByRole('button', { name: 'Убрать симптом', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Звон в ушах', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Сладкое', exact: true })).toBeVisible();

  // Имя убранного занято: под ним — прежние отметки, и двух одинаковых строк
  // в отчёте быть не должно.
  await page.getByRole('button', { name: 'Сладкое', exact: true }).click();
  await page.getByLabel('Название', { exact: true }).fill('звон в ушах');
  await expect(page.getByText(/Такой симптом убран раньше/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Сохранить', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');

  // В новом дне его больше нет, а в отмеченном он виден и снимается; отчёт
  // называет его новым именем, а не ключом из базы.
  await page.goto('/more/cycle/report');
  await expect(page.getByText('Звон в ушах', { exact: true })).toBeVisible();
  await page.goto('/more/cycle');
  await page.getByRole('button', { name: /^24 число/ }).click();
  await expect(own('Сладкое')).toBeVisible();
  await expect(own('Звон в ушах')).toHaveCount(0);
  await day.getByRole('button', { name: 'Закрыть' }).click();
  await today.click();
  await expect(own('Звон в ушах')).toHaveAttribute('aria-pressed', 'true');

  expect(errors).toEqual([]);
});
