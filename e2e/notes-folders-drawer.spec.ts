import { test, expect, openApp, openFoldersDrawer as openDrawer, type Page } from './fixtures';

// Папки «Заметок» — в шторке слева (решение и рисунок Влада 07.12.2026: «папки
// были спрятаны шторкой, которая бы открывалась нажатием сверху слева на
// иконку»). На экране строк папок нет, заметки сразу под поиском; три полоски
// слева от заголовка открывают шторку, в ней «Все заметки» и дерево папок.

async function seed(page: Page, notes: 'root' | 'folders-only' | 'pinned-only' | 'none' | 'long' = 'root') {
  await page.evaluate(async (notes) => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.noteFolders.bulkPut([
      { ...base('f1'), name: 'Работа', emoji: '💼', color: '#5b7cfa', parentId: null, sortOrder: 1000 },
      { ...base('f1a'), name: 'Проекты', emoji: '📁', color: '#5b7cfa', parentId: 'f1', sortOrder: 1000 },
      { ...base('f2'), name: 'Дом', emoji: '🏠', color: '#10b981', parentId: null, sortOrder: 2000 },
      { ...base('f3'), name: 'Идеи', emoji: '💡', color: '#f59e0b', parentId: null, sortOrder: 3000 },
    ] as never[]);
    const note = (id: string, title: string, folderId: string | null, pinned = false) => ({
      ...base(id), title, content: `<p>${title}</p>`, tags: [], pinned, folderId,
    });
    const many = (n: number, prefix: string, folderId: string | null) =>
      Array.from({ length: n }, (_, i) => note(`${prefix}${i}`, `${prefix} ${i}`, folderId));
    const rows =
      notes === 'root'
        ? [note('n1', 'Список покупок', null), note('n2', 'План на квартал', 'f1')]
        : notes === 'folders-only'
          ? [note('n2', 'План на квартал', 'f1')]
          : notes === 'none'
            ? []
            : notes === 'long'
              ? [...many(40, 'Корень', null), ...many(30, 'Дома', 'f2')]
              : [note('n1', 'Пароль от Wi-Fi', null, true), note('n3', 'Адрес дачи', null, true)];
    await db.notes.bulkPut(rows as never[]);
  }, notes);
  await page.reload();
}

const drawerTitle = (page: Page) => page.getByRole('heading', { name: 'Папки', exact: true });
const header = (page: Page) => page.locator('header h1');
const row = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}`) });
const panelShift = (page: Page) =>
  page.locator('[class*="animate-drawer-in"]').evaluate((el) => (el as HTMLElement).style.transform);

/** Палец по экрану через CDP: мышь не видит touch-action, а именно он решает,
 *  отдаст ли браузер горизонталь жесту или заберёт себе. */
async function swipe(page: Page, from: { x: number; y: number }, dx: number, dy = 0, steps = 12) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: string, p?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1 }] : [] } as never);
  await touch('touchStart', from);
  for (let i = 1; i <= steps; i++) {
    await touch('touchMove', { x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps });
  }
  await touch('touchEnd');
}

async function centerOf(page: Page, name: string) {
  const b = (await row(page, name).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

test('полоски открывают шторку: «Все заметки», дерево папок, тап открывает папку и закрывает шторку', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page);
  // На экране папок нет — заметки сразу под поиском.
  await expect(page.getByText('Список покупок')).toBeVisible();
  await expect(page.getByText('Дом', { exact: true })).toHaveCount(0);

  await openDrawer(page);
  const names = await page.locator('[data-folder-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-folder-id')));
  expect(names).toEqual(['f1', 'f1a', 'f2', 'f3']);
  // Подпапка — с отступом под родителем.
  const pad = (id: string) =>
    page.locator(`[data-folder-id="${id}"]`).evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(await pad('f1a')).toBeGreaterThan(await pad('f1'));
  await expect(row(page, 'Все заметки')).toHaveAttribute('aria-current', 'page');

  await row(page, 'Проекты').click();
  await expect(drawerTitle(page)).toHaveCount(0);
  await expect(header(page)).toHaveText('Проекты');

  await openDrawer(page);
  await expect(page.locator('[data-folder-id="f1a"]')).toHaveAttribute('aria-current', 'page');
  await expect(row(page, 'Все заметки')).not.toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('button', { name: 'Новая вложенная папка' })).toBeVisible();

  await row(page, 'Все заметки').click();
  await expect(drawerTitle(page)).toHaveCount(0);
  await expect(header(page)).toHaveText('Заметки');
});

test('смахивание влево с середины шторки закрывает её и не открывает папку под пальцем', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page);
  await openDrawer(page);

  // Короткий медленный сдвиг — шторка пружинит обратно и остаётся.
  await swipe(page, await centerOf(page, 'Дом'), -40, 0, 20);
  await page.waitForTimeout(300);
  await expect(drawerTitle(page)).toBeVisible();
  // Вертикаль — прокрутка, а не закрытие.
  await swipe(page, await centerOf(page, 'Работа'), 0, -120);
  await page.waitForTimeout(300);
  await expect(drawerTitle(page)).toBeVisible();
  await expect(header(page)).toHaveText('Заметки');

  // Длинное смахивание по строке папки — закрывает, папка не открывается.
  await swipe(page, await centerOf(page, 'Дом'), -180);
  await expect(drawerTitle(page)).toHaveCount(0);
  await expect(header(page)).toHaveText('Заметки');
});

// Мышь (десктоп, трекпад, iPad с мышью) захватывать указатель неявно не умеет:
// после короткого смахивания панель пружинит обратно, строка снова под курсором,
// и клик открывал бы папку. Захват при старте жеста уводит его на панель.
test('мышью: смахивание по строке папку не открывает — ни вернувшееся пружиной, ни закрывшее шторку', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page);
  await openDrawer(page);
  const at = await centerOf(page, 'Дом');
  const drag = async (dx: number) => {
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - dx, at.y, { steps: 20 });
    await page.mouse.up();
  };
  await drag(60);
  await page.waitForTimeout(300);
  await expect(drawerTitle(page)).toBeVisible();
  await expect(header(page)).toHaveText('Заметки');
  await drag(130);
  await expect(drawerTitle(page)).toHaveCount(0);
  await expect(header(page)).toHaveText('Заметки');
});

test('мышью: кнопку отпустили на затемнении — панель потом не едет за курсором', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page);
  await openDrawer(page);
  const at = await centerOf(page, 'Дом');
  const w = page.viewportSize()!.width;
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(w - 12, at.y, { steps: 6 });
  await page.mouse.up();
  await expect(drawerTitle(page)).toBeVisible();
  // Без нажатой кнопки обратно на панель и левее точки нажатия.
  await page.mouse.move(at.x - 80, at.y, { steps: 8 });
  expect(await panelShift(page)).toBe('translateX(0px)');
});

test('удержание папки забирает жест: ведение влево её переставляет, а не тянет шторку', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page);
  await openDrawer(page);
  const at = await centerOf(page, 'Дом');
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.waitForTimeout(500); // порог удержания 400 мс
  await page.mouse.move(at.x - 60, at.y - 20, { steps: 10 });
  expect(await panelShift(page)).toBe('translateX(0px)');
  await page.mouse.up();
  await expect(drawerTitle(page)).toBeVisible();
});

test('папка из шторки открывается с начала, а не на прокрутке прошлого уровня', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page, 'long');
  await expect(page.getByText('Корень 0', { exact: true })).toBeVisible();
  const scrollTop = () => page.evaluate(() => document.getElementById('app-scroll')!.scrollTop);
  await page.evaluate(() => {
    const s = document.getElementById('app-scroll')!;
    s.scrollTop = s.scrollHeight;
  });
  expect(await scrollTop()).toBeGreaterThan(500);
  await openDrawer(page);
  await row(page, 'Дом').click();
  await expect(header(page)).toHaveText('Дом');
  await expect.poll(scrollTop).toBe(0);
});

test('тап по затемнению справа закрывает шторку', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page);
  await openDrawer(page);
  const w = page.viewportSize()!.width;
  await page.mouse.click(w - 12, 400);
  await expect(drawerTitle(page)).toHaveCount(0);
});

test('«Новая папка» из шторки закрывает её и открывает форму папки', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page);
  await openDrawer(page);
  await page.getByRole('button', { name: 'Новая папка', exact: true }).click();
  await expect(drawerTitle(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Новая папка' })).toBeVisible();
});

test('уровень без заметок, но с папками — подсказка, где папки', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page, 'folders-only');
  await expect(page.getByText('Все заметки разложены по папкам')).toBeVisible();
  await expect(page.getByText('Папки — за значком слева вверху')).toBeVisible();
});

test('папки есть, а заметок нет нигде — обычное «Пока нет заметок», а не «разложены по папкам»', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page, 'none');
  await expect(page.getByText('Пока нет заметок')).toBeVisible();
  await expect(page.getByText('Все заметки разложены по папкам')).toHaveCount(0);
});

test('одни закреплённые — переключатель порядка стоит в их строке', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page, 'pinned-only');
  await expect(page.getByText('Пароль от Wi-Fi')).toBeVisible();
  await expect(page.getByRole('button', { name: /По дате/ })).toBeVisible();
});

test('в режиме выбора полосок нет', async ({ page }) => {
  await openApp(page, '/notes');
  await seed(page);
  await page.getByRole('button', { name: 'Ещё', exact: true }).click();
  await page.getByRole('button', { name: 'Выбрать заметки' }).click();
  await expect(header(page)).toHaveText('Выбрано: 0');
  await expect(page.getByRole('button', { name: 'Папки', exact: true })).toHaveCount(0);
});
