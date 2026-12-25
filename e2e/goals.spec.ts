import { test, expect, openApp } from './fixtures';

// «Цели»: шапка раздела и длинное название. Зоны касания — в touch.spec.ts,
// возврат из корзины — в trash-restore.spec.ts.

test('из «Целей» есть «‹ Ещё», а название-ссылка на странице цели видно целиком', async ({ page }) => {
  await openApp(page, '/goals');
  await expect(page.getByRole('link', { name: 'Назад: Ещё', exact: true })).toBeVisible();

  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.goals.put({
      id: 'g1', createdAt: ts, updatedAt: ts, deletedAt: null, title: 'https://www.example.org/articles/how-to-build-a-habit-that-lasts',
      description: '', color: '#5b7cfa', targetDate: null, status: 'active', progressMode: 'manual', progressManual: 10,
      targetValue: null, currentValue: null, unitLabel: '', sortOrder: 1,
    } as never);
  });
  await page.goto('/goals/g1');
  const title = page.getByRole('heading', { level: 1, name: /example\.org/ });
  const box = (await title.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
