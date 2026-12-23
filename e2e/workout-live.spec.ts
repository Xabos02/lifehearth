import { test, expect, openApp, answerConfirm, seedLiveWorkout, seedPast, TRAINING_A_ITEMS, TRAINING_A_SETS } from './fixtures';
import type { Locator, Page } from '@playwright/test';

// Живой режим тренировки (канва design/workout-live, вариант Б, 13.12.2026;
// PROTOCOL §21): «Начать тренировку» в форме по шаблону, подходы одной
// кнопкой, отдых с пропуском и «+30 сек», защита от двойного тапа, заметки по
// ходу, свёрнутая строка, итог. Пока идёт — только на устройстве
// (localStorage), в базу — одним разом по «Сохранить тренировку».
//
// Часы подменены (clock.install), но идут сами: всё, что зависит от времени,
// сверяется по меткам состояния, а не ожиданием. Главная кнопка 600 мс после
// нажатия и смены роли не принимает тапов — между шагами часы двигаются
// вперёд руками (runFor), иначе быстрый тест упирался бы в ту же защиту.

const SHEET = 'body > div.fixed.inset-0.z-50';
const LIVE_KEY = 'life-hub-workout-live';

const TEMPLATE_A = { name: 'Тренировка А', totalMinutes: 70, note: 'Запас 1–2 повтора до отказа', items: TRAINING_A_ITEMS };

async function seedTemplate(page: Page) {
  await page.evaluate(async (draft) => {
    const { addTemplate } = await import('/src/features/health/templateRepo.ts');
    await addTemplate(draft as never);
  }, TEMPLATE_A);
}

/** Поля вида на итоге: минуты и километры. */
const minutesOf = (page: Page, kind: string) => page.getByTestId('live-finish').getByRole('textbox', { name: `Минуты: ${kind}` });
const kmOf = (page: Page, kind: string) => page.getByTestId('live-finish').getByRole('textbox', { name: `Дистанция, км: ${kind}` });

interface Live {
  startedAt: number;
  done: Record<string, number>;
  rest: { until: number; total: number } | null;
  view: string;
}
const liveState = (page: Page) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null') as Live | null, LIVE_KEY);
const doneCount = async (page: Page) => Object.keys((await liveState(page))?.done ?? {}).length;

const workouts = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.workouts.toArray()).filter((w) => !w.deletedAt);
  });

/** Сигнал конца отдыха — playAlarm: вибрация 200 мс (звук в headless не
 *  услышать). Отклик на касание (Haptic) — 10 мс, считается отдельно. */
async function countAlarms(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __alarms: number; __taps: number };
    w.__alarms = 0;
    w.__taps = 0;
    navigator.vibrate = ((p: VibratePattern) => {
      if (p === 200) w.__alarms++;
      if (p === 10) w.__taps++;
      return true;
    }) as Navigator['vibrate'];
  });
}
const alarms = (page: Page) => page.evaluate(() => (window as unknown as { __alarms: number }).__alarms);
const taps = (page: Page) => page.evaluate(() => (window as unknown as { __taps: number }).__taps);

test('живая тренировка: старт из шаблона, отдых, двойной тап, перезагрузка, строка, заметка, итог — в базе одна запись live', async ({ page }) => {
  test.setTimeout(120_000);
  await countAlarms(page);
  await page.clock.install({ time: new Date('2026-12-13T19:02:00') });
  await openApp(page, '/more/health');
  await seedTemplate(page);

  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await page.locator(SHEET).getByRole('button', { name: 'Начать тренировку' }).click();
  const startSheet = page.getByTestId('live-start-sheet');
  await startSheet.getByRole('button', { name: '4 — Хорошо' }).click();
  await expect(startSheet.getByRole('button', { name: '4 — Хорошо' })).toHaveAttribute('aria-pressed', 'true');
  await startSheet.getByRole('button', { name: /^0,75\sл$/ }).click();
  await startSheet.getByRole('button', { name: 'Старт' }).click();

  const screen = page.getByTestId('live-workout');
  const main = page.getByTestId('live-main-button');
  const card = page.getByTestId('live-card');
  const progress = screen.getByRole('progressbar', { name: 'Прогресс тренировки' });
  await expect(screen).toBeVisible();
  // Форма и «Перед стартом» закрылись без вопроса.
  await expect(page.locator(SHEET)).toHaveCount(0);
  await expect(progress).toHaveAttribute('aria-valuemax', '12');

  const tap = async (label: string) => {
    await expect(main).toHaveText(label);
    await main.click();
    await page.clock.runFor(700);
  };

  // Двойной тап, когда роль кнопки не меняется (после бега отдыха нет):
  // второй отбивает защита в обработчике — отмечена одна дорожка, и щелчок
  // отклика один (отбитый тап отменён, §6.4).
  await expect(main).toHaveText('Дорожка — готово');
  const taps0 = await taps(page);
  await main.dblclick();
  // После бега силовая начинается сразу — отдыха между видами нет.
  await expect(main).toHaveText('Подход 1 из 4 — готово');
  expect(await doneCount(page)).toBe(1);
  expect((await taps(page)) - taps0).toBe(1);
  await page.clock.runFor(700);
  await expect(card).toContainText('Подтягивания с поясом');
  await expect(card).toContainText('6–8 повторов');
  await expect(card).toContainText('+10–15 кг');
  await expect(card.getByText('Отдых', { exact: true })).toHaveCount(0);

  await tap('Подход 1 из 4 — готово');
  // Галочка → отдых по полю шаблона; на месте «готово» — «Пропустить отдых».
  await expect(card.getByText('Отдых', { exact: true })).toBeVisible();
  await expect(main).toHaveText('Пропустить отдых');
  expect((await liveState(page))?.rest?.total).toBe(120_000);
  await expect(card).toContainText('Подтягивания с поясом · подход 2 из 4');
  await expect(card).toContainText('+10–15 кг');

  await tap('Пропустить отдых');
  await expect(main).toHaveText('Подход 2 из 4 — готово');
  expect((await liveState(page))?.rest).toBeNull();
  expect(await alarms(page)).toBe(0);

  // Двойной тап по «готово»: второй тап приходит в уже «Пропустить отдых» и
  // не должен съесть отдых, а отмечен — один подход.
  await main.dblclick();
  await expect(main).toHaveText('Пропустить отдых');
  await expect(card.getByText('Отдых', { exact: true })).toBeVisible();
  expect(await doneCount(page)).toBe(3);
  await expect(progress).toHaveAttribute('aria-valuenow', '3');

  // «+30 сек» двигает и конец, и длину отдыха.
  const before = (await liveState(page))!.rest!;
  await card.getByRole('button', { name: '+30 сек' }).click();
  await expect.poll(async () => (await liveState(page))?.rest).toEqual({
    until: before.until + 30_000,
    total: before.total + 30_000,
  });
  await expect(card).toContainText(/2:[23]\d/);

  // Отдых кончился по часам — сигнал и снова «готово». Часы на паузе за
  // 100 мс до конца: тап, пришедший сразу после смены роли (палец жал
  // «Пропустить отдых»), не отмечает несделанный подход.
  const { until } = (await liveState(page))!.rest!;
  await page.clock.pauseAt(until - 100);
  await page.clock.runFor(200);
  await expect(main).toHaveText('Подход 3 из 4 — готово');
  await main.click();
  expect(await doneCount(page)).toBe(3);
  await page.clock.resume();
  await expect(card.getByText('Отдых', { exact: true })).toHaveCount(0);
  expect((await liveState(page))?.rest).toBeNull();
  expect(await alarms(page)).toBe(1);

  // Перезагрузка: экран, отметки и часы — от метки старта, а не с нуля.
  const { startedAt } = (await liveState(page))!;
  await page.reload();
  await expect(screen).toBeVisible();
  await expect(main).toHaveText('Подход 3 из 4 — готово');
  await expect(progress).toHaveAttribute('aria-valuenow', '3');
  const shown = (await page.getByTestId('live-clock').innerText()).split(':').map(Number);
  const elapsed = (await page.evaluate(() => Date.now())) - startedAt;
  expect(elapsed).toBeGreaterThan(150_000);
  expect(Math.abs(shown[0] * 60 + shown[1] - elapsed / 1000)).toBeLessThanOrEqual(2);

  // «Вся программа»: отметку можно снять и поставить обратно.
  await screen.getByRole('button', { name: 'Вся программа' }).click();
  const program = page.locator(SHEET);
  await expect(program.getByRole('heading', { name: 'Программа' })).toBeVisible();
  await expect(program.locator('button[aria-pressed="true"]')).toHaveCount(3);
  await program.getByRole('button', { name: 'Снять отметку: Подтягивания с поясом, подход 2' }).click();
  await expect(progress).toHaveAttribute('aria-valuenow', '2');
  await expect(main).toHaveText('Подход 2 из 4 — готово');
  await program.getByRole('button', { name: 'Отметить: Подтягивания с поясом, подход 2' }).click();
  await expect(progress).toHaveAttribute('aria-valuenow', '3');
  await program.getByRole('button', { name: 'Закрыть' }).click();
  await expect(program).toHaveCount(0);

  // Свернуть → строка над таб-баром; тап по строке — обратно на экран.
  await page.clock.runFor(700);
  await screen.getByRole('button', { name: 'Свернуть' }).click();
  const mini = page.getByTestId('live-mini');
  await expect(screen).toHaveCount(0);
  await expect(mini).toContainText('Подтягивания с поясом · подход 3 из 4');
  await mini.click({ position: { x: 24, y: 20 } });
  await expect(screen).toBeVisible();
  await screen.getByRole('button', { name: 'Свернуть' }).click();

  // Тренировка уже идёт — в форме вместо «Начать» возврат к ней.
  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await expect(page.locator(SHEET).getByRole('button', { name: 'Начать тренировку' })).toHaveCount(0);
  // Набранное в форме в тренировку не уходит — «вернуться» спрашивает, как крестик (§5.5).
  await page.locator(SHEET).getByPlaceholder('Что делали, как самочувствие…', { exact: true }).fill('Ещё прогулка');
  await page.locator(SHEET).getByRole('button', { name: 'Идёт тренировка — вернуться' }).click();
  expect(await answerConfirm(page, true)).toContain('Закрыть без сохранения?');
  await expect(screen).toBeVisible();
  await expect(page.locator(SHEET)).toHaveCount(0);
  await screen.getByRole('button', { name: 'Свернуть' }).click();

  // Галочка в строке отмечает текущий подход, дальше — отдых.
  await mini.getByRole('button', { name: 'Отметить подход' }).click();
  await expect(mini).toContainText('Отдых');
  expect(await doneCount(page)).toBe(4);

  // «Сегодня»: «Идёт тренировка» и «Вернуться».
  await page.evaluate(() => {
    history.pushState({}, '', '/');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  const today = page.getByTestId('sport-today-live');
  await expect(today).toContainText('Идёт тренировка');
  await expect(today).toContainText('Тренировка А');
  await today.getByRole('button', { name: 'Вернуться' }).click();
  await expect(screen).toBeVisible();
  await expect(card.getByText('Отдых', { exact: true })).toBeVisible();

  // Заметка во время отдыха цепляется к только что сделанному подходу.
  await screen.getByRole('button', { name: 'Заметка' }).click();
  const note = page.locator(SHEET);
  await note.getByLabel('Текст заметки').fill('Пояс натирает');
  await note.getByRole('button', { name: 'Добавить' }).click();
  await expect(note).toContainText('Уже записано · 1');
  await expect(note).toContainText('Подтягивания с поясом · подход 3');
  await expect(note.getByLabel('Текст заметки')).toHaveValue('');
  await note.getByRole('button', { name: 'Закрыть' }).click();
  await expect(note).toHaveCount(0);

  // Итог: плитки, самочувствие после, «Как прошло» → в базу одним разом.
  await screen.getByRole('button', { name: 'Закончить', exact: true }).click();
  const finish = page.getByTestId('live-finish');
  await expect(finish).toContainText('4 из 12');
  // Минуты вида — по отметкам: дорожку отметили в первые секунды — 1 мин, а не 12 из формы.
  await expect(minutesOf(page, 'Бег')).toHaveValue('1');
  await expect(kmOf(page, 'Бег')).toHaveValue('2');
  await expect(finish).toContainText('0,75 л');
  await expect(finish).toContainText('до старта: Хорошо');
  await expect(finish).toContainText('Заметки по ходу · 1');
  // Бокс не начинали — на итоге он помечен и в запись не идёт.
  await expect(finish).toContainText(/Бокс\s*не отмечено — в запись не войдёт/);
  await finish.getByRole('button', { name: '3 — Рабочий режим' }).click();
  await finish.getByRole('button', { name: 'Тяжело', exact: true }).click();
  // Выбор на итоге переживает «К тренировке» и возврат.
  await finish.getByRole('button', { name: 'К тренировке' }).click();
  await screen.getByRole('button', { name: 'Закончить', exact: true }).click();
  await expect(finish.getByRole('button', { name: '3 — Рабочий режим' })).toHaveAttribute('aria-pressed', 'true');
  await expect(finish.getByRole('button', { name: 'Тяжело', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // Часы итога стоят — конец от «Закончить»; идущий отдых «Закончить» снял:
  // его конец (≈2 мин) проходит без колокольчика над итогом.
  const duration = finish.locator('p.text-5xl');
  const shownDuration = await duration.innerText();
  const alarmsBefore = await alarms(page);
  await page.clock.runFor(130_000);
  await expect(duration).toHaveText(shownDuration);
  expect(await alarms(page)).toBe(alarmsBefore);
  await finish.getByRole('button', { name: 'Сохранить тренировку' }).click();
  await expect(screen).toHaveCount(0);
  await expect(page.getByText('Тренировка сохранена')).toBeVisible();

  await expect.poll(async () => (await workouts(page)).length).toBe(2);
  const saved = await workouts(page);
  expect(new Set(saved.map((w) => w.groupId)).size).toBe(1);
  expect(saved[0].groupId).not.toBeNull();
  expect(saved.every((w) => w.date === '2026-12-13' && w.effort === 3)).toBe(true);
  // live — только в первой записи занятия (бег), остальные без поля.
  const withLive = saved.filter((w) => w.live);
  expect(withLive.map((w) => w.type)).toEqual(['run']);
  const live = withLive[0].live!;
  expect(live).toMatchObject({ setsDone: 4, setsTotal: 12, feelBefore: 4, feelAfter: 3, waterMl: 750 });
  expect(live.startedAt).toBe(new Date(startedAt).toISOString());
  // Конец — «Закончить», а не «Сохранить»: две минуты на итоге в тренировку не вошли.
  expect((await page.evaluate(() => Date.now())) - Date.parse(live.endedAt)).toBeGreaterThanOrEqual(130_000);
  expect(live.notes).toHaveLength(1);
  expect(live.notes![0]).toMatchObject({ text: 'Пояс натирает', where: 'Подтягивания с поясом · подход 3' });
  // Бокс не отмечали — его не делали, записи нет; дорожка — минуты по отметкам.
  expect(saved.map((w) => w.type).sort()).toEqual(['run', 'strength']);
  expect(saved.find((w) => w.type === 'run')!.minutes).toBe(1);
  expect(await liveState(page)).toBeNull();

  // Правка записи с live — «Как шла тренировка» только для чтения.
  await page.goto('/more/health');
  const todaySection = page.locator('section', { has: page.getByRole('heading', { name: 'Сегодня', exact: true }) });
  await todaySection.getByRole('button', { name: /^Бег/ }).click();
  const form = page.locator(SHEET);
  await expect(form).toContainText('Как шла тренировка');
  await expect(form).toContainText(/19:0\d–\d\d:\d\d · /);
  await expect(form).toContainText('Самочувствие: Хорошо → Рабочий режим');
  await expect(form).toContainText(/Воды с собой: 0,75\sл/);
  await expect(form).toContainText('Подходов: 4 из 12');
  await expect(form).toContainText('Пояс натирает');
});

test('прошедший день и правка записи — без «Начать тренировку», «Сохранить» основной', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-13T12:00:00'));
  await openApp(page, '/more/health');
  await seedTemplate(page);
  const sheet = page.locator(SHEET);
  const save = sheet.getByRole('button', { name: 'Сохранить', exact: true });

  // Новая на сегодня: «Сохранить» второстепенная — главная «Начать тренировку».
  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await expect(sheet.getByRole('button', { name: 'Начать тренировку' })).toBeVisible();
  await expect(save).toHaveClass(/bg-lh-surface-2/);
  await save.click();
  await expect(sheet).toHaveCount(0);
  // Правка СЕГОДНЯШНЕЙ записи — без живого режима, «Сохранить» основная.
  const todaySection = page.locator('section', { has: page.getByRole('heading', { name: 'Сегодня', exact: true }) });
  await todaySection.getByRole('button', { name: /^Бег/ }).click();
  await expect(save).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Начать тренировку' })).toHaveCount(0);
  await expect(sheet.getByText('или записать прошедшую')).toHaveCount(0);
  await expect(save).toHaveClass(/bg-lh-accent/);
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  await expect(sheet).toHaveCount(0);

  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await expect(sheet.getByRole('button', { name: 'Начать тренировку' })).toBeVisible();
  // Дату в форме перевели на вчера — живой режим пропадает.
  await sheet.locator('input[type="date"]').fill('2026-12-12');
  await expect(sheet.getByRole('button', { name: 'Начать тренировку' })).toHaveCount(0);
  await expect(sheet.getByText('или записать прошедшую')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(sheet).toHaveCount(0);

  // Вчера на барабане: чип открывает форму без «Начать тренировку».
  const wheel = page.getByTestId('workout-week');
  await wheel.locator('button[aria-pressed="true"]').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('heading', { name: '12 декабря, суббота' })).toBeVisible();
  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await expect(sheet.locator('input[type="date"]')).toHaveValue('2026-12-12');
  await expect(sheet.getByRole('button', { name: 'Начать тренировку' })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  await expect(sheet).toHaveCount(0);

  // Правка записи — тоже без него.
  const day = page.locator('section', { has: page.getByRole('heading', { name: '12 декабря, суббота' }) });
  await day.getByRole('button', { name: /^Силовая/ }).click();
  await expect(sheet.getByRole('button', { name: 'Сохранить', exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Начать тренировку' })).toHaveCount(0);
});

test('восстановление: свёрнутая строка и итог после перезагрузки, истёкший отдых и мусор снимаются', async ({ page }) => {
  await openApp(page, '/more/health');
  const screen = page.getByTestId('live-workout');

  await seedLiveWorkout(page, { view: 'mini' });
  await page.goto('/more/health');
  await expect(page.getByTestId('live-mini')).toContainText('Подтягивания с поясом · подход 2 из 4');
  await expect(screen).toHaveCount(0);
  // Номер подхода виден целиком: режется имя, а не «подход 2 из 4» — ни в
  // строке над таб-баром, ни на «Сегодня».
  const fits = (l: ReturnType<Page['getByText']>) => l.evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(await fits(page.getByTestId('live-mini').getByText(/подход 2 из 4/))).toBe(true);
  await page.goto('/');
  expect(await fits(page.getByTestId('sport-today-live').getByText(/подход 2 из 4/))).toBe(true);

  await seedLiveWorkout(page, { view: 'finish' });
  await page.goto('/more/health');
  await expect(page.getByTestId('live-finish')).toContainText('2 из 12');
  await expect(page.getByTestId('live-finish')).toContainText('Пояс натирает');

  // Отдых кончился, пока приложение было закрыто, — сразу следующий подход.
  await seedLiveWorkout(page, { restMs: -5_000 });
  await page.goto('/more/health');
  await expect(page.getByTestId('live-main-button')).toHaveText('Подход 2 из 4 — готово');
  await expect(page.getByTestId('live-card').getByText('Отдых', { exact: true })).toHaveCount(0);

  // Битое состояние — ни экрана, ни строки, ключ стёрт.
  await page.evaluate((k) => localStorage.setItem(k, '{"v":1,"startedAt":"вчера"}'), LIVE_KEY);
  await page.goto('/more/health');
  await expect(page.getByTestId('workout-week')).toBeVisible();
  await expect(screen).toHaveCount(0);
  await expect(page.getByTestId('live-mini')).toHaveCount(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), LIVE_KEY)).toBeNull();

  // Битый вид в программе: провайдер снаружи ErrorBoundary — без проверки
  // при загрузке приложение падало бы пустым экраном на каждом запуске.
  await page.evaluate(
    (k) => localStorage.setItem(k, JSON.stringify({ v: 1, startedAt: 1, date: '2026-12-13', items: [{ type: 'strength', exercises: [null] }], done: {} })),
    LIVE_KEY,
  );
  await page.goto('/more/health');
  await expect(page.getByTestId('workout-week')).toBeVisible();
  await expect(screen).toHaveCount(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), LIVE_KEY)).toBeNull();
});

test('отдых — только внутри вида: после изометрии раунд бокса начинается сразу', async ({ page }) => {
  await openApp(page, '/more/health');
  // Отмечено всё до первого подхода изометрии включительно.
  await seedLiveWorkout(page, { done: TRAINING_A_SETS.slice(0, TRAINING_A_SETS.indexOf('1.2.0') + 1) });
  await page.goto('/more/health');
  const main = page.getByTestId('live-main-button');
  await expect(main).toHaveText('Подход 2 из 2 — готово');
  await main.click();
  // У изометрии «отдых 30 сек», но дальше другой вид — отдыха нет.
  await expect(main).toHaveText('Раунд 1 — готово');
  await expect(page.getByTestId('live-card').getByText('Отдых', { exact: true })).toHaveCount(0);
  expect((await liveState(page))?.rest).toBeNull();
});

test('конец отдыха, замеченный поздно или по возврату из фона, — молча', async ({ page }) => {
  await countAlarms(page);
  await page.clock.install({ time: new Date('2026-12-13T19:02:00') });
  await openApp(page, '/more/health');
  const main = page.getByTestId('live-main-button');
  const now = () => page.evaluate(() => Date.now());

  // Страница спала: часы ушли вперёд, а таймер отдыха срабатывает позже срока.
  await seedLiveWorkout(page, { restMs: 60_000 });
  await page.goto('/more/health');
  await expect(main).toHaveText('Пропустить отдых');
  await page.clock.setSystemTime((await now()) + 70_000);
  await page.clock.runFor(61_000);
  await expect(main).toHaveText('Подход 2 из 4 — готово');
  expect((await liveState(page))?.rest).toBeNull();
  expect(await alarms(page)).toBe(0);

  // Возврат из фона после конца отдыха — снят сразу, без сигнала и без таймера.
  await seedLiveWorkout(page, { restMs: 60_000 });
  await page.goto('/more/health');
  await expect(main).toHaveText('Пропустить отдых');
  await page.clock.setSystemTime((await now()) + 70_000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  expect((await liveState(page))?.rest).toBeNull();
  await expect(main).toHaveText('Подход 2 из 4 — готово');
  expect(await alarms(page)).toBe(0);
});

test('через полночь и без убранного вида: записи — на день старта и только виды формы', async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.install({ time: new Date('2026-12-13T23:58:00') });
  await openApp(page, '/more/health');
  await seedTemplate(page);
  const sheet = page.locator(SHEET);

  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  // Из шаблона убрали бокс — старт берёт виды формы, а не шаблона.
  await sheet
    .getByTestId('workout-kind')
    .filter({ has: page.getByRole('button', { name: /^Вид: Бокс/ }) })
    .getByRole('button', { name: 'Убрать' })
    .click();
  await sheet.getByRole('button', { name: 'Начать тренировку' }).click();
  await page.getByTestId('live-start-sheet').getByRole('button', { name: 'Старт' }).click();
  const screen = page.getByTestId('live-workout');
  await expect(screen.getByRole('progressbar', { name: 'Прогресс тренировки' })).toHaveAttribute('aria-valuemax', '11');

  await page.clock.runFor(5 * 60_000);
  await screen.getByRole('button', { name: 'Закончить', exact: true }).click();
  const finish = page.getByTestId('live-finish');
  // День уже другой — на итоге дата старта, а не «Сегодня».
  await expect(finish).toContainText('13 декабря');
  await expect(finish).not.toContainText('Сегодня');
  await finish.getByRole('button', { name: 'Сохранить тренировку' }).click();

  await expect.poll(async () => (await workouts(page)).length).toBe(2);
  const saved = await workouts(page);
  expect(saved.map((w) => w.type).sort()).toEqual(['run', 'strength']);
  expect(saved.every((w) => w.date === '2026-12-13')).toBe(true);
});

test('вторая вкладка: сохранённую в одной тренировку другая не держит', async ({ page, context }) => {
  await openApp(page, '/more/health');
  await seedLiveWorkout(page, { view: 'finish' });
  await page.goto('/more/health');
  const other = await context.newPage();
  await other.goto('/more/health');
  await expect(other.getByTestId('live-finish')).toBeVisible();

  await page.getByTestId('live-finish').getByRole('button', { name: 'Сохранить тренировку' }).click();
  await expect(page.getByTestId('live-workout')).toHaveCount(0);
  // Вторая вкладка узнала об этом из storage — экрана нет, ключ не воскрес.
  await expect(other.getByTestId('live-workout')).toHaveCount(0);
  await expect(other.getByTestId('live-mini')).toHaveCount(0);
  expect(await other.evaluate((k) => localStorage.getItem(k), LIVE_KEY)).toBeNull();
});

test('в запись — только сделанное: 2 подхода из 4, без брусьев, минуты — по часам, имя шаблона — на всех', async ({ page }) => {
  await openApp(page, '/more/health');
  // Засев — состояние прежней версии: ни endedAt, ни feelAfter в нём нет.
  await seedLiveWorkout(page);
  await page.goto('/more/health');
  const screen = page.getByTestId('live-workout');
  const finish = page.getByTestId('live-finish');
  const partial = finish.getByText('В запись пойдут только отмеченные подходы.');
  await page.getByTestId('live-main-button').click();
  await expect(page.getByTestId('live-main-button')).toHaveText('Пропустить отдых');
  await screen.getByRole('button', { name: 'Закончить', exact: true }).click();
  await expect(finish).toContainText('3 из 12');
  await expect(partial).toBeVisible();
  const shown = [await minutesOf(page, 'Бег').inputValue(), await minutesOf(page, 'Силовая').inputValue()];
  await finish.getByRole('button', { name: 'Сохранить тренировку' }).click();

  await expect.poll(async () => (await workouts(page)).length).toBe(2);
  const saved = await workouts(page);
  const run = saved.find((w) => w.type === 'run')!;
  const strength = saved.find((w) => w.type === 'strength')!;
  // Плана здесь 4 подхода подтягиваний, брусья и изометрия.
  expect(strength.exercises!.map((e) => [e.name, e.sets])).toEqual([['Подтягивания с поясом', 2]]);
  expect(run.exercises!.map((e) => e.name)).toEqual(['Дорожка']);
  // Минуты: столько же, сколько на итоге, и в сумме не больше прошедшего (план — 12 + 45).
  expect(shown).toEqual([String(run.minutes), String(strength.minutes)]);
  const live = saved.find((w) => w.live)!.live!;
  const elapsed = (Date.parse(live.endedAt) - Date.parse(live.startedAt)) / 60_000;
  expect(run.minutes + strength.minutes).toBeLessThanOrEqual(Math.ceil(elapsed));
  expect(saved.map((w) => w.templateName)).toEqual(['Тренировка А', 'Тренировка А']);

  // Не отмечено ничего — в запись идёт вся программа, и строки про отмеченные нет.
  await seedLiveWorkout(page, { view: 'finish', done: [] });
  await page.goto('/more/health');
  await expect(finish).toContainText('0 из 12');
  await expect(partial).toHaveCount(0);
});

test('«В прошлый раз» и «Вес и повторы»: история по тапу, взятое — в запись, шаблон прежний', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T19:02:00'));
  await openApp(page, '/more/health');
  await seedTemplate(page);
  await seedPast(page, ['Подтягивания с поясом']);
  await seedLiveWorkout(page);
  await page.goto('/more/health');
  const card = page.getByTestId('live-card');
  const sheet = page.locator(SHEET);

  const past = card.getByRole('button', { name: /^В прошлый раз, 19 дек\.?: 4×6–8, \+12,5 кг$/ });
  await past.click();
  await expect(sheet.getByRole('heading', { name: 'Подтягивания с поясом' })).toBeVisible();
  await expect(sheet.getByTestId('exercise-history')).toContainText(/19 дек\.?\s*4×6–8, \+12,5 кг\s*16 дек\.?\s*4×6–8, \+10 кг/);
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  await expect(sheet).toHaveCount(0);

  const edit = card.getByRole('button', { name: 'Вес и повторы' });
  await edit.click();
  const reps = sheet.getByRole('textbox', { name: 'Повторы', exact: true });
  const repsTo = sheet.getByRole('textbox', { name: 'Повторы, до' });
  const weight = sheet.getByRole('textbox', { name: 'Вес' });
  await expect(sheet.getByRole('heading', { name: 'Подтягивания с поясом' })).toBeVisible();
  await expect(reps).toHaveValue('6');
  await expect(repsTo).toHaveValue('8');
  await expect(weight).toHaveValue('+10–15 кг');
  await expect(sheet.getByText('В прошлый раз: 4×6–8, +12,5 кг')).toBeVisible();
  await expect(sheet.getByText('Запишется в эту тренировку. Шаблон не изменится.')).toBeVisible();

  // Набранное крестик не выбрасывает молча (§5.5); границы встают по порядку.
  await weight.fill('+12,5 кг');
  await reps.fill('7');
  await repsTo.fill('5');
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  expect(await answerConfirm(page, false)).toContain('Закрыть без сохранения?');
  await expect(weight).toHaveValue('+12,5 кг');
  await sheet.getByRole('button', { name: 'Готово' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(card).toContainText('5–7 повторов');
  await expect(card).not.toContainText('+10–15 кг');

  // Правка — в состоянии на устройстве: перезагрузку переживает.
  await page.goto('/more/health');
  await expect(card).toContainText('5–7 повторов');
  await page.getByTestId('live-workout').getByRole('button', { name: 'Закончить', exact: true }).click();
  await page.getByTestId('live-finish').getByRole('button', { name: 'Сохранить тренировку' }).click();
  await expect.poll(async () => (await workouts(page)).filter((w) => w.date === '2026-12-23').length).toBe(2);
  const strength = (await workouts(page)).find((w) => w.date === '2026-12-23' && w.type === 'strength')!;
  expect(strength.exercises).toEqual([
    { name: 'Подтягивания с поясом', sets: 1, reps: 5, repsTo: 7, weight: '+12,5 кг', rest: '2 мин', note: 'Разминка 1×5–6' },
  ]);
  const template = await page.evaluate(async () => (await (await import('/src/db/db.ts')).db.workoutTemplates.toArray())[0].items);
  expect(template).toEqual(TRAINING_A_ITEMS);
});

test('iPhone SE: карточка с длинным названием, пометкой и «В прошлый раз» — целиком, кнопка видна', async ({ page }) => {
  const LONG = 'Жим гантелей на наклонной скамье';
  await page.setViewportSize({ width: 375, height: 667 });
  await page.clock.setFixedTime(new Date('2026-12-23T19:02:00'));
  await openApp(page, '/more/health');
  await seedPast(page, [LONG]);
  await seedLiveWorkout(page);
  await page.evaluate(
    ({ k, name }) => {
      const s = JSON.parse(localStorage.getItem(k)!);
      // Пометка — заведомо в две строки: у коротких перенос зависел от системы.
      Object.assign(s.items[1].exercises[0], { name, note: 'Разминка 1×5–6, рабочие подходы без раскачки корпуса и рывков' });
      localStorage.setItem(k, JSON.stringify(s));
    },
    { k: LIVE_KEY, name: LONG },
  );
  await page.goto('/more/health');
  const card = page.getByTestId('live-card');
  await expect(card.getByRole('button', { name: /^В прошлый раз/ })).toBeVisible();
  const fit = await card.evaluate((el) => {
    const c = el.getBoundingClientRect();
    const box = el.parentElement!.getBoundingClientRect();
    return c.top >= box.top && c.bottom <= box.bottom;
  });
  expect(fit).toBe(true);
  await expect(page.getByTestId('live-main-button')).toBeInViewport({ ratio: 1 });
});

test('план не уходит под видом сделанного: карандаш в программе и на итоге, «по плану» — в журнале и «В прошлый раз»', async ({ page }) => {
  test.setTimeout(90_000);
  await page.clock.setFixedTime(new Date('2026-12-23T19:02:00'));
  await openApp(page, '/more/health');
  await seedTemplate(page);
  const sheet = page.locator(SHEET);
  const screen = page.getByTestId('live-workout');
  const finish = page.getByTestId('live-finish');
  const made = page.getByTestId('live-made');
  const hint = finish.getByText('Нажмите, чтобы записать, сколько вышло на самом деле.');

  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await sheet.getByRole('button', { name: 'Начать тренировку' }).click();
  await page.getByTestId('live-start-sheet').getByRole('button', { name: 'Старт' }).click();

  // «Вся программа»: по подходу подтягиваний, брусьев и изометрии; карандаш
  // правит взятое поверх программы, отметки на месте.
  await screen.getByRole('button', { name: 'Вся программа' }).click();
  for (const name of ['Подтягивания с поясом', 'Брусья с поясом', 'Изометрия на шею'])
    await sheet.getByRole('button', { name: `Отметить: ${name}, подход 1` }).click();
  await sheet.getByRole('button', { name: 'Изменить: Подтягивания с поясом' }).click();
  const edit = sheet.last();
  await edit.getByRole('textbox', { name: 'Повторы', exact: true }).fill('7');
  await edit.getByRole('textbox', { name: 'Повторы, до' }).fill('');
  await edit.getByRole('textbox', { name: 'Вес' }).fill('+12,5 кг');
  await edit.getByRole('button', { name: 'Готово' }).click();
  await expect(sheet).toHaveCount(1);
  await expect(sheet.getByRole('heading', { name: 'Программа' })).toBeVisible();
  await expect(sheet).toContainText('4×7 · +12,5 кг');
  await expect(sheet.locator('button[aria-pressed="true"]')).toHaveCount(3);
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  await screen.getByRole('button', { name: 'Закончить', exact: true }).click();

  // Итог: сделанное списком; неподтверждённый диапазон — «по плану».
  const row = (name: string) => made.getByRole('button', { name });
  await expect(made.getByRole('button')).toHaveCount(3);
  await expect(row('Подтягивания с поясом')).toHaveText(/1×7, \+12,5\sкг$/);
  await expect(row('Брусья с поясом')).toHaveText(/1×8–10, \+15–20\sкг\s*по плану$/);
  await expect(row('Изометрия на шею')).toHaveText(/1×12–15\sсек\s*по плану$/);
  await expect(hint).toBeVisible();
  // «Готово» без правки — подтвердил: метки нет.
  await row('Изометрия на шею').click();
  await expect(sheet.getByRole('textbox', { name: 'Секунды', exact: true })).toHaveValue('12');
  await sheet.getByRole('button', { name: 'Готово' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row('Изометрия на шею')).toHaveText(/1×12–15\sсек$/);
  await expect(hint).toBeVisible();
  await finish.getByRole('button', { name: 'Сохранить тренировку' }).click();

  await expect.poll(async () => (await workouts(page)).length).toBe(1);
  expect((await workouts(page))[0].exercises!.map((e) => [e.name, e.reps, e.repsTo, e.weight, e.plan])).toEqual([
    ['Подтягивания с поясом', 7, undefined, '+12,5 кг', undefined],
    ['Брусья с поясом', 8, 10, '+15–20 кг', true],
    ['Изометрия на шею', 12, 15, undefined, undefined],
  ]);
  const template = await page.evaluate(async () => (await (await import('/src/db/db.ts')).db.workoutTemplates.toArray())[0].items);
  expect(template).toEqual(TRAINING_A_ITEMS);

  // Занятие и история упражнения — с той же подписью.
  const recent = page.locator('section', { has: page.getByRole('heading', { name: 'Недавние', exact: true }) });
  await recent.getByRole('button', { name: /^Тренировка А/ }).click();
  const session = page.getByTestId('workout-session');
  await expect(session.getByText('по плану')).toHaveCount(1);
  await session.getByRole('button', { name: /^Брусья с поясом/ }).click();
  await expect(page.getByTestId('exercise-history')).toHaveText(/1×8–10, \+15–20\sкг\s*по плану/);

  // Следующая живая: «В прошлый раз» — тоже план, на экране и в шторке.
  await seedLiveWorkout(page, { done: TRAINING_A_SETS.slice(0, 5) });
  await page.goto('/more/health');
  const card = page.getByTestId('live-card');
  await expect(card.getByRole('button', { name: /^В прошлый раз, 23 дек\.?: 1×8–10, \+15–20 кг \(по плану\)$/ })).toBeVisible();
  await card.getByRole('button', { name: 'Вес и повторы' }).click();
  await expect(sheet.getByText('В прошлый раз: 1×8–10, +15–20 кг (по плану)')).toBeVisible();
});

test('минуты на итоге: правка переживает возврат и перезагрузку, пустое — посчитанное, в запись — своё', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedLiveWorkout(page, { view: 'finish' });
  await page.goto('/more/health');
  const finish = page.getByTestId('live-finish');
  const [run, strength] = [minutesOf(page, 'Бег'), minutesOf(page, 'Силовая')];
  await expect(run).toHaveValue('4');
  await expect(strength).toHaveValue('11');
  // Бокс не отмечен — в запись не идёт, и править нечего.
  await expect(minutesOf(page, 'Бокс')).toHaveCount(0);

  await run.fill('12');
  await strength.fill('');
  await expect(strength).toHaveValue('');
  await strength.blur();
  await expect(strength).toHaveValue('11');
  await strength.fill('2000');
  await strength.blur();
  await expect(strength).toHaveValue('1440');
  await strength.fill('40');

  await finish.getByRole('button', { name: 'К тренировке' }).click();
  await page.getByTestId('live-workout').getByRole('button', { name: 'Закончить', exact: true }).click();
  await expect(run).toHaveValue('12');
  await page.goto('/more/health');
  await expect(strength).toHaveValue('40');
  await finish.getByRole('button', { name: 'Сохранить тренировку' }).click();
  await expect.poll(async () => (await workouts(page)).length).toBe(2);
  expect((await workouts(page)).map((w) => [w.type, w.minutes]).sort()).toEqual([['run', 12], ['strength', 40]]);
});

test('километры на итоге: план правится на месте, пустое — без дистанции, в запись и темп — своё', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedLiveWorkout(page, { view: 'finish' });
  await page.goto('/more/health');
  const finish = page.getByTestId('live-finish');
  const km = kmOf(page, 'Бег');
  await expect(km).toHaveValue('2');
  // У силовой дистанции в программе нет — и поля нет.
  await expect(kmOf(page, 'Силовая')).toHaveCount(0);

  // По знаку, как с клавиатуры: запятая не съедается, третий знак не входит.
  await km.fill('');
  await km.pressSequentially('1,257');
  await expect(km).toHaveValue('1,25');
  await km.fill('1.5');
  await km.blur();
  await expect(km).toHaveValue('1,5');

  await finish.getByRole('button', { name: 'К тренировке' }).click();
  await page.getByTestId('live-workout').getByRole('button', { name: 'Закончить', exact: true }).click();
  await expect(km).toHaveValue('1,5');
  await page.goto('/more/health');
  await expect(km).toHaveValue('1,5');
  await minutesOf(page, 'Бег').fill('9');
  await finish.getByRole('button', { name: 'Сохранить тренировку' }).click();
  const kms = async () => (await workouts(page)).filter((w) => w.type === 'run').map((w) => w.distanceKm);
  await expect.poll(kms).toEqual([1.5]);
  // Темп — от сделанного: 9 мин на 1,5 км, а не на 2 км плана.
  await page.getByRole('button', { name: /^Тренировка А/ }).last().click();
  await expect(page.getByTestId('workout-session')).toContainText('9 мин · 1,5 км · 6:00 /км');

  await seedLiveWorkout(page, { view: 'finish' });
  await page.goto('/more/health');
  await km.fill('');
  await km.blur();
  await expect(km).toHaveValue('');
  await page.goto('/more/health');
  await expect(km).toHaveValue('');
  await finish.getByRole('button', { name: 'Сохранить тренировку' }).click();
  await expect.poll(async () => (await kms()).sort()).toEqual([1.5, null]);
});

test('вернулся с итога и отметил ещё подход — минуты этого вида снова по часам, правка другого цела', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedLiveWorkout(page, { view: 'finish' });
  await page.goto('/more/health');
  const screen = page.getByTestId('live-workout');
  const [run, strength] = [minutesOf(page, 'Бег'), minutesOf(page, 'Силовая')];
  const back = () => page.getByTestId('live-finish').getByRole('button', { name: 'К тренировке' }).click();
  const finish = () => screen.getByRole('button', { name: 'Закончить', exact: true }).click();
  await expect(strength).toHaveValue('11');
  await run.fill('12');
  await strength.fill('40');

  await back();
  await page.getByTestId('live-main-button').click();
  await expect(page.getByTestId('live-main-button')).toHaveText('Пропустить отдых');
  await finish();
  // От дорожки (14 минут назад) до подхода, отмеченного сейчас.
  await expect(strength).toHaveValue('14');
  await expect(run).toHaveValue('12');

  // Снятая отметка — тоже: время вида снова до первого подхода.
  await strength.fill('40');
  await back();
  await screen.getByRole('button', { name: 'Вся программа' }).click();
  const program = page.locator(SHEET);
  await program.getByRole('button', { name: 'Снять отметку: Подтягивания с поясом, подход 2' }).click();
  await program.getByRole('button', { name: 'Закрыть' }).click();
  await expect(program).toHaveCount(0);
  await finish();
  await expect(strength).toHaveValue('11');
  await expect(run).toHaveValue('12');
});

test('километры на итоге — и без плана: у бега поле есть, у силовой нет, вписанное — в записи', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedLiveWorkout(page, { view: 'finish' });
  await page.evaluate((k) => {
    const s = JSON.parse(localStorage.getItem(k)!);
    s.items[0].distanceKm = null;
    localStorage.setItem(k, JSON.stringify(s));
  }, LIVE_KEY);
  await page.goto('/more/health');
  const km = kmOf(page, 'Бег');
  await expect(km).toHaveValue('');
  await expect(kmOf(page, 'Силовая')).toHaveCount(0);
  await km.fill('3,4');
  await page.getByTestId('live-finish').getByRole('button', { name: 'Сохранить тренировку' }).click();
  await expect.poll(async () => (await workouts(page)).filter((w) => w.type === 'run').map((w) => w.distanceKm)).toEqual([3.4]);
});

for (const width of [375, 320])
  test(`${width} px: «км» и «мин» на итоге не теснят название и не вылезают из карточки`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await openApp(page, '/more/health');
    await seedLiveWorkout(page, { view: 'finish', done: TRAINING_A_SETS });
    // Самое длинное из встроенных названий с дистанцией.
    await page.evaluate((k) => {
      const s = JSON.parse(localStorage.getItem(k)!);
      s.items[0].type = 'swim';
      localStorage.setItem(k, JSON.stringify(s));
    }, LIVE_KEY);
    await page.goto('/more/health');
    const finish = page.getByTestId('live-finish');
    const box = async (l: Locator) => (await l.boundingBox())!;
    const [name, km, min, minNext] = await Promise.all([
      box(finish.getByText('Плавание', { exact: true })),
      box(kmOf(page, 'Плавание')),
      box(minutesOf(page, 'Плавание')),
      box(minutesOf(page, 'Силовая')),
    ]);
    expect(name.height, 'название в одну строку').toBeLessThan(30);
    // Рядом — правее названия, не встали — ниже него.
    expect(km.x >= name.x + name.width || km.y >= name.y + name.height).toBe(true);
    expect(min.x).toBeGreaterThan(km.x + km.width);
    // Минуты — одной колонкой с соседним видом, то есть внутри карточки.
    expect(Math.abs(min.x - minNext.x)).toBeLessThan(1);
    for (const f of [km, min]) expect(Math.min(f.width, f.height)).toBeGreaterThanOrEqual(44);
  });

test('забыл закончить: часы — от минут, а не 14 часов; «готово» сразу, занимался до «Закончить» — вся половина часа', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T19:02:00'));
  await openApp(page, '/more/health');
  const finish = page.getByTestId('live-finish');
  const clock = finish.locator('p.text-5xl');
  const note = finish.getByText('Похоже, тренировку забыли закончить. Проверьте минуты.');
  const H = 60 * 60_000;
  /** Один бег «30 мин»: начат `ago` назад, «готово» — на пятой секунде. */
  const seedRun = async (ago: number) => {
    await seedLiveWorkout(page);
    await page.evaluate(
      ({ k, ago }) => {
        const s = JSON.parse(localStorage.getItem(k)!);
        const startedAt = Date.now() - ago;
        const items = [{ type: 'run', customLabel: null, customColor: null, minutes: 30, distanceKm: null, exercises: [] }];
        localStorage.setItem(k, JSON.stringify({ ...s, startedAt, items, done: { '0.k': startedAt + 5_000 } }));
      },
      { k: LIVE_KEY, ago },
    );
    await page.goto('/more/health');
    await page.getByTestId('live-workout').getByRole('button', { name: 'Закончить', exact: true }).click();
  };

  await seedRun(H / 2);
  await expect(minutesOf(page, 'Бег')).toHaveValue('30');
  await expect(clock).toHaveText('30:00');
  await expect(note).toHaveCount(0);

  await seedRun(14 * H);
  await expect(note).toBeVisible();
  await expect(minutesOf(page, 'Бег')).toHaveValue('30');
  await expect(clock).toHaveText('30:00');
  await expect(finish).toContainText('05:02–05:32');
  await minutesOf(page, 'Бег').fill('45');
  await expect(clock).toHaveText('45:00');
  await finish.getByRole('button', { name: 'Сохранить тренировку' }).click();
  await expect.poll(async () => (await workouts(page)).length).toBe(1);
  const [w] = await workouts(page);
  expect(w.minutes).toBe(45);
  expect(Date.parse(w.live!.endedAt) - Date.parse(w.live!.startedAt)).toBe(45 * 60_000);

  // С отметками: последняя — 13 часов назад.
  await seedLiveWorkout(page, { view: 'finish' });
  await page.evaluate(
    ({ k, ago }) => {
      const s = JSON.parse(localStorage.getItem(k)!);
      for (const key of Object.keys(s.done)) s.done[key] -= ago;
      localStorage.setItem(k, JSON.stringify({ ...s, startedAt: s.startedAt - ago }));
    },
    { k: LIVE_KEY, ago: 13 * H },
  );
  await page.goto('/more/health');
  await expect(note).toBeVisible();
  await expect(minutesOf(page, 'Силовая')).toHaveValue('11');
  await expect(clock).toHaveText('15:00');
});

test('база не приняла запись: тост, отметки целы, вторая попытка сохраняет', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedLiveWorkout(page, { view: 'finish' });
  await page.goto('/more/health');
  const save = page.getByTestId('live-finish').getByRole('button', { name: 'Сохранить тренировку' });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    db.workouts.bulkAdd = (() => Promise.reject(new Error('QuotaExceededError'))) as never;
  });
  await save.click();
  await expect(page.getByText('Не удалось сохранить тренировку. Данные целы — попробуйте ещё раз')).toBeVisible();
  await expect(save).toBeEnabled();
  expect(await doneCount(page)).toBe(2);
  expect(await workouts(page)).toHaveLength(0);

  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    delete (db.workouts as { bulkAdd?: unknown }).bulkAdd;
  });
  await save.click();
  await expect(page.getByTestId('live-workout')).toHaveCount(0);
  expect(await workouts(page)).toHaveLength(2);
});

test('заметку по ходу можно исправить, удалить и вернуть — в шторке и на итоге', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedLiveWorkout(page);
  await page.goto('/more/health');
  const screen = page.getByTestId('live-workout');
  const sheet = page.locator(SHEET);
  const text = sheet.getByLabel('Текст заметки');
  const old = page.getByRole('button', { name: /^04:30 · Дорожка/ });
  const notes = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).notes as { at: number; text: string; where: string }[], LIVE_KEY);

  await screen.getByRole('button', { name: 'Заметка' }).click();
  // Набранное и не добавленное ждёт, пока правят старую.
  await text.fill('Новая мысль');
  await old.click();
  await expect(text).toHaveValue('Пояс натирает');
  await text.fill('Пояс натирает слева');
  // Крестик набранное не выбрасывает молча (§5.5).
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  expect(await answerConfirm(page, false)).toContain('Закрыть без сохранения?');
  await sheet.getByRole('button', { name: 'Сохранить' }).click();
  await expect(sheet).toContainText('Уже записано · 1');
  await expect(old).toContainText('Пояс натирает слева');
  await expect(text).toHaveValue('Новая мысль');
  await sheet.getByRole('button', { name: 'Добавить' }).click();
  await expect(sheet).toContainText('Уже записано · 2');

  // Удаление — сразу, с «Вернуть» (как у задачи и заметки): встаёт на своё время.
  await old.click();
  await sheet.getByRole('button', { name: 'Удалить' }).click();
  await expect(sheet).toContainText('Уже записано · 1');
  expect((await notes()).map((n) => n.text)).toEqual(['Новая мысль']);
  await page.getByRole('status').getByRole('button', { name: 'Вернуть' }).click();
  await expect(sheet).toContainText('Уже записано · 2');
  expect(await notes()).toMatchObject([{ at: 270_000, text: 'Пояс натирает слева', where: 'Дорожка' }, { text: 'Новая мысль' }]);
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  await expect(sheet).toHaveCount(0);

  // На итоге — та же шторка; после «Сохранить» и «Удалить» закрывается.
  await screen.getByRole('button', { name: 'Закончить', exact: true }).click();
  await old.click();
  await text.fill('Сменить пояс');
  await sheet.getByRole('button', { name: 'Сохранить' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(old).toContainText('Сменить пояс');
  await page.getByRole('button', { name: /Новая мысль$/ }).click();
  await sheet.getByRole('button', { name: 'Удалить' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('live-finish')).toContainText('Заметки по ходу · 1');
  await page.getByTestId('live-finish').getByRole('button', { name: 'Сохранить тренировку' }).click();
  await expect.poll(async () => (await workouts(page)).find((w) => w.live)?.live?.notes).toEqual([{ at: 270_000, text: 'Сменить пояс', where: 'Дорожка' }]);
});

test('320 px: отдых от 10 минут — «+30 сек» внутри карточки', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 660 });
  await openApp(page, '/more/health');
  await seedLiveWorkout(page, { restMs: 28 * 60_000 });
  await page.goto('/more/health');
  const card = page.getByTestId('live-card');
  await expect(card).toContainText(/2[78]:\d\d/);
  const [c, b] = await Promise.all([card.boundingBox(), card.getByRole('button', { name: '+30 сек' }).boundingBox()]);
  expect(b!.x + b!.width).toBeLessThanOrEqual(c!.x + c!.width - 16);
});

test('320 px: на итоге «4×6–8, +10–15 кг» не наезжает на карандаш и не рвётся по тире', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 660 });
  await openApp(page, '/more/health');
  await seedLiveWorkout(page, { view: 'finish', plan: true, done: TRAINING_A_SETS });
  await page.goto('/more/health');
  const row = page.getByTestId('live-made').getByRole('button', { name: 'Подтягивания с поясом' });
  const weight = row.getByText(/^\+10–15\sкг$/);
  const [w, pen] = await Promise.all([weight.boundingBox(), row.locator('svg').boundingBox()]);
  expect(w!.x + w!.width).toBeLessThanOrEqual(pen!.x);
  expect(w!.height).toBeLessThan(30);
});
