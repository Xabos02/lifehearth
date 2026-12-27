import { test, expect, openApp, answerConfirm } from './fixtures';
import type { Page } from '@playwright/test';

// «Обучение»: то, что юнитом модели (lib/learningPace.test.ts) не поймать, —
// экраны и провод от шита плана до базы. Находки сквозного прогона 17.09:
// экран удалённого материала оставался открытым; на карточке без срока
// прогресс стоял дважды; отметка плана без оценок обнуляла прогресс; план
// «3 + 5» у материала в процентах ставил шкалу из восьми. И правило, которое
// первая починка нарушила: действие с планом не меняет то, что человек ввёл
// руками и что к действию не относится, — цель после отметки, прогресс после
// правки плана.
//
// Срок есть только у теста «финиша», и часы там прибиты (page.clock до
// openApp): остальные проверки от сегодняшней даты не зависят.

const NOW = '2026-09-01T09:00:00.000Z';
const row = (id: string) => ({ id, createdAt: NOW, updatedAt: NOW, deletedAt: null });
const material = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  ...row(id),
  title,
  author: '',
  kind: 'book',
  status: 'inProgress',
  goalId: null,
  progressUnit: 'pages',
  progressTarget: 340,
  progressCurrent: 40,
  notes: '',
  startedAt: NOW,
  finishedAt: null,
  ...extra,
});

const part = (itemId: string, id: string, title: string, i: number, extra: Record<string, unknown> = {}) => ({
  ...row(id), itemId, title, section: '', estimate: 0, doneAt: null, sortOrder: i, ...extra,
});

async function seed(page: Page, items: unknown[], parts: unknown[] = [], logs: unknown[] = []) {
  await page.evaluate(
    async ({ items, parts, logs }) => {
      const { db } = await import('/src/db/db.ts');
      await db.learningItems.bulkPut(items as never[]);
      await db.learningParts.bulkPut(parts as never[]);
      await db.learningLogs.bulkPut(logs as never[]);
    },
    { items, parts, logs },
  );
}

const progressOf = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const { db } = await import('/src/db/db.ts');
    const item = (await db.learningItems.get(id))!;
    return { target: item.progressTarget, current: item.progressCurrent };
  }, id);

test('удалённый материал закрывает свой экран и возвращает к списку', async ({ page }) => {
  await openApp(page, '/more/learning');
  await seed(page, [material('l-del', 'Удаляемая книга')]);
  await page.goto('/more/learning/l-del');
  await expect(page.getByRole('heading', { name: 'Удаляемая книга', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Изменить материал', exact: true }).click();
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await answerConfirm(page, true);

  await expect(page).toHaveURL((url) => url.pathname === '/more/learning');
  await expect(page.getByRole('heading', { name: 'Обучение', exact: true })).toBeVisible();
  await expect(page.getByText('Удаляемая книга', { exact: true })).toHaveCount(0);
});

test('на карточке без срока прогресс виден один раз', async ({ page }) => {
  await openApp(page, '/more/learning');
  await seed(page, [material('l-card', 'Книга без срока')]);
  await page.goto('/more/learning');
  await expect(page.getByText('Книга без срока', { exact: true })).toBeVisible();
  // Было «стр. 40 из 340» слева и справа; слева теперь «Без срока», как на
  // артборде design/learning/List.
  await expect(page.getByText('стр. 40 из 340', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Без срока', { exact: true })).toBeVisible();
});

test('отметка плана без оценок двигает прогресс, а не обнуляет его', async ({ page }) => {
  await openApp(page, '/more/learning');
  const chapter = (id: string, title: string, i: number) => ({
    ...row(id), itemId: 'l-plan', title, section: '', estimate: 0, doneAt: null, sortOrder: i,
  });
  await seed(
    page,
    [material('l-plan', 'Книга с главами')],
    [chapter('c1', 'Глава 1', 0), chapter('c2', 'Глава 2', 1), chapter('c3', 'Глава 3', 2)],
  );
  await page.goto('/more/learning/l-plan');
  await page.getByRole('button', { name: 'Глава 1', exact: true }).click();
  // Одна глава из трёх — треть от 340 страниц; было 0.
  await expect.poll(() => progressOf(page, 'l-plan')).toEqual({ target: 340, current: 113 });
});

test('план с оценками у материала в процентах оставляет шкалу 100', async ({ page }) => {
  await openApp(page, '/more/learning');
  await seed(page, [
    material('l-pct', 'Английский', { kind: 'language', progressUnit: 'percent', progressTarget: 100, progressCurrent: 20 }),
  ]);
  await page.goto('/more/learning/l-pct');
  await page.getByRole('button', { name: 'Составить план', exact: true }).click();
  await page.getByRole('textbox').fill('Тема А — 3\nТема Б — 5');
  await page.getByRole('button', { name: 'Сохранить план', exact: true }).click();
  // Шит закрывается после записи в базу — читаем итог самого сохранения. Опрос
  // здесь не годится: засеянные {100, 20} совпали бы с ответом ещё до записи.
  // Прогресс засеян не нулём: в плане ещё ничего не закрыто, и 20%, отмеченные
  // руками, сохранение плана не обнуляет — с нулём этого было бы не отличить.
  await expect(page.getByRole('textbox')).toHaveCount(0);
  expect(await progressOf(page, 'l-pct')).toEqual({ target: 100, current: 20 });

  // Оценка у процентов — вес части, а не проценты: «3 %» в строке соврало бы.
  const first = page.getByRole('button', { name: /^Тема А/ });
  await expect(first).toHaveText('Тема А3');
  await first.click();
  // Часть весом 3 из 8 — 38%; было: шкала 8 и «3%».
  await expect.poll(() => progressOf(page, 'l-pct')).toEqual({ target: 100, current: 38 });
});

test('отметка части не сбрасывает цель, поправленную руками после плана', async ({ page }) => {
  await openApp(page, '/more/learning');
  // Курс на 350 ч, в плане пока три дисциплины на 16,7 ч: цель 350 человек
  // вернул руками после сохранения плана.
  await seed(
    page,
    [material('l-hours', 'Курс в часах', { kind: 'course', progressUnit: 'hours', progressTarget: 350, progressCurrent: 0 })],
    [
      part('l-hours', 'd1', 'Дисциплина 1', 0, { estimate: 5.4 }),
      part('l-hours', 'd2', 'Дисциплина 2', 1, { estimate: 7.1 }),
      part('l-hours', 'd3', 'Дисциплина 3', 2, { estimate: 4.2 }),
    ],
  );
  await page.goto('/more/learning/l-hours');
  const first = page.getByRole('button', { name: /^Дисциплина 1/ });
  // Число и единица — через неразрывный пробел (§7.5). toHaveText приводит
  // пробелы к обычным и разницы не видит — сверяем сырой текст.
  await expect(first).toBeVisible();
  expect(await first.textContent()).toBe('Дисциплина 15,4\u00A0ч');
  await first.click();
  // Отметка двигает прогресс, цель остаётся 350; было {16,7; 5,4}.
  await expect.poll(() => progressOf(page, 'l-hours')).toEqual({ target: 350, current: 5.4 });
});

test('правка плана не откатывает прогресс, добавленный после отметки', async ({ page }) => {
  await openApp(page, '/more/learning');
  // Книга 340 стр., закрыта глава 1 из 3 (это 113), степпером дочитано до 163.
  await seed(
    page,
    [material('l-edit', 'Книга с главами', { progressCurrent: 163 })],
    [
      part('l-edit', 'e1', 'Глава 1', 0, { doneAt: '2026-09-20' }),
      part('l-edit', 'e2', 'Глава 2', 1),
      part('l-edit', 'e3', 'Глава 3', 2),
    ],
  );
  await page.goto('/more/learning/l-edit');
  await page.getByRole('button', { name: 'Изменить план', exact: true }).click();
  await page.getByRole('textbox').fill('Глава 1\nГлава 2. Основы\nГлава 3');
  await page.getByRole('button', { name: 'Сохранить план', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Глава 2. Основы', exact: true })).toBeVisible();
  // Переименование к прогрессу не относится: 163 остаются; было 113. Засеянное
  // совпадает с ответом, поэтому читаем после закрытия шита, а не опросом.
  await expect(page.getByRole('textbox')).toHaveCount(0);
  expect(await progressOf(page, 'l-edit')).toEqual({ target: 340, current: 163 });
});

test('проценты, испорченные старым планом, чинятся при открытии', async ({ page }) => {
  await openApp(page, '/more/learning');
  // Старый план «3 + 5» ставил материалу в процентах цель 8: карточка
  // показывала «3%» при полосе на 37,5%. Та же доля на шкале 100 — 38%.
  const broken = { kind: 'language', progressUnit: 'percent', progressTarget: 8, progressCurrent: 3 };
  await seed(page, [material('l-old', 'Испанский', broken)]);
  await page.goto('/more/learning');
  await expect.poll(() => progressOf(page, 'l-old')).toEqual({ target: 100, current: 38 });
  await expect(page.getByText('38%', { exact: true }).first()).toBeVisible();

  // Экран материала, открытый напрямую (перезагрузка на нём, тихое
  // обновление), чинит так же — список мог и не открываться.
  await seed(page, [material('l-old2', 'Итальянский', broken)]);
  await page.goto('/more/learning/l-old2');
  await expect(page.getByRole('heading', { name: 'Итальянский', exact: true })).toBeVisible();
  await expect.poll(() => progressOf(page, 'l-old2')).toEqual({ target: 100, current: 38 });
});

test('«финиш» считает темп в единицах материала, а не в часах занятий', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-24T10:00:00'));
  await openApp(page, '/more/learning');
  // Курс: 14 уроков из 20 за 28 дней, срок завтра; занятий — по часу в неделю.
  const hour = (id: string, date: string) => ({ ...row(id), itemId: 'l-fin', date, value: 14, minutes: 60, note: '' });
  await seed(
    page,
    [
      material('l-fin', 'Курс со сроком', {
        kind: 'course',
        progressUnit: 'lessons',
        progressTarget: 20,
        progressCurrent: 14,
        startedAt: '2026-08-27T09:00:00.000Z',
        dueDate: '2026-09-25',
      }),
    ],
    [],
    [hour('s1', '2026-09-03'), hour('s2', '2026-09-10'), hour('s3', '2026-09-17'), hour('s4', '2026-09-24')],
  );
  await page.goto('/more/learning/l-fin');
  // Темп — 3,5 урока в неделю: остаток 6 закончится 6 октября, на 2 недели
  // позже срока. По часам занятий (1 ч в неделю как «1 урок») вышло бы +6.
  await expect(page.getByText('+2 нед. к сроку', { exact: true })).toBeVisible();
  // Месяц и год финиша — один абзац плитки, год отбит отступом, не пробелом.
  await expect(page.getByText('окт.2026', { exact: true })).toBeVisible();
});

test('часть плана, пришедшая с другого устройства, не стирается сохранением открытого окна', async ({ page }) => {
  await openApp(page, '/more/learning');
  await seed(page, [material('l-two', 'Книга на двоих')], [
    part('l-two', 'p1', 'Глава 1', 0),
    part('l-two', 'p2', 'Глава 2', 1),
  ]);
  await page.goto('/more/learning/l-two');
  await page.getByRole('button', { name: 'Изменить план', exact: true }).click();
  await page.getByRole('textbox').fill('Глава 1\nГлава 2. Основы');
  // На другом устройстве тем временем дописали главу 3, а главу 1 закрыли.
  await seed(page, [], [part('l-two', 'p3', 'Глава 3', 2), part('l-two', 'p1', 'Глава 1', 0, { doneAt: '2026-09-01' })]);
  await expect(page.getByText('1 из 3', { exact: true })).toBeAttached();
  await expect(page.getByRole('textbox')).toHaveValue('Глава 1\nГлава 2. Основы');
  await page.getByRole('button', { name: 'Сохранить план', exact: true }).click();
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Глава 2. Основы', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Глава 3', exact: true })).toBeVisible();
  await expect(page.getByText('1 из 3', { exact: true })).toBeVisible();
});

test('норма на неделю в страницах — целым числом', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-01T10:00:00'));
  await openApp(page, '/more/learning');
  // Осталось 300 страниц и 23 дня — 91,3 в неделю.
  await seed(page, [material('l-week', 'Книга к сроку', { progressCurrent: 40, dueDate: '2026-09-24' })]);
  await page.goto('/more/learning');
  await expect(page.getByText('Нужно 92 стр. в неделю')).toBeVisible();
  await page.goto('/more/learning/l-week');
  await expect(page.getByText('92стр.', { exact: true })).toBeVisible();
});

// ---- занятия: правка, удаление, прошедший день ----------------------------

const session = (itemId: string, id: string, date: string, minutes: number, note = '') => ({
  ...row(id), itemId, date, value: 0, minutes, note,
});

/** Живые занятия материала: день, минуты, заметка. */
const sessionsOf = (page: Page, itemId: string) =>
  page.evaluate(async (itemId) => {
    const { db } = await import('/src/db/db.ts');
    const rows = await db.learningLogs.where('itemId').equals(itemId).toArray();
    return rows.filter((l) => !l.deletedAt).map((l) => [l.date, l.minutes, l.note]).sort();
  }, itemId);

test('ошибочные 180 минут исправляются на 30, неделя и прогноз пересчитываются', async ({ page }) => {
  // Четверг. Курс на 10 часов без срока: прогноз у часов идёт по занятиям.
  await page.clock.setFixedTime(new Date('2026-09-24T10:00:00'));
  await openApp(page, '/more/learning');
  await seed(
    page,
    [material('l-fix', 'Курс без срока', { kind: 'course', progressUnit: 'hours', progressTarget: 10, progressCurrent: 0 })],
    [],
    [session('l-fix', 'x1', '2026-09-24', 180, 'Тема 6')],
  );
  await page.goto('/more/learning/l-fix');
  // 3 ч за 28 дней — 0,75 ч в неделю: 10 ч за 93 дня.
  await expect(page.getByText('Таким темпом закончите к 26 декабря', { exact: true })).toBeVisible();
  await expect(page.getByText('3 ч на этой неделе', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: /Тема 6/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Изменить занятие' });
  await expect(sheet.getByLabel('Минуты')).toHaveValue('180');
  await sheet.getByLabel('Минуты').fill('30');
  await sheet.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(sheet).toBeHidden();

  expect(await sessionsOf(page, 'l-fix')).toEqual([['2026-09-24', 30, 'Тема 6']]);
  await expect(page.getByText('30 мин на этой неделе', { exact: true })).toBeVisible();
  // Полчаса за 28 дней — 0,125 ч в неделю: 560 дней, уже с годом.
  await expect(page.getByText('Таким темпом закончите к 6 апреля 2028', { exact: true })).toBeVisible();
});

test('ошибочное занятие удаляется — после вопроса', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-24T10:00:00'));
  await openApp(page, '/more/learning');
  await seed(page, [material('l-rm', 'Книга')], [], [
    session('l-rm', 'r1', '2026-09-23', 270, 'Лишнее'),
    session('l-rm', 'r2', '2026-09-22', 45, 'Нужное'),
  ]);
  await page.goto('/more/learning/l-rm');
  await page.getByRole('button', { name: /Лишнее/ }).click();
  const remove = page.getByRole('dialog', { name: 'Изменить занятие' }).getByRole('button', { name: 'Удалить', exact: true });

  await remove.click();
  // Занятия одного дня складываются в одну строку: утренние 1,5 ч уйдут вместе
  // с ошибочными тремя — вопрос называет день и всё время.
  const asked = (await answerConfirm(page, false)).replace(/\u00A0/g, ' ');
  expect(asked).toContain('Удалить занятие за 23 сентября?');
  expect(asked).toContain('Сотрётся всё его время — 4 ч 30 мин');
  expect(await sessionsOf(page, 'l-rm')).toHaveLength(2);

  // Пока окно открыто, другой телефон прибавил час: в вопросе — то, что сотрётся.
  await seed(page, [], [], [session('l-rm', 'r1', '2026-09-23', 330, 'Лишнее')]);
  await remove.click();
  expect((await answerConfirm(page, true)).replace(/\u00A0/g, ' ')).toContain('Сотрётся всё его время — 5 ч 30 мин');
  await expect(page.getByRole('button', { name: /Лишнее/ })).toHaveCount(0);
  expect(await sessionsOf(page, 'l-rm')).toEqual([['2026-09-22', 45, 'Нужное']]);
  // Мягко: строка остаётся с пометкой. Стёртая совсем не доехала бы до второго
  // телефона, и занятие вернулось бы с него.
  const deletedAt = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.learningLogs.get('r1'))?.deletedAt;
  });
  expect(deletedAt).toEqual(expect.any(String));
});

test('в понедельник после записи за вчера экран не говорит «пока пусто»', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-28T10:00:00'));
  await openApp(page, '/more/learning');
  await seed(page, [material('l-mon', 'Книга'), material('l-none', 'Без занятий')], [], [session('l-mon', 'm1', '2026-09-27', 90, 'Глава 1')]);
  await page.goto('/more/learning/l-mon');
  const line = page.getByRole('button', { name: /Глава 1/ });
  await expect(line).toBeVisible();
  await expect(page.getByText('на этой неделе пусто', { exact: true })).toBeVisible();
  // «1 ч 30 мин» занимает две строки — и не прижимается к линиям.
  const gap = await line.evaluate((el) => {
    const time = el.children[1].getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return Math.min(time.top - box.top, box.bottom - time.bottom);
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.goto('/more/learning/l-none');
  await expect(page.getByText('пока пусто', { exact: true })).toBeVisible();
});

test('занятие записывается за вчера и за другой день, но не за будущий', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-24T10:00:00'));
  await openApp(page, '/more/learning');
  await seed(page, [material('l-day', 'Книга')]);
  await page.goto('/more/learning/l-day');
  const open = page.getByRole('button', { name: 'Записать занятие', exact: true });
  const sheet = page.getByRole('dialog', { name: 'Сколько занимались?' });

  await open.click();
  await sheet.getByRole('button', { name: '1 ч', exact: true }).click();
  await sheet.getByRole('button', { name: 'Вчера', exact: true }).click();
  await sheet.getByRole('button', { name: 'Записать 1 ч', exact: true }).click();
  await expect(sheet).toBeHidden();
  expect(await sessionsOf(page, 'l-day')).toEqual([['2026-09-23', 60, '']]);
  // Столбик — у среды, а не у сегодняшнего четверга.
  await expect(page.locator('.h-20 .bg-lh-accent')).toHaveCount(1);
  await expect(page.locator('.h-20 > div').nth(2).locator('.bg-lh-accent')).toBeVisible();

  await open.click();
  await sheet.getByRole('button', { name: '2 ч', exact: true }).click();
  await sheet.getByRole('button', { name: 'Другой день', exact: true }).click();
  // Пока день не выбран — записывать некуда: молча на сегодня нельзя.
  const save = sheet.getByRole('button', { name: 'Записать 2 ч', exact: true });
  await expect(save).toBeDisabled();
  await sheet.getByLabel('Дата').fill('2026-09-25');
  await expect(save).toBeDisabled();
  await sheet.getByLabel('Дата').fill('');
  // С клавиатуры (мак), цифра за цифрой: поле не теряет фокус на полпути.
  await sheet.getByLabel('Дата').focus();
  await page.keyboard.type('09102026');
  await expect(sheet.getByLabel('Дата')).toHaveValue('2026-09-10');
  await save.click();
  await expect(sheet).toBeHidden();
  expect(await sessionsOf(page, 'l-day')).toEqual([
    ['2026-09-10', 120, ''],
    ['2026-09-23', 60, ''],
  ]);
});

test('старое занятие видно за «Показать все» и его можно поправить', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-24T10:00:00'));
  await openApp(page, '/more/learning');
  const days = ['20', '19', '18', '17', '16', '15'].map((d) => session('l-all', `d${d}`, `2026-09-${d}`, 60, `День ${d}`));
  await seed(page, [material('l-all', 'Книга')], [], [...days, session('l-all', 'old', '2026-08-01', 180, 'Давнее')]);
  await page.goto('/more/learning/l-all');
  await expect(page.getByRole('button', { name: /День 15/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Давнее/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Показать все занятия', exact: true }).click();
  await page.getByRole('button', { name: /Давнее/ }).click();
  await expect(page.getByLabel('Дата')).toHaveValue('2026-08-01');
  // Повторный тап по выбранному дату не стирает.
  await page.getByRole('button', { name: 'Другой день', exact: true }).click();
  await expect(page.getByLabel('Дата')).toHaveValue('2026-08-01');
  // Набор проходит через вчерашнее число (09/23): поле не исчезает на полпути.
  await page.getByLabel('Дата').fill('2026-08-23');
  await page.getByLabel('Дата').focus();
  await page.keyboard.type('09');
  await expect(page.getByLabel('Дата')).toHaveValue('2026-09-23');
  await page.keyboard.type('05');
  await expect(page.getByLabel('Дата')).toHaveValue('2026-09-05');
});

test('форма, пережившая полночь, называет день, на который запишет', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-24T23:50:00'));
  await openApp(page, '/more/learning');
  await seed(page, [material('l-night', 'Книга')]);
  await page.goto('/more/learning/l-night');
  await page.getByRole('button', { name: 'Записать занятие', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Сколько занимались?' });
  await sheet.getByRole('button', { name: '1 ч', exact: true }).click();

  await page.clock.setFixedTime(new Date('2026-09-25T08:00:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(sheet.getByRole('button', { name: 'Вчера', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.clock.setFixedTime(new Date('2026-09-26T08:00:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(sheet.getByLabel('Дата')).toHaveValue('2026-09-24');

  await sheet.getByRole('button', { name: 'Записать 1 ч', exact: true }).click();
  await expect(sheet).toBeHidden();
  expect(await sessionsOf(page, 'l-night')).toEqual([['2026-09-24', 60, '']]);
});

test('книга без срока показывает день, когда её дочитают', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-24T10:00:00'));
  await openApp(page, '/more/learning');
  const startedAt = '2026-08-27T09:00:00.000Z';
  await seed(page, [
    // 112 страниц за 28 дней — 28 в неделю: оставшиеся 228 — за 57 дней.
    material('l-free', 'Книга без срока', { progressCurrent: 112, startedAt }),
    material('l-zero', 'Не начатая', { progressCurrent: 0, startedAt }),
    material('l-done', 'Отложенная', { progressCurrent: 112, status: 'done', startedAt }),
  ]);
  await page.goto('/more/learning/l-free');
  await expect(page.getByText('Таким темпом закончите к 20 ноября', { exact: true })).toBeVisible();
  // Темпа нет или материал закрыт — числа не обещаем.
  for (const id of ['l-zero', 'l-done']) {
    await page.goto(`/more/learning/${id}`);
    await expect(page.getByText(/^У материала нет срока/)).toBeVisible();
    await expect(page.getByText(/^Таким темпом/)).toHaveCount(0);
  }
});

test('пока темп не набрался, прогноз назван приблизительным', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-24T10:00:00'));
  await openApp(page, '/more/learning');
  const book = (id: string, startedAt: string) => material(id, 'Книга', { progressCurrent: 170, startedAt });
  await seed(page, [book('l-new', '2026-09-24T06:00:00.000Z'), book('l-week', '2026-09-17T06:00:00.000Z')]);
  const rough = page.getByText('Первую неделю прогноз приблизительный', { exact: true });
  await page.goto('/more/learning/l-new');
  await expect(page.getByText(/^Таким темпом закончите/)).toBeVisible();
  await expect(rough).toBeVisible();
  await page.goto('/more/learning/l-week');
  await expect(page.getByText(/^Таким темпом закончите/)).toBeVisible();
  await expect(rough).toHaveCount(0);

  // Темп в часах всегда делится на 28 дней — до конца четвёртой недели он занижен.
  const course = (id: string, startedAt: string) =>
    material(id, 'Курс', { kind: 'course', progressUnit: 'hours', progressTarget: 60, progressCurrent: 0, startedAt });
  await seed(
    page,
    [course('l-h27', '2026-08-28T06:00:00.000Z'), course('l-h28', '2026-08-27T06:00:00.000Z')],
    [],
    [session('l-h27', 'h1', '2026-09-24', 60), session('l-h28', 'h2', '2026-09-24', 60)],
  );
  const roughHours = page.getByText('Первые четыре недели прогноз приблизительный', { exact: true });
  await page.goto('/more/learning/l-h27');
  await expect(roughHours).toBeVisible();
  await expect(rough).toHaveCount(0);
  await page.goto('/more/learning/l-h28');
  await expect(page.getByText(/^Таким темпом закончите/)).toBeVisible();
  await expect(roughHours).toHaveCount(0);
});
