import type { Page } from '@playwright/test';
import { collectErrors, expect, openApp, test } from './fixtures';
import { addDaysKey } from '../src/lib/dates';

// Силы рядом со сном, тренировками и днями цикла. Арифметику и границу «шесть
// дней — молчим, семь — показываем» держат юниты (energy.test, habitsByCycle.test);
// здесь — что числа доходят до экранов из настоящих дневников и что про цикл
// снаружи раздела нет ни слова, даже когда его переключатель включён.

const TODAY = '2026-07-25';
const day = (ago: number) => addDaysKey(TODAY, -ago);
const NB = '\u00A0';

/** Пятнадцать дней через один: тренировка и короткий сон — в чётные, силы 2; в
 *  нечётные сон 8 часов и силы 4. Сдвиг на день поменял бы числа местами.
 *  Вчерашняя тренировка удалена: попади она в счёт, числа о тренировках изменились бы.
 *  older — ещё такие же нечётные дни, без тренировки, столько дней назад. */
async function seedDays(page: Page, { nights = 15, older = [] }: { nights?: number; older?: number[] } = {}) {
  const days = [
    ...Array.from({ length: 15 }, (_, i) => ({ date: day(i), even: i % 2 === 0, gone: i === 1, slept: i < nights })),
    ...older.map((ago) => ({ date: day(ago), even: false, gone: false, slept: true })),
  ];
  await page.evaluate(async (days) => {
    const { db } = await import('/src/db/db.ts');
    const { logMeasure } = await import('/src/features/health/measures.ts');
    const { addWorkout } = await import('/src/features/health/workoutRepo.ts');
    const now = new Date().toISOString();
    await db.energyLogs.bulkPut(
      days.map(({ date, even }) => ({ id: `en-${date}`, createdAt: now, updatedAt: now, deletedAt: null, date, level: even ? 2 : 4 }) as never),
    );
    for (const { date, even, gone, slept } of days) {
      if (slept) await logMeasure('sleep', date, even ? 6.5 : 8);
      if (even || gone) {
        const w = await addWorkout({
          date, type: 'strength', minutes: 40, distanceKm: null, effort: null, note: '', source: 'manual',
          groupId: null, customLabel: null, customColor: null,
          live: { startedAt: now, endedAt: now, feelBefore: 3, feelAfter: 4, setsDone: 1, setsTotal: 1 },
        } as never);
        if (gone) await db.workouts.update(w.id, { deletedAt: now });
      }
    }
  }, days);
}

/** Три менструации по пять дней через 28 — два завершённых цикла, и силы на
 *  каждый день: 2 в менструацию, 4 в остальные. Перед ними «65 дней»: одну
 *  менструацию не отметили, и раздел такой цикл не учитывает. */
async function seedCycles(page: Page) {
  const starts = [day(131), day(66), day(38), day(10)];
  const period = starts.flatMap((s) => [0, 1, 2, 3, 4].map((i) => addDaysKey(s, i)));
  const marks = Array.from({ length: 132 }, (_, i) => day(i)).map((date) => ({ date, level: period.includes(date) ? 2 : 4 }));
  await page.evaluate(
    async ({ period, marks }) => {
      const { db } = await import('/src/db/db.ts');
      const repo = await import('/src/lib/cycle/cycleRepo.ts');
      const ts = new Date().toISOString();
      await repo.ensureCycleSetup();
      await db.energyLogs.clear();
      await db.energyLogs.bulkPut(
        marks.map((m) => ({ id: `en-${m.date}`, createdAt: ts, updatedAt: ts, deletedAt: null, ...m }) as never),
      );
      await db.cycleDays.bulkPut(
        period.map((date) => ({
          date, bleeding: 'medium' as const, isBleedingDay: 1 as const, symptomKeys: [],
          createdAt: ts, updatedAt: ts, source: 'user' as const,
        })),
      );
      await repo.rebuildCycles();
    },
    { period, marks },
  );
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00`));
});

for (const [name, path] of [['«Энергии»', '/more/energy'], ['«Статистике»', '/stats']]) {
  test(`сон и тренировки рядом с силами в ${name}: числа и сколько дней за ними`, async ({ page }) => {
    const errors = collectErrors(page);
    await openApp(page, path);
    // Окно — 90 дней вместе с сегодняшним: день 89 назад входит, день 90 — уже нет.
    await seedDays(page, { older: [89, 90] });
    await page.goto(path);

    const block = page.getByTestId('energy-pairs');
    await expect(block.locator('.text-sm')).toHaveText([
      `После сна от 7${NB}часов4,0 (8 дн.)`,
      `После сна меньше 7${NB}часов2,0 (8 дн.)`,
      'На следующий день после тренировки4,0 (7 дн.)',
      'Без тренировки накануне2,0 (7 дн.)',
      'Самочувствие до тренировки3,0 (8 дн.)',
      'Самочувствие после тренировки4,0 (8 дн.)',
    ]);
    expect(errors).toEqual([]);
  });
}

test('шесть длинных ночей — строки про сон нет, остальные на месте', async ({ page }) => {
  await openApp(page, '/more/energy');
  await seedDays(page, { nights: 13 });
  await page.goto('/more/energy');
  await expect(page.getByText('Самочувствие до тренировки', { exact: true })).toBeVisible();
  await expect(page.getByText(/После сна/)).toHaveCount(0);
});

test('выключенный раздел «Здоровье» молчит и в «Энергии»', async ({ page }) => {
  await openApp(page, '/more/energy', { navConfig: { bottom: ['home', 'tasks'], hidden: ['health'] } });
  await seedDays(page);
  await page.goto('/more/energy');
  await expect(page.getByText('4 недели', { exact: true })).toBeVisible();
  await expect(page.getByTestId('energy-pairs')).toHaveCount(0);
});

test('силы по дням цикла — после переключателя и только внутри раздела, за его кодом', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page, '/more/cycle');
  await seedDays(page);
  await seedCycles(page);

  await page.goto('/more/cycle');
  await expect(page.getByRole('heading', { name: 'Статистика', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Силы по циклу', exact: true })).toHaveCount(0);

  await page.goto('/more/cycle/settings');
  const toggle = page.getByRole('switch', { name: /^Силы по дням цикла/ });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  await page.goto('/more/cycle');
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Силы по циклу', exact: true }) });
  await expect(card.locator('.card > div')).toHaveText([
    'Дни менструации2,0 (10 дн.)',
    'Перед менструацией4,0 (10 дн.)',
    'Остальные дни4,0 (36 дн.)',
  ]);
  await expect(card).toContainText('за 2 завершённых цикла');

  // Снаружи раздела — ни слова, хотя переключатель включён.
  for (const path of ['/more/energy', '/stats']) {
    await page.goto(path);
    await expect(page.getByTestId('energy-pairs')).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/цикл|менструац|женск/i);
  }

  // Код закрывает и эту карточку.
  await page.evaluate(async () => {
    const { hashPin } = await import('/src/lib/crypto.ts');
    const { updateCycleSettings } = await import('/src/lib/cycle/cycleRepo.ts');
    await updateCycleSettings({ lock: 'pin', pin: await hashPin('1234') });
  });
  await page.goto('/more/cycle');
  await expect(page.getByText('Раздел закрыт', { exact: true })).toBeVisible();
  await expect(page.getByText('Силы по циклу', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});
