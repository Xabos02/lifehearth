import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// «Сегодня»: больше трёх просроченных — одна строка «Просрочено · N», по
// нажатию список и «Перенести всё на сегодня» (канва design/today-overdue, А).
// Состав переноса и «Вернуть» по полям — taskActions.test.ts, здесь — экран.

const TODAY = '2027-01-12';
const ONCE = Array.from({ length: 13 }, (_, i) => `Разовая ${i + 1}`);
const REPEAT = ['Каждый день', 'По субботам', 'Десятого числа'];

type Seed = { title: string; dueDate: string; recurrence?: object; skippedCount?: number; startDate?: string };
const once = (n: number): Seed[] => ONCE.slice(0, n).map((title, i) => ({ title, dueDate: `2026-12-${10 + i}` }));
const repeat: Seed[] = [
  { title: REPEAT[0], dueDate: '2027-01-11', recurrence: { type: 'daily', interval: 1 }, skippedCount: 2 },
  { title: REPEAT[1], dueDate: '2027-01-09', recurrence: { type: 'weekly', interval: 1, weekdays: [6] } },
  { title: REPEAT[2], dueDate: '2027-01-10', recurrence: { type: 'monthly', interval: 1, dayOfMonth: 10 } },
];

async function open(page: Page, overdue: Seed[], settings = {}) {
  await page.clock.setFixedTime(new Date(`${TODAY}T09:12:00`));
  await openApp(page, '/', settings);
  await page.evaluate(async (rows) => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.tasks.bulkPut(rows.map((r, i) => ({
      id: `t${i}`, createdAt: now, updatedAt: now, deletedAt: null, notes: '', projectId: null, goalId: null,
      priority: 0, dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [],
      recurrence: null, tags: [], sortOrder: i, ...r,
    })) as never[]);
  }, [...overdue, { title: 'Дело на сегодня', dueDate: TODAY }]);
  await expect(task(page, 'Дело на сегодня')).toBeVisible();
}

const task = (page: Page, title: string) => page.locator('[data-task-id]').filter({ has: page.getByText(title, { exact: true }) });
const line = (page: Page, n: number) => page.getByRole('button', { name: new RegExp(`^Просрочено · ${n}(?!\\d)`) });
const anyLine = (page: Page) => page.getByRole('button', { name: /^Просрочено ·/ });
const move = (page: Page) => page.getByRole('button', { name: 'Перенести всё на сегодня' });
/** Сроки и счётчики пропусков из базы — что на самом деле записалось. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return Object.fromEntries((await db.tasks.toArray()).map((t) => [t.title, `${t.dueDate} ${t.startDate} ${t.skippedCount}`]));
  });

test('16 просроченных — одна строка; перенос двигает разовые, «Вернуть» возвращает всё', async ({ page }) => {
  await open(page, [...once(13), ...repeat]);
  const before = await stored(page);

  // Одна строка, дело на сегодня — на экране без прокрутки.
  await expect(line(page, 16)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('[data-task-id]')).toHaveCount(1);
  await expect(task(page, 'Дело на сегодня')).toBeInViewport({ ratio: 1 });

  await line(page, 16).click();
  await expect(page.locator('[data-task-id]')).toHaveCount(17);
  // Сколько строк было на экране после каждой перерисовки карточки.
  const rows = await page.evaluateHandle(() => {
    const seen: number[] = [];
    new MutationObserver(() => seen.push(document.querySelectorAll('[data-task-id]').length))
      .observe(document.querySelector('.card:has([data-task-id])')!, { childList: true, subtree: true });
    return seen;
  });
  await move(page).click();

  // Повторяющиеся остались в строке, список свернулся.
  await expect(line(page, 3)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('[data-task-id]')).toHaveCount(14);
  // Одним шагом: карточка на кадр не схлопывается, экран не прыгает.
  expect([...new Set(await rows.jsonValue())]).toEqual([14]);
  await expect(page.getByRole('status')).toContainText('Перенесено на сегодня: 13');
  const moved = await stored(page);
  for (const title of ONCE) expect(moved[title]).toContain(TODAY);
  for (const title of REPEAT) expect(moved[title]).toBe(before[title]);

  await page.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await expect(line(page, 16)).toBeVisible();
  expect(await stored(page)).toEqual(before);
});

test('двойной тап по кнопке не задевает дело, вставшее под палец', async ({ page }) => {
  await open(page, [...once(3), repeat[0]]);
  await line(page, 4).click();
  // Значок кнопки стоит в колонке галочек: второй тап отмечал чужое дело.
  const box = (await move(page).boundingBox())!;
  await page.evaluate(async ([x, y]) => {
    const tap = () => document.elementFromPoint(x, y)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const button = document.elementFromPoint(x, y)!.closest('button')!;
    tap();
    while (button.isConnected) await new Promise(requestAnimationFrame);
    tap();
  }, [box.x + 27, box.y + 22]);
  await expect(line(page, 1)).toBeVisible();
  await expect(page.getByText('0 из 5 готово')).toBeVisible();
  // Защита короткая: дальше список живой.
  await page.locator('[data-task-id]').first().getByRole('button', { name: 'Выполнить' }).click();
  await expect(page.getByText('1 из 5 готово')).toBeVisible();
});

test('экран оставили с вечера: утром одно вчерашнее дело стоит открыто, а не строкой', async ({ page }) => {
  await open(page, once(4));
  await line(page, 4).click();
  await move(page).click();
  await expect(anyLine(page)).toHaveCount(0);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.tasks.filter((t) => t.id !== 't0').modify({ completedAt: new Date().toISOString() });
  });
  await page.clock.setFixedTime(new Date('2027-01-13T07:00:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(task(page, ONCE[0])).toContainText('Просрочено · вчера');
  await expect(anyLine(page)).toHaveCount(0);
});

test('одни повторяющиеся — кнопки переноса нет, сказано, что с ними делать', async ({ page }) => {
  await open(page, [...repeat, { ...repeat[0], title: 'Ещё одна' }]);
  await expect(line(page, 4)).toContainText('повторяющиеся');
  await line(page, 4).click();
  await expect(page.getByText('Отметьте или пропустите каждую')).toBeVisible();
  await expect(move(page)).toHaveCount(0);
});

test('три просроченных стоят открыто; свернувшаяся строка держится, пока экран открыт', async ({ page }) => {
  await open(page, once(3));
  await expect(page.locator('[data-task-id]')).toHaveCount(4);
  await expect(page.locator('[data-task-id]').last()).toContainText('Дело на сегодня');
  await expect(anyLine(page)).toHaveCount(0);

  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.tasks.put({ ...(await db.tasks.get('t0'))!, id: 'more', title: 'Четвёртая' });
  });
  await line(page, 4).click();
  await expect(page.locator('[data-task-id]').last()).toContainText('Дело на сегодня');
  await expect(page.getByText('Кроме повторяющихся')).toHaveCount(0);
  await task(page, 'Четвёртая').getByRole('button', { name: 'Выполнить' }).click();
  // Осталось три — список под пальцем не распускается.
  await expect(line(page, 3)).toHaveAttribute('aria-expanded', 'true');

  await page.getByRole('link', { name: 'Задачи' }).first().click();
  await expect(page).toHaveURL(/\/tasks$/);
  await page.getByRole('link', { name: 'Сегодня' }).first().click();
  await expect(task(page, ONCE[0])).toBeVisible();
  await expect(anyLine(page)).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const) {
  test(`строка и кнопка: контраст от 4.5, зона от 44, ничего не вылезает на 320 — ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, [...once(3), repeat[0]], { theme });
    await line(page, 4).click();
    for (const button of [line(page, 4), move(page)]) {
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
    const ratios = await page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const lum = (css: string) => {
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return ['Просрочено · 4', 'Перенести всё на сегодня', 'Кроме повторяющихся'].map((text) => {
        const el = [...document.querySelectorAll('button span')].find((e) => !e.children.length && e.textContent === text)!;
        const [a, b] = [getComputedStyle(el).color, getComputedStyle(el.closest('.card')!).backgroundColor].map(lum).sort((x, y) => y - x);
        return { text, ratio: (a + 0.05) / (b + 0.05) };
      });
    });
    for (const { text, ratio } of ratios) expect(ratio, text).toBeGreaterThanOrEqual(4.5);
  });
}
