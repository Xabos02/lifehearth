import { test, expect, openApp, OPEN_METEO_MATCH } from './fixtures';

// Плашки «Сегодня»: удержание → «Удалить с «Сегодня»», возврат строкой внизу.
// Главное: отпускание после удержания — не тап (цифра сил не отмечается), и
// удалённая плашка переживает перезагрузку, а возвращается одним нажатием.

test('удержание убирает плашку, строка внизу возвращает её', async ({ page }) => {
  await openApp(page, './');
  const scale = page.getByRole('button', { name: /^[1-5] — / });
  await expect(scale).toHaveCount(5);

  const one = scale.first();
  // Шкала ниже сгиба, под нижним меню: мышь жмёт по координатам, поэтому
  // ставим её в середину экрана.
  await one.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = (await one.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();

  // Удержание не отметило силы.
  await expect(one).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('button', { name: /Удалить с «Сегодня»/ }).click();
  await expect(scale).toHaveCount(0);
  const row = page.getByRole('button', { name: 'Скрыто: Энергия' });
  await expect(row).toBeVisible();

  await page.reload();
  await expect(row).toBeVisible();
  await expect(scale).toHaveCount(0);

  await row.click();
  await page.getByRole('button', { name: 'Показать «Энергия» на «Сегодня»' }).click();
  await expect(scale).toHaveCount(5);
  await expect(row).toHaveCount(0);
});

test('короткий тап по плашке работает как раньше', async ({ page }) => {
  await openApp(page, './');
  await page.getByRole('button', { name: /^3 — / }).click();
  await expect(page.getByRole('button', { name: /^3 — / })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /Удалить с «Сегодня»/ })).toHaveCount(0);
});

// Карточка полосы держит свой слой (transform) и обрезает содержимое: меню в ней
// открывалось размером с карточку, и «Удалить» под ней не было видно.
test('меню погоды в одной полосе с привычками открывается на весь экран и убирает только погоду', async ({ page }) => {
  await page.route(OPEN_METEO_MATCH, (r) =>
    r.fulfill({
      json: {
        current: { temperature_2m: -4, apparent_temperature: -9, weather_code: 2, is_day: 1 },
        daily: { temperature_2m_max: [-2], temperature_2m_min: [-8] },
      },
    }),
  );
  await openApp(page, './');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.habits.put({
      id: 'hb1', createdAt: now, updatedAt: now, deletedAt: null, name: 'Отжимания', emoji: '💪', color: '#57c07a', goalId: null,
      schedule: { type: 'daily', interval: 1 }, sortOrder: 1000, archivedAt: null,
    } as never);
  });
  await page.getByText('Отжимания').click();
  await expect(page.getByRole('heading', { name: /Привычки/ })).toContainText('1/1');
  await page.reload();
  const band = page.getByLabel('Сегодня коротко');
  await expect(band).toContainText('Привычки');
  const weather = (await band.getByText('Малооблачно').boundingBox())!;

  await page.mouse.move(weather.x + 20, weather.y + 8);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();
  const { width, height } = page.viewportSize()!;
  expect(await page.getByRole('dialog', { name: 'Погода' }).boundingBox()).toEqual({ x: 0, y: 0, width, height });
  await page.getByRole('button', { name: /Удалить с «Сегодня»/ }).click({ timeout: 5000 });
  await expect(band).not.toContainText('Малооблачно');
  await expect(band).toContainText('Привычки');
});

// Влад, 31.12.2026, снимок дня без задач с обведёнными «Спортом» и «Скрыто»:
// «смести в самый низ». Место под «+» пустовало, а блоки висели над ним.
test('ниже задач всё прижато к низу: «Скрыто» — слева от «+», и на коротком дне, и в конце длинного', async ({ page }) => {
  await openApp(page, './', { todayHidden: ['quick-add', 'energy', 'reminders'] });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.workouts.put({
      id: 'w1', createdAt: now, updatedAt: now, deletedAt: null, date: '2026-01-05', type: 'run', minutes: 20,
      distanceKm: 3, intensity: null, note: '',
    } as never);
  });
  const sport = page.getByTestId('sport-today').locator('.card');
  const row = page.getByRole('button', { name: /^Скрыто: / });
  await expect(sport).toBeVisible();
  // Служебные строки сверху и снизу — не про этот экран: у Влада их нет.
  await page.evaluate(() =>
    document.querySelectorAll<HTMLElement>('#app-scroll button[aria-label="Скрыть"]').forEach((b) => b.click()),
  );
  await expect(page.getByText('Нет синхронизации и облачной копии')).toHaveCount(0);

  const check = async (when: string) => {
    const [s, r, plus, nav] = await Promise.all(
      [sport, row, page.getByRole('button', { name: 'Добавить', exact: true }), page.locator('nav').last()].map((l) =>
        l.boundingBox().then((b) => b!),
      ),
    );
    expect(nav.y - (r.y + r.height), `${when}: под «Скрыто» пусто`).toBeLessThanOrEqual(20);
    expect(nav.y, `${when}: «Скрыто» под нижней панелью`).toBeGreaterThanOrEqual(r.y + r.height);
    expect(r.x + r.width, `${when}: «Скрыто» заходит под «+»`).toBeLessThanOrEqual(plus.x);
    expect(s.y + s.height, `${when}: «Спорт» заходит под «+»`).toBeLessThanOrEqual(plus.y);
    expect(r.y - (s.y + s.height), `${when}: «Спорт» оторвался от низа`).toBeLessThanOrEqual(24);
  };
  await check('день без задач');

  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const now = new Date().toISOString();
    await db.tasks.bulkPut(
      Array.from({ length: 12 }, (_, i) => ({
        id: `t${i}`, createdAt: now, updatedAt: now, deletedAt: null, title: `Дело ${i + 1}`, notes: '', projectId: null,
        goalId: null, priority: 0, dueDate: todayKey(), dueTime: null, duration: null, remindBefore: null, completedAt: null,
        checklist: [], recurrence: null, tags: [], sortOrder: (i + 1) * 1000,
      })) as never,
    );
  });
  await expect(page.locator('[data-task-id]')).toHaveCount(12);
  await page.locator('#app-scroll').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await check('конец длинного дня');

  // «+» сдвинули на пиксель (дрожь на удержании) — строка на месте; унесли
  // влево — уходит из-под кнопки наверх.
  const put = (x: number) =>
    page.evaluate(async (x) => {
      const { db } = await import('/src/db/db.ts');
      await db.settings.update('app', { fabPosition: { x, y: 9999 } });
    }, x);
  const plus = page.getByRole('button', { name: 'Добавить', exact: true });
  await put((await plus.boundingBox())!.x - 1);
  await expect.poll(() => plus.evaluate((el) => el.style.left)).not.toBe('');
  await page.locator('#app-scroll').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await check('«+» дрогнул');
  await put(12);
  await expect
    .poll(async () => {
      await page.locator('#app-scroll').evaluate((el) => el.scrollTo(0, el.scrollHeight));
      const [r, p] = await Promise.all([row, plus].map((l) => l.boundingBox().then((b) => b!)));
      return p.x < 20 && r.y + r.height <= p.y;
    })
    .toBe(true);
});
