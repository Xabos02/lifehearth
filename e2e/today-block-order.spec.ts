import { test, expect, openApp, collectErrors, OPEN_METEO_MATCH, type Page } from './fixtures';

// Порядок блоков «Сегодня» — удержанием и переносом прямо на экране.
//
// Владелец, 21.12.2026: «сделать возможность перетаскивать и менять местами
// разделы между собой». Удержание плашки уже занято меню «Удалить с
// „Сегодня“» (1.93.0), поэтому жест один на двоих: повёл палец — перенос,
// отпустил на месте — меню (канва design/move-blocks, выбран А).
//
// Палец — через CDP, а не мышью: мышь не видит touch-action (см.
// home-sections-order.spec.ts).

const START = ['weather', 'tasks', 'sport', 'habits', 'reminders'];
const block = (page: Page, id: string) => page.locator(`[data-block="${id}"]`);

/** Блоки, которые человек видит, сверху вниз. */
const order = (page: Page) =>
  page
    .locator('[data-block]')
    .evaluateAll((els) => els.filter((el) => (el as HTMLElement).offsetHeight > 0).map((el) => el.getAttribute('data-block')));

const saved = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.settings.get('app'))?.blockOrder?.today ?? null;
  });

async function finger(page: Page) {
  test.skip(page.context().browser()?.browserType().name() !== 'chromium', 'касание через CDP — только в Chromium');
  const cdp = await page.context().newCDPSession(page);
  return (type: string, x?: number, y?: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: x === undefined || y === undefined ? [] : [{ x, y, id: 1 }],
    } as never);
}

/** Удержать блок у верхнего края (заголовок) и дождаться, что жест взял его. */
async function grab(page: Page, id: string) {
  const b = (await block(page, id).boundingBox())!;
  const at = { x: b.x + 90, y: b.y + 12 };
  const touch = await finger(page);
  await touch('touchStart', at.x, at.y);
  await expect
    .poll(() => block(page, id).evaluate((el) => (el.firstElementChild as HTMLElement).style.touchAction), {
      message: 'удержание не взяло блок',
    })
    .toBe('none');
  const drag = async (y: number) => {
    for (let i = 1; i <= 8; i++) await touch('touchMove', at.x, at.y + ((y - at.y) * i) / 8);
  };
  /** Довести палец до вкладки нижней панели. */
  const toTab = async (tab: string) => {
    const r = (await page.locator(`[data-tab="${tab}"]`).boundingBox())!;
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    for (let i = 1; i <= 8; i++) await touch('touchMove', at.x + ((x - at.x) * i) / 8, at.y + ((y - at.y) * i) / 8);
  };
  return { touch, drag, toTab };
}

// Полный экран iPhone 14 Pro: все блоки видны, и палец не попадает в зоны
// разгона у краёв (см. home-sections-order.spec.ts).
test.use({ viewport: { width: 393, height: 1100 } });

async function openToday(page: Page, settings: Record<string, unknown> = {}, weatherOn: 'today' | 'tasks' = 'today') {
  await page.route(OPEN_METEO_MATCH, (r) =>
    r.fulfill({
      json: {
        current: { temperature_2m: -4, apparent_temperature: -9, weather_code: 2, is_day: 1 },
        daily: { temperature_2m_max: [-2], temperature_2m_min: [-8] },
      },
    }),
  );
  await openApp(page, './', settings);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.tasks.bulkPut(
      ['Позвонить', 'Оплатить', 'Собрать'].map((title, i) => ({
        ...base(`t${i}`), title, projectId: null, completedAt: null, dueDate: todayKey(), priority: 0, sortOrder: i, tags: [], checklist: [],
      })) as never[],
    );
    await db.habits.put({
      ...base('hb1'), name: 'Отжимания', emoji: '💪', color: '#57c07a', goalId: null, schedule: { type: 'daily', interval: 1 }, sortOrder: 1000, archivedAt: null,
    } as never);
    // Строка «Спорт» появляется после первой тренировки.
    await db.workouts.put({
      ...base('w1'), date: todayKey(), type: 'strength', minutes: 30, distanceKm: null, effort: 2, note: '', source: 'manual', groupId: null, customLabel: null, customColor: null,
    } as never);
  });
  await expect(page.getByText('Отжимания')).toBeVisible();
  if (!(settings.todayHidden as string[] | undefined)?.includes('sport')) {
    await expect(block(page, 'sport').getByRole('heading')).toBeVisible();
  }
  await expect(page.getByText('Малооблачно')).toHaveCount(weatherOn === 'today' ? 1 : 0);
  await expect(page.getByText('Собрать')).toBeVisible();
}

test('перенос пальцем: «Привычки» встают над задачами, порядок переживает перезапуск', async ({ page }) => {
  const errors = collectErrors(page);
  await openToday(page);
  expect(await order(page)).toEqual(START);
  const tasksTop = (await block(page, 'tasks').boundingBox())!.y;

  // Метка на узле: перенесённый через задачи блок — тот же, а не созданный
  // заново (тот до ответа базы пуст, и блок моргал бы).
  await block(page, 'habits').evaluate((el) => el.setAttribute('data-same', ''));

  const { touch, drag } = await grab(page, 'habits');
  // Удержание без движения — прежнее меню; повёл — меню ушло, блок едет.
  await expect(page.getByRole('button', { name: /Удалить с «Сегодня»/ })).toBeVisible();
  await drag(tasksTop + 20);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('block-ghost')).toHaveText('Привычки');
  await expect(block(page, 'tasks').getByTestId('block-drop-line')).toHaveCount(1);
  await expect(page.getByTestId('block-drop-line')).toHaveCount(1);
  // Линия без своей высоты: блоки под пальцем стоят, где стояли.
  expect((await block(page, 'tasks').boundingBox())!.y).toBe(tasksTop);
  await touch('touchEnd');

  const next = ['weather', 'habits', 'tasks', 'sport', 'reminders'];
  await expect.poll(() => order(page)).toEqual(next);
  await expect(block(page, 'habits')).toHaveAttribute('data-same', '');
  await expect(page.getByTestId('block-ghost')).toHaveCount(0);
  await expect(page.getByTestId('block-drop-line')).toHaveCount(0);
  // Отпускание — не тап: привычка не закрыта, меню не открылось.
  await expect(page.getByRole('heading', { name: /Привычки/ })).toContainText('0/1');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await expect.poll(() => saved(page)).not.toBeNull();
  await page.reload();
  await expect(page.getByText('Отжимания')).toBeVisible();
  await expect.poll(() => order(page)).toEqual(next);
  expect(errors).toEqual([]);
});

test('погода: ниже задач и обратно наверх', async ({ page }) => {
  await openToday(page);

  let b = (await block(page, 'tasks').boundingBox())!;
  let g = await grab(page, 'weather');
  await g.drag(b.y + b.height - 20);
  await expect(page.getByTestId('block-ghost')).toHaveText('Погода');
  await g.touch('touchEnd');
  await expect.poll(() => order(page)).toEqual(['tasks', 'weather', 'sport', 'habits', 'reminders']);

  b = (await block(page, 'tasks').boundingBox())!;
  g = await grab(page, 'weather');
  await g.drag(b.y + 20);
  await g.touch('touchEnd');
  await expect.poll(() => order(page)).toEqual(START);
});

test('удержание без движения оставляет меню и порядок; обрыв жеста порядок не меняет', async ({ page }) => {
  await openToday(page);
  const b = (await block(page, 'tasks').boundingBox())!;

  const { touch } = await grab(page, 'sport');
  await touch('touchEnd');
  const remove = page.getByRole('button', { name: /Удалить с «Сегодня»/ });
  await expect(remove).toBeVisible();
  // Меню — под плашкой по её краю, а не мимо: замер берётся после сжатия.
  const plate = (await block(page, 'sport').boundingBox())!;
  const menu = (await remove.boundingBox())!;
  expect(Math.abs(menu.x - plate.x)).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await expect(remove).toHaveCount(0);

  const g = await grab(page, 'habits');
  await g.drag(b.y + 20);
  await expect(page.getByTestId('block-ghost')).toHaveCount(1);
  await g.touch('touchCancel');
  await expect(page.getByTestId('block-ghost')).toHaveCount(0);
  expect(await order(page)).toEqual(START);
  expect(await saved(page)).toBeNull();
});

test('меню после удержания пальцем: «Удалить» — с первого нажатия, долгое нажатие в меню блок не берёт', async ({ page }) => {
  await openToday(page);
  const { touch } = await grab(page, 'sport');
  await touch('touchEnd');
  const remove = page.getByRole('button', { name: /Удалить с «Сегодня»/ });
  await expect(remove).toBeVisible();
  const at = (await remove.boundingBox())!;
  const x = at.x + at.width / 2;
  const y = at.y + at.height / 2;

  await touch('touchStart', x, y);
  await page.waitForTimeout(600);
  expect(await block(page, 'sport').evaluate((el) => (el.firstElementChild as HTMLElement).style.touchAction)).toBe('');
  expect((await remove.boundingBox())!.y).toBe(at.y);
  await touch('touchCancel');

  await touch('touchStart', x, y);
  await touch('touchEnd');
  await expect(page.getByRole('button', { name: 'Скрыто: Спорт' })).toBeVisible();
});

test('долгое нажатие в шторке, открытой из блока, блок под ней не берёт', async ({ page }) => {
  await openToday(page);
  await block(page, 'reminders').getByRole('button', { name: 'раздел' }).click();
  const title = page.getByRole('heading', { name: 'Новый раздел' });
  await expect(title).toBeVisible();
  await page.waitForTimeout(400); // въезд шторки
  const b = (await title.boundingBox())!;
  const touch = await finger(page);
  await touch('touchStart', b.x + 20, b.y + b.height / 2);
  await page.waitForTimeout(600);
  expect(await block(page, 'reminders').evaluate((el) => (el.firstElementChild as HTMLElement).style.touchAction)).toBe('');
  await touch('touchEnd');
  await expect(page.getByRole('button', { name: /Удалить с «Сегодня»/ })).toHaveCount(0);
});

test('скрытая плашка остаётся скрытой, а возвращается на своё место', async ({ page }) => {
  await openToday(page, { todayHidden: ['sport'] });
  const b = (await block(page, 'tasks').boundingBox())!;
  const { touch, drag } = await grab(page, 'reminders');
  await drag(b.y + 20);
  await touch('touchEnd');
  await expect.poll(() => order(page)).toEqual(['weather', 'reminders', 'tasks', 'habits']);

  // Экран показывает новый порядок до ответа базы: перезагрузка в этот миг
  // обрывала запись, и тест падал через раз.
  await expect.poll(() => saved(page)).not.toBeNull();
  await page.reload();
  await expect(page.getByText('Отжимания')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Скрыто: Спорт' })).toBeVisible();
  await page.getByRole('button', { name: 'Скрыто: Спорт' }).click();
  await page.getByRole('button', { name: 'Показать «Спорт» на «Сегодня»' }).click();
  // «Спорт» остался под задачами: двигали «Напоминания», а не его.
  await expect.poll(() => order(page)).toEqual(['weather', 'reminders', 'tasks', 'sport', 'habits']);
});

const quickField = (page: Page) => page.getByPlaceholder('Что нужно сделать?');
const removePlate = (page: Page) => page.getByRole('button', { name: 'Удалить с «Сегодня»' });

/** Удержать палец в точке, пока не откроется меню плашки. */
async function holdAt(page: Page, x: number, y: number) {
  const touch = await finger(page);
  await touch('touchStart', x, y);
  await expect(removePlate(page)).toBeVisible();
  return touch;
}

// Владелец, 22.12.2026: «я не могу скрыть, удалить иконку, в которой я пишу,
// что нужно сделать… чтобы она уходила в скрыто».
test('поле быстрого ввода: удержание убирает его в «Скрыто», возврат ставит на место вместе с недописанным', async ({ page }) => {
  await openToday(page);
  const field = quickField(page);
  const f = (await field.boundingBox())!;

  // За пустое поле — прямо по подсказке, куда и тянется палец.
  let touch = await holdAt(page, f.x + 40, f.y + f.height / 2);
  await touch('touchEnd');
  // Отпускание после удержания — не тап: курсора в поле нет.
  await expect(field).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(removePlate(page)).toHaveCount(0);

  // С текстом поле — обычное поле, плашку берут за «+».
  await field.fill('Купить хлеб завтра');
  await field.blur();
  touch = await holdAt(page, f.x - 16, f.y + f.height / 2);
  await touch('touchEnd');
  await removePlate(page).click();
  await expect(field).toHaveCount(0);
  const row = page.getByRole('button', { name: 'Скрыто: Быстрое добавление' });
  await expect(row).toBeVisible();

  await page.reload();
  await expect(page.getByText('Отжимания')).toBeVisible();
  await expect(row).toBeVisible();
  await expect(field).toHaveCount(0);

  // Поля нет — задачу на сегодня добавляет круглая «+».
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByLabel('Название').fill('Из формы');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(block(page, 'tasks').getByText('Из формы')).toBeVisible();

  await row.click();
  await page.getByRole('button', { name: 'Показать «Быстрое добавление» на «Сегодня»' }).click();
  await expect(row).toHaveCount(0);
  await expect(field).toHaveValue('Купить хлеб завтра');
  const back = (await field.boundingBox())!;
  const last = (await block(page, 'reminders').boundingBox())!;
  expect(back.y).toBeGreaterThan(last.y + last.height);

  // Добавил — черновика больше нет.
  await field.press('Enter');
  await expect(field).toHaveValue('');
  await page.reload();
  await expect(page.getByText('Отжимания')).toBeVisible();
  await expect(field).toHaveValue('');
});

test('поле быстрого ввода: тап ставит курсор, с курсором удержание — за полем, а не за плашкой', async ({ page }) => {
  await openToday(page);
  const field = quickField(page);
  const f = (await field.boundingBox())!;
  const x = f.x + 40;
  const y = f.y + f.height / 2;
  const touch = await finger(page);
  await touch('touchStart', x, y);
  await touch('touchEnd');
  await expect(field).toBeFocused();

  await touch('touchStart', x, y);
  await page.waitForTimeout(600);
  await expect(removePlate(page)).toHaveCount(0);
  await touch('touchEnd');
  await expect(field).toBeFocused();

  // Вставка — в само поле: касания с курсором доходят до него, а не до плашки.
  expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.tagName, [x, y])).toBe('INPUT');
  await page.keyboard.insertText('Купить хлеб');
  await expect(field).toHaveValue('Купить хлеб');
});

test('поле быстрого ввода: повёл палец — ничего не поднялось, порядок прежний', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 }); // лента длиннее экрана — есть что прокручивать
  await openToday(page);
  await quickField(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const f = (await quickField(page).boundingBox())!;
  const x = f.x + 40;
  const y = f.y + f.height / 2;
  const touch = await holdAt(page, x, y);
  await expect(page.getByTestId('block-ghost')).toHaveCount(0);
  for (let i = 1; i <= 8; i++) await touch('touchMove', x, y - i * 20);
  await expect(page.getByTestId('block-ghost')).toHaveCount(0);
  await expect(removePlate(page)).toHaveCount(0); // лента поехала — меню не висит мимо поля
  await expect(page.getByTestId('block-drop-line')).toHaveCount(0);
  await touch('touchEnd');
  expect(await order(page)).toEqual(START);
  expect(await saved(page)).toBeNull();
});

// Владелец, 24.12.2026, про поле новой задачи и «Энергию»: «они слишком
// засоряют… в самом низу установи их». И у того, кто раньше сам поднял энергию
// выше: сохранённый порядок остальных блоков при этом цел.
test('новая задача и «Энергия» — последними на экране при любом сохранённом порядке', async ({ page }) => {
  await openToday(page, { blockOrder: { today: ['energy', 'habits', 'tasks', 'weather', 'reminders', 'cycle', 'sport'] } });
  await expect.poll(() => order(page)).toEqual(['habits', 'tasks', 'weather', 'reminders', 'sport']);
  const energy = page.locator('[data-plate="energy"]');
  const bottom = async (l: ReturnType<typeof block>) => l.boundingBox().then((b) => b!.y + b!.height);
  const field = (await quickField(page).boundingBox())!;
  expect(field.y).toBeGreaterThan(await bottom(block(page, 'sport')));
  const e = (await energy.boundingBox())!;
  expect(e.y).toBeGreaterThanOrEqual(field.y + field.height);
  // Тонкие: вместе с полем — не выше двух строк.
  expect(e.y + e.height - field.y).toBeLessThanOrEqual(96);
  // Отметка в одно касание и остаётся на месте после перезапуска.
  await energy.getByRole('button', { name: '4 — Хорошо' }).click();
  await expect(energy.getByRole('button', { name: '4 — Хорошо' })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(energy.getByRole('button', { name: '4 — Хорошо' })).toHaveAttribute('aria-pressed', 'true');
});

test('неспешный тап по «Скопировать» на строке задачи копирует, а блок не берёт', async ({ page }) => {
  await page.addInitScript(() => {
    const clip: string[] = [];
    Object.assign(window, { __clip: clip });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s: string) => void clip.push(s) } });
  });
  await openToday(page);
  const b = (await block(page, 'tasks').getByRole('button', { name: 'Скопировать текст задачи' }).first().boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600); // удержание блока — 400 мс
  await expect(page.getByTestId('block-ghost')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __clip: string[] }).__clip)).toEqual(['Позвонить']);
});

test('дрожь пальца меню не гасит и блок не двигает', async ({ page }) => {
  await openToday(page);
  const b = (await block(page, 'sport').boundingBox())!;
  const { touch } = await grab(page, 'sport');
  const remove = page.getByRole('button', { name: /Удалить с «Сегодня»/ });
  await expect(remove).toBeVisible();
  await touch('touchMove', b.x + 93, b.y + 17); // 5–6 px от места захвата
  await touch('touchMove', b.x + 88, b.y + 8);
  await expect(page.getByTestId('block-ghost')).toHaveCount(0);
  await touch('touchEnd');
  await expect(remove).toBeVisible();
  expect(await saved(page)).toBeNull();
});

test('удержали строку задачи и повели — едет блок; галочка и форма задачи не срабатывают', async ({ page }) => {
  await openToday(page);
  const sport = (await block(page, 'sport').boundingBox())!;
  const box = (await page.getByRole('button', { name: /Отметить выполненной|Выполнить/ }).first().boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const touch = await finger(page);
  await touch('touchStart', x, y);
  await expect(page.getByTestId('block-ghost')).toHaveText('Задачи на сегодня'); // «взял» видно сразу: меню у задач нет
  for (let i = 1; i <= 8; i++) await touch('touchMove', x, y + ((sport.y + sport.height - 10 - y) * i) / 8);
  await touch('touchEnd');
  await expect.poll(() => order(page)).toEqual(['weather', 'sport', 'tasks', 'habits', 'reminders']);
  await expect(page.getByText('0 из 3 готово')).toBeVisible();
  await expect(page.getByLabel('Название')).toHaveCount(0);
});

test('просмотр фото задачи: касание не сжимает его и не берёт блок', async ({ page }) => {
  await openToday(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.tasks.update('t0', {
      photos: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='],
    } as never);
  });
  await page.getByRole('button', { name: 'Открыть фото' }).first().click();
  const viewer = page.getByTestId('photo-viewer');
  await expect(viewer).toBeVisible();
  const before = (await viewer.boundingBox())!;
  const touch = await finger(page);
  await touch('touchStart', before.x + 40, before.y + before.height - 20);
  await page.waitForTimeout(600);
  expect(await viewer.boundingBox()).toEqual(before);
  await expect(page.getByTestId('block-ghost')).toHaveCount(0);
  await touch('touchEnd');
  await expect(viewer).toHaveCount(0); // тап по фону закрывает, как раньше
});

test('мышью: блок-ссылка «Женские дни» едет, а не утаскивается браузером; правый клик блок не берёт', async ({ page }) => {
  await openToday(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const now = new Date().toISOString();
    const base = { createdAt: now, updatedAt: now, deletedAt: null };
    const cur = (await db.cycleSettings.get('app')) as { integrations?: object } | undefined;
    await db.cycleSettings.put({ id: 'app', ...cur, integrations: { ...cur?.integrations, todayCard: true } } as never);
    await db.cycles.put({ id: 'c1', ...base, startDate: todayKey(), endDate: null } as never);
  });
  const cycle = block(page, 'cycle');
  await expect(cycle.getByRole('link')).toBeVisible();
  const c = (await cycle.boundingBox())!;
  const t = (await block(page, 'tasks').boundingBox())!;

  await page.mouse.move(c.x + 90, c.y + 30);
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(600);
  await expect(page.getByTestId('block-ghost')).toHaveCount(0);
  await page.mouse.up({ button: 'right' });

  await page.mouse.down();
  await expect(page.getByTestId('block-ghost')).toHaveText('Женские дни');
  await page.mouse.move(c.x + 90, t.y + 20, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['weather', 'cycle', 'tasks', 'sport', 'habits', 'reminders']);
  await expect(page).toHaveURL(/\/$/); // отпускание — не переход по ссылке
});

test('порядок едет в резервной копии', async ({ page }) => {
  const mine = ['tasks', 'weather', 'habits', 'reminders', 'sport'];
  await openToday(page, { blockOrder: { today: mine } });
  await expect.poll(() => order(page)).toEqual(mine);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { exportBackup, importBackup } = await import('/src/db/backup.ts');
    const copy = await exportBackup();
    await db.settings.update('app', { blockOrder: undefined });
    await importBackup(copy);
  });
  await page.reload();
  await expect(page.getByText('Отжимания')).toBeVisible();
  await expect.poll(() => order(page)).toEqual(mine);
});

const tab = (page: Page, id: string) => page.locator(`[data-tab="${id}"]`);
const forecast = (page: Page) => page.getByText('Малооблачно');

test('погода переезжает на вкладку «Задачи» первой, переживает перезапуск и возвращается на своё место', async ({ page }) => {
  await openToday(page);
  let g = await grab(page, 'weather');
  await g.toTab('tasks');
  await expect(tab(page, 'tasks')).toHaveAttribute('data-drop', '');
  await expect(page.getByTestId('block-ghost')).toHaveText('Погода');
  await expect(page.getByTestId('block-drop-line')).toHaveCount(0);
  // Плашка над панелью, подпись вкладки под пальцем видна.
  const ghost = (await page.getByTestId('block-ghost').locator('div').boundingBox())!;
  expect(ghost.y + ghost.height).toBeLessThan((await tab(page, 'tasks').boundingBox())!.y);
  await g.touch('touchEnd');

  await expect(page.getByText('Погода теперь в «Задачах»')).toBeVisible();
  await expect(forecast(page)).toHaveCount(0);
  await expect(tab(page, 'tasks')).not.toHaveAttribute('data-drop', '');
  // Бросили на вкладку — это не тап по ней.
  await expect(page.getByRole('heading', { name: /Сегодня/ })).toBeVisible();

  await page.reload();
  await expect(page.getByText('Отжимания')).toBeVisible();
  await expect(forecast(page)).toHaveCount(0);
  await tab(page, 'tasks').click();
  await expect(forecast(page)).toBeVisible();
  const field = (await page.getByPlaceholder('Что нужно сделать?').boundingBox())!;
  expect((await forecast(page).boundingBox())!.y).toBeLessThan(field.y);

  g = await grab(page, 'weather');
  await g.toTab('today');
  await expect(tab(page, 'today')).toHaveAttribute('data-drop', '');
  await g.touch('touchEnd');
  await expect(forecast(page)).toHaveCount(0);
  await tab(page, 'today').click();
  await expect(forecast(page)).toBeVisible();
  await expect.poll(() => order(page)).toEqual(START);
});

test('на вкладку «Задачи» уезжает только погода; другой блок над ней остаётся на «Сегодня»', async ({ page }) => {
  await openToday(page);
  const g = await grab(page, 'habits');
  await g.toTab('tasks');
  await expect(tab(page, 'tasks')).not.toHaveAttribute('data-drop', '');
  await g.touch('touchEnd');
  await expect.poll(() => order(page)).toEqual(['weather', 'tasks', 'sport', 'reminders', 'habits']);
  expect(await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.settings.get('app'))?.blockOrder?.tasks ?? null;
  })).toBeNull();
});

test('погода: промах мимо «Задач» на соседнюю вкладку ничего не двигает; «Вернуть» в тосте возвращает её', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 }); // высота телефона: к вкладке — через зону докрутки
  await openToday(page);
  let g = await grab(page, 'weather');
  await g.toTab('notes');
  await expect(page.getByTestId('block-ghost')).toHaveText('Погода');
  await expect(page.getByTestId('block-drop-line')).toHaveCount(0);
  await g.touch('touchEnd');
  await expect(page.getByTestId('block-ghost')).toHaveCount(0);
  expect(await saved(page)).toBeNull();
  await expect(page).toHaveURL(/\/$/);

  await page.locator('#app-scroll').evaluate((el) => el.scrollTo({ top: 0 }));
  g = await grab(page, 'weather');
  await g.toTab('tasks');
  await g.touch('touchEnd');
  await expect(forecast(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Вернуть' }).click();
  await expect(forecast(page)).toBeVisible();
  expect(await order(page)).toEqual(START);
});

test('полоса дня, взятая за «Привычки»: «взял» видно сразу, на вкладку «Задачи» погода с ней не уезжает', async ({ page }) => {
  await openToday(page);
  await page.getByText('Отжимания').click();
  await expect(page.getByRole('heading', { name: /Привычки/ })).toContainText('1/1');
  await page.reload(); // закрытое сворачивается в полосу при следующем открытии
  await expect(forecast(page)).toBeVisible();
  const cell = (await page.getByRole('button', { name: 'Показать привычки' }).boundingBox())!;
  const to = (await tab(page, 'tasks').boundingBox())!;
  const x = cell.x + cell.width / 2;
  const y = cell.y + cell.height / 2;
  const touch = await finger(page);
  await touch('touchStart', x, y);
  await expect(page.getByTestId('block-ghost')).toHaveText('Сегодня коротко');
  for (let i = 1; i <= 8; i++) await touch('touchMove', x + ((to.x + 30 - x) * i) / 8, y + ((to.y + 26 - y) * i) / 8);
  await expect(tab(page, 'tasks')).not.toHaveAttribute('data-drop', '');
  await touch('touchEnd');
  await expect(forecast(page)).toBeVisible();
});

test('погода в «Задачах»: удалить удержанием и вернуть строкой на «Сегодня»', async ({ page }) => {
  await openToday(page, { blockOrder: { tasks: ['weather'] } }, 'tasks');
  await expect(forecast(page)).toHaveCount(0);

  await tab(page, 'tasks').click();
  await expect(forecast(page)).toBeVisible();
  const { touch } = await grab(page, 'weather');
  await touch('touchEnd');
  await page.getByRole('button', { name: 'Удалить с «Задач»' }).click();
  await expect(forecast(page)).toHaveCount(0);

  await tab(page, 'today').click();
  await page.getByRole('button', { name: 'Скрыто: Погода' }).click();
  await page.getByRole('button', { name: 'Показать «Погода» на «Сегодня»' }).click();
  await expect(forecast(page)).toBeVisible();
});

test('спрятали раздел «Задачи» — погода не пропадает, а снова на «Сегодня»', async ({ page }) => {
  await openToday(page, { blockOrder: { tasks: ['weather'] }, navConfig: { bottom: ['today', 'notes'], hidden: ['tasks'], more: [] } });
  await expect(forecast(page)).toBeVisible();
});
