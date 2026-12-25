import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// Форма задачи в облике Abacus (макет 03, решение Влада 20.11.2026): крошки
// папки в шапке, отметка выполнения рядом с названием, теги чипами.

const sheet = (page: Page) => page.locator('[class*="animate-sheet-up"]');

async function seed(page: Page, over: Record<string, unknown> = {}) {
  await page.evaluate(async (over) => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.projects.bulkPut([
      { ...base('a'), name: 'Бизнес', color: '#5b7cfa', emoji: '💼', sortOrder: 1000, archivedAt: null, parentId: null },
      { ...base('b'), name: 'Поставщики', color: '#e0b04a', emoji: '📦', sortOrder: 1000, archivedAt: null, parentId: 'a' },
    ] as never[]);
    await db.tasks.put({
      ...base('t'), title: 'Запросить КП', notes: '', projectId: 'b', goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null,
      checklist: [], recurrence: null, tags: ['работа'], sortOrder: 1000, ...over,
    } as never);
  }, over);
  await page.reload();
}

const stored = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const t = await db.tasks.get('t');
    return { tags: t?.tags, done: Boolean(t?.completedAt) };
  });

test('шапка — путь папки, теги снимаются тапом и добавляются через «+ тег»', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await seed(page);
  await page.getByText('Запросить КП', { exact: true }).click();

  // Крошки: путь от верхней папки, для читалки — «Задача: …».
  await expect(sheet(page).getByRole('heading', { name: 'Задача: Бизнес Поставщики' })).toBeVisible();

  await sheet(page).getByRole('button', { name: 'Убрать тег «работа»' }).click();
  await expect(sheet(page).getByRole('button', { name: /^Убрать тег/ })).toHaveCount(0);

  await sheet(page).getByRole('button', { name: '+ тег' }).click();
  const field = sheet(page).getByLabel('Новый тег');
  await field.fill('#дом, дача');
  await field.press('Enter');
  await expect(sheet(page).getByRole('button', { name: /^Убрать тег/ })).toHaveCount(2);
  // Набранный без Enter тег тоже сохраняется — как пункт чеклиста.
  await field.fill('лес');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(sheet(page)).toHaveCount(0);
  expect((await stored(page)).tags).toEqual(['дом', 'дача', 'лес']);

  // У новой задачи — «Новая задача» и без отметки: отмечать ещё нечего.
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Новая задача' })).toBeVisible();
  await expect(sheet(page).getByRole('button', { name: 'Выполнить' })).toHaveCount(0);
});

test('отметка в форме — как галочка в списке: правки формы записаны, повтор заводит следующий круг уже с ними', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  const today = await page.evaluate(async () => (await import('/src/lib/dates.ts')).todayKey());
  await seed(page, { dueDate: today, recurrence: { type: 'daily', interval: 1 } });
  await page.getByText('Запросить КП', { exact: true }).first().click();

  // Правка без «Сохранить», сразу отметка: раньше форма оставалась открытой,
  // следующий круг заводился из базы со старым названием, а «Сохранить»
  // после отметки снова ставил выполненной напоминание.
  await page.locator('textarea[placeholder="Название"]').fill('Запросить КП у трёх поставщиков');
  await sheet(page).getByRole('button', { name: 'Выполнить', exact: true }).click();
  await expect(page.getByText('Повторится завтра')).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  const rows = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.tasks.toArray())
        .filter((x) => !x.deletedAt)
        .map((x) => ({ title: x.title, done: Boolean(x.completedAt) }))
        .sort((a, b) => Number(b.done) - Number(a.done));
    });
  await expect
    .poll(rows)
    .toEqual([
      { title: 'Запросить КП у трёх поставщиков', done: true },
      { title: 'Запросить КП у трёх поставщиков', done: false },
    ]);
});

test('отмеченный пункт, повтор и «Временная» — тоже набранное: крестик спрашивает', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await seed(page, { dueDate: null, checklist: [{ id: 'a', text: 'Позвонить в «Ромашку»', done: false }] });
  const ask = page.getByText('Закрыть без сохранения?');
  const open = () => page.getByText('Запросить КП', { exact: true }).first().click();
  const close = () => sheet(page).getByRole('button', { name: 'Закрыть', exact: true }).click();

  await open();
  await close(); // ничего не трогали — вопроса нет
  await expect(sheet(page)).toHaveCount(0);
  await expect(ask).toHaveCount(0);

  await open();
  await sheet(page).getByRole('button', { name: /^Отметить пункт/ }).click();
  await close();
  await expect(ask).toBeVisible();
});

test('повтор через год назван с годом: «14 дек.» без него читалось как завтра', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  const [due, year] = await page.evaluate(async () => {
    const d = await import('/src/lib/dates.ts');
    const key = d.addDaysKey(d.todayKey(), 1);
    return [key, Number(key.slice(0, 4)) + 1];
  });
  await seed(page, { dueDate: due, recurrence: { type: 'yearly', interval: 1 } });
  await expect(page.getByText(new RegExp(`Повторится .* ${year}`))).toBeVisible();
});
