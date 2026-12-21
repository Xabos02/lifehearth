import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// Иконка «Скопировать текст задачи» на строке (канва design/task-copy, Б).
// Владелец, 21.12.2026: «нажал на неё и весь текст копировался. Чтобы я не
// заходил в задачу». Состав текста — taskText.test.ts, здесь — сама строка.

const COPY = 'Скопировать текст задачи';
const PX = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

type Win = Window & { __clip: string[] };

/** buffer: ok — пишет в список, deny — отказ системы, none — буфера нет. */
async function open(page: Page, buffer: 'ok' | 'deny' | 'none' = 'ok') {
  await page.addInitScript((buffer) => {
    const w = window as unknown as Win;
    w.__clip = [];
    const writeText = (s: string) => {
      w.__clip.push(s);
      return buffer === 'deny' ? Promise.reject(new DOMException('', 'NotAllowedError')) : Promise.resolve();
    };
    Object.defineProperty(navigator, 'clipboard', { value: buffer === 'none' ? undefined : { writeText } });
  }, buffer);
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await page.evaluate(async (PX) => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey, addDaysKey } = await import('/src/lib/dates.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    const task = (id: string, title: string, sortOrder: number, extra = {}) => ({
      ...base(id), title, notes: '', projectId: 'p1', goalId: null, priority: 0, dueDate: null, dueTime: null,
      duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder, ...extra,
    });
    const today = todayKey();
    const photo = { photos: [PX, PX] };
    await db.projects.put({ ...base('p1'), name: 'Дом', color: '#4ade80', emoji: '📁', sortOrder: 1, archivedAt: null } as never);
    await db.tasks.bulkPut([
      task('full', 'Починить вход в приложение так, чтобы он работал с первого раза и на телефоне', 1, {
        notes: 'Шаг один\n\nШаг два',
        checklist: [{ id: 'a', text: 'Найти причину', done: true }, { id: 'b', text: 'Написать тест', done: false }],
      }),
      // «2 фото» — кнопка; длина меты перед ней разная, чтобы на какой-то
      // ширине она пришлась ровно под иконки первой строки.
      task('ph1', 'Плитка', 2, { ...photo, dueDate: today, dueTime: '14:30' }),
      task('ph2', 'Обои', 3, { ...photo, dueDate: today, dueTime: '14:30', duration: 90 }),
      task('ph3', 'Краска', 4, { ...photo, dueDate: today, dueTime: '14:30', recurrence: { type: 'daily', interval: 1 } }),
      task('ph4', 'Клей', 5, { ...photo, dueDate: addDaysKey(today, -1) }),
      task('ph5', 'Кисти', 6, { ...photo, dueDate: addDaysKey(today, -1), dueTime: '10:00' }),
      task('done', 'Уже сделано', 7, { completedAt: now }),
    ] as never[]);
  }, PX);
  await expect(page.locator('[data-task-id="ph5"]')).toBeVisible();
}

const row = (page: Page, id = 'full') => page.locator(`[data-task-id="${id}"]`);
const clip = (page: Page) => page.evaluate(() => (window as unknown as Win).__clip);

test('одно нажатие копирует весь текст: задача не открылась и не отметилась', async ({ page }) => {
  await open(page);
  const copy = row(page).getByRole('button', { name: COPY });
  await copy.click();
  await expect(page.getByRole('status')).toHaveText('Скопировано');
  expect(await clip(page)).toEqual([
    'Починить вход в приложение так, чтобы он работал с первого раза и на телефоне\n\nШаг один\n\nШаг два\n\n- [x] Найти причину\n- [ ] Написать тест',
  ]);
  await expect(page.getByRole('heading', { name: 'Задача' })).toHaveCount(0);
  await expect(row(page).getByRole('button', { name: 'Выполнить' })).toBeVisible();
  // iPhone пускает в буфер только из самого нажатия: запись обязана уйти до
  // конца обработчика, а не после какого-нибудь await.
  expect(await copy.evaluate((el: HTMLElement) => {
    el.click();
    return (window as unknown as Win).__clip.length;
  })).toBe(2);
});

for (const buffer of ['deny', 'none'] as const) {
  test(`буфер ${buffer === 'deny' ? 'отказал' : 'недоступен'} — честное сообщение, а не «Скопировано»`, async ({ page }) => {
    await open(page, buffer);
    await row(page).getByRole('button', { name: COPY }).click();
    await expect(page.getByRole('status')).toHaveText('Не удалось скопировать. Откройте задачу и выделите текст');
  });
}

test('долгое нажатие на иконку копирует, а не начинает перенос; свайп с неё — свайп, а не копия', async ({ page }) => {
  await open(page);
  const box = (await row(page, 'ph1').getByRole('button', { name: COPY }).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(600); // удержание строки — 400 мс
  await expect(row(page, 'ph1')).not.toHaveClass(/opacity-40/);
  await page.mouse.up();
  await expect.poll(() => clip(page)).toEqual(['Плитка']);

  await page.mouse.down();
  await page.mouse.move(x - 60, y, { steps: 6 });
  await page.mouse.move(x - 120, y, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Завтра', exact: true })).toBeVisible();
  expect(await clip(page)).toEqual(['Плитка']);
  // Действия открыты — тап по иконке копирует и закрывает их.
  await row(page, 'ph1').getByRole('button', { name: COPY }).click();
  await expect(page.getByRole('button', { name: 'Завтра', exact: true })).toHaveCount(0);
  expect(await clip(page)).toEqual(['Плитка', 'Плитка']);
  await expect(page.getByRole('heading', { name: 'Задача' })).toHaveCount(0);
});

test('зона 44 целиком своя, а место иконка берёт только у первой строки названия', async ({ page }) => {
  await open(page);
  await expect(row(page, 'done').getByRole('button', { name: COPY })).toHaveCount(0);
  // У края — всегда «Скопировать»: «пропустить» там ловила бы привычный палец,
  // а отмены у неё нет.
  const skip = row(page, 'ph5').getByRole('button', { name: 'Пропущено — не выполнено' });
  const right = async (id: string) => (await row(page, id).getByRole('button', { name: COPY }).boundingBox())!.x;
  expect(await right('ph5')).toBeCloseTo(await right('ph1'), 0);
  expect((await skip.boundingBox())!.x).toBeLessThan(await right('ph5'));
  for (const width of [320, 340, 360, 375, 393, 414, 430]) {
    // Высокий экран: иначе плавающая «+» ложится на последнюю строку.
    await page.setViewportSize({ width, height: 1500 });
    const bad = await page.evaluate((COPY) => {
      const out: string[] = [];
      for (const r of document.querySelectorAll('[data-task-id]')) {
        const id = r.getAttribute('data-task-id');
        for (const b of r.querySelectorAll(`[aria-label="${COPY}"], [aria-label^="Пропущено"]`)) {
          const q = b.getBoundingClientRect();
          const cx = q.left + q.width / 2;
          const cy = q.top + q.height / 2;
          // Углы зоны: не обрезаны строкой и не заняты соседней кнопкой.
          for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
            const hit = document.elementFromPoint(cx + sx * 21, cy + sy * 21);
            if (!hit || !b.contains(hit)) out.push(`${id}: угол ${sx},${sy} — ${hit?.closest('button')?.getAttribute('aria-label') ?? hit?.tagName}`);
          }
          const title = r.querySelector('p')!;
          const line = parseFloat(getComputedStyle(title).lineHeight);
          const group = b.parentElement!.getBoundingClientRect();
          const p = title.getBoundingClientRect();
          if (group.bottom > p.top + line) out.push(`${id}: иконки заходят на вторую строку`);
          // Не колонка: абзац названия тянется под иконки до правого края.
          if (p.right < group.right - 1) out.push(`${id}: иконки сужают все строки названия`);
        }
      }
      return out;
    }, COPY);
    expect(bad, `${width}px`).toEqual([]);
  }
});

test('«пропустить» левее иконки по-прежнему переносит на сегодня и ничего не копирует', async ({ page }) => {
  await open(page);
  await row(page, 'ph4').getByRole('button', { name: 'Пропущено — не выполнено' }).click();
  await expect(page.getByRole('status')).toHaveText('Пропущено · перенесено на сегодня');
  expect(await clip(page)).toEqual([]);
});
