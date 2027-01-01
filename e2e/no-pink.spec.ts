import { test, expect, openApp } from './fixtures';
import type { Locator, Page } from '@playwright/test';

// Розового в оформлении нет (решение 01.01.2027, канва design/delete-buttons).
// Появлялся он сам: красный сквозь белое — подложка /15, рамка /30, надпись под
// opacity-40. Классы этого не говорят, поэтому меряем цвет, который выходит на
// экране: фон, рамку, текст и тень — поверх того, что под ними, с учётом opacity.

/** Розовые пары в светлой теме: «что — часть — цвет». */
async function pinks(root: Locator): Promise<string[]> {
  return root.evaluate((rootEl) => {
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 })
      .getContext('2d', { willReadFrequently: true })!;
    const px = (css: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].map((v) => v / 255);
    };
    const over = (top: number[], under: number[], k = 1) =>
      [0, 1, 2].map((i) => top[i] * top[3] * k + under[i] * (1 - top[3] * k));
    // Розовый в OKLCH: светлый (L > 0.6), не серый (C > 0.02), красный тон.
    // Бледный фон кнопки был 0.91 / 0.032 / 3, сам красный — L 0.495 и 0.57.
    const pink = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
      const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
      const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
      const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
      const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
      const hue = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
      return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s > 0.6 && Math.hypot(A, B) > 0.02 && (hue > 330 || hue < 30);
    };
    if (!pink([0.96, 0.85, 0.87]) || pink([0.725, 0, 0.157]) || pink([0.94, 0.94, 0.96])) throw new Error('замер сломан');

    /** Цвет под содержимым элемента и то, что осталось от его opacity. */
    const ground = (el: Element | null): { bg: number[]; k: number } => {
      if (!el) return { bg: [1, 1, 1], k: 1 };
      const up = ground(el.parentElement);
      const cs = getComputedStyle(el);
      const k = up.k * Number(cs.opacity);
      return { bg: over(px(cs.backgroundColor), up.bg, k), k };
    };
    const out: string[] = [];
    for (const el of [rootEl, ...rootEl.querySelectorAll('*')]) {
      if (!el.getClientRects().length) continue;
      const cs = getComputedStyle(el);
      const { bg, k } = ground(el);
      const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
      const parts: [string, number[]][] = [['фон', bg]];
      if (parseFloat(cs.borderTopWidth) > 0) parts.push(['рамка', over(px(cs.borderTopColor), bg, k)]);
      if (ownText || el.tagName === 'svg') parts.push(['текст', over(px(cs.color), bg, k)]);
      // Тень — по самому густому месту: размытая она только бледнее. Цвет в ней
      // браузер отдаёт первым: «oklab(… / 0.45) 0px 10px 30px -10px».
      for (const [css] of cs.boxShadow.matchAll(/[a-z]+\([^()]+\)/g)) parts.push(['тень', over(px(css), ground(el.parentElement).bg, k)]);
      for (const [part, c] of parts) {
        if (pink(c)) out.push(`${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30) || el.tagName} — ${part} — ${c.map((v) => Math.round(v * 255))}`);
      }
    }
    return out;
  });
}

const now = new Date().toISOString();
const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
const TASK = {
  ...base('t1'), title: 'Забрать заказ', notes: '', projectId: null, goalId: null, priority: 0, dueDate: null,
  startDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [],
  recurrence: null, tags: [], sortOrder: 1,
};
const put = (page: Page, rows: Record<string, unknown[]>) =>
  page.evaluate(async (rows) => {
    const { db } = await import('/src/db/db.ts');
    for (const [table, list] of Object.entries(rows)) await db.table(table).bulkPut(list);
  }, rows);

test('«Удалить» в форме и в окне вопроса: в светлой серая, в тёмной прежняя', async ({ page }) => {
  await openApp(page, '/more/finance', { theme: 'light' });
  await put(page, {
    expenseItems: [{ ...base('e1'), title: 'Интернет', amount: 650, kind: 'expense', category: 'Связь', recurrence: 'monthly', dayOfMonth: 10, notes: '', active: true, sortOrder: 1 }],
  });
  await page.getByText('Интернет').first().click();
  const form = page.getByRole('dialog').first();
  const del = form.getByRole('button', { name: 'Удалить', exact: true });
  await expect(del).toBeVisible();
  expect(await pinks(form)).toEqual([]);
  // Тёмная тема решением не тронута: там подложка красная и розовой не выходит.
  const tint = () => del.evaluate((el) => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.background = 'color-mix(in oklab, var(--app-danger) 15%, transparent)';
    const want = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { прежняя: getComputedStyle(el).backgroundColor === want, линия: getComputedStyle(el).boxShadow };
  });
  await page.evaluate(() => document.documentElement.classList.remove('light'));
  await expect.poll(tint).toEqual({ прежняя: true, линия: 'none' });
  await page.evaluate(() => document.documentElement.classList.add('light'));

  await del.click();
  const ask = page.getByTestId('confirm-sheet');
  await expect(ask).toBeVisible();
  expect(await pinks(ask)).toEqual([]);
});

test('ассистент: удаление ждёт ответа и ответ упал — розового нет', async ({ page }) => {
  await openApp(page, '/', { theme: 'light' });
  const msg = (id: string, more: object) => ({
    ...base(id), chatId: 'c', role: 'assistant', content: '', model: 'm', tokensIn: 0, tokensOut: 0, costRub: 0,
    status: 'done', error: null, ...more,
  });
  await put(page, {
    llmChats: [{ ...base('c'), title: 'Чат', model: 'm', systemPrompt: '', lastMessageAt: now, dataTools: true }],
    llmMessages: [
      msg('m1', { content: 'Удалю, когда подтвердите.', actions: [{ op: 'delete', kind: 'task', ids: ['x'], title: 'Старый план', state: 'pending' }] }),
      msg('m2', { status: 'error', error: 'Нет связи' }),
    ],
  });
  await page.goto('/more/ai');
  await expect(page.getByRole('button', { name: 'Удалить', exact: true })).toBeVisible();
  const again = page.getByRole('button', { name: 'Повторить' });
  await expect(again).toBeVisible();
  // Ответ проявляется от прозрачного: пока он виден наполовину, красный бледнеет.
  await expect.poll(() => pinks(page.locator('#root'))).toEqual([]);
  // Пока идёт другой ответ, «Повторить» погашена — красный под 40% розовел.
  await again.evaluate((el) => el.setAttribute('disabled', ''));
  await expect.poll(() => pinks(again)).toEqual([]);
});

test('заметки: «Удалить (0)», пока ничего не выбрано, не розовая', async ({ page }) => {
  await openApp(page, '/notes', { theme: 'light' });
  await put(page, { notes: [{ ...base('n1'), title: 'Список', content: '<p>Список</p>', tags: [], pinned: false, folderId: null }] });
  await page.getByRole('button', { name: 'Ещё', exact: true }).click();
  await page.getByRole('button', { name: 'Выбрать заметки' }).click();
  const del = page.getByRole('button', { name: 'Удалить (0)' });
  await expect(del).toBeDisabled();
  await expect.poll(() => pinks(del)).toEqual([]);
});

test('микрофон во время диктовки не розовеет ни разу', async ({ page }) => {
  await page.addInitScript(() => {
    class FakeSpeech { onend: (() => void) | null = null; start() {} stop() { this.onend?.(); } }
    Object.assign(window, { SpeechRecognition: FakeSpeech, webkitSpeechRecognition: FakeSpeech });
    // Поддельный iPhone диктовать не даёт — там подсказка про клавиатуру.
    Object.defineProperty(navigator, 'userAgent', { get: () => 'Android' });
    Object.defineProperty(navigator, 'platform', { get: () => 'Linux' });
  });
  await openApp(page, '/tasks', { theme: 'light' });
  await put(page, { tasks: [TASK] });
  await page.getByText('Забрать заказ').first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Голосовой ввод' }).first().click();
  const stop = page.getByRole('button', { name: 'Остановить' });
  await expect(stop).toBeVisible();
  // Пульс гасит кнопку до половины: красный сквозь белое — снова розовый.
  expect(await stop.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  await expect.poll(() => pinks(stop)).toEqual([]);
  // И под пальцем: нажатая кнопка-иконка гаснет, красная — не до розового.
  await stop.hover();
  await page.mouse.down();
  await expect.poll(() => stop.evaluate((el) => Number(getComputedStyle(el).opacity))).toBeLessThan(1);
  expect(await pinks(stop)).toEqual([]);
});

test('«Фокус»: свечение под «Старт» не розовое', async ({ page }) => {
  await openApp(page, '/more/focus', { theme: 'light' });
  const start = page.getByRole('button', { name: 'Старт' });
  await expect(start).toBeVisible();
  expect(await start.locator('span').first().evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
  await expect.poll(() => pinks(page.locator('#root'))).toEqual([]);
});

test('задачу с высоким приоритетом тащат — красная полоска не розовеет', async ({ page }) => {
  await openApp(page, '/tasks', { theme: 'light' });
  await put(page, { tasks: [{ ...TASK, priority: 3 }] });
  await page.getByText('Забрать заказ').first().hover();
  await page.mouse.down();
  // Строка под пальцем гаснет до 40%: красное сквозь белое.
  const dim = page.locator('.opacity-40', { hasText: 'Забрать заказ' });
  await expect(dim).toBeVisible();
  await expect.poll(() => dim.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.4');
  expect(await pinks(page.locator('#root'))).toEqual([]);
  await page.mouse.up();
});

test('месяц красной привычки: лента серии не розовая', async ({ page }) => {
  await openApp(page, '/more/habits', { theme: 'light' });
  await page.evaluate(async (row) => {
    const { db } = await import('/src/db/db.ts');
    const { addDaysKey, todayKey } = await import('/src/lib/dates.ts');
    await db.habits.put({ ...row, id: 'h1', name: 'Зарядка', emoji: '💪', color: '#eb0000', schedule: { type: 'daily' }, target: null, unit: '', goalId: null, archivedAt: null, sortOrder: 1 } as never);
    for (let i = 0; i < 40; i++) await db.habitLogs.put({ ...row, id: `l${i}`, habitId: 'h1', date: addDaysKey(todayKey(), -i), value: null } as never);
  }, base('h1'));
  await page.goto('/more/habits?id=h1');
  await page.getByRole('button', { name: 'Предыдущий месяц' }).click();
  const month = page.getByTestId('habit-month');
  await expect(month.locator('.grid span.absolute').first()).toBeVisible();
  await expect.poll(() => pinks(month)).toEqual([]);
});
