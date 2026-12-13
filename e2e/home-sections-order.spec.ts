import { test, expect, openApp, collectErrors, type Page } from './fixtures';

// Порядок разделов на «Ещё» — удержанием и переносом прямо в списке.
//
// Владелец, 13.12.2026: «в разделах где ИИ, Семья, Захват, Фокус и т. п.
// сделай так, чтобы я нажатием и удержанием мог менять их местами». До этого
// порядок меняли только в «Настройки → Настроить разделы». Жест — как у
// шаблонов тренировок и папок заметок (useHoldToReorder, 400 мс без движения).
//
// Палец — через CDP, а не мышью: мышь не видит touch-action, а именно на
// касании браузер решает, отдать ли движение переносу или прокрутке ленты.

// Профиль из фикстуры женский, раскладку не трогали: «Женские дни» и «ИИ» —
// новинки, они первыми; дальше реестр без панели (Сегодня, Задачи, Заметки, Семья).
const START = ['Женские дни', 'ИИ', 'Календарь', 'Захват', 'Фокус'];

const rows = (page: Page) => page.locator('[data-section-id]');
const row = (page: Page, name: string) => rows(page).filter({ has: page.getByText(name, { exact: true }) });

async function titles(page: Page): Promise<string[]> {
  return rows(page).evaluateAll((els) => els.map((el) => el.querySelector('p')?.textContent ?? ''));
}

async function savedMore(page: Page): Promise<string[] | null> {
  return page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.settings.get('app'))?.navConfig?.more ?? null;
  });
}

async function center(page: Page, name: string) {
  const b = (await row(page, name).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, top: b.y, bottom: b.y + b.height };
}

async function finger(page: Page, x: number) {
  // Касание через CDP есть только в Chromium: в WebKit-прогоне
  // (playwright.webkit.config.ts) такие тесты пропускаются, мышиные идут.
  test.skip(page.context().browser()?.browserType().name() !== 'chromium', 'касание через CDP — только в Chromium');
  const cdp = await page.context().newCDPSession(page);
  return (type: string, y?: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: y === undefined ? [] : [{ x, y, id: 1 }],
    } as never);
}

// Полный экран iPhone 14 Pro, а не 660px окна Safari из пресета: там под
// профилем и баннером установки пятая строка уходит за край ленты, а
// докрученная лента ставит первую строку в зону разгона под шапкой — палец у
// неё сам крутит ленту. Здесь все пять строк видны, и обе зоны разгона пусты.
test.use({ viewport: { width: 393, height: 852 } });

async function openHome(page: Page) {
  await openApp(page, '/home');
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).last()).toBeInViewport({ ratio: 0.9 });
}

/** Удержание сработало: хук ставит строке touch-action: none в миг захвата. */
async function held(page: Page, name: string) {
  await expect
    .poll(() => row(page, name).evaluate((el) => (el as HTMLElement).style.touchAction), {
      message: 'удержание не взяло раздел',
    })
    .toBe('none');
}

test('перенос пальцем: «Фокус» встаёт первым, порядок переживает перезапуск', async ({ page }) => {
  const errors = collectErrors(page);
  await openHome(page);
  expect(await titles(page)).toEqual(START);

  const from = await center(page, 'Фокус');
  const first = await center(page, 'Женские дни');
  const second = await center(page, 'ИИ');
  const touch = await finger(page, from.x);
  await touch('touchStart', from.y);
  await held(page, 'Фокус');
  // Выше середины первой строки — первый зазор.
  const to = first.top + 6;
  for (let i = 1; i <= 8; i++) await touch('touchMove', from.y + ((to - from.y) * i) / 8);

  // Пока палец ведёт: строка на старом месте гаснет, линия у верхнего края
  // первой строки, у пальца — плашка с названием. Раскладка не сдвинулась.
  await expect(page.getByTestId('section-drop-line')).toHaveCount(1);
  await expect(row(page, 'Женские дни').getByTestId('section-drop-line')).toHaveCount(1);
  await expect(page.getByTestId('section-ghost')).toHaveText('Фокус');
  // Гаснет содержимое строки, а не ссылка целиком: линия на ней остаётся яркой.
  await expect(row(page, 'Фокус').locator(':scope > div').last()).toHaveClass(/opacity-40/);
  await expect(row(page, 'Фокус')).not.toHaveClass(/opacity-40/);
  // Линия своей высоты не имеет: строки под пальцем стоят, где стояли.
  expect((await center(page, 'Женские дни')).top).toBe(first.top);
  expect((await center(page, 'ИИ')).top).toBe(second.top);
  await touch('touchEnd');

  await expect.poll(() => titles(page)).toEqual(['Фокус', 'Женские дни', 'ИИ', 'Календарь', 'Захват']);
  await expect(page.getByTestId('section-drop-line')).toHaveCount(0);
  await expect(page.getByTestId('section-ghost')).toHaveCount(0);
  // Отпускание — не тап: экран тот же.
  await expect(page).toHaveURL(/\/home$/);
  // «Настройки» и хвост за «Показать ещё» остались на своих местах.
  await expect
    .poll(() => savedMore(page))
    .toEqual([
      'focus', 'cycle', 'ai', 'calendar', 'capture',
      'habits', 'goals', 'learning', 'finance', 'energy', 'health', 'places', 'stats', 'settings',
    ]);

  await page.reload();
  await expect.poll(() => titles(page)).toEqual(['Фокус', 'Женские дни', 'ИИ', 'Календарь', 'Захват']);
  // Тот же порядок видит «Настроить разделы» — список один.
  await page.goto('/more/settings/sections');
  const zone = page.locator('[data-zone="enabled"] [data-sid]');
  await expect
    .poll(() => zone.evaluateAll((els) => els.slice(4, 6).map((el) => el.getAttribute('data-sid'))))
    .toEqual(['focus', 'cycle']);
  expect(errors).toEqual([]);
});

test('вниз пальцем: раздел встаёт под тот, над которым отпустили', async ({ page }) => {
  await openHome(page);

  const from = await center(page, 'ИИ');
  const target = await center(page, 'Захват');
  const touch = await finger(page, from.x);
  await touch('touchStart', from.y);
  await held(page, 'ИИ');
  // Ниже середины «Захвата», но выше середины «Фокуса».
  const to = target.bottom - 4;
  for (let i = 1; i <= 8; i++) await touch('touchMove', from.y + ((to - from.y) * i) / 8);
  await expect(row(page, 'Фокус').getByTestId('section-drop-line')).toHaveCount(1);
  await touch('touchEnd');

  await expect.poll(() => titles(page)).toEqual(['Женские дни', 'Календарь', 'Захват', 'ИИ', 'Фокус']);
});

test('удержание без движения ничего не меняет и не открывает раздел; тап открывает', async ({ page }) => {
  await openHome(page);

  const at = await center(page, 'Захват');
  const touch = await finger(page, at.x);
  await touch('touchStart', at.y);
  await held(page, 'Захват');
  await touch('touchEnd');
  await page.waitForTimeout(300);

  await expect(page).toHaveURL(/\/home$/);
  expect(await titles(page)).toEqual(START);
  expect(await savedMore(page)).toBeNull();

  await row(page, 'Фокус').click();
  await expect(page).toHaveURL(/\/more\/focus$/);
});

test('обрыв жеста системой: порядок прежний, ничего не записано', async ({ page }) => {
  await openHome(page);

  const from = await center(page, 'Фокус');
  const to = await center(page, 'ИИ');
  const touch = await finger(page, from.x);
  await touch('touchStart', from.y);
  await held(page, 'Фокус');
  for (let i = 1; i <= 6; i++) await touch('touchMove', from.y + ((to.top + 4 - from.y) * i) / 6);
  // Самопроверка: линия стоит — обрыву есть что отменять.
  await expect(page.getByTestId('section-drop-line')).toHaveCount(1);
  await touch('touchCancel');

  await expect(page.getByTestId('section-drop-line')).toHaveCount(0);
  await expect(page.getByTestId('section-ghost')).toHaveCount(0);
  expect(await titles(page)).toEqual(START);
  expect(await savedMore(page)).toBeNull();
  // Запрет прокрутки снят: лента снова листается пальцем.
  expect(await page.evaluate(() => document.body.style.touchAction)).toBe('');
});

test('мышью на маке: ссылка не уезжает системным перетаскиванием, перенос проходит', async ({ page }) => {
  await openHome(page);

  const from = await center(page, 'Календарь');
  const first = await center(page, 'Женские дни');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await held(page, 'Календарь');
  await page.mouse.move(from.x, first.top + 6, { steps: 10 });
  await page.mouse.up();

  await expect.poll(() => titles(page)).toEqual(['Календарь', 'Женские дни', 'ИИ', 'Захват', 'Фокус']);
  await expect(page).toHaveURL(/\/home$/);
});

test('правый клик и Ctrl-клик мышью раздел не берут; меню ссылки погашено только у переставляемых строк', async ({ page }) => {
  await openHome(page);
  const at = await center(page, 'Захват');
  const ghost = page.getByTestId('section-ghost');
  const grabbed = () => row(page, 'Захват').evaluate((el) => (el as HTMLElement).style.touchAction);

  // Правый клик на маке открывает меню и съедает отпускание: удержание за ним
  // оставляло перенос висеть на курсоре.
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(700); // порог удержания 400 мс с запасом
  expect(await grabbed()).toBe('');
  await expect(ghost).toHaveCount(0);
  await page.mouse.up({ button: 'right' });

  // Ctrl-клик на маке — тот же правый клик. Смотрим до отпускания: само
  // отпускание с Ctrl браузеры понимают по-разному (меню, новая вкладка,
  // переход), и к переносу это уже не относится.
  await page.keyboard.down('Control');
  await page.mouse.down();
  await page.waitForTimeout(700);
  expect(await grabbed()).toBe('');
  await expect(ghost).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up('Control');
  await openHome(page);
  expect(await titles(page)).toEqual(START);

  // Долгое нажатие в Chrome на Android присылает contextmenu — у строки
  // «Разделов» он погашен, у карточки «Настройки» (её не переставляют) нет.
  const menu = (el: Element) => {
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  };
  expect(await row(page, 'Захват').evaluate(menu)).toBe(true);
  expect(await page.locator('a[href$="/more/settings"]').filter({ hasText: 'Настройки' }).evaluate(menu)).toBe(false);
});

test('развёрнутый список длиннее экрана: у верхнего края лента докручивается сама', async ({ page }) => {
  await openApp(page, '/home');
  // Развернуть всё: «Показать ещё» по пять, пока кнопка есть.
  const more = page.getByRole('button', { name: /^Показать ещё/ });
  while (await more.count()) await more.click();
  await expect(rows(page)).toHaveCount(13);

  // Последний раздел — к низу экрана, первый уходит под шапку.
  const last = row(page, 'Статистика');
  await last.scrollIntoViewIfNeeded();
  const scroller = page.locator('#app-scroll');
  const before = await scroller.evaluate((el) => el.scrollTop);
  expect(before, 'сетап не тот: список не прокручен').toBeGreaterThan(100);

  const from = await center(page, 'Статистика');
  const header = (await page.locator('header').first().boundingBox())!;
  const touch = await finger(page, from.x);
  await touch('touchStart', from.y);
  await held(page, 'Статистика');
  // К самому верху рабочей зоны, под шапку: там разгон вверх.
  const edge = header.y + header.height + 4;
  for (let i = 1; i <= 8; i++) await touch('touchMove', from.y + ((edge - from.y) * i) / 8);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop), { timeout: 10_000 }).toBe(0);
  // Лента у начала: палец над верхней половиной первой строки.
  const first = await center(page, 'Женские дни');
  await touch('touchMove', first.top + 4);
  await expect(row(page, 'Женские дни').getByTestId('section-drop-line')).toHaveCount(1);
  await touch('touchEnd');

  await expect.poll(async () => (await titles(page)).slice(0, 3)).toEqual(['Статистика', 'Женские дни', 'ИИ']);
});
