import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// Отметка за прошедший день и месяц привычки. Счёт дней и ленту серии держат
// юниты (src/lib/habits.test.ts), здесь — то, что видно и нажимается.
// Сегодня — среда, 27 января 2027. Часы ставятся до первого захода.

interface Seed {
  id: string;
  name: string;
  /** Первый и последний отмеченный день; skip — без отметки. */
  marks?: { from: string; to: string; skip?: string[]; value?: number };
  [key: string]: unknown;
}

async function open(page: Page, habits: Seed[], path = '/more/habits', settings = {}) {
  await page.clock.setFixedTime(new Date('2027-01-27T09:12:00'));
  await openApp(page, '/more/habits', settings);
  await page.evaluate(async (habits) => {
    const { db } = await import('/src/db/db.ts');
    const { addDaysKey } = await import('/src/lib/dates.ts');
    const base = { createdAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z', deletedAt: null };
    for (const [i, { marks, ...h }] of habits.entries()) {
      await db.habits.put({
        ...base, emoji: '💪', color: '#5b7cfa', schedule: { type: 'daily' }, target: null, unit: '', goalId: null, archivedAt: null, sortOrder: i, ...h,
      } as never);
      for (let d = marks?.from ?? '9'; marks && d <= marks.to; d = addDaysKey(d, 1)) {
        if (!marks.skip?.includes(d)) await db.habitLogs.put({ ...base, id: h.id + d, habitId: h.id, date: d, value: marks.value ?? null } as never);
      }
    }
  }, habits);
  await page.goto(path);
}

const row = (page: Page, name: string) => page.getByTestId('habit-row').filter({ hasText: name });
const month = (page: Page) => page.getByTestId('habit-month');

/** Живые отметки привычки с этой даты: [дата, значение]. */
const marksFrom = (page: Page, habitId: string, from: string) =>
  page.evaluate(
    async ({ habitId, from }) => {
      const { db } = await import('/src/db/db.ts');
      const logs = await db.habitLogs.where('habitId').equals(habitId).toArray();
      return logs.filter((l) => !l.deletedAt && l.date >= from).map((l) => [l.date, l.value]).sort();
    },
    { habitId, from },
  );

test('вчерашний кружок в списке ставит и снимает отметку, серия пересчитывается', async ({ page }) => {
  await open(page, [{ id: 'h1', name: 'Отжимания', marks: { from: '2027-01-10', to: '2027-01-25' } }]);
  const habit = row(page, 'Отжимания');
  await expect(habit).toContainText('рекорд 16');
  await expect(habit.locator('.lucide-fa-fire')).toHaveCount(0);

  await habit.getByRole('button', { name: 'Отжимания, Вчера, Выполнить' }).click();
  await expect(habit).toContainText('17 · рекорд 17');
  expect(await marksFrom(page, 'h1', '2027-01-26')).toEqual([['2027-01-26', null]]);

  await habit.getByRole('button', { name: 'Отжимания, Вчера, Снять отметку' }).click();
  await expect(habit).not.toContainText('рекорд 17');
  expect(await marksFrom(page, 'h1', '2027-01-26')).toEqual([]);
});

test('снял и вернул прошлый день — число, записанное счётчиком, цело', async ({ page }) => {
  // Привычку вели счётчиком (8 за 25 января), потом сделали галочкой.
  await open(page, [{ id: 'h1', name: 'Вода', marks: { from: '2027-01-25', to: '2027-01-25', value: 8 } }]);
  await row(page, 'Вода').getByRole('button', { name: 'Вода, 25 января, Снять отметку' }).click();
  await expect.poll(() => marksFrom(page, 'h1', '2027-01-25')).toEqual([]);
  await row(page, 'Вода').getByRole('button', { name: 'Вода, 25 января, Выполнить' }).click();
  await expect.poll(() => marksFrom(page, 'h1', '2027-01-25')).toEqual([['2027-01-25', 8]]);
});

test('в списке не нажимаются заморозка и день не по плану, «меньше цели» в серию не идёт', async ({ page }) => {
  await open(page, [
    {
      id: 'h1', name: 'Вода', target: 8, unit: 'стаканов', schedule: { type: 'weekdays', weekdays: [1, 2, 3, 4, 5, 6] },
      frozenRanges: [{ from: '2027-01-22', to: '2027-01-22', origin: 'manual' }],
      marks: { from: '2027-01-25', to: '2027-01-26', value: 6 },
    },
  ]);
  const habit = row(page, 'Вода');
  await expect(habit.getByRole('img', { name: 'Вода, 22 января, Заморозка' })).toBeVisible();
  await expect(habit.getByRole('img', { name: 'Вода, 24 января, Не по плану' })).toBeVisible();
  await expect(habit.getByRole('button')).toHaveCount(5);
  await expect(habit).not.toContainText('рекорд');
  await expect(habit.locator('.lucide-fa-fire')).toHaveCount(0);
});

test('системное «Назад» закрывает окно вместе с экраном привычки', async ({ page }) => {
  await open(page, [{ id: 'h1', name: 'Вода', target: 8, unit: 'стаканов' }]);
  for (const name of ['Изменить', 'Понедельник, 25 января, Ввести значение']) {
    await row(page, 'Вода').getByRole('link').click();
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/more\/habits$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});

test('у счётчика кружок прошедшего дня спрашивает число за тот день', async ({ page }) => {
  await open(page, [{ id: 'h1', name: 'Вода', target: 8, unit: 'стаканов', marks: { from: '2027-01-20', to: '2027-01-24', value: 6 } }]);
  await row(page, 'Вода').getByRole('button', { name: 'Вода, 24 января, 6 из 8 стаканов, Ввести значение' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Воскресенье, 24 января');
  await sheet.getByLabel('Сколько было (стаканов)').fill('8');
  await sheet.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row(page, 'Вода').getByRole('button', { name: /24 января, 8 из 8 стаканов/ })).toHaveText('8');
  expect(await marksFrom(page, 'h1', '2027-01-24')).toEqual([['2027-01-24', 8]]);
});

test('месяц: счёт дней, отметка старого дня; заморозка, не по плану и до начала — не нажимаются', async ({ page }) => {
  await open(page, [
    {
      id: 'h1', name: 'Зарядка', schedule: { type: 'weekdays', weekdays: [1, 2, 3, 4, 5, 6] },
      createdAt: '2026-12-28T09:00:00.000Z',
      frozenRanges: [{ from: '2027-01-13', to: '2027-01-16', origin: 'manual' }],
      marks: { from: '2026-12-28', to: '2027-01-26', skip: ['2027-01-03', '2027-01-08', '2027-01-10', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16', '2027-01-17', '2027-01-24'] },
    },
  ]);
  await row(page, 'Зарядка').getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Зарядка' })).toBeVisible();
  await expect(page.locator('#root')).toContainText('в серии заморозка 4 дня');

  // Январь без воскресений, заморозки и ещё не прошедшего сегодня.
  await expect(month(page)).toContainText('17 из 18 дней');
  await month(page).getByRole('button', { name: 'Пятница, 8 января, Выполнить' }).click();
  await expect(month(page)).toContainText('18 из 18 дней');
  expect(await marksFrom(page, 'h1', '2027-01-08')).toContainEqual(['2027-01-08', null]);

  const still = (name: string) => month(page).getByRole('img', { name, exact: true });
  await expect(still('Воскресенье, 24 января, Не по плану')).toBeVisible();
  await expect(still('Четверг, 14 января, Заморозка')).toBeVisible();
  await expect(still('Четверг, 28 января')).toBeVisible();

  await expect(month(page).getByRole('button', { name: 'Следующий месяц' })).toBeHidden();
  await month(page).getByRole('button', { name: 'Предыдущий месяц' }).click();
  await expect(month(page)).toContainText('Декабрь 2026');
  await expect(month(page)).toContainText('4 из 4 дней');
  await expect(still('Суббота, 26 декабря, Привычки ещё не было')).toBeVisible();
  await expect(month(page).getByRole('button', { name: 'Предыдущий месяц' })).toBeHidden();
});

test('неизвестный адрес, архив и удаление: архивную только смотрят, после удаления — список', async ({ page }) => {
  await open(page, [{ id: 'h1', name: 'Отжимания', marks: { from: '2027-01-20', to: '2027-01-25' } }, { id: 'h2', name: 'Чтение' }], '/more/habits?id=net');
  await expect(page).toHaveURL(/\/more\/habits$/);

  await row(page, 'Отжимания').getByRole('link').click();
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /архив/i }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(month(page).getByRole('img', { name: 'Понедельник, 25 января, Сделано' })).toBeVisible();
  await expect(month(page).getByRole('button', { name: /января/ })).toHaveCount(0);
  // Месяцы архивной кончаются днём архива: дни после него — не пропуски.
  await page.clock.setFixedTime(new Date('2027-03-20T09:12:00'));
  await page.reload();
  await expect(month(page)).toContainText('Январь 2027');
  await expect(month(page)).toContainText('6 из 26 дней');
  await expect(month(page).getByRole('img', { name: /Сегодня/ })).toHaveCount(0);

  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/more\/habits$/);
  await expect(row(page, 'Чтение')).toBeVisible();
  await expect(row(page, 'Отжимания')).toHaveCount(0);
});

// «Три раза в неделю, когда получится»: 27 января — среда, неделя с 25-го.
const GYM = { id: 'h1', name: 'Зал', schedule: { type: 'timesPerWeek', times: 3 } };
const gymWeeks = { from: '2027-01-11', to: '2027-01-26', skip: ['2027-01-12', '2027-01-14', '2027-01-16', '2027-01-17', '2027-01-19', '2027-01-21', '2027-01-23', '2027-01-24'] };

test('«N раз в неделю» заводится из формы и не сбрасывается при правке', async ({ page }) => {
  await open(page, []);
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByPlaceholder('Например, «Отжимания»').fill('Зал');
  await sheet.getByRole('button', { name: 'N раз в неделю', exact: true }).click();
  await sheet.getByRole('group', { name: 'Сколько раз в неделю' }).getByRole('button', { name: '4' }).click();
  await sheet.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row(page, 'Зал')).toContainText('0 из 4 на этой неделе');

  await row(page, 'Зал').getByRole('link').click();
  await expect(page.locator('#root')).toContainText('4 раза в неделю');
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await expect(sheet.getByRole('group', { name: 'Сколько раз в неделю' }).getByRole('button', { name: '4' })).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByPlaceholder('Например, «Отжимания»').fill('Бассейн');
  await sheet.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  expect(await page.evaluate(async () => (await (await import('/src/db/db.ts')).db.habits.toArray()).map((h) => [h.name, h.schedule]))).toEqual([['Бассейн', { type: 'timesPerWeek', times: 4 }]]);
});

test('«Сегодня»: «2 из 3 на этой неделе», закрытая норма до понедельника не просится', async ({ page }) => {
  await open(page, [{ ...GYM, marks: gymWeeks }], '/');
  await expect(page.getByText('2 из 3 на этой неделе')).toBeVisible();
  await page.getByRole('button', { name: 'Выполнить' }).click();
  // Закрыли только что — строка на месте, отметку можно снять.
  await expect(page.getByText('3 из 3 на этой неделе')).toBeVisible();
  await page.getByRole('button', { name: 'Снять отметку' }).click();
  await expect(page.getByText('2 из 3 на этой неделе')).toBeVisible();
  await page.getByRole('button', { name: 'Выполнить' }).click();
  await expect.poll(() => marksFrom(page, 'h1', '2027-01-25')).toEqual([['2027-01-25', null], ['2027-01-26', null], ['2027-01-27', null]]);

  for (const [day, shown] of [['2027-01-28', false], ['2027-01-31', false], ['2027-02-01', true]] as const) {
    await page.clock.setFixedTime(new Date(`${day}T09:12:00`));
    await page.reload();
    await expect(page.getByText('На сегодня задач нет')).toBeVisible();
    await expect(page.getByText('0 из 3 на этой неделе')).toHaveCount(shown ? 1 : 0);
    await expect(page.getByText('Зал', { exact: true })).toHaveCount(shown ? 1 : 0);
    // В списке привычек сегодняшнее кольцо цветное, только пока отметки ждут.
    await page.goto('/more/habits');
    await expect(row(page, 'Зал').getByRole('button', { name: /Сегодня/ })).toHaveClass(shown ? /border-2/ : /border-lh-text-secondary/);
    await page.goto('/');
  }
});

test('«Сегодня»: окно счётчика держит набранное, хотя привычка со списка уже ушла', async ({ page }) => {
  await open(page, [{ id: 'h1', name: 'Вода', target: 8, schedule: { type: 'timesPerWeek', times: 2 }, marks: { from: '2027-01-25', to: '2027-01-25', value: 8 } }], '/');
  await page.getByRole('button', { name: 'Ввести значение' }).click();
  const field = page.getByRole('dialog').getByRole('textbox');
  await field.fill('12');
  // С другого телефона пришёл вторник: норму закрыли прежние дни, строки больше нет.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const at = '2027-01-26T09:00:00.000Z';
    await db.habitLogs.put({ id: 'far', createdAt: at, updatedAt: at, deletedAt: null, habitId: 'h1', date: '2027-01-26', value: 8 } as never);
  });
  await expect(page.getByText('2 из 2 на этой неделе')).toHaveCount(0);
  await expect(page.getByText('1 из 2 на этой неделе')).toHaveCount(0);
  await expect(field).toHaveValue('12');
  // Полночь: окно пишет в день, в который его открыли.
  await page.clock.setFixedTime(new Date('2027-01-28T00:00:30'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('dialog')).toContainText('27 января');
  await expect(field).toHaveValue('12');
  // На въезде окна нажатия внутри него гасятся (Sheet.tsx).
  await page.waitForFunction(() => !document.getAnimations().some((a) => (a as CSSAnimation).animationName === 'sheet-up'));
  await page.getByRole('dialog').getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await marksFrom(page, 'h1', '2027-01-27')).toEqual([['2027-01-27', 12]]);
});

test('закрытая неделя счётчика: день «меньше цели» — число и значение, без дуги на ленте', async ({ page }) => {
  await open(page, [{ id: 'h1', name: 'Бег', target: 5, unit: 'км', schedule: { type: 'timesPerWeek', times: 2 }, marks: { from: '2027-01-18', to: '2027-01-19', value: 5 } }], '/more/habits?id=h1');
  await expect(month(page)).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const at = '2027-01-26T09:00:00.000Z';
    for (const date of ['2027-01-21', '2027-01-26']) await db.habitLogs.put({ id: date, createdAt: at, updatedAt: at, deletedAt: null, habitId: 'h1', date, value: 3 } as never);
  });
  const day = (name: string) => month(page).getByRole('button', { name });
  await expect(day('Вторник, 26 января, 3 из 5 км').locator('svg')).toHaveCount(1);
  await expect(day('Четверг, 21 января, 3 из 5 км')).toContainText('3');
  await expect(day('Четверг, 21 января, 3 из 5 км').locator('svg')).toHaveCount(0);
});

test('список и месяц: серия неделями, лента под закрытыми неделями, счёт — сколько раз', async ({ page }) => {
  await open(page, [{ ...GYM, marks: gymWeeks }]);
  const habit = row(page, 'Зал');
  await expect(habit).toContainText('2 из 3 на этой неделе · 2 недели · рекорд 2');
  await habit.getByRole('button', { name: 'Зал, Сегодня, Выполнить' }).click();
  await expect(habit).toContainText('3 из 3 на этой неделе · 3 недели · рекорд 3');
  await habit.getByRole('link').click();
  await expect(page.locator('#root')).toContainText('3недели подряд');
  await expect(month(page)).toContainText('9 раз');
  await expect(month(page)).toContainText('Неделя закрыта');

  const striped = (name: string) => month(page).locator(`[aria-label*=", ${name}"] > span.absolute`);
  for (const day of ['11 января', '17 января', '24 января', '31 января']) await expect(striped(day)).toHaveCount(1);
  for (const day of ['4 января', '10 января']) await expect(striped(day)).toHaveCount(0);
  // В закрытой неделе день без отметки — число без кольца, но отметить его можно.
  const ring = (name: string) => month(page).getByRole('button', { name }).locator('.border');
  await expect(ring('Вторник, 12 января, Выполнить')).toHaveCount(0);
  await expect(ring('Вторник, 5 января, Выполнить')).toHaveCount(1);
  // Сняли среду прошлой недели — неделя открылась, серия началась заново.
  await month(page).getByRole('button', { name: 'Среда, 20 января, Снять отметку' }).click();
  await expect(striped('24 января')).toHaveCount(0);
  await expect(page.locator('#root')).toContainText('1неделя подряд');
  await expect(month(page)).toContainText('8 раз');
});

const MANY = Array.from({ length: 9 }, (_, i): Seed => ({ id: `h${i}`, name: `Привычка ${i}`, marks: { from: '2027-01-21', to: '2027-01-24' } }));

// Раздел в нижнем меню — корень: шапка без «Назад» и ниже ростом.
for (const [width, where, settings] of [
  [320, 'из «Ещё»', {}],
  [375, 'из «Ещё»', {}],
  [375, 'в нижнем меню', { navConfig: { bottom: ['habits', 'tasks', 'notes', 'family'] } }],
] as const) {
  test(`дни недели держатся под шапкой, экран не шире телефона — ${width}, раздел ${where}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await open(page, MANY, '/more/habits', settings);
    await expect(row(page, 'Привычка 8')).toBeVisible();
    await page.locator('#app-scroll').evaluate((el) => el.scrollTo(0, 400));
    const at = await page.evaluate(() => ({
      days: document.querySelector('[data-testid="habit-days"]')!.getBoundingClientRect().top,
      header: document.querySelector('#app-scroll header')!.getBoundingClientRect().bottom,
      wide: document.documentElement.scrollWidth,
    }));
    // Внахлёст до двух пикселей: щель показала бы проезжающие строки.
    expect(at.days).toBeLessThanOrEqual(at.header);
    expect(at.days).toBeGreaterThan(at.header - 2);
    expect(at.wide).toBeLessThanOrEqual(width);

    // Экран привычки открывается сверху, а не с места, где стоял список.
    await row(page, 'Привычка 5').getByRole('link').click();
    await expect(month(page)).toBeVisible();
    expect(await page.locator('#app-scroll').evaluate((el) => el.scrollTop)).toBe(0);
  });
}

test('кружки в списке и дни месяца нажимаются на 44 точки', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  // Последняя — счётчик: у него нет накладки со щелчком, зону держит сам кружок.
  await open(page, [...MANY.slice(0, 2), { ...MANY[2], target: 8 }]);
  // poll: экран въезжает сбоку, и во время въезда крайние кнопки за краем.
  const missed = (selector: string, reach = 21) =>
    page.evaluate(({ selector, reach }) => {
      const buttons = [...document.querySelectorAll<HTMLElement>(selector)];
      return {
        count: buttons.length,
        missed: buttons
          .filter((b) => {
            const r = b.getBoundingClientRect();
            const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
            // 21, а не 22: дробный край зоны браузер округляет до точки.
            return [[-reach, 0], [reach, 0], [0, -reach], [0, reach]].some(([dx, dy]) => document.elementFromPoint(x + dx, y + dy)?.closest('button') !== b);
          })
          .map((b) => b.getAttribute('aria-label')),
      };
    }, { selector, reach });
  await expect(row(page, 'Привычка 2')).toBeVisible();
  await expect.poll(() => missed('[data-testid="habit-row"] button')).toEqual({ count: 21, missed: [] });
  await row(page, 'Привычка 0').getByRole('link').click();
  await expect(month(page)).toBeVisible();
  await expect.poll(() => missed('[data-testid="habit-month"] .grid button')).toEqual({ count: 27, missed: [] });

  // На 320 ячейка уже 44, но сам кружок (36) целиком свой, а не соседний.
  await page.setViewportSize({ width: 320, height: 800 });
  await expect.poll(() => missed('[data-testid="habit-month"] .grid button', 17)).toEqual({ count: 27, missed: [] });
});

// Лента серии — цвет привычки поверх карточки: числа на ней ≥4.5, снежинка и
// кольца ≥3. Чёрный и белый — края палитры, у красного лента в светлой серая.
for (const color of ['#000000', '#ffffff', '#fbbf24', '#eb0000']) {
  test(`месяц читается у привычки цвета ${color}`, async ({ page }) => {
    await open(
      page,
      [
        {
          id: 'h1', name: 'Зарядка', color, schedule: { type: 'weekdays', weekdays: [1, 2, 3, 4, 5, 6] },
          frozenRanges: [{ from: '2027-01-13', to: '2027-01-13', origin: 'manual' }],
          marks: { from: '2027-01-11', to: '2027-01-26', skip: ['2027-01-13', '2027-01-17', '2027-01-24', '2027-01-25'] },
        },
      ],
      '/more/habits?id=h1',
    );
    await expect(month(page)).toBeVisible();
    const weak = await page.evaluate(() => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const lum = (layers: Array<[string, number]>) => {
        canvas.clearRect(0, 0, 1, 1);
        for (const [css, alpha] of layers) {
          canvas.globalAlpha = alpha;
          canvas.fillStyle = css;
          canvas.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const bad: string[] = [];
      for (const theme of ['dark', 'light']) {
        document.documentElement.classList.toggle('light', theme === 'light');
        const card: [string, number] = [getComputedStyle(document.querySelector('[data-testid="habit-month"]')!).backgroundColor, 1];
        const day = (name: string) => document.querySelector<HTMLElement>(`[aria-label*="${name}"]`)!;
        const band = getComputedStyle(day('17 января').querySelector('span.absolute')!);
        const under: Array<[string, number]> = [card, [band.backgroundColor, Number(band.opacity)]];
        const need = (what: string, css: string, back: Array<[string, number]>, min: number) => {
          const r = ratio(lum([...back, [css, 1]]), lum(back));
          if (r < min) bad.push(`${theme}: ${what} — ${r.toFixed(2)}`);
        };
        const face = (name: string) => day(name).querySelector<HTMLElement>('.rounded-full')!;
        need('число на ленте', getComputedStyle(face('17 января')).color, under, 4.5);
        need('число в кружке', getComputedStyle(face('12 января')).color, [card, [getComputedStyle(face('12 января')).backgroundColor, 1]], 4.5);
        need('снежинка', getComputedStyle(day('13 января').querySelector('svg')!).color, under, 3);
        need('кольцо пропуска', getComputedStyle(face('25 января')).borderTopColor, [card], 3);
        need('сделано против пустого', getComputedStyle(face('12 января')).backgroundColor, [card], 3);
        need('кольцо сегодня', getComputedStyle(face('27 января')).borderTopColor, [card], 3);
      }
      return bad;
    });
    expect(weak).toEqual([]);
  });
}
