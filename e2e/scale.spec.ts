import { test, expect, openApp } from './fixtures';
import type { Locator } from '@playwright/test';

// Шкала кеглей и радиусов держится тестом, а не договорённостью.
//
// Разъехалось всё это не от небрежности: шкалы просто не было, и где не
// хватало ступени — ставили произвольное значение. Набралось 24 кегля и 10
// радиусов. Если не проверять машинно, следующая правка вернёт всё обратно
// ровно тем же путём.

const SCREENS = ['/', '/tasks', '/notes', '/calendar', '/goals', '/stats', '/stats/week', '/home',
  '/more/finance', '/more/focus', '/more/habits', '/more/learning', '/more/energy',
  '/more/places', '/more/family', '/more/cycle', '/more/settings',
  '/more/health'];

// Значения при базовых 17px. Заголовок экрана (h1, .lh-heading 28px, на узких
// экранах 7.5vw) в шкалу не входит и ниже пропускается целиком.
const SIZES = new Set([
  11, 13, 15, 17, 20, 26, 32, 48,
  // 16px — поля ввода. Не ступень шкалы, а обход поведения iOS: Safari
  // зумит страницу при фокусе в поле с кеглем меньше 16. Правило живёт в
  // index.css вне слоёв и намеренно перебивает утилиты.
  16,
]);
// Радиусы стали целыми вместе с сеткой: пока шаг Tailwind считался в rem при
// корне 17px, каждый из них был дробным (8.5, 12.75, 17, 25.5) и давал разную
// видимую толщину хайрлайна на DPR 3. Токены переопределены в @theme.
const RADII = new Set([
  0, 4, 6, 8, 12, 16,
  // 24 — геройская иконка вводного экрана и семейного, 80×80. Элемент такого
  // масштаба в приложении один, пары у него нет.
  24,
  // 27.2 — верх нижнего шита, задан произвольным значением, а не ступенью.
  27.2,
  // 10 — --lh-radius-sm дизайн-системы LifeHearth (index.css, PROTOCOL.md §1.9
  // и §3). -btn 12 и -card 16 уже стоят в шкале выше. Токен, а не произвольное
  // число.
  10,
]);

test('кегли и радиусы — только из шкалы', async ({ page }) => {
  await openApp(page);
  const bad = new Map<string, string>();
  for (const path of SCREENS) {
    await page.evaluate((p) => {
      history.pushState({}, '', p);
      dispatchEvent(new PopStateEvent('popstate'));
    }, path);
    await page.waitForTimeout(400);
    const found = await page.evaluate(
      ({ sizes, radii }) => {
        const out: { key: string; text: string }[] = [];
        for (const el of document.querySelectorAll('body *')) {
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) continue;
          const cs = getComputedStyle(el);
          const cls = (el.getAttribute('class') || '').slice(0, 60);
          const size = Math.round(parseFloat(cs.fontSize) * 100) / 100;
          // Заголовок экрана масштабируется по ширине окна — у него диапазон.
          const isTitle = el.tagName === 'H1';
          // 12px — ступень типографики дизайн-системы (.lh-section / .lh-label,
          // PROTOCOL.md §1.9 и §2.2), и только внутри неё, а не где угодно.
          const isLh12 = Math.abs(size - 12) < 0.6 && el.closest('.lh-section, .lh-label') != null;
          if (!isTitle && !isLh12 && !sizes.some((s) => Math.abs(s - size) < 0.6)) {
            out.push({ key: `кегль ${size}`, text: `${size}px — ${cls}` });
          }
          for (const corner of [cs.borderTopLeftRadius, cs.borderBottomRightRadius]) {
            const v = parseFloat(corner);
            if (!Number.isFinite(v) || corner.includes('%')) continue;
            // rounded-full Chromium отдаёт как гигантское число, а не как
            // половину стороны — сравнение «примерно половина» его не ловило.
            const round = v >= Math.min(r.width, r.height) / 2 - 1.5;
            if (!round && !radii.some((x) => Math.abs(x - v) < 0.6)) {
              out.push({ key: `радиус ${v}`, text: `${v}px — ${cls}` });
            }
          }
        }
        return out;
      },
      { sizes: [...SIZES], radii: [...RADII] },
    );
    for (const f of found) if (!bad.has(f.key)) bad.set(f.key, `${path}: ${f.text}`);
  }
  expect([...bad.values()], `значений вне шкалы: ${bad.size}`).toEqual([]);
});

// Кегль и вес из классов обязаны доходить до кнопок и полей. С 12.06 по
// 11.10.2026 в index.css вне слоёв стояло button { font: inherit }: оно
// перебивало text-sm и font-semibold, и любая кнопка рисовалась 17px весом
// 400. Тест выше этого не видел — 17 в шкале есть.
test('кегль и вес из классов доходят до кнопок', async ({ page }) => {
  await openApp(page, '/calendar');
  const font = (l: Locator) =>
    l.evaluate((el) => `${getComputedStyle(el).fontSize} ${getComputedStyle(el).fontWeight}`);
  // Выбранный день месяца — text-sm font-semibold.
  expect(await font(page.locator('button[aria-label*="выбрано"]').first())).toBe('15px 600');
  // Текстовое действие шапки — text-base, во всех разделах (PROTOCOL §5.3).
  expect(await font(page.getByRole('button', { name: 'Сегодня', exact: true }))).toBe('17px 500');
  await page.goto('/more/settings');
  // Button — font-semibold.
  expect(await font(page.getByRole('button', { name: 'Включить синхронизацию' }))).toBe('17px 600');
  // Поле крупнее 16px перебивает правило полей только через `!` (index.css).
  await page.goto('/more/focus');
  expect(await font(page.getByLabel('Фокус, минут'))).toBe('26px 200');
});

test('«Статистика» на узких экранах: подписи долей видны целиком', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openApp(page, '/stats');
  await page.evaluate(async () => {
    const { create } = await import('/src/db/repo.ts');
    const { db } = await import('/src/db/db.ts');
    // Сто дел: с трёхзначным числом подписи места меньше всего.
    for (let i = 0; i < 100; i++) {
      await create(db.tasks, { title: `Дело ${i}`, status: 'todo', projectId: null, dueDate: null, sortOrder: i } as never);
    }
  });
  await expect(page.locator('li', { hasText: 'Не выполнено' })).toContainText('100');
  for (const width of [320, 360, 375, 390]) {
    await page.setViewportSize({ width, height: 640 });
    for (const name of ['Выполнено', 'Частично', 'Просрочено', 'Не выполнено']) {
      const label = page.locator('li', { hasText: name }).locator('span').first();
      await expect(label).toBeVisible();
      expect(await label.evaluate((e) => e.scrollWidth - e.clientWidth), `${name}, ${width}`).toBeLessThanOrEqual(0);
    }
  }
});
