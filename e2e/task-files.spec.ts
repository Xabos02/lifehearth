import { test, expect, openApp } from './fixtures';

// Файлы любого формата у задачи.
//
// Владелец: «добавить возможность в задачи добавлять не только картинки, но и
// файлы любых форматов и по максимуму объём». Механика та же, что у заметок и
// чата: файл режется на куски по 400 КБ и уезжает синком по частям; предел 8 МБ.

test('файл прикрепляется к задаче, сохраняется чанками и показывается карточкой', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  await expect(page.locator('textarea[placeholder="Название"]')).toBeVisible();
  await page.locator('textarea[placeholder="Название"]').fill('Смета на ремонт');
  // Фото и файлы — под рядом «Ещё» (макет Abacus 03).
  await page.getByRole('button', { name: /^Ещё/ }).last().click();

  await page.locator('input[type="file"]:not([accept])').setInputFiles({
    name: 'смета.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 тестовое содержимое сметы'),
  });
  await expect(page.getByTestId('task-pending-files')).toContainText('смета.pdf');
  await expect(page.getByTestId('task-pending-files')).toContainText('добавится при сохранении');

  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.locator('textarea[placeholder="Название"]')).toHaveCount(0);

  const stored = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const task = (await db.tasks.toArray()).find((t: { title: string }) => t.title === 'Смета на ремонт')!;
    const rows = await db.taskFiles.where('taskId').equals(task.id).toArray();
    return { count: rows.length, name: rows[0]?.name, mime: rows[0]?.mime, total: rows[0]?.total };
  });
  expect(stored.count).toBeGreaterThan(0);
  expect(stored).toMatchObject({ name: 'смета.pdf', mime: 'application/pdf' });
  expect(stored.count).toBe(stored.total);

  // Открыли задачу снова — счётчик в ряду «Ещё», а под ним файл карточкой.
  await page.getByText('Смета на ремонт').click();
  await expect(page.getByRole('button', { name: /^Ещё/ }).last()).toContainText('1 файл');
  await page.getByRole('button', { name: /^Ещё/ }).last().click();
  await expect(page.getByTestId('note-attachments')).toContainText('смета.pdf');
});

test('файл тяжелее предела не принимается, а объясняется', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  await expect(page.locator('textarea[placeholder="Название"]')).toBeVisible();
  await page.getByRole('button', { name: /^Ещё/ }).last().click();

  await page.locator('input[type="file"]:not([accept])').setInputFiles({
    name: 'огромный.zip',
    mimeType: 'application/zip',
    buffer: Buffer.alloc(9 * 1024 * 1024, 1),
  });
  await expect(page.getByText(/Файл больше/)).toBeVisible();
  await expect(page.getByTestId('task-pending-files')).toHaveCount(0);
});
