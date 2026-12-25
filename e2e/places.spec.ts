import { test, expect, openApp } from './fixtures';

test('места: у вещи «Есть», а не «Был»; «от кого» — без падежа; метка не повторяется', async ({ page }) => {
  await openApp(page, '/more/places');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByLabel('Название', { exact: true }).fill('Чайник с термометром');
  const done = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(done('Был')).toBeVisible();
  await page.getByRole('button', { name: 'Вещи', exact: true }).last().click();
  await done('Есть').click();
  await page.getByLabel('От кого').fill('Аня');
  await page.getByLabel('Теги').fill('кухня, подарок, кухня');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();

  const card = page.getByRole('article').filter({ hasText: 'Чайник с термометром' });
  await expect(card).toContainText('Есть');
  await expect(card).toContainText('От кого: Аня');
  await expect(card.getByText('кухня', { exact: true })).toHaveCount(1);
});
