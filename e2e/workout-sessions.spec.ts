import { test, expect, openApp, answerConfirm, collectErrors, TRAINING_A_ITEMS } from './fixtures';
import type { Page } from '@playwright/test';

// Занятие целиком (23.12.2026, канва design/workout-log): «Недавние» и карточка
// дня по занятиям, шторка занятия, имя шаблона в записи, памятка в форме,
// название шаблона своей шторкой, «‹ Шаблоны», свои виды, следующая на «Сегодня».

const SHEET = 'body > div.fixed.inset-0.z-50';
// Среда: в конце недели совет «отдых» уступает цели, и дата решала бы за тест.
const NOW = '2026-12-23T12:00:00';

type Rec = { id: string; date: string; type?: string; [k: string]: unknown };

/** Записи мимо формы — по порядку, с метками времени через минуту. */
async function seed(page: Page, rows: Rec[]) {
  await page.evaluate(async (list) => {
    const { db } = await import('/src/db/db.ts');
    await db.workouts.bulkPut(
      list.map((r, i) => {
        const at = new Date(Date.parse(`${r.date}T10:00:00`) + i * 60_000).toISOString();
        return {
          type: 'run', minutes: 30, distanceKm: null, effort: null, note: '', source: 'manual', groupId: null,
          createdAt: at, updatedAt: at, deletedAt: null, ...r,
        };
      }) as never,
    );
  }, rows);
}

async function seedTemplate(page: Page, name: string, note = '', items: object[] = TRAINING_A_ITEMS) {
  await page.evaluate(
    async (draft) => {
      const { addTemplate } = await import('/src/features/health/templateRepo.ts');
      await addTemplate(draft as never);
    },
    { name, note, items },
  );
}

const live = (page: Page, table: 'workouts' | 'workoutTemplates' | 'exerciseDefs') =>
  page.evaluate(async (name) => {
    const { db } = await import('/src/db/db.ts');
    return ((await db.table(name).toArray()) as Record<string, unknown>[]).filter((r) => !r.deletedAt);
  }, table);

const section = (page: Page, heading: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: heading, exact: true }) });

/** Занятие «Тренировка А» тремя видами. */
const sessionA = (date: string, extra: object = {}): Rec[] =>
  TRAINING_A_ITEMS.map((it, i) => ({ ...it, id: `${date}-${i}`, date, groupId: `g-${date}`, templateName: 'Тренировка А', ...extra }));

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
});

test('«Недавние» — по занятиям: имя шаблона или виды, общее время и км; по шесть, дальше «Показать ещё»', async ({ page }) => {
  await openApp(page, '/more/health');
  await seed(page, [
    ...sessionA('2026-12-19'),
    { id: 'g1', date: '2026-12-17', type: 'strength', minutes: 40, groupId: 'x', effort: 3, note: 'после отпуска' },
    { id: 'g2', date: '2026-12-17', type: 'boxing', minutes: 17, groupId: 'x', effort: 3, note: 'после отпуска' },
    { id: 'solo', date: '2026-12-15', minutes: 30, distanceKm: 5, note: 'в парке' },
    ...Array.from({ length: 15 }, (_, i) => ({ id: `old${i}`, date: `2026-11-${10 + i}`, type: 'walk' })),
  ]);
  const rows = section(page, 'Недавние').getByRole('button', { name: /декабря|ноября/ });
  await expect(rows).toHaveCount(6);
  await expect(rows.nth(0)).toContainText('Тренировка А');
  await expect(rows.nth(0)).toContainText(/сб, 19 декабря\s·\sБег, Силовая, Бокс/);
  await expect(rows.nth(0)).toContainText('1 ч 8 м');
  await expect(rows.nth(0)).toContainText('2 км');
  // Несколько видов без шаблона: виды — заголовком, в подписи без повторов.
  await expect(rows.nth(1)).toContainText('Силовая, Бокс');
  await expect(rows.nth(1)).toContainText(/чт, 17 декабря\s·\sтяжело\s·\sпосле отпуска57 мин/);
  await expect(rows.nth(2)).toContainText(/вт, 15 декабря\s·\s6:00/);
  await expect(rows.nth(2)).toContainText('в парке');

  // 18 занятий: 6 → 16 → все, и кнопки больше нет.
  const more = page.getByRole('button', { name: 'Показать ещё' });
  await more.click();
  await expect(rows).toHaveCount(16);
  await more.click();
  await expect(rows).toHaveCount(18);
  await expect(more).toHaveCount(0);

  // Одному виду без упражнений читать нечего — сразу правка.
  await rows.nth(2).click();
  await expect(page.locator(SHEET).getByRole('heading', { name: 'Тренировка', exact: true })).toBeVisible();
  await expect(page.locator(SHEET).locator('input[type="date"]')).toHaveValue('2026-12-15');
  await expect(page.getByTestId('workout-session')).toHaveCount(0);
});

test('занятие целиком: из карточки дня, упражнение — его история, карандаш — форма вида', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page, '/more/health');
  await seed(page, [
    ...sessionA('2026-12-19', { effort: 2, note: 'раньше' }),
    ...sessionA('2026-12-23', {
      effort: 3,
      note: 'после отпуска',
      live: { startedAt: '2026-12-23T07:00:00.000Z', endedAt: '2026-12-23T08:08:00.000Z', feelBefore: 4, feelAfter: 3, waterMl: 750, setsDone: 12, setsTotal: 12, notes: [] },
    }),
  ]);
  const day = section(page, 'Сегодня');
  // Виды остаются строками, занятие — над ними.
  await expect(day.getByRole('button', { name: /^(Бег|Силовая|Бокс)/ })).toHaveCount(3);
  const row = day.getByRole('button', { name: /^Тренировка А · 1 ч 8 мин/ });
  expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await row.click();

  const session = page.getByTestId('workout-session');
  await expect(session).toBeVisible();
  const sheet = page.locator(SHEET);
  await expect(sheet.getByRole('heading', { name: 'Тренировка А', exact: true })).toBeVisible();
  await expect(sheet.getByText(/^среда, 23 декабря · 1\sч\s8\sмин · тяжело$/)).toBeVisible();
  await expect(session.getByText(/^12\sмин · 2\sкм · 6:00 \/км$/)).toBeVisible();
  const pull = session.getByRole('button', { name: /^Приседания со штангой/ });
  await expect(pull).toContainText('4×6–8, +20–25 кг');
  await expect(pull).toContainText('Разминка 1×5–6');
  // Заметка общая у всех видов — один раз.
  await expect(session.getByText('после отпуска')).toHaveCount(1);
  await expect(session.getByText('Как шла тренировка')).toBeVisible();
  for (const b of await session.getByRole('button').all()) {
    const box = (await b.boundingBox())!;
    expect(Math.min(box.width, box.height), await b.innerText()).toBeGreaterThanOrEqual(44);
  }

  await pull.click();
  const history = page.getByTestId('exercise-history');
  await expect(history).toContainText('23 дек.');
  await expect(history).toContainText('19 дек.');
  await sheet.last().getByRole('button', { name: 'Закрыть' }).click();
  await expect(history).toHaveCount(0);

  await session.getByRole('button', { name: 'Изменить: Бокс' }).click();
  await expect(session).toHaveCount(0);
  await expect(sheet.getByRole('heading', { name: 'Тренировка', exact: true })).toBeVisible();
  await expect(page.getByTestId('workout-kind')).toHaveCount(1);
  await expect(page.getByTestId('workout-kind')).toContainText('Бокс');
  expect(errors).toEqual([]);
});

test('одиночный вид без шаблона — в карточке дня без строки занятия', async ({ page }) => {
  await openApp(page, '/more/health');
  await seed(page, [{ id: 'solo', date: '2026-12-23', type: 'kettlebell' }]);
  const day = section(page, 'Сегодня');
  await expect(day.getByRole('button', { name: /^Гири/ })).toHaveCount(1);
  await expect(day.getByRole('button', { name: /^Тренировка/ })).toHaveCount(0);
});

test('запись по шаблону помнит его имя на всех видах; правка вида имя не трогает', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedTemplate(page, 'Тренировка А');
  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.locator(SHEET)).toHaveCount(0);
  await expect.poll(async () => (await live(page, 'workouts')).map((w) => w.templateName)).toEqual(['Тренировка А', 'Тренировка А', 'Тренировка А']);

  await section(page, 'Сегодня').getByRole('button', { name: /^Бокс/ }).click();
  await page.getByRole('button', { name: 'Тяжело' }).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.locator(SHEET)).toHaveCount(0);
  await expect.poll(async () => (await live(page, 'workouts')).some((w) => w.effort === 3)).toBe(true);
  expect((await live(page, 'workouts')).map((w) => w.templateName)).toEqual(['Тренировка А', 'Тренировка А', 'Тренировка А']);

  // Обычная запись — без имени.
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect.poll(async () => (await live(page, 'workouts')).length).toBe(4);
  expect((await live(page, 'workouts')).filter((w) => w.templateName)).toHaveLength(3);
});

test('памятка шаблона видна в форме; длинная свёрнута до трёх строк и раскрывается', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedTemplate(page, 'Короткая', 'Запас 1–2 повтора');
  await seedTemplate(page, 'Длинная', Array.from({ length: 12 }, (_, i) => `Строка ${i + 1}`).join('\n'));
  const memo = page.getByTestId('template-memo');
  const full = memo.getByRole('button', { name: 'Показать целиком' });

  await page.getByRole('button', { name: 'По шаблону: Длинная' }).click();
  await expect(memo).toContainText('Строка 1');
  await expect(full).toBeVisible();
  // Свёрнутая: подпись, три строки и кнопка — виды остались на первом экране.
  await expect(page.getByTestId('workout-kind').first()).toBeInViewport();
  const folded = (await memo.boundingBox())!.height;
  await full.click();
  await expect(full).toHaveCount(0);
  // Переносы строк живы: двенадцать строк, а не одна в подбор.
  await expect.poll(async () => (await memo.boundingBox())!.height).toBeGreaterThan(folded + 100);
  // И обратно: раскрытая закрывала собой виды до конца записи (23.12.2026).
  await memo.getByRole('button', { name: 'Свернуть' }).click();
  await expect(full).toBeVisible();
  await expect.poll(async () => Math.abs((await memo.boundingBox())!.height - folded)).toBeLessThan(1);

  // Другой шаблон в той же форме — его памятка, короткой сворачиваться нечему.
  await page.locator(SHEET).getByRole('button', { name: 'Из шаблона' }).click();
  await page.locator(SHEET).last().getByRole('button', { name: /^Короткая/ }).click();
  await expect(memo).toContainText('Запас 1–2 повтора');
  await expect(memo).not.toContainText('Строка 1');
  await expect(full).toHaveCount(0);
});

test('«Сделать из этого набора шаблон»: своя шторка, дубликат имени не проходит, форма цела', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.type());
    void d.dismiss();
  });
  await openApp(page, '/more/health');
  await seedTemplate(page, 'Тренировка А');
  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await page.getByPlaceholder('Что делали, как самочувствие…').fill('не потерять');
  await page.getByRole('button', { name: 'Сделать из этого набора шаблон' }).click();
  const sheet = page.locator(SHEET).last();
  await expect(sheet.getByRole('heading', { name: 'Новый шаблон' })).toBeVisible();
  const name = sheet.getByRole('textbox', { name: 'Название' });
  const save = sheet.getByRole('button', { name: 'Сохранить шаблон' });
  const taken = sheet.getByText('Шаблон с таким названием уже есть');
  await expect(name).toHaveValue('Тренировка А');
  await expect(taken).toBeVisible();
  await expect(save).toBeDisabled();
  await name.fill('  тренировка а ');
  await expect(taken).toBeVisible();
  await expect(save).toBeDisabled();
  await name.fill('');
  await expect(taken).toHaveCount(0);
  await expect(save).toBeDisabled();
  await name.fill(' Тренировка В ');
  await save.click();

  await expect(page.getByText('Шаблон сохранён')).toBeVisible();
  await expect(page.locator(SHEET)).toHaveCount(1);
  await expect(page.locator(SHEET).getByRole('heading', { name: 'Тренировка А', exact: true })).toBeVisible();
  await expect(page.getByTestId('workout-kind')).toHaveCount(3);
  await expect(page.getByPlaceholder('Что делали, как самочувствие…')).toHaveValue('не потерять');
  const saved = await live(page, 'workoutTemplates');
  expect(saved.map((x) => x.name).sort()).toEqual(['Тренировка А', 'Тренировка В']);
  expect((saved.find((x) => x.name === 'Тренировка В')!.items as unknown[]).length).toBe(3);
  expect(dialogs).toEqual([]);
});

test('редактор шаблона: «‹ Шаблоны» — к списку, с правками — с вопросом', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedTemplate(page, 'Тренировка А');
  await page.getByTestId('day-templates').getByRole('button', { name: 'Шаблоны', exact: true }).click();
  const list = page.getByRole('heading', { name: 'Шаблоны тренировок' });
  const pen = page.getByRole('button', { name: 'Изменить шаблон «Тренировка А»' });
  const back = page.locator(SHEET).getByRole('button', { name: 'Назад: Шаблоны' });
  await expect(list).toBeVisible();
  await expect(back).toHaveCount(0);

  // Без правок — сразу.
  await pen.click();
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await back.click();
  await expect(list).toBeVisible();
  await expect(page.getByTestId('confirm-sheet')).toHaveCount(0);

  // С правкой: «Не сейчас» оставляет набранное, согласие — выходит к списку.
  await pen.click();
  const name = page.getByLabel('Название шаблона');
  await name.fill('Тренировка АА');
  await back.click();
  expect(await answerConfirm(page, false)).toContain('Закрыть без сохранения?');
  await expect(name).toHaveValue('Тренировка АА');
  await back.click();
  await answerConfirm(page, true);
  await expect(list).toBeVisible();
  expect((await live(page, 'workoutTemplates')).map((x) => x.name)).toEqual(['Тренировка А']);

  // Чужое имя редактор не принимает: две «Тренировки А» не отличить.
  await page.locator(SHEET).getByRole('button', { name: 'Новый шаблон' }).click();
  await name.fill(' тренировка а ');
  await expect(page.getByText('Шаблон с таким названием уже есть')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Сохранить/ })).toBeDisabled();
});

test('свой вид убирается из списка: записи с ним и выбранный в форме остаются', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.evaluate(async () => {
    const { addExerciseDef } = await import('/src/features/health/exerciseDefRepo.ts');
    await addExerciseDef('Йгоа');
    await addExerciseDef('Самбо');
  });
  await seed(page, [{ id: 'old', date: '2026-12-20', type: 'custom', customLabel: 'Йгоа' }]);
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  const kind = page.getByTestId('workout-kind');
  await kind.getByRole('button', { name: 'Йгоа', exact: true }).click();
  await kind.getByRole('button', { name: '+ Своё' }).click();
  const own = page.getByTestId('own-kinds');
  await expect(own.getByRole('listitem')).toHaveCount(2);
  const bin = own.getByRole('button', { name: 'Убрать вид «Йгоа»' });
  const box = (await bin.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);

  await bin.click();
  const asked = await answerConfirm(page, false);
  expect(asked).toContain('Убрать вид «Йгоа»?');
  expect(asked).toContain('Записи с ним останутся.');
  await expect(own.getByRole('listitem')).toHaveCount(2);
  await bin.click();
  await answerConfirm(page, true);
  await expect(own.getByRole('listitem')).toHaveText(['Самбо']);
  expect((await live(page, 'exerciseDefs')).map((d) => d.label)).toEqual(['Самбо']);
  // Выбранный в форме вид записывается как был; старая запись на месте.
  await expect(kind.getByRole('button', { name: 'Вид: Йгоа' })).toBeVisible();
  await kind.getByRole('button', { name: '+ Своё' }).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.locator(SHEET)).toHaveCount(0);
  await expect(section(page, 'Недавние').getByRole('button', { name: /^Йгоа/ })).toHaveCount(2);
  // Новая тренировка с убранного вида не начинается, хоть он и последний.
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await expect(kind.getByRole('button', { name: 'Бег', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(kind.getByText('Йгоа')).toHaveCount(0);
});

test('«Сегодня»: следующая по шаблону — та, что давно не делали; тап открывает её форму', async ({ page }) => {
  await openApp(page, '/');
  await seedTemplate(page, 'Тренировка А');
  await seedTemplate(page, 'Тренировка Б');
  await seed(page, [
    { id: 'b', date: '2026-12-19', templateName: 'Тренировка Б' },
    { id: 'a', date: '2026-12-21', templateName: 'Тренировка А' },
  ]);
  const line = page.getByTestId('sport-today');
  await expect(line).toContainText('Сегодня — тренировка');
  const next = line.getByRole('button', { name: /^Тренировка Б/ });
  await expect(next).toContainText('Следующая по шаблону');
  expect((await next.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(line.getByRole('button', { name: 'Отметить' })).toBeVisible();
  await next.click();
  const sheet = page.locator(SHEET);
  await expect(sheet.getByRole('heading', { name: 'Тренировка Б', exact: true })).toBeVisible();
  await expect(sheet.locator('input[type="date"]')).toHaveValue('2026-12-23');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  // Записано — совет сменился, строка ушла.
  await expect(line).toContainText('Сегодня уже была');
  await expect(line.getByText('Следующая по шаблону')).toHaveCount(0);
});
