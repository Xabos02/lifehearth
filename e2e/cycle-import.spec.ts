import { test, expect, openApp } from './fixtures';

// Перенос истории цикла из файла. Несуществующая дата на краю файла роняла
// предпросмотр в экран ошибки, а в середине обрывала перенос и ломала пересчёт
// циклов насовсем; будущие дни закрывали текущий цикл и сбивали прогноз.
test('перенос из файла: «30 февраля» и будущие дни пропущены, а старый «30 февраля» в базе не мешает', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-13T12:00:00'));
  await openApp(page, '/more/cycle/settings');
  // Так база выглядит у тех, кто перенёс такой файл раньше.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { ensureCycleSetup } = await import('/src/lib/cycle/cycleRepo.ts');
    await ensureCycleSetup();
    const ts = '2026-06-01T00:00:00.000Z';
    await db.cycleDays.put({ date: '2026-02-30', bleeding: 'heavy', isBleedingDay: 1, symptomKeys: [], createdAt: ts, updatedAt: ts, source: 'user' } as never);
  });
  const file = (rows: string[]) => ({ name: 'cycle.csv', mimeType: 'text/csv', buffer: Buffer.from(['date,flow', ...rows].join('\n')) });
  const input = page.locator('input[type="file"]');

  await input.setInputFiles(file(['2026-12-20,Medium']));
  await expect(page.getByText('Переносить нечего: отмеченные дни ещё не наступили.')).toBeVisible();

  await input.setInputFiles(file(['2026-02-30,Heavy', '2026-10-18,Medium', '2026-11-15,Medium', '2026-12-20,Medium', '2026-13-01,Light']));
  await expect(page.getByText('с 18 октября по 15 ноября')).toBeVisible();
  await expect(page.getByText('Пропущено строк: 3 (без даты: 2) (ещё не наступили: 1)')).toBeVisible();
  await page.getByRole('button', { name: 'Перенести 2' }).click();
  await expect(page.getByText('Перенесено дней: 2. Прогноз пересчитан.')).toBeVisible();

  const state = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return { days: (await db.cycleDays.toArray()).map((d) => d.date), cycles: (await db.cycles.toArray()).map((c) => [c.startDate, c.lengthDays]) };
  });
  // Сам старый день не удаляем — просто не считаем.
  expect(state.days).toEqual(['2026-02-30', '2026-10-18', '2026-11-15']);
  expect(state.cycles).toEqual([['2026-10-18', 28], ['2026-11-15', undefined]]);
  await page.goto('/more/cycle');
  await expect(page.getByText('День цикла', { exact: true }).locator('..')).toContainText('29');
});

test('перенос из файла: ни одной даты не прочиталось — так и сказано', async ({ page }) => {
  await openApp(page, '/more/cycle/settings');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'cycle.csv', mimeType: 'text/csv', buffer: Buffer.from('date,flow\nв марте,Medium\nпотом,Light'),
  });
  await expect(page.getByText('Даты в файле не прочитались. Нужен вид «2026-12-25» или «25.12.2026».')).toBeVisible();
});
