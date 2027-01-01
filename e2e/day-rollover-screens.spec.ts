import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// Экраны, открытые с вечера и пережившие полночь (тестирование 1.98.0:
// GROWTH-1, TODAY-2, TASKS-5, HEALTH-4, GROWTH-2). «Сегодня» считалось при
// отрисовке, а сами экраны на смене суток не перерисовывались: «Привычки»
// первым тапом снимали вчерашнюю отметку, «Календарь» ставил новую задачу на
// вчера, «Фокус» утром уводил первый круг в длинный перерыв. «Сегодня» и
// «Здоровье» — в today-rollover.spec.ts.

/** Свернуть приложение и вернуть его — как телефон, разблокированный утром. */
async function setVisible(page: Page, visible: boolean) {
  await page.evaluate((v) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (v ? 'visible' : 'hidden') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !v });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible);
}

async function seedTask(page: Page, task: Record<string, unknown>) {
  await page.evaluate(async (task) => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.tasks.put({
      createdAt: now, updatedAt: now, deletedAt: null, notes: '', projectId: null, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [],
      recurrence: null, tags: [], sortOrder: 1000, ...task,
    } as never);
  }, task);
}

/** Привычка «Отжимания», отмеченная 12 и 13 декабря; вернуть её карточку. */
async function openHabitDoneYesterday(page: Page) {
  await openApp(page, '/more/habits');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = { createdAt: now, updatedAt: now, deletedAt: null };
    await db.habits.put({
      ...base, id: 'h1', name: 'Отжимания', emoji: '💪', color: '#5b7cfa', schedule: { type: 'daily' },
      target: null, unit: '', goalId: null, archivedAt: null, sortOrder: 1000,
    } as never);
    await db.habitLogs.bulkPut(
      ['2026-12-12', '2026-12-13'].map((date) => ({ ...base, id: `log-${date}`, habitId: 'h1', date, value: null })) as never[],
    );
  });
  const card = page.getByTestId('habit-row').filter({ hasText: 'Отжимания' });
  await expect(card.getByRole('button', { name: 'Сегодня, Снять отметку' })).toBeVisible();
  return card;
}

/** Тап по пустой галочке отметил 14-е, а 12-е и 13-е на месте. */
async function expectMarkedToday(page: Page, card: ReturnType<Page['locator']>) {
  await card.getByRole('button', { name: 'Сегодня, Выполнить' }).click();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        const logs = await db.habitLogs.where('habitId').equals('h1').toArray();
        return logs.filter((l) => !l.deletedAt).map((l) => l.date).sort();
      }),
    )
    .toEqual(['2026-12-12', '2026-12-13', '2026-12-14']);
}

test('«Привычки» с вечера: утром галочка пустая, тап отмечает новый день и не трогает вчерашний', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T23:00:00') });
  const card = await openHabitDoneYesterday(page);
  // Часы перескакивают без таймеров: утро замечает только возврат в приложение.
  await setVisible(page, false);
  await page.clock.setSystemTime(new Date('2026-12-14T07:50:00'));
  await setVisible(page, true);
  await expect(card.getByRole('button', { name: 'Сегодня, Выполнить' })).toBeVisible();
  await expectMarkedToday(page, card);
});

test('«Привычки» на экране в полночь: тап через полсекунды после неё — уже за новый день', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T23:00:00') });
  const card = await openHabitDoneYesterday(page);
  await page.clock.pauseAt(new Date('2026-12-13T23:59:59.500'));
  await page.clock.runFor(1000); // 00:00:00.5 14.12 — минутный опрос ещё не дошёл
  await expect(card.getByRole('button', { name: 'Сегодня, Выполнить' })).toBeVisible();
  await expectMarkedToday(page, card);
});

test('«Привычки»: значение, набранное до полуночи, не сбрасывается и пишется на день открытия', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T23:00:00') });
  await openApp(page, '/more/habits');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.habits.put({
      createdAt: now, updatedAt: now, deletedAt: null, id: 'h2', name: 'Приседания', emoji: '🏃', color: '#5b7cfa',
      schedule: { type: 'daily' }, target: 30, unit: 'раз', goalId: null, archivedAt: null, sortOrder: 1000,
    } as never);
  });
  await page.locator('.card').filter({ hasText: 'Приседания' }).getByRole('button', { name: 'Ввести значение' }).click();
  const sheet = page.locator('body > div.fixed.inset-0.z-50');
  const input = sheet.locator('input').first();
  await input.fill('5');
  // Полночь проходит при открытом окне: экран перерисовывается на новый день.
  await page.clock.pauseAt(new Date('2026-12-13T23:59:59.500'));
  await page.clock.runFor(1000);
  await expect(input).toHaveValue('5');
  await sheet.getByRole('button', { name: 'Сохранить' }).click();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        return (await db.habitLogs.where('habitId').equals('h2').toArray()).map((l) => [l.date, l.value]);
      }),
    )
    .toEqual([['2026-12-13', 5]]);
});

test('«Календарь» с вечера: после полуночи вчерашняя задача просрочена, новая встаёт на новый день', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T23:00:00') });
  await openApp(page, '/calendar');
  await seedTask(page, { id: 'due13', title: 'Сдать отчёт', dueDate: '2026-12-13' });
  const d13 = page.getByRole('button', { name: /^13 декабря 2026/ });
  const d14 = page.getByRole('button', { name: /^14 декабря 2026/ });
  await expect(d13).toHaveAttribute('aria-label', /задач: 1/);
  await expect(d13).not.toHaveAttribute('aria-label', /просроченные/);
  await expect(d13).toHaveAttribute('aria-pressed', 'true');

  // Экран просто открыт: смену суток он замечает сам, без касаний.
  await page.clock.fastForward('01:05:00'); // 00:05 14.12
  await expect(d13).toHaveAttribute('aria-label', /есть просроченные/);
  // Выбор стоял на сегодня — и ушёл вместе с ним.
  await expect(d14).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Задача на этот день' }).click();
  await expect(page.locator('input[type="date"]').first()).toHaveValue('2026-12-14');
});

test('«Календарь»: день, выбранный рукой, после полуночи остаётся выбранным', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T23:00:00') });
  await openApp(page, '/calendar');
  const d20 = page.getByRole('button', { name: /^20 декабря 2026/ });
  await d20.click();
  await expect(d20).toHaveAttribute('aria-pressed', 'true');
  await page.clock.fastForward('01:05:00');
  // Рамка «сегодня» (у невыбранного дня) переехала на 14-е — смена суток прошла.
  await expect(page.getByRole('button', { name: /^14 декабря 2026/ })).toHaveClass(/ring-lh-accent/);
  await expect(d20).toHaveAttribute('aria-pressed', 'true');
});

test('«Задачи» с вечера: после полуночи вчерашний срок — «Просрочено», шапка пересчитана', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T23:00:00') });
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.projects.clear();
    await db.tasks.clear();
  });
  await seedTask(page, { id: 'm', title: 'Сдать отчёт', dueDate: '2026-12-13' });
  const row = page.locator('[data-task-id="m"]');
  await expect(row).toContainText('Сегодня');
  await expect(page.getByText('1 на сегодня')).toBeVisible();

  await page.clock.fastForward('01:01:30'); // 00:01:30 14.12
  await expect(row).toContainText('Просрочено');
  await expect(row.getByRole('button', { name: 'Пропущено — не выполнено' })).toBeVisible();
  await expect(page.getByText('1 просрочена', { exact: false })).toBeVisible();
});

test('«Энергия» с вечера: «Отметить сегодня» после полуночи пишет новый день', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-10T23:00:00') });
  await openApp(page, '/more/energy');
  await expect(page.getByRole('button', { name: 'Отметить сегодня' })).toBeVisible();

  await setVisible(page, false);
  await page.clock.fastForward('01:10:00'); // 00:10 11.12
  await setVisible(page, true);
  await page.getByRole('button', { name: 'Отметить сегодня' }).click();
  const sheet = page.locator('body > div.fixed.inset-0.z-50');
  await expect(sheet.getByRole('heading', { name: 'Сегодня' })).toBeVisible();
  await sheet.getByRole('button', { name: /Хорошо/ }).click();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        return (await db.energyLogs.toArray()).map((l) => l.date);
      }),
    )
    .toEqual(['2026-12-11']);
});

const FOCUS_KEY = 'life-hub-pomodoro';

/** «Фокус» вечером 13.12 после трёх кругов; возвращает число «кругов сегодня». */
async function openFocusAfterThreeRounds(page: Page) {
  const MIN = 60_000;
  await page.clock.install({ time: new Date('2026-12-13T21:00:00') });
  await openApp(page, '/more/focus');
  await page.evaluate(
    ([k, p]) => localStorage.setItem(k, JSON.stringify(p)),
    [FOCUS_KEY, { phase: 'work', running: false, endsAt: null, remainingMs: 25 * MIN, phaseTotalMs: 25 * MIN,
      workMin: 25, breakMin: 5, workCount: 3, completedToday: 3, focusMinToday: 75, date: '2026-12-13' }] as const,
  );
  await page.goto('/more/focus');
  const rounds = page.locator('p', { hasText: 'кругов сегодня' }).locator('xpath=preceding-sibling::p');
  await expect(rounds).toHaveText('3');
  return rounds;
}

/** Первый круг утра досижен: он первый за день, дальше обычный перерыв. */
async function expectFirstRoundOfDay(page: Page) {
  await page.getByRole('button', { name: 'Старт' }).click();
  await page.clock.fastForward('25:05');
  await expect
    .poll(() =>
      page.evaluate((k) => {
        const s = JSON.parse(localStorage.getItem(k) ?? '{}');
        return { date: s.date, completedToday: s.completedToday, workCount: s.workCount, phase: s.phase };
      }, FOCUS_KEY),
    )
    .toEqual({ date: '2026-12-14', completedToday: 1, workCount: 1, phase: 'break' });
}

test('«Фокус» с вечера: утром счётчики с нуля, первый круг дня — первый, а не четвёртый', async ({ page }) => {
  const rounds = await openFocusAfterThreeRounds(page);
  await setVisible(page, false);
  await page.clock.fastForward('12:00:00'); // 09:00 14.12
  await setVisible(page, true);
  await expect(rounds).toHaveText('0');
  await expectFirstRoundOfDay(page);
  await expect(rounds).toHaveText('1');
});

test('«Фокус», не свёрнутый за ночь: «Старт» утром всё равно начинает день с нуля', async ({ page }) => {
  await openFocusAfterThreeRounds(page);
  await page.clock.fastForward('12:00:00'); // 09:00 14.12, без возврата в приложение
  await expectFirstRoundOfDay(page);
});

test('«Фокус»: круг, кончившийся вчера при закрытом приложении, утром не «сегодня»', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-14T08:00:00') });
  await openApp(page, '/more/focus');
  const MIN = 60_000;
  await page.evaluate(
    ([k, p]) => localStorage.setItem(k, JSON.stringify(p)),
    [FOCUS_KEY, { phase: 'work', running: true, endsAt: new Date('2026-12-13T23:25:00').getTime(), remainingMs: 25 * MIN,
      phaseTotalMs: 25 * MIN, workMin: 25, breakMin: 5, workCount: 2, completedToday: 2, focusMinToday: 50, date: '2026-12-13' }] as const,
  );
  await page.goto('/more/focus');
  const rounds = page.locator('p', { hasText: 'кругов сегодня' }).locator('xpath=preceding-sibling::p');
  await expect(rounds).toHaveText('0');
  await expect(page.getByTestId('cycle-dots')).toHaveAttribute('data-done', '0');
});
