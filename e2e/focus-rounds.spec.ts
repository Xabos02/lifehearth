import { test, expect, openApp } from './fixtures';

// Задача 6 «Фокус»: выбор сигнала, число кругов до длинного перерыва, точки
// цикла под таймером и молчаливая докрутка после фона.

const KEY = 'life-hub-pomodoro';

/** Подменить сохранённое состояние таймера и перезайти на экран. */
async function seedTimer(page: import('@playwright/test').Page, patch: Record<string, unknown>) {
  await page.evaluate(
    ([key, p]) => {
      const cur = JSON.parse(localStorage.getItem(key as string) ?? '{}');
      localStorage.setItem(key as string, JSON.stringify({ ...cur, ...(p as object) }));
    },
    [KEY, patch] as const,
  );
  await page.goto('/more/focus');
  await expect(page.getByRole('heading', { name: 'Фокус' })).toBeVisible();
}

test('мелодии конца фокуса и конца перерыва — разные, выбираются в шите и переживают перезагрузку', async ({ page }) => {
  await openApp(page, '/more/focus');
  await page.getByRole('button', { name: /Конец фокуса/ }).click();
  await page.getByRole('radio', { name: 'Гонг' }).click();
  await expect(page.getByRole('radio', { name: 'Гонг' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Закрыть' }).click();
  await page.getByRole('button', { name: /Конец перерыва/ }).click();
  await page.getByRole('radio', { name: 'Фанфары' }).click();
  await page.getByRole('button', { name: 'Закрыть' }).click();

  await page.reload();
  await expect(page.getByRole('button', { name: /Конец фокуса/ })).toContainText('Гонг');
  await expect(page.getByRole('button', { name: /Конец перерыва/ })).toContainText('Фанфары');
  const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), KEY);
  expect(stored.alarmWork).toBe('gong');
  expect(stored.alarmBreak).toBe('fanfare');
});

test('старый единый сигнал становится сигналом конца фокуса', async ({ page }) => {
  await openApp(page, '/more/focus');
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ alarm: 'bell', workMin: 25 })), KEY);
  await page.reload();
  await expect(page.getByRole('button', { name: /Конец фокуса/ })).toContainText('Колокольчик');
});

test('громкость, шум и «предупредить за 5 минут» сохраняются', async ({ page }) => {
  await openApp(page, '/more/focus');
  await page.getByRole('button', { name: /Фоновый шум/ }).click();
  await page.getByRole('radio', { name: 'Костёр' }).click();
  await page.getByLabel('Громкость шума').fill('30');
  await page.getByRole('button', { name: 'Закрыть' }).click();
  await page.getByRole('switch', { name: /Предупредить за 5 минут/ }).click();

  await page.reload();
  await expect(page.getByRole('button', { name: /Фоновый шум/ })).toContainText('Костёр');
  await expect(page.getByRole('switch', { name: /Предупредить за 5 минут/ })).toHaveAttribute('aria-checked', 'true');
  const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), KEY);
  expect(stored.sound).toBe('fire');
  expect(stored.noiseVolume).toBeCloseTo(0.3, 5);
  expect(stored.preNotify).toBe(true);
});

test('режим на весь экран: время идёт, кнопки работают, сворачивается', async ({ page }) => {
  await openApp(page, '/more/focus');
  await page.getByRole('button', { name: 'На весь экран' }).click();
  const fs = page.getByTestId('focus-fullscreen');
  await expect(fs).toBeVisible();
  await expect(fs).toContainText('Круг 1 из 4');
  await fs.getByRole('button', { name: 'Старт' }).click();
  const clock = page.getByTestId('fullscreen-clock');
  const first = await clock.innerText();
  await page.waitForTimeout(1600);
  expect(await clock.innerText()).not.toBe(first);
  await fs.getByRole('button', { name: 'Свернуть' }).click();
  await expect(fs).toHaveCount(0);
  // Таймер продолжает идти на обычном экране.
  await expect(page.getByRole('button', { name: 'Пауза' })).toBeVisible();
});

test('число кругов до длинного перерыва — своё, и точки под таймером его показывают', async ({ page }) => {
  await openApp(page, '/more/focus');
  const dots = page.getByTestId('cycle-dots');
  await expect(dots.locator('span')).toHaveCount(4);

  await page.getByRole('button', { name: 'Кругов до него: меньше' }).click();
  await page.getByRole('button', { name: 'Кругов до него: меньше' }).click();
  await expect(dots.locator('span')).toHaveCount(2);
  await expect(dots).toHaveAttribute('aria-label', 'Круг 1 из 2');

  // Второй круг при «2 до длинного» ведёт в длинный перерыв, а не в короткий.
  await seedTimer(page, {
    phase: 'work',
    running: true,
    workCount: 1,
    longAfter: 2,
    endsAt: Date.now() + 700,
  });
  await expect(page.getByText('Длинный перерыв', { exact: true }).first()).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId('cycle-dots')).toHaveAttribute('data-done', '2');
});

test('круг, кончившийся давно в фоне, засчитан молча, а не «завершён» с этой секунды', async ({ page }) => {
  // Полдень: ночью «час назад» — уже вчера, и круг пошёл бы в счёт вчера.
  const noon = new Date('2026-12-13T12:00:00').getTime();
  await page.clock.install({ time: noon });
  await openApp(page, '/more/focus');
  const MIN = 60_000;
  // Рабочий круг кончился час назад, перерыв после него — тоже.
  await seedTimer(page, {
    phase: 'work',
    running: true,
    workCount: 0,
    workMin: 25,
    breakMin: 5,
    completedToday: 0,
    focusMinToday: 0,
    date: '2026-12-13',
    endsAt: noon - 60 * MIN,
  });
  // Таймер ждёт в начале следующего круга, круг засчитан.
  await expect(page.getByRole('button', { name: 'Старт' })).toBeVisible();
  await expect(page.locator('p.text-2xl.font-extralight').first()).toHaveText('1');
  const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), KEY);
  expect(stored.phase).toBe('work');
  expect(stored.running).toBe(false);
  expect(stored.focusMinToday).toBe(25);

  // А если перерыв ещё идёт — таймер на его настоящем остатке, не на полных пяти.
  await seedTimer(page, {
    phase: 'work',
    running: true,
    workCount: 1,
    completedToday: 1,
    date: '2026-12-13',
    endsAt: noon - 2 * MIN,
  });
  await expect(page.getByText('Перерыв', { exact: true }).first()).toBeVisible();
  const clock = await page.locator('span.text-5xl').innerText();
  expect(clock.startsWith('02:5') || clock.startsWith('03:0')).toBe(true);
});

test('в простое «Завершить круг» неактивна, а тап по цифрам не меняет длительность', async ({ page }) => {
  await openApp(page, '/more/focus');
  await expect(page.getByRole('button', { name: 'Завершить круг' })).toBeDisabled();

  // Тап по центру кольца (по цифрам) — длительность прежняя.
  const before = await page.locator('span.text-5xl').innerText();
  const svg = page.locator('svg[viewBox="0 0 300 300"]');
  const box = (await svg.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2 + 10, box.y + box.height / 2 + 10);
  await expect(page.locator('span.text-5xl')).toHaveText(before);

  // А по дорожке кольца — меняет: верхняя точка кольца = минимум шага.
  await page.mouse.click(box.x + box.width / 2, box.y + (box.height * 20) / 300);
  await expect(page.locator('span.text-5xl')).not.toHaveText(before);
});

test('на паузе кольцо показывает прогресс, а не превращается в слайдер', async ({ page }) => {
  await openApp(page, '/more/focus');
  await page.getByRole('button', { name: 'Старт' }).click();
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: 'Пауза' }).click();
  const paused = await page.locator('span.text-5xl').innerText();
  expect(paused).not.toBe('25:00');
  await expect(page.getByText('крутите кольцо ↻')).toHaveCount(0);

  // Касание кольца на паузе ничего не сбрасывает.
  const svg = page.locator('svg[viewBox="0 0 300 300"]');
  const box = (await svg.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + (box.height * 20) / 300);
  await expect(page.locator('span.text-5xl')).toHaveText(paused);
});

test('на паузе смена длительности не обнуляет круг, а во время круга — не ломает кольцо', async ({ page }) => {
  await openApp(page, '/more/focus');
  await page.getByRole('button', { name: 'Старт' }).click();
  await page.waitForTimeout(1500);
  // Во время круга: настройка меняется на будущее, часы и кольцо — свои.
  await page.getByRole('button', { name: 'Фокус: больше' }).click();
  const stored1 = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), KEY);
  expect(stored1.workMin).toBe(26);
  expect(stored1.phaseTotalMs).toBe(25 * 60_000);

  await page.getByRole('button', { name: 'Пауза' }).click();
  const paused = await page.locator('span.text-5xl').innerText();
  await page.getByRole('button', { name: 'Фокус: больше' }).click();
  await expect(page.locator('span.text-5xl')).toHaveText(paused);
  await expect(page.getByRole('button', { name: 'Завершить круг' })).toBeEnabled();
});

test('название задачи для фокуса живое: переименовали — обновилось, удалили — снялось', async ({ page }) => {
  await openApp(page, '/more/focus');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.tasks.put({
      id: 'ft', createdAt: now, updatedAt: now, deletedAt: null, title: 'Старое имя', notes: '', projectId: null,
      goalId: null, priority: 0, dueDate: null, dueTime: null, duration: null, remindBefore: null,
      completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1000,
    });
  });
  await page.getByRole('button', { name: /Выбрать задачу/ }).click();
  await page.getByRole('button', { name: 'Старое имя' }).click();
  await expect(page.getByText('Старое имя').first()).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.tasks.update('ft', { title: 'Новое имя' });
  });
  await expect(page.getByText('Новое имя').first()).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.tasks.update('ft', { deletedAt: new Date().toISOString() });
  });
  await expect(page.getByText('Новое имя')).toHaveCount(0);
  await expect(page.getByText('Выбрать задачу')).toBeVisible();
});

test('в выборе задачи сверху просроченные и сегодняшние, дальше — по сроку', async ({ page }) => {
  await openApp(page, '/more/focus');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { addDaysKey, todayKey } = await import('/src/lib/dates.ts');
    const ts = new Date().toISOString();
    const task = (id: string, title: string, due: number | null, projectId: string | null, sortOrder: number) => ({
      id, createdAt: ts, updatedAt: ts, deletedAt: null, title, notes: '', projectId, goalId: null, priority: 0,
      dueDate: due === null ? null : addDaysKey(todayKey(), due), dueTime: null, duration: null, remindBefore: null,
      completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder,
    });
    await db.tasks.bulkPut([
      task('a', 'Без срока, вторая', null, null, 2000),
      task('b', 'Без срока, первая', null, 'p1', 1000),
      task('c', 'Через неделю', 7, null, 1000),
      task('d', 'Сегодня', 0, 'p2', 3000),
      task('e', 'Просрочена', -2, 'p1', 4000),
    ] as never[]);
  });
  await page.getByRole('button', { name: /Выбрать задачу/ }).click();
  const rows = page.getByRole('dialog').locator('button.border-b');
  await expect(rows).toHaveText(['Без задачи', 'Просрочена', 'Сегодня', 'Через неделю', 'Без срока, первая', 'Без срока, вторая']);
});

test('длительность не принимает больше четырёх часов', async ({ page }) => {
  await openApp(page, '/more/focus');
  const field = page.getByRole('textbox', { name: 'Фокус, минут' });
  await field.fill('999');
  await expect(field).toHaveValue('240');
  await expect(page.getByRole('button', { name: 'Фокус: больше' })).toBeDisabled();
  await expect(page.locator('span.text-5xl')).toHaveText('240:00');
});
