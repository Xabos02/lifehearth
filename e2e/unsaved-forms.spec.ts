import { test, expect, openApp, openFoldersDrawer, seedFamilyChats } from './fixtures';
import type { Page } from '@playwright/test';

// Набрал расход, задел крестик — форма закрывалась молча, и всё набранное
// пропадало. Спрашивали только «Задачи» и тренировки. Теперь спрашивает общая
// шторка, поэтому проверка одна на все формы: новая форма без useUnsaved сюда
// просто не попадёт — добавляйте строку вместе с ней.

test.describe.configure({ mode: 'parallel' });

const plus = (name = 'Добавить') => async (page: Page) => {
  await page.getByRole('button', { name, exact: true }).click();
};

type Form = { name: string; path: string; seed?: (page: Page) => Promise<void>; open: (page: Page) => Promise<void> };

/** Записи, без которых форму не открыть: цель накопления и материал. */
const seedRows = async (page: Page) => {
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { create } = await import('/src/db/repo.ts');
    await create(db.savingsGoals, { title: 'Отпуск', emoji: '🎯', color: '#5b7cfa', targetAmount: 1000, targetDate: null, note: '', archivedAt: null, sortOrder: 1 } as never);
    await db.learningItems.put({
      id: 'm1', title: 'Книга', author: '', kind: 'book', status: 'active', goalId: null, progressUnit: 'pages', progressTarget: 100,
      progressCurrent: 0, notes: '', startedAt: null, finishedAt: null, createdAt: '2026-01-01', updatedAt: '2026-01-01', deletedAt: null,
    } as never);
    await create(db.learningLogs, { itemId: 'm1', date: '2026-01-01', value: 0, minutes: 45, note: 'Глава 1' } as never);
    await create(db.reminderSections, { title: 'Работа', collapsed: false, sortOrder: 1 } as never);
  });
};
const click = (name: string | RegExp) => async (page: Page) => {
  await page.getByRole('button', { name, exact: true }).first().click();
};

const FORMS: Form[] = [
  { name: 'расход', path: '/more/finance', open: plus() },
  { name: 'цель накопления', path: '/more/finance', open: click('Цель накопления') },
  { name: 'пополнение', path: '/more/finance', seed: seedRows, open: click('Пополнить') },
  { name: 'привычка', path: '/more/habits', open: plus() },
  { name: 'цель', path: '/goals', open: plus('Новая цель') },
  { name: 'материал', path: '/more/learning', open: plus() },
  { name: 'занятие', path: '/more/learning/m1', seed: seedRows, open: click('Записать занятие') },
  { name: 'правка занятия', path: '/more/learning/m1', seed: seedRows, open: click(/Глава 1/) },
  { name: 'план материала', path: '/more/learning/m1', seed: seedRows, open: click('Составить план') },
  { name: 'способ', path: '/more/energy', open: plus() },
  { name: 'место', path: '/more/places', open: plus() },
  { name: 'замер', path: '/more/health', open: async (page) => {
    await click('Замеры')(page);
    await page.getByTestId('measure-weight').getByRole('button', { name: '+ замер' }).click();
  } },
  { name: 'свой показатель', path: '/more/health', open: async (page) => {
    await click('Замеры')(page);
    await page.getByRole('button', { name: 'Добавить показатель' }).click();
  } },
  { name: 'день цикла', path: '/more/cycle', open: click('Отметить сегодня') },
  { name: 'свой симптом в дне цикла', path: '/more/cycle', open: async (page) => {
    await click('Отметить сегодня')(page);
    await click('+ Свой симптом')(page);
  } },
  { name: 'напоминание', path: '/', seed: seedRows, open: click('Добавить напоминание') },
  { name: 'проект', path: '/tasks', open: async (page) => {
    await plus()(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Новый проект' }).click();
  } },
  { name: 'папка', path: '/notes', open: async (page) => {
    await openFoldersDrawer(page);
    await click('Новая папка')(page);
  } },
  { name: 'общая задача', path: '/more/family?g=f1&t=tasks', seed: seedFamilyChats, open: click('Новая задача') },
];

/** Тап по ежедневному напоминанию о привычках: уводит с экрана, только когда терять нечего. */
const tapHabits = (page: Page) =>
  page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-url', url: '/more/habits' } })));

for (const f of FORMS) {
  test(`${f.name}: крестик не выбрасывает набранное молча`, async ({ page }) => {
    await openApp(page, f.path);
    if (f.seed) {
      await f.seed(page);
      await page.goto(f.path);
    }
    await f.open(page);
    const sheet = page.getByRole('dialog');
    const close = sheet.locator('button[aria-label="Закрыть"]');
    // Ничего не набрали — закрывается сразу, лишнего вопроса нет.
    await close.click();
    await expect(sheet).toBeHidden();
    await expect(page.getByTestId('confirm-sheet')).toHaveCount(0);

    await f.open(page);
    // У замера поле числовое, поэтому набираем то, что примет любое.
    const field = sheet.locator('input[type="text"], input:not([type]), textarea').first();
    await field.fill('77');
    await tapHabits(page);
    await expect(field).toHaveValue('77');
    await close.click();
    const ask = page.getByTestId('confirm-sheet');
    await expect(ask).toHaveAttribute('aria-label', 'Закрыть без сохранения?');
    await ask.getByRole('button', { name: 'Не сейчас' }).click();
    await expect(ask).toHaveCount(0);
    await expect(field).toHaveValue('77');

    await close.click();
    await ask.getByRole('button', { name: 'Закрыть без сохранения' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('тренировка и шаблон: тап по напоминанию о привычках не стирает набранное, закрыли — уводит', async ({ page }) => {
  await openApp(page, '/more/health');
  const sheet = page.getByRole('dialog').first();
  for (const [open, field] of [
    [async () => click('Отметить тренировку')(page), sheet.locator('label', { hasText: 'Дистанция, км' }).locator('input')],
    [async () => {
      await page.getByTestId('day-templates').getByRole('button', { name: 'Шаблоны', exact: true }).click();
      await click('Новый шаблон')(page);
    }, sheet.locator('input').first()],
  ] as const) {
    await page.goto('/more/health');
    await open();
    await field.fill('77');
    await tapHabits(page);
    await expect(field).toHaveValue('77');
    await page.keyboard.press('Escape');
    await page.getByTestId('confirm-sheet').getByRole('button', { name: 'Закрыть без сохранения' }).click();
    await expect(field).toHaveCount(0);
    await tapHabits(page);
    await expect(page).toHaveURL(/\/more\/habits$/);
  }
});

// Тихое обновление ставится само через секунды после открытия — ровно когда
// заводят задачу. Перезагрузка ждала только курсора в поле: тап по ряду «Срок»
// или «Готово» на клавиатуре — и форма пропадала вместе с набранным.
test('новая версия не перезагружает приложение, пока открыта форма задачи', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  await page.getByLabel('Название').fill('Купить подарок маме');
  await page.evaluate(async () => {
    (window as unknown as { old: boolean }).old = true;
    (document.activeElement as HTMLElement).blur();
    (await import('/src/lib/updateReload.ts' as string)).reloadWhenIdle();
  });
  await page.waitForTimeout(2500);
  await expect(page.getByLabel('Название')).toHaveValue('Купить подарок маме');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  // Форма закрылась — новая версия открывается, задача на месте.
  await page.waitForFunction(() => !(window as unknown as { old?: boolean }).old);
  await expect(page.getByText('Купить подарок маме')).toBeVisible();
});
