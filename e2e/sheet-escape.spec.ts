import { test, expect, openApp } from './fixtures';

// Приложение живёт и окном на компьютере: Escape закрывает шторку, как крестик, —
// только верхнюю и с тем же вопросом о несохранённом.

test('Escape закрывает верхнюю шторку, а о несохранённом спрашивает', async ({ page }) => {
  await openApp(page, '/more/finance');
  const form = page.getByRole('dialog', { name: 'Новая запись' });
  const ask = page.getByRole('dialog', { name: 'Закрыть без сохранения?' });

  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(form).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);

  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByLabel('Название').fill('Музыка');
  await page.keyboard.press('Escape');
  await expect(ask).toBeVisible();
  // Второй Escape — ответ на вопрос «нет», а не потеря формы.
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(form).toBeVisible();
  await expect(page.getByLabel('Название')).toHaveValue('Музыка');
});

test('Escape в переименовании группы отменяет имя, а не закрывает окно', async ({ page }) => {
  const { seedFamilyChats } = await import('./fixtures');
  await openApp(page, '/more/family');
  await seedFamilyChats(page);
  await page.goto('/more/family');
  await page.getByRole('button', { name: 'Управление группами' }).click();
  const sheet = page.getByRole('dialog', { name: 'Управление группами' });
  await sheet.getByRole('button', { name: 'Наши' }).click();
  await sheet.getByRole('textbox').press('Escape');
  await expect(sheet.getByRole('textbox')).toHaveCount(0);
  await expect(sheet).toBeVisible();
});
