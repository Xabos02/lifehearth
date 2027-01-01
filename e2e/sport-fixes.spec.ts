import { test, expect, openApp, answerConfirm, TRAINING_A_ITEMS } from './fixtures';
import type { Page } from '@playwright/test';

// Поиск ошибок 23.12.2026: занятие — одна тренировка и в сводках, и при правке;
// набранное и импортированное не пропадает и не портится молча.

const SHEET = 'body > div.fixed.inset-0.z-50';

type Row = Record<string, unknown>;

const rows = (page: Page, table: 'workouts' | 'workoutTemplates' | 'exerciseDefs') =>
  page.evaluate(async (name) => {
    const { db } = await import('/src/db/db.ts');
    return ((await db.table(name).toArray()) as Row[])
      .filter((r) => !r.deletedAt)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }, table);

/** «Тренировка А» за день: три записи одного занятия, ход живой — в первой. */
async function seedSession(page: Page, date: string, extra: Row = {}) {
  await page.evaluate(
    async ({ items, date, extra }) => {
      const { addWorkoutSession } = await import('/src/features/health/workoutRepo.ts');
      const live = {
        startedAt: `${date}T07:00:00.000Z`, endedAt: `${date}T08:08:00.000Z`, setsDone: 12, setsTotal: 12,
        notes: [{ at: 270_000, text: 'Носок натирает', where: 'Дорожка' }],
      };
      await addWorkoutSession(
        items.map((it, i) => ({ ...it, date, effort: 3, note: 'после отпуска', source: 'manual', groupId: null, templateName: 'Тренировка А', ...extra, ...(i === 0 ? { live } : {}) })) as never,
      );
    },
    { items: TRAINING_A_ITEMS, date, extra },
  );
}

const seedTemplate = (page: Page, note = '') =>
  page.evaluate(
    async (draft) => {
      const { addTemplate } = await import('/src/features/health/templateRepo.ts');
      return (await addTemplate(draft as never)).id;
    },
    { name: 'Тренировка А', note, items: TRAINING_A_ITEMS },
  );

const importCsv = (page: Page, ...lines: string[]) =>
  page.getByTestId('workout-csv').setInputFiles({ name: 'своя.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) });

const save = (page: Page) => page.getByRole('button', { name: 'Сохранить', exact: true }).click();

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T12:00:00'));
});

test('импорт: «1:30» по файлу не понять — один вопрос; «Теннис» остаётся теннисом', async ({ page }) => {
  await openApp(page, '/more/health');
  const file = ['Дата;Вид;Длительность', '14.12.2026;Теннис;1:30', '16.12.2026;Бег;1:00'];
  await importCsv(page, ...file);
  const ask = page.getByTestId('confirm-sheet');
  await expect(ask).toHaveAttribute('aria-label', '«1:30» в колонке «Длительность» — это сколько?');
  await expect(ask.getByRole('button', { name: /^1\sмин 30\sсек$/ })).toBeVisible();
  // Закрыли мимо — не угадываем: импорта нет.
  await page.locator(SHEET).last().getByRole('button', { name: 'Закрыть' }).click();
  await expect(ask).toBeHidden();
  expect(await rows(page, 'workouts')).toEqual([]);

  await importCsv(page, ...file);
  await ask.getByRole('button', { name: /^1\sч 30\sмин$/ }).click();
  await expect(ask).toHaveAttribute('aria-label', /новых: 2/);
  await answerConfirm(page, true);
  await expect(page.getByText('Добавлено: 2 тренировки')).toBeVisible();
  // По дате: часы теста стоят, и createdAt у пачки одинаковый.
  const added = (await rows(page, 'workouts')).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  expect(added.map((w) => [w.type, w.customLabel, w.minutes])).toEqual([['custom', 'Теннис', 90], ['run', null, 60]]);
  await expect(page.getByRole('button', { name: /^Теннис/ }).first()).toBeVisible();
  expect((await rows(page, 'exerciseDefs')).map((d) => d.label)).toEqual(['Теннис']);

  await page.getByRole('button', { name: 'Вернуть' }).click();
  await expect.poll(async () => [(await rows(page, 'workouts')).length, (await rows(page, 'exerciseDefs')).length]).toEqual([0, 0]);
});

test('«Сегодня» и «Последняя» — занятие целиком, а не последний его вид', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedSession(page, '2026-12-21');
  await expect(page.getByTestId('sport-status')).toContainText('Последняя — позавчера, Тренировка А · 1 ч 8 мин');
  await page.goto('/');
  await expect(page.getByTestId('sport-today')).toContainText('позавчера · Тренировка А · 1 ч 8 мин');
  // Сегодняшняя, без шаблона — видами. Минуты видны целиком и на узком экране.
  await seedSession(page, '2026-12-23', { templateName: undefined });
  await page.setViewportSize({ width: 320, height: 660 });
  const line = page.getByTestId('sport-today').getByText('бег 2 км, силовая, бокс · 1 ч 8 мин');
  await expect(line).toBeVisible();
  expect(await line.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
});

test('заметки живой — из любого вида; заметка и «как прошло» — на всё занятие; удалён первый вид — остаются', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedSession(page, '2026-12-23');
  const day = page.locator('section', { has: page.getByRole('heading', { name: 'Сегодня', exact: true }) });
  const sheet = page.locator(SHEET);
  await day.getByRole('button', { name: /^Бокс/ }).click();
  await expect(sheet.getByText('Носок натирает')).toBeVisible();
  await sheet.getByPlaceholder('Что делали, как самочувствие…').fill('легко зашло');
  await sheet.getByRole('button', { name: 'Легко', exact: true }).click();
  await save(page);
  await expect(sheet).toHaveCount(0);
  expect((await rows(page, 'workouts')).map((w) => [w.type, w.note, w.effort])).toEqual([
    ['run', 'легко зашло', 1], ['strength', 'легко зашло', 1], ['boxing', 'легко зашло', 1],
  ]);

  await day.getByRole('button', { name: /^Бег/ }).click();
  await sheet.getByRole('button', { name: 'Удалить' }).click();
  const ask = page.getByTestId('confirm-sheet');
  await expect(ask).toHaveAttribute('aria-label', 'Удалить тренировку?');
  await ask.getByRole('button').first().click();
  await expect(ask).toHaveAttribute('aria-label', 'Удалить всё занятие?');
  await ask.getByRole('button', { name: 'Только этот вид' }).click();
  await expect(sheet).toHaveCount(0);
  await day.getByRole('button', { name: /^Бокс/ }).click();
  await expect(sheet.getByText('Носок натирает')).toBeVisible();
});

test('упражнение с числами без названия: ни запись, ни старт, ни шаблон его не теряют', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  const sheet = page.locator(SHEET);
  await sheet.getByRole('button', { name: 'Упражнение', exact: true }).click();
  await sheet.getByLabel('Подходы').fill('4');
  const name = sheet.getByRole('textbox', { name: 'Название упражнения' });
  const hint = sheet.getByText('Впишите название упражнения');
  await expect(hint).toHaveCount(0);
  for (const button of ['Сохранить', 'Начать тренировку', 'Сделать из этого набора шаблон']) {
    await sheet.getByLabel('Подходы').focus();
    await sheet.getByRole('button', { name: button, exact: true }).click();
    await expect(hint).toBeVisible();
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator(SHEET)).toHaveCount(1);
  }
  expect(await rows(page, 'workouts')).toEqual([]);
  await name.fill('Присед');
  await expect(hint).toHaveCount(0);
  // Совсем пустая строка — не ошибка: отбрасывается, как раньше.
  await sheet.getByRole('button', { name: 'Упражнение', exact: true }).click();
  await save(page);
  await expect(sheet).toHaveCount(0);
  expect((await rows(page, 'workouts'))[0].exercises).toEqual([{ name: 'Присед', sets: 4, reps: null }]);
});

test('упражнение подсказкой: диапазон — ещё план, число — факт; в шаблоне метки нет', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.evaluate(async () => {
    const { addWorkout } = await import('/src/features/health/workoutRepo.ts');
    await addWorkout({
      date: '2026-12-21', type: 'strength', minutes: 45, distanceKm: null, effort: null, note: '', source: 'manual', groupId: null, customLabel: null, customColor: null,
      exercises: [
        { name: 'Подтягивания', sets: 4, reps: 6, repsTo: 8 },
        { name: 'Брусья', sets: 4, reps: 8, weight: '+20–25 кг' },
        { name: 'Отжимания', sets: 3, reps: 15 },
      ],
    });
  });
  const sheet = page.locator(SHEET);
  const add = async () => {
    for (const name of ['Подтягивания', 'Брусья', 'Отжимания']) {
      await sheet.getByRole('button', { name: 'Упражнение', exact: true }).click();
      await sheet.last().getByRole('button', { name, exact: true }).click();
      await expect(sheet).toHaveCount(1);
    }
  };
  const plans = (r: Row) => ((r.items as Row[] | undefined)?.[0].exercises ?? r.exercises) as Row[];
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await add();
  // Поправленное — уже факт.
  await sheet.getByTestId('exercise-row').filter({ hasText: 'Брусья' }).click();
  await sheet.getByRole('textbox', { name: 'Вес' }).fill('+22,5 кг');
  await save(page);
  await expect(sheet).toHaveCount(0);
  const saved = (await rows(page, 'workouts')).find((w) => w.date === '2026-12-23')!;
  expect(plans(saved).map((e) => [e.name, e.plan])).toEqual([['Подтягивания', true], ['Брусья', undefined], ['Отжимания', undefined]]);

  await page.getByTestId('day-templates').getByRole('button', { name: 'Шаблоны', exact: true }).click();
  await page.getByRole('button', { name: 'Новый шаблон' }).click();
  await page.getByLabel('Название шаблона').fill('А');
  await add();
  await page.getByRole('button', { name: 'Сохранить шаблон' }).click();
  await expect.poll(async () => (await rows(page, 'workoutTemplates')).length).toBe(1);
  expect(plans((await rows(page, 'workoutTemplates'))[0]).map((e) => [e.name, 'plan' in e])).toEqual([['Подтягивания', false], ['Брусья', false], ['Отжимания', false]]);
});

test('отдых числом без единицы — подсказка, но сохраняется', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  const sheet = page.locator(SHEET);
  await sheet.getByRole('button', { name: 'Упражнение', exact: true }).click();
  await sheet.getByRole('textbox', { name: 'Название упражнения' }).fill('Присед');
  await sheet.getByRole('button', { name: /^Подробнее/ }).click();
  const rest = sheet.getByRole('textbox', { name: 'Отдых' });
  const hint = sheet.getByText('Добавьте „сек“ или „мин“, тогда включится таймер отдыха.');
  for (const [text, shown] of [['90', 1], ['90 сек', 0], ['2 мин', 0], ['60–90', 1], ['', 0], ['2', 1]] as const) {
    await rest.fill(text);
    await expect(hint).toHaveCount(shown);
  }
  await expect(rest).toHaveAccessibleDescription(/таймер отдыха/);
  await save(page);
  await expect(sheet).toHaveCount(0);
  expect(((await rows(page, 'workouts'))[0].exercises as Row[])[0].rest).toBe('2');
});

test('длинное название своего вида — чип в пределах экрана, имя для читалки целиком', async ({ page }) => {
  const long = 'Функциональный тренинг с гирями и канатом';
  await openApp(page, '/more/health');
  await page.evaluate(async (label) => {
    const { addExerciseDef } = await import('/src/features/health/exerciseDefRepo.ts');
    await addExerciseDef(label);
  }, long);
  await page.setViewportSize({ width: 320, height: 660 });
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  const kind = page.getByTestId('workout-kind');
  const chip = kind.getByRole('button', { name: long, exact: true });
  await chip.scrollIntoViewIfNeeded();
  const [c, k] = [(await chip.boundingBox())!, (await kind.boundingBox())!];
  expect(c.x + c.width).toBeLessThanOrEqual(k.x + k.width - 12);
  expect(await page.locator(SHEET).evaluate((el) => [...el.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > innerWidth + 1).length)).toBe(0);
  // Зона касания обрезкой не срезана: тап выше края чипа попадает в него.
  expect(await chip.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom + 4));
  })).toBe(true);
});

test('шаблон удалили на другом устройстве, пока его правят, — сохраняется как новый', async ({ page }) => {
  await openApp(page, '/more/health');
  const id = await seedTemplate(page);
  await page.getByTestId('day-templates').getByRole('button', { name: 'Шаблоны', exact: true }).click();
  await page.getByRole('button', { name: 'Изменить шаблон «Тренировка А»' }).click();
  await page.getByLabel('Название шаблона').fill('Тренировка АА');
  await page.evaluate(async (tid) => {
    const { removeTemplate } = await import('/src/features/health/templateRepo.ts');
    await removeTemplate(tid);
  }, id);
  await save(page);
  await expect(page.getByText('Шаблон удалили на другом устройстве — сохранён как новый')).toBeVisible();
  const saved = await rows(page, 'workoutTemplates');
  expect(saved.map((x) => [x.name, (x.items as unknown[]).length])).toEqual([['Тренировка АА', 3]]);
  expect(saved[0].id).not.toBe(id);
});

// Вид заводится сразу, по «Добавить», а форму потом бросают: опечатка
// оставалась чипом во всех формах, хотя человек её отменил.
test('свой вид, заведённый в брошенной форме, уходит вместе с ней; сохранённый — остаётся', async ({ page }) => {
  await openApp(page, '/more/health');
  const addKind = async (name: string) => {
    const kind = page.getByTestId('workout-kind').last();
    await kind.getByRole('button', { name: '+ Своё', exact: true }).click();
    await kind.getByPlaceholder('Название вида').fill(name);
    await kind.getByRole('button', { name: 'Добавить', exact: true }).click();
    await expect(kind.getByRole('button', { name: `Вид: ${name}` })).toBeVisible();
  };
  const labels = async () => (await rows(page, 'exerciseDefs')).map((d) => d.label);
  const sheet = page.locator(SHEET);

  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await addKind('Йгоа');
  await sheet.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await answerConfirm(page, 'Закрыть без сохранения');
  await expect(sheet).toHaveCount(0);
  await expect.poll(labels).toEqual([]);

  // Редактор шаблона — та же форма вида, выход — «‹ Шаблоны».
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await page.getByRole('button', { name: 'Из шаблона' }).click();
  await page.getByRole('button', { name: 'Новый шаблон', exact: true }).click();
  await page.getByRole('button', { name: 'Вид: Силовая' }).click();
  await addKind('Самбоо');
  await page.getByRole('button', { name: 'Назад: Шаблоны' }).click();
  await answerConfirm(page, 'Закрыть без сохранения');
  await expect.poll(labels).toEqual([]);
  await sheet.last().getByRole('button', { name: 'Закрыть', exact: true }).click();
  await expect(sheet).toHaveCount(1);

  await addKind('Йога');
  await save(page);
  await expect(sheet).toHaveCount(0);
  // Вторая брошенная форма заведённое раньше не трогает.
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await addKind('Йога');
  await sheet.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  expect(await labels()).toEqual(['Йога']);
});
