import type { Page } from '@playwright/test';
import { test, expect, openApp, collectErrors } from './fixtures';
import { addDaysKey } from '../src/lib/dates';
import type { CycleSettings } from '../src/db/cycleTypes';

// «Женские дни»: что человек видит о фертильных днях и о «Скудно» в середине
// цикла. Ширину окна держат юниты (predict.test), здесь — что экран показывает
// ровно расчёт, гаснет вместе с прогнозом и не молчит, когда показать нечего.
//
// Было (проверка 01.01.2027): при ровных 28 днях календарь красил 16–22 дня, а
// озвучивал и рисовал на карточке другие 12–16; при выключенном прогнозе зелёное и
// пунктир оставались; «Скудно» на 19-й день молча начинало новый цикл.

const START = '2026-07-01';

/** Менструации по пять дней; последняя начинается START, сегодня — день day. */
async function seed(page: Page, lengths: number[], day: number, settings: Partial<CycleSettings> = {}) {
  await page.clock.setFixedTime(new Date(`${addDaysKey(START, day - 1)}T12:00:00`));
  await openApp(page, '/more/cycle');
  const starts = [START];
  for (const len of [...lengths].reverse()) starts.unshift(addDaysKey(starts[0], -len));
  const dates = starts.flatMap((s) => [0, 1, 2, 3, 4].map((i) => addDaysKey(s, i)));
  await page.evaluate(
    async ({ dates, settings }) => {
      const { db } = await import('/src/db/db.ts');
      const repo = await import('/src/lib/cycle/cycleRepo.ts');
      const ts = new Date().toISOString();
      await repo.ensureCycleSetup();
      await repo.updateCycleSettings({ fertilityDisplay: 'probability_map', ...settings });
      await db.cycleDays.bulkPut(
        dates.map((date) => ({
          date, bleeding: 'medium' as const, isBleedingDay: 1 as const, symptomKeys: [],
          createdAt: ts, updatedAt: ts, source: 'user' as const,
        })),
      );
      await repo.rebuildCycles();
    },
    { dates, settings },
  );
  await openApp(page, '/more/cycle');
  // Запас: под чужой нагрузкой экран открывается дольше обычных 7 секунд.
  await expect(hero(page)).toContainText(String(day), { timeout: 30_000 });
}

const hero = (page: Page) => page.locator('section.card').filter({ hasText: 'День цикла' });
/** Числа июля, чья подпись для диктора содержит текст. */
const daysWith = (page: Page, text: string) =>
  page
    .getByRole('button', { name: new RegExp(`^\\d+ число.*${text}`) })
    .evaluateAll((els) => els.map((el) => parseInt(el.getAttribute('aria-label')!, 10)));
/** Числа, у которых полоса нарисована на самом деле. */
const painted = (page: Page, level: string) =>
  page
    .locator(`button:has([data-fertile="${level}"])`)
    .evaluateAll((els) => els.map((el) => parseInt(el.getAttribute('aria-label')!, 10)));
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

const DISCLAIMER = /Для предохранения не подходит/;

test('ровный цикл: нарисовано и озвучено одно и то же, оговорка — рядом с календарём', async ({ page }) => {
  const errors = collectErrors(page);
  await seed(page, Array(6).fill(28), 7);

  expect(await daysWith(page, 'вероятнее всего фертильный день')).toEqual(range(11, 16));
  expect(await painted(page, 'likely')).toEqual(range(11, 16));
  const pale = [9, 10, 17, 18];
  expect(await daysWith(page, 'возможно фертильный день')).toEqual(pale);
  expect(await painted(page, 'possible')).toEqual(pale);
  await expect(hero(page).locator('[data-phase="likely"], [data-phase="possible"]')).toHaveCount(3);
  await expect(page.getByText(DISCLAIMER)).toBeVisible();
  expect(errors).toEqual([]);
});

test('меньше трёх циклов: только «возможно», и сказано почему', async ({ page }) => {
  await seed(page, [28, 28], 7);
  expect(await painted(page, 'likely')).toEqual([]);
  expect(await painted(page, 'possible')).toHaveLength(14);
  await expect(page.getByText(/Учтено меньше трёх циклов/)).toBeVisible();
  await expect(page.getByText(DISCLAIMER)).toBeVisible();
});

test('показать нечего — стоит причина, а не пустая подпись', async ({ page }) => {
  await seed(page, [22, 40, 28], 7);
  expect(await daysWith(page, 'фертильный день')).toEqual([]);
  await expect(page.getByText('Фертильные дни не показаны: циклы слишком разной длины.')).toBeVisible();
  await expect(page.getByText(DISCLAIMER)).toHaveCount(0);
});

test('первый цикл ещё идёт — сказано, когда фертильные дни появятся', async ({ page }) => {
  await seed(page, [], 7);
  await expect(
    page.getByText('Чтобы показать фертильные дни, нужен хотя бы один полный цикл, который учитывается.'),
  ).toBeVisible();
});

test('прогноз выключен — в календаре и на карточке только отмеченное', async ({ page }) => {
  await seed(page, Array(6).fill(28), 7, { predictionsEnabled: false });
  // Ожидаемая менструация — конец июля, пунктир стоял бы здесь же.
  expect(await daysWith(page, 'ожидается менструация')).toEqual([]);
  expect(await daysWith(page, 'фертильн')).toEqual([]);
  await expect(hero(page).locator('[data-phase="likely"], [data-phase="possible"]')).toHaveCount(0);
  await expect(page.getByText('ожидается', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/фертильн/i)).toHaveCount(0);

  // Тумблер фертильных дней без прогноза ничего не включает — и не притворяется.
  await page.goto('/more/cycle/settings');
  const fertile = page.getByRole('switch', { name: /^Фертильные дни/ });
  await expect(fertile).toBeDisabled();
  await page.getByRole('switch', { name: /^Показывать прогноз/ }).click();
  await expect(fertile).toBeEnabled();
  await page.goto('/more/cycle');
  await expect.poll(() => painted(page, 'likely')).toEqual(range(11, 16));
  expect(await daysWith(page, 'ожидается менструация')).not.toEqual([]);
});

/** Отметить «Скудно» сегодня и сохранить. */
async function markLight(page: Page) {
  await page.getByRole('button', { name: 'Отметить сегодня' }).click();
  await page.getByRole('button', { name: 'Скудно', exact: true }).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
}
const question = (page: Page) => page.getByRole('dialog', { name: 'Это начало менструации?' });

for (const [len, day] of [[28, 19], [35, 17]]) {
  test(`«Скудно» на ${day}-й день цикла ${len} спрашивает, а не начинает новый цикл`, async ({ page }) => {
    await seed(page, [len, len, len], day);
    await markLight(page);
    await question(page).getByRole('button', { name: 'Нет, мазня' }).click();
    await expect(question(page)).toHaveCount(0);
    await expect(hero(page).getByText(String(day), { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: `${day} число, мажущие выделения` })).toBeVisible();

    // Передумала: это всё-таки менструация.
    await markLight(page);
    await question(page).getByRole('button', { name: 'Да, началась' }).click();
    await expect(hero(page).getByText('1', { exact: true })).toBeVisible();

    // Ответ уже дан: заметка к тому же дню второй раз не спрашивает.
    await page.getByRole('button', { name: 'Отметить сегодня' }).click();
    await page.getByPlaceholder('Что стоит запомнить об этом дне').fill('раньше обычного');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(hero(page).getByText('1', { exact: true })).toBeVisible();
  });
}

test('«Скудно» в срок и в самой менструации — без вопросов', async ({ page }) => {
  await seed(page, [28, 28, 28], 28);
  await markLight(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(hero(page).getByText('1', { exact: true })).toBeVisible();

  await seed(page, [28, 28, 28], 6);
  await markLight(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(hero(page).getByText('6', { exact: true })).toBeVisible();
});
