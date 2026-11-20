import { test, expect, openApp } from './fixtures';

// Пустое поле срока должно выглядеть пустым.
//
// Случай владельца: он открыл новую задачу, увидел в поле «Срок» сегодняшнее
// число и решил, что срок уже стоит. Нажал «Убрать» — ничего не изменилось,
// и это выглядело как поломка. На деле срок не стоял: так WebKit рисует
// НЕЗАПОЛНЕННОЕ поле даты — подставляет текущую дату вместо подсказки формата.
// Убирать было нечего.
//
// С облика Abacus (макет 03) поля срока в форме нет: срок — чипы «Сегодня»,
// «Завтра», «Период» и чип календаря с невидимым нативным полем поверх.
// Пустой срок — ни один чип не выбран, а цифры WebKit не видны вовсе.

test('у новой задачи срок не задан, и форма не рисует никакой даты', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  // Дожидаемся самой формы: на движке Safari шит открывается заметно
  // медленнее, и проверка успевала прийти раньше него.
  await expect(page.locator('textarea[placeholder="Название"]')).toBeVisible();

  const due = page.getByLabel('Срок', { exact: true });
  await expect(due).toHaveValue('');
  // Ни один чип не подсвечен — срока действительно нет. По aria-pressed, а не
  // по классу: подстрока /bg-accent/ после перехода на lh-токены перестала
  // встречаться, и отрицательная проверка проходила при любом чипе.
  await expect(page.getByRole('button', { name: 'Сегодня', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Завтра', exact: true })).toHaveAttribute('aria-pressed', 'false');
  // Нативное поле невидимо — бледных цифр сегодняшнего дня не видно; чип
  // календаря без даты — один значок, без текста.
  expect(await due.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  expect((await due.locator('xpath=..').innerText()).trim()).toBe('');
  // Убирать нечего — и кнопки «Убрать» нет.
  await expect(page.getByRole('button', { name: 'Убрать', exact: true })).toHaveCount(0);
});

test('заданный срок виден на чипе, а «Убрать» его снимает', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  // Дожидаемся самой формы: на движке Safari шит открывается заметно
  // медленнее, и проверка успевала прийти раньше него.
  await expect(page.locator('textarea[placeholder="Название"]')).toBeVisible();

  const due = page.getByLabel('Срок', { exact: true });
  const today = page.getByRole('button', { name: 'Сегодня', exact: true });
  await today.click();
  await expect(due).not.toHaveValue('');
  await expect(today).toHaveAttribute('aria-pressed', 'true');

  // Свой срок — не «сегодня» и не «завтра» — чип календаря пишет словами.
  await due.fill('2031-03-14');
  await expect(today).toHaveAttribute('aria-pressed', 'false');
  await expect(due.locator('xpath=..')).toHaveText('14 марта');

  await page.getByRole('button', { name: 'Убрать', exact: true }).click();
  await expect(due).toHaveValue('');
  expect((await due.locator('xpath=..').innerText()).trim()).toBe('');
  await expect(page.getByRole('button', { name: 'Убрать', exact: true })).toHaveCount(0);
});
