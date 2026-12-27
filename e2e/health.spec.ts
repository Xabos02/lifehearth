import { test, expect, openApp, answerConfirm } from './fixtures';
import { addDaysKey } from '../src/lib/dates';

// Раздел «Здоровье» (задача 14): спорт-календарь, ритм «через день», цель
// недели, замеры, импорт CSV.

test('тренировка отмечается с плавающей кнопки и видна в ритме, кольце, календаре', async ({ page }) => {
  await openApp(page, '/more/health');
  const status = page.getByTestId('sport-status');
  await expect(status).toContainText('Первая тренировка');
  await expect(status).toContainText('0/3');

  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await page.getByRole('button', { name: 'Гири', exact: true }).click();
  await page.getByRole('button', { name: 'Тяжело' }).click();
  await page.getByRole('button', { name: 'Сохранить' }).click();

  await expect(status).toContainText('Сегодня уже была');
  await expect(status).toContainText('1/3');
  await expect(status).toContainText('Последняя — сегодня, гири');
  // Точка в сегодняшней ячейке недели и строка в «Недавних».
  await expect(page.getByTestId('workout-week').getByRole('button', { name: /тренировок: 1/ })).toHaveCount(1);
  await expect(page.getByText('тяжело').first()).toBeVisible();

  const stored = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return db.workouts.toArray();
  });
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ type: 'kettlebell', minutes: 30, effort: 3, source: 'manual' });
});

/** Засеять одну тренировку на дату — минуя форму, чтобы проверять экран, а не ввод. */
async function seedWorkout(page: import('@playwright/test').Page, date: string, id = 'w-seed') {
  await page.evaluate(
    async ([d, wid]) => {
      const { db } = await import('/src/db/db.ts');
      const now = new Date().toISOString();
      await db.workouts.put({
        id: wid, createdAt: now, updatedAt: now, deletedAt: null,
        date: d, type: 'kettlebell', minutes: 30, distanceKm: null, effort: null, note: '', source: 'manual',
      });
    },
    [date, id],
  );
}

test('ритм «через день»: вчера была — сегодня отдых, позавчера — сегодня тренировка', async ({ page }) => {
  // Среда: в конце недели «отдых» уступает цели (lastChance), и с настоящей
  // датой тест краснел бы по выходным.
  await page.clock.setFixedTime(new Date('2026-09-16T12:00:00'));
  await openApp(page, '/more/health');
  const today = '2026-09-16';
  const status = page.getByTestId('sport-status');

  await seedWorkout(page, addDaysKey(today, -1));
  await expect(status).toContainText('Сегодня — отдых');
  await expect(status).toContainText('Последняя — вчера');

  await seedWorkout(page, addDaysKey(today, -2));
  await expect(status).toContainText('Сегодня — тренировка');
  await expect(status).toContainText('Последняя — позавчера');

  // При цели 6 дней «отдых» после вчерашней не предлагается.
  await seedWorkout(page, addDaysKey(today, -1));
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Цель: больше' }).click();
  await expect(page.getByTestId('weekly-goal')).toHaveText('6');
  await expect(status).toContainText('Сегодня — тренировка');
});

test('цель недели меняется кнопками и переживает перезагрузку', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Цель: больше' }).click();
  await expect(page.getByTestId('weekly-goal')).toHaveText('4');
  await expect(page.getByTestId('sport-status')).toContainText('0/4');
  await page.reload();
  await expect(page.getByTestId('weekly-goal')).toHaveText('4');
});

test('дни и месяц переключаются; тренировка задним числом ставится на выбранный день', async ({ page }) => {
  // Среда середины месяца: позавчера — в этом же месяце и в той же сетке.
  await page.clock.setFixedTime(new Date('2026-09-16T12:00:00'));
  await openApp(page, '/more/health');
  const wheel = page.getByTestId('workout-week');
  // Все дни, а не только видимые читалке: ей открыт один выбранный.
  const days = wheel.locator('button');
  // Правый край барабана — сегодня, и он выбран: в будущее лента не крутится.
  await expect(days.last()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Сегодня', exact: true })).toHaveCount(0);

  // Позавчера: нажатие сразу выбирает день и докручивает ленту.
  const before = days.nth(-3);
  const label = ((await before.getAttribute('aria-label')) ?? '').split(',')[0];
  await before.click();
  await expect(days.nth(-3)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('wheel-caption')).toContainText('позавчера');
  await expect(page.getByRole('heading', { name: '14 сентября, понедельник' })).toBeVisible();
  await page.getByRole('button', { name: '+ Тренировка' }).click();
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(days.nth(-3)).toHaveAttribute('aria-label', new RegExp(label + '.*тренировок: 1'));

  // «Сегодня» возвращает ленту на правый край.
  await page.getByRole('button', { name: 'Сегодня', exact: true }).click();
  await expect(days.last()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Сегодня', exact: true })).toHaveCount(0);

  // В месячной сетке у того дня тоже точка, а стрелка уводит в прошлый месяц и обратно.
  await page.getByRole('button', { name: 'Месяц' }).click();
  await expect(page.getByTestId('workout-month').getByRole('button', { name: /тренировок: 1/ })).toHaveCount(1);
  const title = page.locator('h2.text-lg').first();
  const thisMonth = await title.innerText();
  await page.getByRole('button', { name: 'Предыдущий месяц' }).click();
  await expect(title).not.toHaveText(thisMonth);
  await page.getByRole('button', { name: 'Следующий месяц' }).click();
  await expect(title).toHaveText(thisMonth);

  // День, выбранный в сетке, — центр барабана после возврата к «Дням».
  await page.getByTestId('workout-month').getByRole('button', { name: new RegExp('^' + label) }).click();
  await page.getByRole('button', { name: 'Дни' }).click();
  await expect(days.nth(-3)).toHaveAttribute('aria-pressed', 'true');
});

test('тап по дню барабана и сразу «Отметить тренировку» — форма открывается на этот день', async ({ page }) => {
  // Подпись под барабаном меняется сразу, а выбор раньше уходил наверх только
  // после остановки ленты (~0,4 с): форма с плавающей кнопки открывалась на
  // прежний день, и тренировка молча записывалась на сегодня.
  await page.clock.setFixedTime(new Date('2026-11-15T12:00:00'));
  await openApp(page, '/more/health');
  const wheel = page.getByTestId('workout-week');
  await expect(wheel.locator('button').last()).toHaveAttribute('aria-pressed', 'true');
  // Оба тапа внутри страницы, через 30 мс: два клика Playwright под нагрузкой
  // расходятся дольше, чем доезжает лента, и ошибка бы не проявилась.
  await wheel.evaluate(async (el) => {
    const days = el.querySelectorAll('button');
    days[days.length - 4].click();
    await new Promise((r) => setTimeout(r, 30));
    (document.querySelector('button[aria-label="Отметить тренировку"]') as HTMLElement).click();
  });
  await expect(page.locator('input[type="date"]')).toHaveValue('2026-11-12');
});

test('после полуночи невыбранный день сам становится новым «сегодня»', async ({ page }) => {
  // PWA открыта с вечера, утром её возвращают: выбранный день стоял на
  // вчерашнем, экран звал его «Сегодня», а форма записывала тренировку на вчера.
  // Запас в час: openApp под нагрузкой идёт секунды, полночь не наступит раньше.
  await page.clock.install({ time: new Date('2026-09-16T23:00:00') });
  await openApp(page, '/more/health');
  const caption = page.getByTestId('wheel-caption');
  await expect(caption).toHaveText('Среда, 16 сентября · сегодня');

  // Экран сам переходит на новые сутки. Полтора часа: строка «01:30» у
  // Playwright — минута тридцать.
  await page.clock.fastForward('01:30:00');
  await expect(caption).toHaveText('Четверг, 17 сентября · сегодня');
  await expect(page.getByRole('heading', { name: 'Сегодня', exact: true })).toBeVisible();

  // И ещё до перерисовки форма — на новых сутках: часы перескочили без
  // таймеров, экран прежний.
  await page.clock.setSystemTime(new Date('2026-09-18T00:00:10'));
  await expect(caption).toHaveText('Четверг, 17 сентября · сегодня');
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await expect(page.locator('input[type="date"]')).toHaveValue('2026-09-18');
});

test('занятие из двух видов — одна тренировка: в подписи дня и после правки одного вида', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await page.getByRole('button', { name: 'Силовая', exact: true }).click();
  await page.getByRole('button', { name: 'Добавить ещё вид', exact: true }).click();
  // Второй набор чипов — у второго вида.
  await page.getByRole('button', { name: 'Растяжка', exact: true }).nth(1).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();

  // Подпись дня для чтения с экрана считала виды: «тренировок: 2» за одно занятие.
  await expect(page.getByTestId('workout-week').getByRole('button', { name: /тренировок: 1/ })).toHaveCount(1);
  const monthTile = page.getByText('тренировок за месяц', { exact: true }).locator('..');
  await expect(monthTile.locator('p').first()).toHaveText('1');

  // Правка минут одного вида выводила его из занятия (groupId → null), и
  // «тренировок за месяц» становилось 2.
  await page.getByRole('button', { name: /^Растяжка/ }).first().click();
  await page.getByPlaceholder('по желанию').first().fill('25');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Растяжка.*25 мин/ }).first()).toBeVisible();
  await expect(monthTile.locator('p').first()).toHaveText('1');

  const rows = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.workouts.toArray()).map((w) => ({ groupId: w.groupId, type: w.type, minutes: w.minutes }));
  });
  const groups = rows.map((r) => r.groupId);
  // Минуты по виду подставляются при смене вида: у силовой — её 45, а не 30 бега.
  expect(rows.find((r) => r.type === 'strength')?.minutes).toBe(45);
  expect(groups).toHaveLength(2);
  expect(groups[0]).toBeTruthy();
  expect(groups[1]).toBe(groups[0]);
});

test('виды занятия — в порядке ввода: строками в карточке дня, одной строкой в «Недавних»', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  // Первый вид — бег по умолчанию, дальше по одному.
  for (const [i, name] of ['Силовая', 'Растяжка', 'Гири'].entries()) {
    await page.getByRole('button', { name: 'Добавить ещё вид', exact: true }).click();
    await page.getByRole('button', { name, exact: true }).nth(i + 1).click();
  }
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();

  // У всех видов занятия была одна метка времени, и список вставал по
  // случайному id: «Растяжка, Бег, Силовая».
  const order = ['Бег', 'Силовая', 'Растяжка', 'Гири'];
  const section = (heading: string) => page.locator('section', { has: page.getByRole('heading', { name: heading, exact: true }) });
  const rows = section('Сегодня').getByRole('button', { name: new RegExp(`^(${order.join('|')})`) });
  await expect(rows).toHaveCount(4);
  expect((await rows.allInnerTexts()).map((s) => s.split('\n')[0])).toEqual(order);
  // «Недавние» — по занятиям (23.12.2026): четыре вида — одна строка.
  await expect(section('Недавние').getByRole('button')).toHaveCount(1);
  await expect(section('Недавние').getByRole('button')).toContainText(order.join(', '));
  // Точка дня в ленте — одна на день и цвета отметки, а не по точке на вид
  // (до 16.11.2026 их было три: бег, силовая, растяжка — каждая своим цветом).
  // Сверяем цвет на экране, а не строку стиля: точка красится через --tone.
  const dots = page.getByTestId('workout-week').locator('button').last().locator('span.rounded-full');
  const green = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.background = 'var(--app-success)';
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  expect(await dots.evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor))).toEqual([green]);
});

test('цвет отметки: по умолчанию зелёный, выбранный перекрашивает точки и переживает перезагрузку', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-16T12:00:00'));
  await openApp(page, '/more/health');
  await seedWorkout(page, '2026-09-15');
  await page.getByRole('button', { name: 'Месяц' }).click();
  // Один цвет на все места с точкой: ячейка месяца и строка «Недавних».
  const cellDot = page
    .getByTestId('workout-month')
    .getByRole('button', { name: /^15 сентября 2026, тренировок: 1/ })
    .locator('.rounded-full');
  const rowDot = page
    .locator('section', { has: page.getByRole('heading', { name: 'Недавние', exact: true }) })
    .getByRole('button', { name: /^Гири/ })
    .locator('.rounded-full');
  const colors = async () => [
    await cellDot.evaluate((e) => (e as HTMLElement).style.getPropertyValue('--tone-dark')),
    await rowDot.evaluate((e) => (e as HTMLElement).style.getPropertyValue('--tone-dark')),
  ];
  await expect.poll(colors).toEqual(['var(--app-success)', 'var(--app-success)']);

  await page.getByRole('button', { name: 'Цвет отметки' }).click();
  await expect(page.getByRole('radio', { name: 'Изумрудный' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'Небесный' }).click();
  await expect(page.getByRole('radio', { name: 'Небесный' })).toHaveAttribute('aria-checked', 'true');
  await expect.poll(colors).toEqual(['var(--app-frost)', 'var(--app-frost)']);
  // Классический — hex: точка красится им, а не остаётся прежней.
  await page.getByRole('radio', { name: 'Зелёный', exact: true }).click();
  await expect.poll(colors).toEqual(['#00a800', '#00a800']);

  await page.reload();
  await page.getByRole('button', { name: 'Месяц' }).click();
  await expect.poll(colors).toEqual(['#00a800', '#00a800']);
  expect(await rowDot.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(0, 168, 0)');
});

test('числа в форме: «30.5» минут — 31, а не 305; у км предел, лишний разделитель не стирает км', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  // Бег по умолчанию: первое поле — минуты, второе — км.
  const minutes = page.getByPlaceholder('по желанию').first();
  const km = page.getByPlaceholder('по желанию').nth(1);

  // Разделитель вырезался, цифры склеивались: «30.5» становилось 305 минутами.
  await minutes.fill('');
  await minutes.pressSequentially('30.5');
  await expect(minutes).toHaveValue('30.5');
  await km.fill('5,2,1');
  await expect(km).toHaveValue('5,21');
  // Без предела 400 цифр записывались как Infinity — «Infinity км» на экране.
  await km.fill('1' + '0'.repeat(400));
  await expect(km).toHaveValue('1000');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();

  const stored = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.workouts.toArray()).map((w) => ({ minutes: w.minutes, km: w.distanceKm }));
  });
  expect(stored).toEqual([{ minutes: 31, km: 1000 }]);
});

test('свой вид без «Добавить»: сохранить нельзя, пока набранное название не добавлено', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  const save = page.getByRole('button', { name: 'Сохранить', exact: true });
  const asTemplate = page.getByRole('button', { name: 'Сделать из этого набора шаблон' });
  const custom = page.getByRole('button', { name: '+ Своё' });

  // Раньше «Сохранить» молча записывала бег, а «Йога» пропадала.
  await custom.click();
  await page.getByPlaceholder('Название вида').fill('Йога');
  await expect(save).toBeDisabled();
  await expect(asTemplate).toBeDisabled();
  // Закрыли поле — передумали: набранное уходит, сохранять снова можно.
  await custom.click();
  await expect(save).toBeEnabled();
  await custom.click();
  await expect(page.getByPlaceholder('Название вида')).toHaveValue('');

  await page.getByPlaceholder('Название вида').fill('Йога');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Йога', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(save).toBeEnabled();
  await save.click();

  const stored = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.workouts.toArray()).map((w) => ({ type: w.type, label: w.customLabel }));
  });
  expect(stored).toEqual([{ type: 'custom', label: 'Йога' }]);

  // Редактор шаблона — те же поля вида и то же правило.
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await page.getByRole('button', { name: 'Из шаблона' }).click();
  await page.getByRole('button', { name: 'Новый шаблон' }).click();
  await page.getByPlaceholder('Например, «День ног»').fill('Утро');
  const saveTemplate = page.getByRole('button', { name: 'Сохранить шаблон' });
  await expect(saveTemplate).toBeEnabled();
  // У шаблона вид свёрнут до строки — чипы раскрывает тап по ней.
  await page.getByRole('button', { name: /^Вид: Силовая/ }).last().click();
  await page.getByRole('button', { name: '+ Своё' }).last().click();
  await page.getByPlaceholder('Название вида').last().fill('Пилатес');
  await expect(saveTemplate).toBeDisabled();
});

test('замер веса: карточка показывает значение, второй за день заменяет первый', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Замеры' }).click();
  const card = page.getByTestId('measure-weight');
  await expect(card).toContainText('Замеров пока нет');

  await card.getByRole('button', { name: '+ замер' }).click();
  await page.getByPlaceholder('75').fill('78,4');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(card).toContainText('78,4');

  await card.getByRole('button', { name: '+ замер' }).click();
  // Форма подставляет записанное чуть позже открытия. Приди оно между
  // выделением и вставкой внутри fill() — в поле «78,478.1» и «Сохранить» серая.
  await expect(page.getByPlaceholder('75')).toHaveValue('78,4');
  await page.getByPlaceholder('75').fill('78.1');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(card).toContainText('78,1');
  const logs = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.metricLogs.toArray()).filter((l) => !l.deletedAt);
  });
  expect(logs).toHaveLength(1);
});

test('импорт CSV из Strava добавляет тренировки и не плодит копии', async ({ page }) => {
  await openApp(page, '/more/health');
  const csv = [
    'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Distance,Moving Time',
    '1,"Sep 1, 2026, 7:01:00 AM","Morning Run",Run,2100,5.21,1920',
    '2,"Sep 3, 2026, 6:02:11 PM","Gym",Weight Training,3300,,3300',
  ].join('\n');
  await page.getByTestId('workout-csv').setInputFiles({ name: 'activities.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await answerConfirm(page, true);
  await expect.poll(async () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.workouts.toArray()).length;
    }),
  ).toBe(2);

  // Человек поправил минуты пробежки в форме. Раньше повтор файла
  // возвращал исходные 32 минуты второй записью.
  await page.getByRole('button', { name: /^Бег/ }).first().click();
  await page.getByPlaceholder('по желанию').first().fill('40');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Бег.*40 мин/ }).first()).toBeVisible();

  // Повтор того же файла — «уже есть», записей по-прежнему две.
  await page.getByTestId('workout-csv').setInputFiles({ name: 'activities.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText('Все записи из файла уже есть.')).toBeVisible();
  const n = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.workouts.toArray()).length;
  });
  expect(n).toBe(2);
});

test('импорт: несуществующая дата не записывается, а уже записанная не роняет «Сегодня» и «Здоровье»', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-15T12:00:00'));
  await openApp(page, '/more/health');
  // Дата, которой нет, — как её оставил импорт прежних версий или привёз синк
  // с другого устройства. Её форматирование бросало RangeError, и вместо
  // экрана было «Что-то пошло не так» — и после перезагрузки тоже.
  await seedWorkout(page, '2026-06-31', 'w-bad');
  await seedWorkout(page, '2026-05-10', 'w-ok');
  await page.goto('/');
  await expect(page.getByTestId('sport-today')).toContainText('10 мая · гири');
  await page.goto('/more/health');
  await expect(page.getByTestId('sport-status')).toContainText('Последняя — 10 мая, гири');

  const csv = 'Date,Type,Minutes\n2026-11-10,Run,25\n9/25/2026,Run,30\n31.06.2026,Run,20\n2026-11-20,Run,30\n';
  await page.getByTestId('workout-csv').setInputFiles({ name: 'mine.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const asked = await answerConfirm(page, true);
  await expect(page.getByText('Добавлено: 1 тренировка')).toBeVisible();
  // Месяц/день/год с днём > 12, 31 июня и дата позже сегодня — в «не разобрано».
  expect(asked).toContain('Найдено записей: 1, новых: 1, не разобрано строк: 3. Добавить новые?');
  const imported = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.workouts.toArray()).filter((w) => w.source === 'import').map((w) => w.date);
  });
  expect(imported).toEqual(['2026-11-10']);
});

test('импорт: CSV русского Excel в Windows-1251 читается', async ({ page }) => {
  await openApp(page, '/more/health');
  const text = 'Дата;Вид;Минуты\r\n01.09.2026;Бег;30\r\n02.09.2026;Силовая;45';
  // В 1251 кириллица А–я лежит в 0xC0–0xFF, остальное здесь — ASCII.
  const buffer = Buffer.from([...text].map((c) => (c >= 'А' && c <= 'я' ? c.charCodeAt(0) - 0x350 : c.charCodeAt(0))));
  await page.getByTestId('workout-csv').setInputFiles({ name: 'Книга1.csv', mimeType: 'text/csv', buffer });
  await answerConfirm(page, true);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        return (await db.workouts.toArray()).map((w) => [w.date, w.type, w.minutes]).sort();
      }),
    )
    .toEqual([
      ['2026-09-01', 'run', 30],
      ['2026-09-02', 'strength', 45],
    ]);
});

test('раздел есть в списке «Главной» и открывается оттуда', async ({ page }) => {
  await openApp(page, '/home');
  // «Главная» показывает первые HOME_VISIBLE_STEP разделов, остальные — за
  // «Показать ещё» (1.32.0). «Здоровье» в пятёрку не входит, список надо
  // раскрыть — как это делает человек.
  const more = page.getByRole('button', { name: /Показать ещё/ });
  while (await more.isVisible().catch(() => false)) await more.click();
  await page.getByRole('link', { name: /Здоровье/ }).click();
  await expect(page.getByRole('heading', { name: 'Здоровье' })).toBeVisible();
});

test('строка спорта на «Сегодня»: появляется после первой тренировки, отмечает одним жестом', async ({ page }) => {
  // Часы — на среду: «позавчера» той же недели. По живым часам в понедельник и
  // вторник позавчера уходило на прошлую неделю, счётчик честно писал «1 из 3»,
  // и тест краснел по дням недели, а не из-за кода (CI 29.09, вторник).
  const today = '2026-09-16';
  await page.clock.setFixedTime(new Date(`${today}T12:00:00`));
  await openApp(page, '/');
  // До первой тренировки строки нет — новичку она не навязывается.
  await expect(page.getByTestId('sport-today')).toHaveCount(0);

  await seedWorkout(page, addDaysKey(today, -2));
  const line = page.getByTestId('sport-today');
  await expect(line).toContainText('Сегодня — тренировка');
  await expect(line).toContainText('позавчера · гири');

  await line.getByRole('button', { name: 'Отметить' }).click();
  await page.getByRole('button', { name: 'Бокс', exact: true }).click();
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(line).toContainText('Сегодня уже была');
  await expect(line).toContainText('бокс · 30 мин');
  await expect(line).toContainText('2 из 3 на неделе');
});

test('вес из профиля попадает в «Замеры», а замер веса — на «Главную»', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Замеры' }).click();
  await page.getByTestId('measure-weight').getByRole('button', { name: '+ замер' }).click();
  await page.getByPlaceholder('75').fill('81,5');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByTestId('measure-weight')).toContainText('81,5');
  // Профиль догоняет дневник следующей записью (logMeasure): карточка уже
  // показывает замер, а профиль — через миллисекунды. Ждём значение, а не
  // читаем разово — разовое чтение падало через раз под нагрузкой.
  const weight = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.settings.get('app'))?.profile?.weightKg ?? null;
    });
  await expect.poll(weight).toBe(81.5);
});

test('удалённый последний замер веса снимает число и с профиля', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Замеры' }).click();
  const card = page.getByTestId('measure-weight');
  await card.getByRole('button', { name: '+ замер' }).click();
  await page.getByPlaceholder('75').fill('78,4');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(card).toContainText('78,4');
  await card.getByRole('button', { name: '+ замер' }).click();
  await page.getByRole('button', { name: 'Удалить замер за этот день' }).click();
  await answerConfirm(page, true);
  await expect(card).toContainText('Замеров пока нет');
  // Та же гонка, что выше: профиль догоняет дневник следующей записью.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        return (await db.settings.get('app'))?.profile?.weightKg ?? null;
      }),
    )
    .toBeNull();
});

test('замер без даты не сохраняется, а записанный раньше не роняет «Замеры»', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Замеры' }).click();
  await page.getByTestId('measure-sleep').getByRole('button', { name: '+ замер' }).click();
  // Стёртое поле даты отдаёт '' (в Chromium хватает одного Backspace), а ''
  // проходило проверку «не позже сегодня».
  await page.getByLabel('Когда').fill('');
  await page.getByPlaceholder('7', { exact: true }).fill('7');
  await expect(page.getByRole('button', { name: 'Сохранить' })).toBeDisabled();

  // Такую запись форма успела сохранить до проверки — у людей она уже лежит
  // в базе. Вкладка её пропускает, а не падает при каждом открытии.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.metricLogs.put({ id: 'health:sleep:', createdAt: now, updatedAt: now, deletedAt: null, metricId: 'health:sleep', date: '', value: 7 });
  });
  await page.goto('/more/health');
  await page.getByRole('button', { name: 'Замеры' }).click();
  await expect(page.getByTestId('measure-sleep')).toContainText('Замеров пока нет');
});

test('среднее сна округляется до минут целиком: 7 и 6,99 — «7 ч», а не «6 ч 60 м»', async ({ page }) => {
  const today = '2026-09-16';
  await page.clock.setFixedTime(new Date(`${today}T12:00:00`));
  await openApp(page, '/more/health');
  await page.evaluate(async ([d0, d1]) => {
    const { logMeasure } = await import('/src/features/health/measures.ts');
    await logMeasure('sleep', d0, 7);
    await logMeasure('sleep', d1, 6.99);
  }, [today, addDaysKey(today, -1)]);
  await page.getByRole('button', { name: 'Замеры' }).click();
  await expect(page.getByTestId('measure-sleep').locator('p').first()).toHaveText('7 ч');
});

test('«Замеры» по-английски: дроби с точкой, дата — «месяц день»', async ({ page }) => {
  const today = '2026-09-16';
  await page.clock.setFixedTime(new Date(`${today}T12:00:00`));
  await openApp(page, '/more/health', { language: 'en' });
  await page.evaluate(async ([d0, d3]) => {
    const { logMeasure } = await import('/src/features/health/measures.ts');
    await logMeasure('weight', d3, 79.6);
    await logMeasure('weight', d0, 78.4);
    await logMeasure('sleep', d0, 7.5);
    await logMeasure('bpSys', d0, 120);
    await logMeasure('bpDia', d0, 80);
    await logMeasure('hemoglobin', d3, 125);
    await logMeasure('hemoglobin', d0, 130);
    await logMeasure('ferritin', d0, 50);
  }, [today, addDaysKey(today, -3)]);
  await page.getByRole('button', { name: 'Measurements' }).click();
  await expect(page.getByTestId('measure-weight')).toContainText('78.4');
  await expect(page.getByTestId('measure-weight')).toContainText('−1.2 over 30 days · 7-day average 79.0');
  await expect(page.getByTestId('measure-sleep')).toContainText('last Sep 16');
  await expect(page.getByTestId('measure-bpSys')).toContainText('September 16');
  await expect(page.getByTestId('measure-hemoglobin')).toContainText('+5 vs previous · Sep 16, 2026');
  await expect(page.getByTestId('measure-ferritin')).toContainText('September 16, 2026');
});

test('масштаб «Месяц» переживает переход на «Замеры» и обратно', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Месяц' }).click();
  await page.getByRole('button', { name: 'Замеры' }).click();
  await page.getByRole('button', { name: 'Спорт' }).click();
  await expect(page.getByTestId('workout-month')).toBeVisible();
});

test('сон двумя полями: 7 и 30 — 7 ч 30 м, 60 минут сохранить нельзя', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Замеры' }).click();
  const card = page.getByTestId('measure-sleep');
  const open = () => card.getByRole('button', { name: '+ замер' }).click();
  const hours = page.getByLabel('Часы');
  const minutes = page.getByLabel('Минуты');
  const save = page.getByRole('button', { name: 'Сохранить', exact: true });
  await open();
  // На цифровой клавиатуре iPhone двоеточия нет — поля просят именно её.
  await expect(hours).toHaveAttribute('inputmode', 'numeric');
  await expect(minutes).toHaveAttribute('inputmode', 'numeric');
  await expect(save).toBeDisabled();
  await hours.fill('7');
  await minutes.fill('60');
  await expect(save).toBeDisabled();
  await minutes.fill('30');
  await save.click();
  await expect(hours).toHaveCount(0);
  await expect(card).toContainText('7 ч 30 м');
  await open();
  await expect(hours).toHaveValue('7');
  await expect(minutes).toHaveValue('30');

  // На компьютере пишут и по-старому, одним полем: раньше так записывалось.
  // Записанные минуты при этом уходят сами.
  await hours.fill('6:45');
  await expect(minutes).toHaveValue('');
  await save.click();
  await expect(card).toContainText('6 ч 45 м');
  await open();
  await expect(minutes).toHaveValue('45');
  await hours.fill('1,5'); // не 15 часов
  await save.click();
  await expect(card).toContainText('1 ч 30 м');
});
