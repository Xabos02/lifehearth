import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// Счётчик привычки: дробная цель и ввод значения. Заморозка — в
// habits-freeze.spec.ts, смена суток — в day-rollover-screens.spec.ts.

async function seedCounter(page: Page) {
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.habits.put({
      id: 'h1', createdAt: ts, updatedAt: ts, deletedAt: null, name: 'Бег', emoji: '🏃', color: '#5b7cfa',
      schedule: { type: 'daily' }, target: 7.5, unit: 'км', goalId: null, archivedAt: null, sortOrder: 1000,
    } as never);
  });
}

test('дробная цель набирается с запятой и показывается с ней же', async ({ page }) => {
  await openApp(page, '/more/habits');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByPlaceholder('Например, «Отжимания»').fill('Вода');
  await sheet.getByRole('button', { name: 'Счётчик', exact: true }).click();
  await sheet.getByPlaceholder('Например, 30').fill('2,5');
  await sheet.getByPlaceholder('раз, км, л, мин…').fill('л');
  await sheet.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(sheet).toHaveCount(0);

  const row = page.getByTestId('habit-row').filter({ hasText: 'Вода' });
  await expect(row).toContainText('2,5 л');
  await row.getByRole('link').click();
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await expect(page.getByPlaceholder('Например, 30')).toHaveValue('2,5');
  expect(
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.habits.toArray())[0].target;
    }),
  ).toBe(2.5);
});

test('значение, набранное в окне, не сбрасывает отметка с другого устройства', async ({ page }) => {
  await openApp(page, '/more/habits');
  await seedCounter(page);
  await page.getByRole('button', { name: 'Ввести значение' }).click();
  const field = page.getByRole('dialog').getByPlaceholder('0');
  await field.fill('4,2');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const ts = new Date().toISOString();
    await db.habitLogs.put({ id: 'far', createdAt: ts, updatedAt: ts, deletedAt: null, habitId: 'h1', date: todayKey(), value: 3 } as never);
  });
  // Кольцо под шторкой показало «3» — запись дошла до экрана, форма цела.
  await expect(page.locator('#root').getByRole('button', { name: 'Ввести значение', includeHidden: true })).toHaveText('3');
  await expect(field).toHaveValue('4,2');
});

test('огонёк серии не отрывается от числа', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openApp(page, '/more/habits');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const ts = new Date().toISOString();
    const base = { createdAt: ts, updatedAt: ts, deletedAt: null };
    // Единицы растут по букве: на каком-то из рядов конец строки приходится
    // ровно между огоньком и числом.
    for (let i = 1; i <= 16; i += 1) {
      await db.habits.put({
        ...base, id: `h${i}`, name: `Привычка ${i}`, emoji: '🏃', color: '#5b7cfa', schedule: { type: 'daily' },
        target: 1, unit: 'о'.repeat(i), goalId: null, archivedAt: null, sortOrder: i,
      } as never);
      await db.habitLogs.put({ ...base, id: `l${i}`, habitId: `h${i}`, date: todayKey(), value: 1 } as never);
    }
  });
  const fires = page.getByTestId('habit-row').locator('p svg');
  await expect(fires).toHaveCount(16);
  const torn = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="habit-row"] p svg')].flatMap((svg) => {
      const next = svg.nextSibling;
      if (!next) return [];
      const range = document.createRange();
      const text = next.nodeType === Node.TEXT_NODE && !next.textContent!.trim() ? next.nextSibling! : next;
      range.selectNodeContents(text);
      const rect = [...range.getClientRects()].at(-1)!;
      const fire = svg.getBoundingClientRect();
      return Math.abs(rect.top + rect.height / 2 - (fire.top + fire.height / 2)) > 8 ? [svg.closest('[data-testid="habit-row"]')!.textContent] : [];
    }),
  );
  expect(torn).toEqual([]);
});
