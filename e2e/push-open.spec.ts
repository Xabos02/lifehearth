import { expect } from '@playwright/test';
import { openApp, test } from './fixtures';

// Тап по уведомлению при открытом приложении: сервис-воркер шлёт адрес, мост
// (SwNavBridge) переводит роутер без перезагрузки. Уведомления, пришедшие до
// переезда 07.09, несут старый префикс /life-hub/ — с ним роутер показывал
// «страница не найдена» вместо чата.

for (const [what, url] of [
  ['нынешний адрес', '/more/family'],
  ['адрес до переезда', '/life-hub/more/family'],
] as const) {
  test(`тап по пушу семьи открывает чат: ${what}`, async ({ page }) => {
    await openApp(page, '/');
    await page.evaluate((u) => {
      navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-url', url: u } }));
    }, url);
    await expect.poll(() => page.evaluate(() => location.pathname)).toBe('/more/family');
    await expect(page.getByText('Такого экрана нет')).toHaveCount(0);
  });
}

// Запрос «Заметок» помнится на один возврат — из найденной заметки. Ушли из неё
// тапом по уведомлению — в разделе потом ждёт список, а не прошлый поиск.
test('из найденной заметки ушли по уведомлению — «Заметки» открываются без старого запроса', async ({ page }) => {
  await openApp(page, '/notes');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const note = (id: string, title: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null, title, content: title, pinned: false, folderId: null, tags: [] });
    await db.notes.bulkPut([note('n1', 'Рецепт борща'), note('n2', 'Список покупок')] as never[]);
  });
  const search = page.getByPlaceholder(/Поиск/i);
  await search.fill('борщ');
  await page.getByText('Рецепт борща').click();
  await expect(page.locator('.note-editor')).toContainText('Рецепт борща');
  // Обычный возврат запрос хранит.
  await page.getByRole('link', { name: 'Заметки' }).click();
  await expect(search).toHaveValue('борщ');

  await page.getByText('Рецепт борща').click();
  await expect(page.locator('.note-editor')).toContainText('Рецепт борща');
  await page.evaluate(() => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-url', url: '/tasks' } }));
  });
  await expect(page.getByRole('heading', { name: 'Задачи', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Заметки' }).click();
  await expect(page.getByText('Список покупок')).toBeVisible();
  await expect(search).toHaveValue('');
});
