import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openApp, test } from './fixtures';

// Тап по снимку в строке задачи открывает снимок, а не форму задачи.
//
// Снимок был просто картинкой без обработчика: нажатие всплывало в строку и
// открывало редактирование. Рассмотреть фото было нельзя вовсе — хотя
// прикрепляют его к задаче именно за этим: «замерил, сфотографировал, потом
// посмотрю».

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function seed(page: Page, photos: string[]) {
  await page.evaluate(async (photos) => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.projects.clear();
    await db.tasks.clear();
    await db.projects.bulkPut([
      { ...base('p1'), name: 'Быт', color: '#5b7cfa', emoji: '🏠', sortOrder: 1000, archivedAt: null },
    ]);
    await db.tasks.put({
      ...base('t1'), title: 'Замерить крышку унитаза', notes: '', projectId: 'p1', goalId: null,
      priority: 0, dueDate: null, dueTime: null, duration: null, remindBefore: null,
      completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1000, photos,
    } as never);
  }, photos);
  await page.goto('/tasks');
  await expect(page.getByText('Замерить крышку унитаза')).toBeVisible();
}

test('тап по снимку открывает снимок, а не задачу', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, [PNG]);

  await page.getByRole('button', { name: 'Открыть фото' }).first().click();

  await expect(page.getByTestId('photo-viewer')).toBeVisible();
  // Форма задачи не открылась: её поля на экране отсутствуют.
  await expect(page.getByLabel('Название')).toHaveCount(0);
});

test('снимок закрывается тапом по фону', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, [PNG]);

  await page.getByRole('button', { name: 'Открыть фото' }).first().click();
  await expect(page.getByTestId('photo-viewer')).toBeVisible();

  // Тап в угол — мимо самого снимка.
  await page.getByTestId('photo-viewer').click({ position: { x: 6, y: 6 } });
  await expect(page.getByTestId('photo-viewer')).toHaveCount(0);
});

test('при нескольких снимках виден счётчик и работают стрелки', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, [PNG, PNG, PNG]);

  // Открываем второй — просмотрщик обязан открыться именно на нём, а не с начала.
  // С 20.11.2026 в строке не миниатюры, а подпись «3 фото» (макет 02) —
  // она открывает первый снимок, дальше листают стрелками.
  await expect(page.getByRole('button', { name: 'Открыть фото' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Открыть фото' })).toContainText('3 фото');
  await page.getByRole('button', { name: 'Открыть фото' }).click();
  await expect(page.getByTestId('photo-viewer')).toContainText('1 / 3');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('photo-viewer')).toContainText('2 / 3');

  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('photo-viewer')).toContainText('3 / 3');
  // За последним снимка нет — счётчик не должен уехать за границу.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('photo-viewer')).toContainText('3 / 3');

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('photo-viewer')).toHaveCount(0);
});

test('один снимок — без счётчика', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, [PNG]);

  await page.getByRole('button', { name: 'Открыть фото' }).first().click();
  await expect(page.getByTestId('photo-viewer')).not.toContainText('/');
});

// Строка задачи лежит в карточке, а у карточки свой слой (transform): просмотр
// внутри неё открывался размером с карточку, 359×363 вместо всего экрана.
test('снимок открывается на весь экран: «Сегодня», «Задачи», «Календарь»', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, [PNG]);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    await db.tasks.update('t1', { dueDate: todayKey() });
  });
  const { width, height } = page.viewportSize()!;
  for (const path of ['./', '/tasks', '/calendar']) {
    await page.goto(path);
    await page.getByRole('button', { name: 'Открыть фото' }).first().click();
    const viewer = page.getByTestId('photo-viewer');
    expect(await viewer.boundingBox(), path).toEqual({ x: 0, y: 0, width, height });
    // Верхний слой: нижнее меню и «+» под снимком, а не поверх.
    expect(await viewer.evaluate((el, y) => el.contains(document.elementFromPoint(40, y)), height - 20), path).toBe(true);
    await viewer.click({ position: { x: 6, y: 6 } });
    await expect(viewer).toHaveCount(0);
    await expect(page.getByLabel('Название')).toHaveCount(0);
  }
});

// В форме задачи жил свой просмотр — fixed внутри панели шторки, а у неё свой
// transform. Форму с длинной заметкой прокрутили до снимка — он открывался на
// 592px выше экрана: нажал, и как будто ничего не произошло (31.12.2026).
test('снимок из прокрученной формы задачи — на весь экран, листается; закрыли — форма на месте', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, [PNG, PNG]);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.tasks.update('t1', { notes: Array.from({ length: 30 }, (_, i) => `Строка ${i + 1}`).join('\n') });
  });
  await page.getByText('Замерить крышку унитаза').click();
  const form = page.getByRole('dialog').filter({ has: page.locator('textarea[placeholder="Название"]') });
  const second = form.getByRole('button', { name: 'Открыть фото' }).nth(1);
  await second.scrollIntoViewIfNeeded();
  const scrolled = await form.evaluate((el) => el.scrollTop);
  expect(scrolled).toBeGreaterThan(200);
  await second.click();

  const { width, height } = page.viewportSize()!;
  const viewer = page.getByTestId('photo-viewer');
  expect(await viewer.boundingBox()).toEqual({ x: 0, y: 0, width, height });
  // Верхний слой: подвал формы с «Сохранить» под снимком, а не поверх.
  expect(await viewer.evaluate((el, y) => el.contains(document.elementFromPoint(40, y)), height - 40)).toBe(true);
  await expect(viewer).toContainText('2 / 2');
  await page.keyboard.press('ArrowLeft');
  await expect(viewer).toContainText('1 / 2');

  // Escape забирает снимок, а не форма под ним; прокрутка формы прежняя.
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(form).toBeVisible();
  expect(await form.evaluate((el) => el.scrollTop)).toBe(scrolled);
});
