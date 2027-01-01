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

// Мышью после перетаскивания приходит ещё и click, а сдвиг к этому моменту уже
// сброшен — просмотр принимал его за тап и закрывался вместо листания. Пальцем
// такого клика нет, поэтому на телефоне листалось (01.01.2027).
//
// Окно широкое, как на компьютере: там же видно и порог листания — четверть
// ширины была бы 360px. Снимок большой: тянуть надо за него, а не за фон.
async function openWide(page: Page, count: number) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, '/tasks');
  const big = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 800;
    c.getContext('2d')!.fillRect(0, 0, 800, 800);
    return c.toDataURL('image/png');
  });
  await seed(page, Array(count).fill(big));
  await page.getByRole('button', { name: 'Открыть фото' }).first().click();
  const viewer = page.getByTestId('photo-viewer');
  await expect(viewer).toBeVisible();
  expect((await viewer.locator('img').boundingBox())!.width).toBe(800);
  return viewer;
}

async function drag(page: Page, fromX: number, ...to: number[]) {
  await page.mouse.move(fromX, 400);
  await page.mouse.down();
  for (const x of to) await page.mouse.move(x, 400, { steps: 6 });
  await page.mouse.up();
}

test('мышью снимки листаются, а клик закрывает', async ({ page }) => {
  const viewer = await openWide(page, 3);
  await drag(page, 800, 650);
  await expect(viewer).toContainText('2 / 3');
  await drag(page, 650, 800);
  await expect(viewer).toContainText('1 / 3');
  // Передумали: сдвинули и вернули на место — тот же снимок, просмотр открыт.
  await drag(page, 800, 650, 800);
  await expect(viewer).toContainText('1 / 3');
  await page.mouse.click(720, 400);
  await expect(viewer).toHaveCount(0);
});

test('пальцем снимки листаются, а касание закрывает', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, [PNG, PNG, PNG]);
  await page.getByRole('button', { name: 'Открыть фото' }).click();
  const viewer = page.getByTestId('photo-viewer');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: string, ...x: number[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x.map((v) => ({ x: v, y: 400, id: 1 })) } as never);
  const swipe = async (fromX: number, toX: number) => {
    await touch('touchStart', fromX);
    for (let k = 1; k <= 6; k++) await touch('touchMove', fromX + ((toX - fromX) * k) / 6);
    await touch('touchEnd');
  };
  await swipe(320, 120);
  await expect(viewer).toContainText('2 / 3');
  await swipe(120, 320);
  await expect(viewer).toContainText('1 / 3');
  await touch('touchStart', 200);
  await touch('touchEnd');
  await expect(viewer).toHaveCount(0);
});

test('мышью: единственный снимок потянули — просмотр не закрывается', async ({ page }) => {
  const viewer = await openWide(page, 1);
  await drag(page, 800, 650);
  await expect(viewer).toBeVisible();
  await page.mouse.click(720, 400);
  await expect(viewer).toHaveCount(0);
});

test('мышью: кнопку отпустили за краем окна — снимок не едет за курсором', async ({ page }) => {
  const viewer = await openWide(page, 3);
  // Так это выглядит для страницы: нажатие было, а отпускания нет.
  await page.evaluate(() => {
    for (const type of ['pointerup', 'click'])
      window.addEventListener(type, (e) => e.stopImmediatePropagation(), { capture: true, once: true });
  });
  await drag(page, 800, 650);
  await page.mouse.move(600, 400);
  await expect(viewer).toContainText('2 / 3');
  await page.mouse.move(900, 400, { steps: 6 });
  await expect(viewer.locator('img')).not.toHaveAttribute('style', /translateX/);
  await expect(viewer).toContainText('2 / 3');
});
