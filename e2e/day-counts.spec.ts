import { test, expect, openApp } from './fixtures';
import type { Page } from '@playwright/test';

// Счёт дня: «Сегодня» и «Календарь» говорят об одних и тех же задачах одно и
// то же (сквозной прогон 24.12.2026, TODAY-3 и TODAY-8).

async function seed(page: Page, tasks: { title: string; dueDate: string; frozenAt?: string }[]) {
  await page.evaluate(async (tasks) => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.tasks.bulkPut(
      tasks.map((t, i) => ({
        id: `t${i}`, createdAt: now, updatedAt: now, deletedAt: null, title: t.title, notes: '',
        projectId: null, goalId: null, priority: 0, dueDate: t.dueDate, startDate: null, dueTime: null,
        duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [],
        sortOrder: (i + 1) * 1000, frozenAt: t.frozenAt ?? null,
      })) as never[],
    );
  }, tasks);
}

test('просроченная, закрытая сегодня, остаётся зачёркнутой и идёт в «N из M»', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-15T12:00:00'));
  await openApp(page, '/');
  await seed(page, [
    { title: 'Оплатить свет', dueDate: '2026-09-13' },
    { title: 'Купить хлеб', dueDate: '2026-09-15' },
  ]);
  await expect(page.getByText('0 из 2 готово')).toBeVisible();

  await page.locator('[data-task-id="t0"]').getByRole('button', { name: 'Выполнить' }).click();
  await expect(page.getByText('1 из 2 готово')).toBeVisible();
  await expect(page.getByText('Оплатить свет')).toBeVisible();

  // Назавтра её на «Сегодня» уже нет.
  await page.clock.setFixedTime(new Date('2026-09-16T12:00:00'));
  await page.goto('/');
  await expect(page.getByText('Купить хлеб')).toBeVisible();
  await expect(page.getByText('Оплатить свет')).toHaveCount(0);
});

test('замороженная задача в календаре видна в своём дне, но не считается и не краснеет', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-15T12:00:00'));
  await openApp(page, '/calendar');
  await seed(page, [
    { title: 'Отложенный ремонт', dueDate: '2026-09-10', frozenAt: '2026-09-09T09:00:00.000Z' },
    { title: 'Купить хлеб', dueDate: '2026-09-15' },
  ]);
  await expect(page.getByRole('button', { name: /^15 сентября 2026.*задач: 1/ })).toBeVisible();
  const day = page.getByRole('button', { name: /^10 сентября 2026/ });
  await expect(day).not.toHaveAccessibleName(/просрочен|задач/);
  await day.click();
  // Но из списка дня не пропадает: иначе её будто удалили.
  await expect(page.getByText('Отложенный ремонт')).toBeVisible();
  await expect(page.getByText('четверг', { exact: true })).toBeVisible(); // без «· 1»
});
