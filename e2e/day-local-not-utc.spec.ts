import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// День сделанного — по местному времени, а не по Гринвичу (тестирование
// 1.98.0: TODAY-1, HEALTH-1, ST14/TODAY-6). Метки времени пишутся в UTC
// (now() — toISOString), и срез первых десяти знаков давал день по Гринвичу:
// у владельца, работающего ночными сменами, всё сделанное с 00:00 до 03:00
// по Москве уходило во вчера. Пояс — Москва: в CI браузер живёт в UTC, и там
// ошибка не видна.
test.use({ timezoneId: 'Europe/Moscow' });

const NIGHT = '2026-12-13T01:30:00+03:00'; // в UTC это ещё 12-е

async function seedTasks(page: Page, tasks: Record<string, unknown>[]) {
  await page.evaluate(async (tasks) => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.tasks.bulkPut(
      tasks.map((t) => ({
        createdAt: now, updatedAt: now, deletedAt: null, notes: '', projectId: null, goalId: null, priority: 0,
        dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [],
        recurrence: null, tags: [], sortOrder: 1000, ...t,
      })) as never[],
    );
  }, tasks);
}

test('«За неделю» в статистике: закрытое ночью — в сегодняшнем столбике', async ({ page }) => {
  await page.clock.install({ time: new Date(NIGHT) });
  await openApp(page, '/stats');
  await seedTasks(page, [
    { id: 'night', title: 'Закрыта ночью', completedAt: new Date(NIGHT).toISOString() },
    { id: 'day', title: 'Закрыта вчера', completedAt: new Date('2026-12-12T15:00:00+03:00').toISOString() },
  ]);
  const bars = page.locator('section[aria-labelledby="stats-week"] .mt-4 > div');
  // Последний столбик — сегодня (Вс 13.12), предпоследний — вчера (Сб 12.12).
  await expect(bars.last()).toHaveText(/^1Вс$/);
  await expect(bars.nth(5)).toHaveText(/^1Сб$/);
});

test('«Энергия»: задача, закрытая ночью, — в сегодняшнем дне связки с силами', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-10T01:30:00+03:00') });
  await openApp(page, '/more/energy');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { create } = await import('/src/db/repo.ts');
    const { todayKey, addDaysKey } = await import('/src/lib/dates.ts');
    const { toggleTask } = await import('/src/features/tasks/taskActions.ts');
    const today = todayKey();
    const now = new Date().toISOString();
    // Вчера силы на «1», сегодня на «5», остальные дни — середина.
    const levels = [5, 1, 3, 3, 3, 3, 3];
    await db.energyLogs.bulkPut(
      levels.map((level, i) => ({
        id: `e${i}`, createdAt: now, updatedAt: now, deletedAt: null, date: addDaysKey(today, -i), level,
      })) as never[],
    );
    // Закрыта настоящим действием приложения: completedAt — та же метка UTC.
    const task = await create(db.tasks, {
      title: 'Ночная задача', notes: '', projectId: null, goalId: null, priority: 0, dueDate: null, dueTime: null,
      duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1,
    } as never);
    await toggleTask(task as never);
  });
  const row = page.getByText('Задач закрыто за день', { exact: true }).locator('..');
  // В день с силами «1–2» — ноль, в день «4–5» — одна задача.
  await expect(row).toHaveText(/0,0\s*\(1 дн\.\).*1,0\s*\(1 дн\.\)/);
});

test('даты корзины и копий, имена файлов — по местному дню', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T09:00:00+03:00') });
  await openApp(page, '/more/trash', { lastBackupAt: new Date('2026-12-13T01:00:00+03:00').toISOString() });
  await seedTasks(page, [{ id: 'gone', title: 'Удалена ночью', deletedAt: new Date(NIGHT).toISOString() }]);
  await expect(page.getByTestId('trash-gone')).toContainText('удалено 13 декабря');

  await page.goto('/home');
  await expect(page.getByText(/^Копия: /)).toHaveText('Копия: 13 декабря');

  await page.goto('/more/settings/backup');
  await expect(page.getByText('13 декабря 2026', { exact: true })).toBeVisible();

  // Копия и отчёт, сохранённые ночью, называются сегодняшним числом.
  await page.clock.setSystemTime(new Date(NIGHT));
  const names = await page.evaluate(async () => {
    const { backupFilename } = await import('/src/db/backup.ts');
    const { reportFilename } = await import('/src/lib/report.ts');
    return [backupFilename(), reportFilename()];
  });
  expect(names).toEqual(['life-hub-backup-2026-12-13.json', 'life-hub-отчёт-2026-12-13.md']);
});
