import { test, expect, openApp, openFoldersDrawer, seedFamilyChats } from './fixtures';
import type { Page } from '@playwright/test';

// Выбор цвета — один на всё приложение: классические первыми, у каждого имя
// для чтеца (раньше он читал «Цвет #7c9aff»), выбранный виден. Новая форма с
// цветом — строкой сюда.

const CLASSIC = ['Красный', 'Оранжевый', 'Жёлтый', 'Зелёный', 'Голубой', 'Синий', 'Фиолетовый', 'Розовый', 'Коричневый', 'Чёрный', 'Серый', 'Белый'];

const click = (name: string) => async (page: Page) => {
  await page.getByRole('button', { name, exact: true }).first().click();
};

type Form = { name: string; path: string; chosen: string | null; seed?: (page: Page) => Promise<void>; open: (page: Page) => Promise<void> };

const FORMS: Form[] = [
  { name: 'проект', path: '/tasks', chosen: 'Васильковый', open: async (page) => {
    await click('Добавить')(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Новый проект' }).click();
  } },
  { name: 'новый проект из задачи', path: '/tasks', chosen: 'Васильковый',
    seed: (page) => page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const now = new Date().toISOString();
      await db.tasks.put({
        id: 't1', createdAt: now, updatedAt: now, deletedAt: null, title: 'Позвонить', notes: '', projectId: null, goalId: null, priority: 0,
        dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1,
      } as never);
    }),
    open: async (page) => {
      await page.getByText('Позвонить', { exact: true }).click();
      await page.getByLabel('Проект', { exact: true }).selectOption({ label: '+ Новый проект' });
    } },
  { name: 'цель', path: '/goals', chosen: 'Васильковый', open: click('Новая цель') },
  { name: 'привычка', path: '/more/habits', chosen: 'Васильковый', open: click('Добавить') },
  { name: 'папка', path: '/notes', chosen: 'Васильковый', open: async (page) => {
    await openFoldersDrawer(page);
    await click('Новая папка')(page);
  } },
  { name: 'общая задача', path: '/more/family?g=f1&t=tasks', chosen: 'Без цвета', seed: seedFamilyChats, open: click('Новая задача') },
  { name: 'копилка', path: '/more/finance', chosen: 'Васильковый', open: click('Цель накопления') },
  { name: 'отметка тренировки', path: '/more/health', chosen: 'Изумрудный', open: click('Цвет отметки') },
];

for (const f of FORMS) {
  test(`${f.name}: классические цвета первыми, у каждого имя, выбранный отмечен`, async ({ page }) => {
    await openApp(page, f.path);
    if (f.seed) {
      await f.seed(page);
      await page.goto(f.path);
    }
    await f.open(page);
    const colors = page.getByRole('radiogroup', { name: /^Цвет/ }).getByRole('radio');
    await expect(colors.first()).toBeVisible();
    const names = await colors.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
    expect(names.filter((n) => n !== 'Без цвета').slice(0, CLASSIC.length)).toEqual(CLASSIC);
    expect(names.filter((n) => !n || n.includes('#'))).toEqual([]);
    expect(new Set(names).size).toBe(names.length);

    const checked = page.getByRole('radio', { checked: true });
    await expect(checked).toHaveCount(1);
    await expect(checked).toHaveAccessibleName(f.chosen!);
    await page.getByRole('radio', { name: 'Жёлтый', exact: true }).click();
    await expect(checked).toHaveCount(1);
    await expect(checked).toHaveAccessibleName('Жёлтый');
  });
}

test('копилка: выбранный зелёный сохраняется, при правке отмечен он', async ({ page }) => {
  await openApp(page, '/more/finance');
  await click('Цель накопления')(page);
  await page.getByPlaceholder('Например, «Подушка безопасности»').fill('Отпуск');
  await page.getByPlaceholder('0').fill('1000');
  await page.getByRole('radio', { name: 'Зелёный', exact: true }).click();
  await click('Сохранить')(page);
  await expect(page.getByRole('dialog')).toBeHidden();
  const color = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.savingsGoals.toArray())[0].color;
  });
  expect(color).toBe('#00a800');
});

// #8b5cf6 из набора убран ещё 11.10.2026 (глиф не держал 4.5), преемник —
// #8e5ffa. Он только отмечен в выборе: запись остаётся на своём цвете.
test('прежний цвет записи не меняется, когда её правят', async ({ page }) => {
  await openApp(page, '/goals');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.goals.put({
      id: 'g1', createdAt: now, updatedAt: now, deletedAt: null, title: 'Старая цель', description: '', color: '#8b5cf6', targetDate: null,
      status: 'active', progressMode: 'manual', progressManual: 0, targetValue: null, currentValue: null, unitLabel: '', sortOrder: 0,
    } as never);
  });
  await page.goto('/goals/g1');
  await page.getByRole('button', { name: /^(Изменить|Редактировать)/ }).first().click();
  await expect(page.getByRole('radio', { checked: true })).toHaveAccessibleName('Сине-фиолетовый');
  await page.getByRole('dialog').getByRole('textbox').first().fill('Новое имя');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  const goal = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return db.goals.get('g1');
  });
  expect([goal?.title, goal?.color]).toEqual(['Новое имя', '#8b5cf6']);
});

test('английский: имена цветов переведены', async ({ page }) => {
  await openApp(page, '/goals', { language: 'en' });
  await click('New goal')(page);
  const colors = page.getByRole('radiogroup', { name: 'Color' }).getByRole('radio');
  await expect(colors.first()).toBeVisible();
  const names = await colors.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  expect(names.slice(0, 12)).toEqual(['Red', 'Orange', 'Yellow', 'Green', 'Light blue', 'Blue', 'Purple', 'Pink', 'Brown', 'Black', 'Gray', 'White']);
  expect(names.filter((n) => /[а-яё#]/i.test(n))).toEqual([]);
});
