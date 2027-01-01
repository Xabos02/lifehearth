import type { Page } from '@playwright/test';
import { test, expect, openApp, collectErrors } from './fixtures';
import { addDaysKey } from '../src/lib/dates';
import type { CycleSettings } from '../src/db/cycleTypes';

// «Женские дни»: беременность, роды и контрацепция одним выбором, карточка без
// прошедших дат, забытая менструация, вчерашний день, полночь, «Стереть раздел».
// Расчёт держат юниты (predict, cycleRepo, autoTasksRemoval), здесь — экран.
//
// Было (проверка 01.01.2027): выбрать беременность было негде, и приложение
// неделями писало «прошло больше ожидаемого»; «Следующая менструация» показывала
// прошлый месяц; один забытый месяц давал «в среднем 42 дня».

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
      // Второй засев в том же тесте — без ответов, данных на первом.
      await db.cycleOverrides.clear();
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

const hero = (page: Page) => page.locator('section.card').filter({ hasText: 'Что сейчас' });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Что сейчас' });
const expected = (page: Page) => page.getByRole('button', { name: /ожидается менструация/ });

test('беременность прячет прогноз и говорит почему, «Обычный цикл» возвращает', async ({ page }) => {
  const errors = collectErrors(page);
  await seed(page, Array(6).fill(28), 20);
  await expect(hero(page)).toContainText('Следующая менструация');
  await expect(expected(page).first()).toBeVisible();

  await hero(page).getByRole('button', { name: /Что сейчас/ }).click();
  await expect(sheet(page).getByRole('radio', { name: 'Обычный цикл' })).toBeChecked();
  // Ничего не выбрано — сохранять нечего, и даты у обычного цикла нет.
  await expect(sheet(page).getByRole('button', { name: 'Сохранить' })).toBeDisabled();
  await expect(sheet(page).getByLabel(/С какого дня/)).toHaveCount(0);
  await sheet(page).getByRole('radio', { name: 'Беременность' }).click();
  await sheet(page).getByLabel(/С какого дня/).fill('2026-07-10');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();

  await expect(sheet(page)).toHaveCount(0);
  await expect(hero(page)).toContainText('Беременность');
  await expect(hero(page)).toContainText('С 10 июля');
  await expect(hero(page)).toContainText('во время беременности менструаций нет');
  await expect(hero(page)).not.toContainText('Следующая менструация');
  await expect(hero(page)).not.toContainText('День цикла');
  await expect(expected(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /фертильный день/ })).toHaveCount(0);

  // Ошиблась: та же дата и «Обычный цикл» — запись стирается, прогноз на месте.
  await hero(page).getByRole('button', { name: /Что сейчас/ }).click();
  await sheet(page).getByRole('radio', { name: 'Обычный цикл' }).click();
  await sheet(page).getByLabel(/С какого дня/).fill('2026-07-10');
  await expect(sheet(page)).toContainText('не позже начала записи');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(hero(page)).toContainText('День цикла');
  await expect(hero(page)).toContainText('Следующая менструация');
  expect(errors).toEqual([]);
});

test('контрацепция закончилась — сказано, когда прогноз вернётся, а прежние циклы объяснены', async ({ page }) => {
  await seed(page, Array(6).fill(28), 20);
  await hero(page).getByRole('button', { name: /Что сейчас/ }).click();
  await sheet(page).getByRole('radio', { name: /Гормональная контрацепция/ }).click();
  await sheet(page).getByLabel(/С какого дня/).fill('2026-07-05');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(hero(page)).toContainText('зависят от препарата');

  await hero(page).getByRole('button', { name: /Что сейчас/ }).click();
  await sheet(page).getByRole('radio', { name: 'Обычный цикл' }).click();
  await expect(sheet(page)).toContainText('счёт циклов начнётся заново');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(hero(page)).toContainText('Прогноз вернётся после первого полного цикла без гормонов');

  // Законченная запись держит свои дни: другая на них не встанет.
  await hero(page).getByRole('button', { name: /Что сейчас/ }).click();
  await sheet(page).getByRole('radio', { name: 'Беременность' }).click();
  await sheet(page).getByLabel(/С какого дня/).fill('2026-07-01');
  await expect(sheet(page)).toContainText('Выберите день после неё');
  await expect(sheet(page).getByRole('button', { name: 'Сохранить' })).toBeDisabled();
  await sheet(page).getByLabel(/С какого дня/).fill('');
  await expect(sheet(page)).not.toContainText('сотрётся');
  await sheet(page).getByRole('radio', { name: 'Обычный цикл' }).click();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);

  await page.getByRole('link', { name: 'Обзор за год' }).click();
  await expect(page.getByTestId('year-cycle').first()).toContainText(
    'счёт начат заново после записи «Гормональная контрацепция»',
  );
});

test('карточка не показывает прошедших дат и не торопится считать опоздание', async ({ page }) => {
  // Ровные 28: срок — 27 июля — 31 июля или около, точные границы — predict.test.
  await seed(page, Array(6).fill(28), 29);
  await expect(hero(page)).toContainText(/Ожидается\sдо\s\d+\s(июля|августа)/);
  await expect(hero(page)).not.toContainText('больше ожидаемого');

  await seed(page, Array(6).fill(28), 45);
  await expect(hero(page)).toContainText('Пока не отмечена');
  await expect(hero(page)).toContainText(/Прошло на \d+ (день|дня|дней) больше ожидаемого/);
  await expect(hero(page)).not.toContainText(/июля|августа/);
});

test('забытый месяц не раздувает среднее: вопрос, два ответа', async ({ page }) => {
  await seed(page, [28, 56], 10);
  await expect(hero(page)).toContainText('28');
  await expect(hero(page)).not.toContainText('42');
  const card = page.getByRole('region', { name: 'Похоже, одна менструация не отмечена' });
  await expect(card).toContainText('56');
  await card.getByRole('button', { name: 'Её не было' }).click();
  await expect(card).toHaveCount(0);
  await expect(hero(page)).toContainText('42');

  await seed(page, [28, 56], 10);
  await card.getByRole('button', { name: 'Была, не помню когда' }).click();
  await expect(card).toHaveCount(0);
  await expect(hero(page)).not.toContainText('42');
});

test('вчерашний день — отдельной кнопкой, пока он не отмечен', async ({ page }) => {
  await seed(page, [28, 28, 28], 20);
  const yesterday = page.getByRole('button', { name: 'Отметить вчера' });
  await yesterday.click();
  const day = page.getByRole('dialog', { name: '19 июля' });
  await day.getByPlaceholder('Что стоит запомнить об этом дне').fill('болела голова');
  await day.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(yesterday).toHaveCount(0);
});

test('полночь: день цикла, месяц и «сегодня» сменяются сами', async ({ page }) => {
  await seed(page, [28, 28, 28], 31);
  await expect(page.getByRole('heading', { name: 'Июль 2026' })).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-08-01T00:00:05'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(hero(page)).toContainText('32');
  await expect(page.getByRole('heading', { name: 'Август 2026' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^1 число/ })).toHaveAttribute('aria-current', 'date');
});

test('«Стереть раздел» спрашивает и убирает всё', async ({ page }) => {
  await seed(page, [28, 28, 28], 20);
  await page.goto('/more/cycle/settings');
  const erase = page.getByRole('button', { name: 'Стереть раздел' });
  const ask = page.getByRole('dialog', { name: 'Стереть все записи раздела?' });
  await erase.click();
  await ask.getByRole('button', { name: 'Не сейчас' }).click();
  await expect(ask).toHaveCount(0);
  const rows = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.cycleDays.count()) + (await db.cycles.count());
    });
  expect(await rows()).toBeGreaterThan(0);

  await erase.click();
  await ask.getByRole('button', { name: 'Стереть', exact: true }).click();
  await expect(page.getByText('Пока нет ни одной отметки')).toBeVisible();
  expect(await rows()).toBe(0);
});
