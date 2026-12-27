import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// «Статистика» не врёт (den-10). Было: три дела, два из них на завтра, —
// «0 из 3»; отчёт уходил, не предупредив, что внутри замеры здоровья и деньги.

async function seedTasks(page: Page, tasks: { id: string; dueIn?: number; done?: boolean }[]) {
  await page.evaluate(async (tasks) => {
    const { db } = await import('/src/db/db.ts');
    const { addDaysKey, todayKey } = await import('/src/lib/dates.ts');
    const now = new Date().toISOString();
    await db.tasks.bulkPut(
      tasks.map((t) => ({
        id: t.id, title: t.id, createdAt: now, updatedAt: now, deletedAt: null, notes: '', projectId: null, goalId: null,
        priority: 0, dueDate: t.dueIn === undefined ? null : addDaysKey(todayKey(), t.dueIn), dueTime: null, duration: null,
        remindBefore: null, completedAt: t.done ? now : null, checklist: [], recurrence: null, tags: [], sortOrder: 1000,
      })) as never[],
    );
  }, tasks);
}

const logWeight = (page: Page) =>
  page.evaluate(async () => {
    const { logMeasure } = await import('/src/features/health/measures.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    await logMeasure('weight', todayKey(), 78.4);
  });

const addExpense = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.expenseItems.put({
      id: 'e', createdAt: now, updatedAt: now, deletedAt: null, title: 'Интернет', amount: 500, kind: 'expense', category: 'Связь',
      recurrence: 'monthly', dayOfMonth: null, notes: '', active: true, sortOrder: 1,
    });
  });

test('одно дело сделано, два на завтра — 100 %, а будущие стоят отдельным числом', async ({ page }) => {
  await openApp(page, '/stats');
  await seedTasks(page, [{ id: 'a', done: true }, { id: 'b', dueIn: 1 }, { id: 'c', dueIn: 1 }]);
  const card = page.locator('section[aria-labelledby="stats-eff"]');
  await expect(card.getByText('100%', { exact: true })).toBeVisible();
  await expect(card.getByText('Сделано 1 из 1 за 30 дней', { exact: true })).toBeVisible();
  await expect(card.getByText('Не считаются открытые: на будущее — 2', { exact: true })).toBeVisible();
});

test('сроков ещё не было — прочерк, а не ноль процентов', async ({ page }) => {
  await openApp(page, '/stats');
  await seedTasks(page, [{ id: 'a', dueIn: 1 }]);
  const card = page.locator('section[aria-labelledby="stats-eff"]');
  await expect(card.getByText('—', { exact: true })).toBeVisible();
  await expect(card.getByText(/%/)).toHaveCount(0);
});

test('в отчёте замеры — спрашиваем до отправки; «Не сейчас» не отдаёт ничего', async ({ page }) => {
  await openApp(page, '/stats');
  await seedTasks(page, [{ id: 'a', done: true }]);
  await logWeight(page);
  let downloads = 0;
  page.on('download', () => downloads++);
  const share = page.getByRole('button', { name: 'Поделиться отчётом', exact: true });
  const ask = page.getByTestId('confirm-sheet');

  await share.click();
  await expect(ask).toContainText('Внутри личное: замеры здоровья — вес. Файл');
  await ask.getByRole('button', { name: 'Не сейчас' }).click();
  await expect(ask).toHaveCount(0);
  expect(downloads).toBe(0);

  await share.click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    ask.getByRole('button', { name: 'Поделиться', exact: true }).click(),
  ]);
  expect(await readFile((await file.path())!, 'utf8')).toContain('- Вес: **78,4 кг**');
  await expect(page.getByText('Отчёт готов')).toBeVisible();
});

test('замеров нет, а деньги есть — спрашиваем и о них', async ({ page }) => {
  await openApp(page, '/stats');
  await addExpense(page);
  await expect(page.getByText('Отчёт по всем разделам')).toBeVisible();
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByRole('button', { name: 'Поделиться', exact: true }).click();
  const ask = page.getByTestId('confirm-sheet');
  await expect(ask).toContainText('Внутри личное: деньги — расходы, баланс. Файл');
  expect(downloads).toBe(0);
  await Promise.all([page.waitForEvent('download'), ask.getByRole('button', { name: 'Поделиться', exact: true }).click()]);
});

test('и замеры, и деньги — вопрос называет оба', async ({ page }) => {
  await openApp(page, '/stats');
  await logWeight(page);
  await addExpense(page);
  await page.getByRole('button', { name: 'Поделиться отчётом', exact: true }).click();
  await expect(page.getByTestId('confirm-sheet')).toContainText(
    'Внутри личное: замеры здоровья — вес; деньги — расходы, баланс. Файл',
  );
});

test('ни замеров, ни денег — отчёт уходит без вопроса', async ({ page }) => {
  await openApp(page, '/stats');
  await seedTasks(page, [{ id: 'a', done: true }]);
  await expect(page.getByText('Отчёт по всем разделам')).toBeVisible();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Поделиться', exact: true }).click(),
  ]);
  expect(await readFile((await file.path())!, 'utf8')).toContain('## Задачи');
  await expect(page.getByTestId('confirm-sheet')).toHaveCount(0);
});

// iPhone пускает системное «Поделиться» только сразу после касания. Файл
// собран до вопроса, поэтому касание — ответ на него — ещё в силе.
test('на iPhone после ответа открывается системное «Поделиться» с файлом', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(navigator, {
      canShare: () => true,
      share: async (d: ShareData) => {
        (window as unknown as { shared: unknown }).shared = { name: d.files![0].name, active: navigator.userActivation.isActive };
      },
    });
  });
  await openApp(page, '/stats');
  await logWeight(page);
  await page.getByRole('button', { name: 'Поделиться отчётом', exact: true }).click();
  await page.getByTestId('confirm-sheet').getByRole('button', { name: 'Поделиться', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { shared?: unknown }).shared))
    .toEqual({ name: expect.stringMatching(/\.md$/), active: true });
});

test('ведёт только заметки — «Статистика» и отчёт всё равно открываются', async ({ page }) => {
  await openApp(page, '/stats');
  await expect(page.getByText('Пока нет данных')).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.notes.put({ id: 'n', createdAt: now, updatedAt: now, deletedAt: null, title: 'Заметка', content: '', tags: [], pinned: false });
  });
  await expect(page.getByText('Отчёт по всем разделам')).toBeVisible();
});
