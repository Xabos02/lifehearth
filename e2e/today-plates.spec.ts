import { test, expect, openApp } from './fixtures';

// Плашки «Сегодня»: удержание → «Удалить с «Сегодня»», возврат строкой внизу.
// Главное: отпускание после удержания — не тап (цифра сил не отмечается), и
// удалённая плашка переживает перезагрузку, а возвращается одним нажатием.

test('удержание убирает плашку, строка внизу возвращает её', async ({ page }) => {
  await openApp(page, './');
  const scale = page.getByRole('button', { name: /^[1-5] — / });
  await expect(scale).toHaveCount(5);

  const one = scale.first();
  // Шкала ниже сгиба, под нижним меню: мышь жмёт по координатам, поэтому
  // ставим её в середину экрана.
  await one.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = (await one.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();

  // Удержание не отметило силы.
  await expect(one).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('button', { name: /Удалить с «Сегодня»/ }).click();
  await expect(scale).toHaveCount(0);
  const row = page.getByRole('button', { name: 'Скрыто: Энергия' });
  await expect(row).toBeVisible();

  await page.reload();
  await expect(row).toBeVisible();
  await expect(scale).toHaveCount(0);

  await row.click();
  await page.getByRole('button', { name: 'Показать «Энергия» на «Сегодня»' }).click();
  await expect(scale).toHaveCount(5);
  await expect(row).toHaveCount(0);
});

test('короткий тап по плашке работает как раньше', async ({ page }) => {
  await openApp(page, './');
  await page.getByRole('button', { name: /^3 — / }).click();
  await expect(page.getByRole('button', { name: /^3 — / })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /Удалить с «Сегодня»/ })).toHaveCount(0);
});
