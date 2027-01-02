import { test, expect, openApp, seedReminder, type Page } from './fixtures';

// «Захват» показывает, что понял, до сохранения (канва design/capture-preview, А):
// у одного дела — название и срок под текстом, список из нескольких строк
// становится строками прямо в поле — у каждой галочка и свой срок. Раньше срок
// узнавали уже в «Задачах», письмо целиком уходило в название, а список покупок
// становился одним делом.

const LETTER = `Собрание жильцов дома
Добрый день!
Собираемся в пятницу в 19:00 в холле первого этажа.
В повестке:
1. Ремонт крыши
2. Новые почтовые ящики
Спасибо, правление`;

const LIST = `- Молоко, хлеб и сыр
- Лампочки в коридор
- Забрать посылку завтра до 18:00
- Позвонить в сервис в пятницу в 10
- Полить цветы каждый вторник`;

const field = (page: Page) => page.getByPlaceholder('Что сохранить?');
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const row = (page: Page, title: string) => page.getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: title }) });

/** Живые дела в порядке списка «Задач». */
const tasks = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.tasks.toArray())
      .filter((t) => !t.deletedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(({ title, notes, dueDate, dueTime, recurrence }) => ({ title, notes, dueDate, dueTime, recurrence }));
  });

/** «Захват» во вторник, 12 января 2027; в буфере обмена лежит text. */
async function openCapture(page: Page, { clip = '', shared = '', language = 'ru' } = {}) {
  await page.clock.setFixedTime(new Date(2027, 0, 12, 9, 12));
  await page.addInitScript((text) => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => text } });
  }, clip);
  await openApp(page, shared ? `/share?text=${encodeURIComponent(shared)}` : '/share', { language });
}

test('письмо: срок виден до нажатия, название — первая строка, остальное в заметках', async ({ page }) => {
  await openCapture(page, { shared: LETTER });
  const result = button(page, /^Собрание жильцов дома/);
  await expect(result).toContainText('15 января · в 19:00');
  await expect(result).toContainText('Остальные 6 строк — в заметки дела');

  await button(page, 'В задачи').click();
  await expect(page.getByText('Создано', { exact: true })).toBeVisible();
  await expect(field(page)).toHaveValue('');
  expect(await tasks(page)).toEqual([
    { title: 'Собрание жильцов дома', notes: LETTER.slice(LETTER.indexOf('\n') + 1), dueDate: '2027-01-15', dueTime: '19:00', recurrence: null },
  ]);

  // Остались на экране, второе дело — сразу; «Открыть» ведёт в само дело.
  await button(page, 'Открыть').click();
  await expect(page.getByRole('dialog').getByRole('textbox').first()).toHaveValue('Собрание жильцов дома');
});

test('присланный текст поправили — перезагрузка возвращает поправленный, а не присланный', async ({ page }) => {
  await openCapture(page, { shared: 'Статья о балконах' });
  await field(page).fill('Прочитать статью о балконах');
  await page.reload();
  await expect(field(page)).toHaveValue('Прочитать статью о балконах');
  await button(page, 'В задачи').click();
  await expect(page.getByText('Создано', { exact: true })).toBeVisible();
  await page.reload();
  await expect(field(page)).toHaveValue('');
});

test('поправленный срок уходит в дело, а новый срок в тексте важнее поправленного', async ({ page }) => {
  await openCapture(page, { shared: 'Позвонить в сервис' });
  await button(page, 'без срока').click();
  const due = page.getByRole('dialog', { name: 'Срок' });
  await due.getByRole('button', { name: 'Сегодня' }).click();
  await due.getByLabel('Время начала').fill('15:00');
  await due.getByRole('button', { name: 'Готово' }).click();
  await expect(button(page, /сегодня · в 15:00$/)).toBeVisible();

  // Дописали слова — правка на месте. Дописали другой день — верх за текстом:
  // слово уже вырезано из названия, и молча терять его нельзя.
  await field(page).fill('Позвонить в сервис про кран');
  await expect(button(page, /^Позвонить в сервис про кран.*сегодня · в 15:00$/)).toBeVisible();
  await field(page).fill('Позвонить в сервис про кран в субботу');
  await expect(button(page, /^Позвонить в сервис про кран.*16 января$/)).toBeVisible();

  // Дописали вторую строку — срок первой, поставленный раньше, при ней.
  await field(page).fill('Позвонить в сервис про кран');
  await field(page).fill('Позвонить в сервис про кран\nкупить хлеб');
  await button(page, 'Готово').click();
  await expect(row(page, 'Позвонить в сервис про кран')).toContainText('сегодня · в 15:00');
  // Исправили букву в самой строке — тоже при ней.
  await button(page, 'Править текст').click();
  await field(page).fill('Позвонить в сервис про краны\nкупить хлеб');
  await button(page, 'Готово').click();
  await expect(row(page, 'Позвонить в сервис про краны')).toContainText('сегодня · в 15:00');

  // Строку со сроком удалили — другому делу он не достался.
  await button(page, 'Править текст').click();
  await field(page).fill('купить хлеб');
  await expect(button(page, 'без срока')).toBeVisible();
  await field(page).fill('');
  await field(page).fill('Позвонить в сервис про кран');
  await button(page, 'без срока').click();
  await due.getByRole('button', { name: 'Сегодня' }).click();
  await due.getByLabel('Время начала').fill('15:00');
  await due.getByRole('button', { name: 'Готово' }).click();

  // Срочное дело стоит над пунктами — у него свой срок, и оно не заголовок.
  await field(page).fill('Позвонить в сервис про кран\n- хлеб\n- сыр');
  await expect(button(page, 'В задачи · 3')).toBeVisible();

  // Допишут не строку, а письмо — срок тоже при нём.
  await button(page, 'Править текст').click();
  await field(page).fill('Позвонить в сервис про краны');
  await expect(button(page, /сегодня · в 15:00$/)).toBeVisible();
  await field(page).fill('Позвонить в сервис про краны\nСпросить, когда приедет мастер и что купить заранее.');
  await expect(button(page, /сегодня · в 15:00.*Остальное — в заметки дела$/)).toBeVisible();

  // Поле очистили — следующее дело начинается без чужой правки.
  await field(page).fill('');
  await field(page).fill('Позвонить в сервис');
  await expect(button(page, 'без срока')).toBeVisible();
});

test('«Убрать» снимает и день с часом, и повтор', async ({ page }) => {
  await openCapture(page, { shared: '- Полить цветы каждый вторник\n- Вынести мусор каждую среду в 20:00' });
  const due = page.getByRole('dialog', { name: 'Срок' });
  await row(page, 'Полить цветы').getByRole('button').click();
  await due.getByText('Повтор:').locator('..').getByRole('button', { name: 'Убрать' }).click();
  await due.getByRole('button', { name: 'Готово' }).click();
  await row(page, 'Вынести мусор').getByRole('button').click();
  await due.getByRole('button', { name: 'Убрать' }).first().click();
  await due.getByRole('button', { name: 'Готово' }).click();
  await button(page, 'В задачи · 2').click();
  await expect(page.getByText('Создано 2 дела')).toBeVisible();
  expect((await tasks(page)).map((t) => [t.dueDate, t.dueTime, t.recurrence])).toEqual([
    ['2027-01-19', null, null],
    [null, null, null],
  ]);
});

test('список встаёт под важными делами, а его порядок не сбивается', async ({ page }) => {
  await openCapture(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { create } = await import('/src/db/repo.ts');
    const add = (title: string, priority: 0 | 3, sortOrder: number) =>
      create(db.tasks, { title, notes: '', projectId: null, goalId: null, priority, dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder });
    await add('Важное', 3, 1000);
    await add('Обычное', 0, 2000);
  });
  const list = Array.from({ length: 24 }, (_, i) => `Дело ${i + 1}`);
  await field(page).fill(list.map((title, i) => `- ${title}${i === 10 ? ' !!!' : ''}`).join('\n'));
  await button(page, 'В задачи · 24').click();
  await expect(page.getByText('Создано 24 дела')).toBeVisible();
  expect((await tasks(page)).map((t) => t.title)).toEqual([
    'Дело 11', 'Важное', ...list.filter((title) => title !== 'Дело 11'), 'Обычное',
  ]);
});

test('список из буфера: пять дел одним нажатием, правки держатся своих строк, «Вернуть» убирает все', async ({ page }) => {
  await openCapture(page, { clip: LIST });
  await button(page, 'Вставить из буфера').click();
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(5);
  await expect(button(page, 'В задачи · 5')).toBeVisible();
  await expect(row(page, 'Забрать посылку')).toContainText('завтра · в 18:00');
  await expect(row(page, 'Позвонить в сервис')).toContainText('15 января · в 10:00');
  await expect(row(page, 'Полить цветы')).toContainText('19 января, вт · каждую неделю');

  const due = page.getByRole('dialog', { name: 'Срок' });
  await row(page, 'Молоко, хлеб и сыр').getByRole('button').click();
  await due.getByRole('button', { name: 'Завтра' }).click();
  await due.getByLabel('Время начала').fill('08:30');
  await due.getByRole('button', { name: 'Готово' }).click();
  await row(page, 'Полить цветы').getByRole('button').click();
  await expect(due.getByText('Повтор: каждую неделю по Вт')).toBeVisible();
  await due.getByRole('button', { name: 'Сегодня' }).click();
  await due.getByRole('button', { name: 'Готово' }).click();
  await page.getByRole('checkbox', { name: 'Лампочки в коридор' }).click();
  await expect(button(page, 'В задачи · 4')).toBeVisible();

  // Строка сверху сдвигает остальные — правки остаются у своих.
  await button(page, 'Править текст').click();
  await expect(field(page)).toBeFocused();
  await field(page).fill(`- Батарейки\n${LIST}`);
  await button(page, 'Готово').click();
  await expect(row(page, 'Молоко, хлеб и сыр')).toContainText('завтра · в 08:30');
  await expect(page.getByRole('checkbox', { name: 'Лампочки в коридор' })).not.toBeChecked();

  await button(page, 'В задачи · 5').click();
  await expect(page.getByText('Создано 5 дел')).toBeVisible();
  const weekly = { type: 'weekly', interval: 1, weekdays: [2] };
  expect((await tasks(page)).map((t) => [t.title, t.dueDate, t.dueTime, t.recurrence])).toEqual([
    ['Батарейки', null, null, null],
    ['Молоко, хлеб и сыр', '2027-01-13', '08:30', null],
    ['Забрать посылку', '2027-01-13', '18:00', null],
    ['Позвонить в сервис', '2027-01-15', '10:00', null],
    ['Полить цветы', '2027-01-12', null, weekly],
  ]);

  // Уже пишут следующее — «Вернуть» не затирает его, а ставит своё выше.
  await field(page).fill('Новое дело');
  await button(page, 'Вернуть').click();
  await expect(page.getByRole('checkbox')).toHaveCount(7);
  await expect(page.getByRole('checkbox').last()).toHaveAccessibleName('Новое дело');
  await expect(row(page, 'Молоко, хлеб и сыр')).toContainText('завтра · в 08:30');
  await expect(page.getByRole('checkbox', { name: 'Лампочки в коридор' })).not.toBeChecked();
  expect(await tasks(page)).toEqual([]);
});

test('«Вернуть» поверх набранного: сроки и галочки — какими были на экране', async ({ page }) => {
  await openCapture(page, { shared: 'Завтра:\n- молоко\n- хлеб' });
  await row(page, 'хлеб').getByRole('button').click();
  await page.getByLabel('Время начала').fill('18:00');
  await page.getByRole('dialog').getByRole('button', { name: 'Готово' }).click();
  await button(page, 'В задачи · 2').click();
  await field(page).fill('Позвонить в сервис');
  await button(page, 'Вернуть').click();
  await expect(page.getByRole('checkbox', { name: 'Завтра' })).not.toBeChecked();
  await expect(row(page, 'молоко')).toContainText('завтра');
  await expect(row(page, 'хлеб')).toContainText('завтра · в 18:00');
  await expect(row(page, 'Позвонить в сервис')).toContainText('без срока');
  await expect(button(page, 'В задачи · 3')).toBeVisible();
});

test('второе касание не попадает в кнопку, вставшую под палец', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await openCapture(page, { clip: Array.from({ length: 8 }, (_, i) => `Дело ${i + 1}`).join('\n') });
  /** Два касания подряд в одно место: part — доля высоты кнопки сверху. */
  const twice = async (name: string | RegExp, part: number) => {
    await page.waitForTimeout(700); // прошлое касание — уже не «только что»
    await button(page, name).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const box = (await button(page, name).boundingBox())!;
    for (let i = 0; i < 2; i++) {
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * part);
      await page.waitForTimeout(120);
    }
  };
  await button(page, 'Вставить из буфера').click();
  await twice('Править текст', 0.5);
  await expect(field(page)).toHaveValue(/^Дело 1\n(?:.*\n){6}Дело 8$/);
  await twice('Готово', 0.5);
  await expect(button(page, 'В задачи · 8')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Своя галочка — не чужая кнопка: снять и вернуть подряд можно.
  await page.getByRole('checkbox', { name: 'Дело 1', exact: true }).dblclick();
  await page.getByRole('checkbox', { name: 'Дело 2' }).click();
  await twice('В задачи · 7', 0.2);
  await expect(field(page)).toHaveValue('');
  expect(await tasks(page)).toHaveLength(7);

  await twice('Вернуть', 0.5);
  await expect(button(page, 'В задачи · 7')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Дело 2' })).not.toBeChecked();
  expect(await tasks(page)).toEqual([]);
  expect(await page.evaluate(async () => (await import('/src/db/db.ts')).db.notes.count())).toBe(0);
  await expect(page).toHaveURL(/\/share$/);
});

test('нарочное касание не глушится: день в шторке под пальцем и строка после прокрутки', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await openCapture(page, { shared: 'Позвонить маме завтра в 10' });
  const due = (await button(page, /^Позвонить маме/).boundingBox())!;
  const at = [due.x + 40, due.y + due.height - 6] as const;
  await page.touchscreen.tap(...at);
  const today = page.getByRole('dialog').getByRole('button', { name: 'Сегодня' });
  await page.waitForTimeout(550); // шторка выехала
  await page.touchscreen.tap(...at); // «Сегодня» встало под палец
  await expect(today).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Готово').tap();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await field(page).fill(Array.from({ length: 20 }, (_, i) => `Дело ${i + 1}`).join('\n'));
  await expect(button(page, 'В задачи · 20')).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 180, y }] });
  const feed = page.locator('[data-app-scroll]');
  const was = await feed.evaluate((el) => el.scrollTop);
  await touch('touchStart', 340);
  for (const y of [310, 270, 240]) await touch('touchMove', y);
  // Палец замер и чуть дрожит — без инерции: она съела бы касание сама.
  for (let k = 0; k < 4; k++) {
    await page.waitForTimeout(35);
    await touch('touchMove', k % 2 ? 240 : 241);
  }
  await touch('touchEnd');
  await page.waitForTimeout(60);
  await page.touchscreen.tap(180, 340);
  expect(await feed.evaluate((el) => el.scrollTop)).toBeGreaterThan(was + 40);
  await expect(page.getByRole('dialog')).toBeVisible();
});

for (const [width, height] of [[320, 568], [375, 667], [393, 852]])
  test(`письмо из десяти строк: срок виден до нажатия, ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openCapture(page, { shared: `${LETTER}\nВопросы — заранее.\nЗахватите ручку.\nЖдём всех.` });
    const seen = () =>
      button(page, /^Собрание жильцов дома/).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [2, r.height / 2, r.height - 2].map((y) => document.elementFromPoint(r.x + r.width / 2, r.y + y)?.closest('button') === el);
      });
    await expect(button(page, /^Собрание жильцов дома/)).toContainText('15 января · в 19:00');
    expect(await seen()).toEqual([true, true, true]);
    // И с плашкой: кнопки поднялись над ней, срок — вместе с ними.
    await button(page, 'В задачи').click();
    await field(page).fill(LETTER);
    await expect(button(page, 'Открыть')).toBeVisible();
    expect(await seen()).toEqual([true, true, true]);
    // На лежачем телефоне места мало: срок не прилипает и не закрывает сам текст.
    await page.setViewportSize({ width: height, height: Math.min(width, 393) });
    await expect(button(page, /^Собрание жильцов дома/)).toHaveCSS('position', 'static');
  });

test('набранное, пока дело записывалось, не стирается', async ({ page }) => {
  await openCapture(page, { shared: 'Первое дело' });
  await button(page, 'В задачи').evaluate((el: HTMLButtonElement) => {
    el.click();
    const input = document.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Первое дело и второе');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.getByText('Создано', { exact: true })).toBeVisible();
  await expect(field(page)).toHaveValue('Первое дело и второе');
});

test('абзац одной строкой: в шторке «Срок» кнопки остаются на экране', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openCapture(page, { shared: `Завтра в 10 отключат воду, ${'просим сделать запас и закрыть краны, '.repeat(18)}спасибо` });
  await button(page, /завтра · в 10:00$/).click();
  const due = page.getByRole('dialog', { name: 'Срок' });
  await expect(due.getByRole('button', { name: 'Сегодня' })).toBeInViewport({ ratio: 1 });
  await expect(due.getByRole('button', { name: 'Готово' })).toBeInViewport({ ratio: 1 });
});

test('«Вернуть» прошлого списка не ложится на кнопки шторки «Срок»', async ({ page }) => {
  await openCapture(page, { shared: 'молоко\nхлеб' });
  await button(page, 'В задачи · 2').click();
  await field(page).fill('Позвонить завтра');
  await button(page, /завтра$/).click();
  await expect(page.getByRole('dialog', { name: 'Срок' })).toBeVisible();
  const onTop = await button(page, 'Вернуть').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === el;
  });
  expect(onTop).toBe(false);
});

test('плашка, пришедшая при открытом «Сроке», видна: «Вернуть» после карточки напоминания нажимается', async ({ page }) => {
  await seedReminder(page);
  await page.goto('/share?text=' + encodeURIComponent('Позвонить завтра'));
  await button(page, /завтра$/).click();
  await expect(page.getByRole('dialog', { name: 'Срок' })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-url', url: '/?remind=r1' } })));
  const card = page.getByRole('dialog', { name: 'Забрать документы' });
  await card.getByRole('button', { name: /^Готово/ }).click();
  await expect(card).toHaveCount(0);
  await button(page, 'Вернуть').click({ timeout: 3000 });
  await expect
    .poll(() => page.evaluate(async () => (await (await import('/src/db/db.ts')).db.tasks.get('r1'))!.completedAt))
    .toBeNull();
});

test('«Вернуть» с другого экрана: дела убраны, список с правками ждёт в «Захвате»', async ({ page }) => {
  for (const comeBack of [false, true]) {
    await openCapture(page, { shared: 'молоко\nхлеб\nсыр' });
    await page.getByRole('checkbox', { name: 'хлеб' }).click();
    // Ушли и вернулись, не сохранив, — снятая галочка на месте.
    await button(page, 'Закрыть').click();
    await page.evaluate(() => history.back());
    await button(page, 'В задачи · 2').click();
    await button(page, 'Закрыть').click();
    await expect(page).toHaveURL(/\/$/);
    if (comeBack) {
      await page.evaluate(() => history.back());
      await expect(field(page)).toHaveValue('');
    }
    await button(page, 'Вернуть').click();
    await expect.poll(() => tasks(page)).toEqual([]);
    if (!comeBack) await page.goto('/share');
    await expect(page.getByRole('checkbox')).toHaveCount(3);
    await expect(page.getByRole('checkbox', { name: 'хлеб' })).not.toBeChecked();
  }
});

test('набирают руками: поле и клавиатура на месте, сроки — после «Готово»', async ({ page }) => {
  await openCapture(page);
  await field(page).pressSequentially('Купить:\nмолоко\nхлеб завтра');
  await expect(field(page)).toBeFocused();
  await button(page, 'Готово').click();
  // «Купить:» — заголовок, а не дело: виден, но без галочки.
  await expect(page.getByRole('checkbox', { name: 'Купить:' })).not.toBeChecked();
  await expect(button(page, 'В задачи · 2')).toBeVisible();
  await expect(button(page, '2 отдельных')).toBeVisible();

  // «Одно дело» — всё вместе; клавиатура при этом не выскакивает.
  await button(page, 'Одно дело').click();
  await expect(button(page, /^Купить:.*завтра.*Остальные 2 строки — в заметки дела$/)).toBeVisible();
  await expect(field(page)).not.toBeFocused();
});

test('длинный текст: кнопки на экране, их не закрывает ни плашка, ни сами они — строку с курсором', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openCapture(page, { shared: Array.from({ length: 14 }, (_, i) => `${i + 1}. Дело номер ${i + 1}`).join('\n') });
  await expect(button(page, 'В задачи · 14')).toBeInViewport({ ratio: 1 });
  const hit = await page.getByRole('checkbox', { name: 'Дело номер 1', exact: true }).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    const at = (dx: number, dy: number) => document.elementFromPoint(x + dx, y + dy)?.closest('button') === el;
    return [at(-21, 0), at(21, 0), at(0, -21), at(0, 21)];
  });
  expect(hit).toEqual([true, true, true, true]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // Плашка после сохранения не ложится на кнопки: «В заметки» попадало в «Вернуть».
  await button(page, 'В задачи · 14').click();
  await expect(button(page, 'Вернуть')).toBeVisible();
  await field(page).fill(Array.from({ length: 14 }, (_, i) => `Строка ${i + 1}.`).join('\n'));
  for (const name of ['В задачи', 'В заметки']) {
    const clear = await button(page, name).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [0.1, 0.5, 0.9].map((y) => document.elementFromPoint(r.x + r.width / 2, r.y + r.height * y)?.closest('button') === el);
    });
    expect(clear).toEqual([true, true, true]);
  }
  // И курсор в конце длинного текста не уходит под них.
  await expect(button(page, 'Вернуть')).toBeHidden();
  await field(page).press('Control+End');
  await field(page).pressSequentially('\nЕщё строка.');
  const top = (await button(page, 'В задачи').boundingBox())!.y;
  const end = (await field(page).boundingBox())!;
  expect(end.y + end.height).toBeLessThanOrEqual(top - 12);
});

test('база не приняла запись: об этом сказано, текст на месте, дел нет', async ({ page }) => {
  await openCapture(page, { shared: 'молоко\nхлеб' });
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    let n = 0;
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'tasks' && ++n === 2) throw new DOMException('нет места', 'QuotaExceededError');
      return add.apply(this, args as [unknown]);
    };
  });
  await button(page, 'В задачи · 2').click();
  await expect(page.getByText('Не удалось сохранить. Текст на экране цел — попробуйте ещё раз')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(2);
  expect(await tasks(page)).toEqual([]);
});

test('английский: те же подписи', async ({ page }) => {
  await openCapture(page, { shared: '- milk\n- call mom tomorrow at 10', language: 'en' });
  await expect(button(page, '2 separate')).toBeVisible();
  await expect(button(page, /^milk.*no due date$/)).toBeVisible();
  await expect(button(page, /^call mom.*tomorrow · at 10:00$/)).toBeVisible();
  await button(page, 'To Tasks · 2').click();
  await expect(page.getByText('Created 2 tasks')).toBeVisible();
});

// Пять дел одной фразой, как её может напечатать микрофон клавиатуры: без запятых.
const SPEECH =
  'позвонить маме потом купить лампочки а в пятницу врач в девять ещё оплатить интернет до двадцатого января и завтра в половине седьмого вечера забрать куртку из химчистки';
const SPOKEN = ['Позвонить маме', 'Купить лампочки', 'Врач', 'Оплатить интернет', 'Забрать куртку из химчистки'];

test('наговорили одной фразой без сети: пять дел со сроками, лишнее снято, остальное сохранено', async ({ page, context }) => {
  await openCapture(page);
  await context.setOffline(true);
  // Слова приходят по одному — поле не исчезает посреди фразы.
  await field(page).pressSequentially(SPEECH);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue(SPEECH);
  await expect(button(page, '5 отдельных')).toBeVisible();
  await button(page, 'Готово').click();
  await expect(page.getByRole('checkbox')).toHaveCount(5);
  await expect(row(page, 'Врач')).toContainText('15 января · в 09:00');
  await expect(row(page, 'Забрать куртку из химчистки')).toContainText('завтра · в 18:30');

  await page.getByRole('checkbox', { name: 'Купить лампочки' }).click();
  await button(page, 'В задачи · 4').click();
  await expect(page.getByText('Создано 4 дела')).toBeVisible();
  expect((await tasks(page)).map((x) => [x.title, x.dueDate, x.dueTime])).toEqual([
    ['Позвонить маме', null, null],
    ['Врач', '2027-01-15', '09:00'],
    ['Оплатить интернет', '2027-01-20', null],
    ['Забрать куртку из химчистки', '2027-01-13', '18:30'],
  ]);
});

test('сняли галочку и договорили фразу — снятое не вернулось', async ({ page }) => {
  await openCapture(page, { clip: 'Позвонить в банк. Оплатить интернет' });
  await button(page, 'Вставить из буфера').click();
  await page.getByRole('checkbox', { name: 'Позвонить в банк' }).click();
  await button(page, 'Править текст').click();
  await field(page).press('Control+End');
  await field(page).pressSequentially(' до двадцатого января. В четверг собрание в шесть вечера');
  await button(page, 'Готово').click();
  await expect(page.getByRole('checkbox')).toHaveCount(3);
  await expect(page.getByRole('checkbox', { name: 'Позвонить в банк' })).not.toBeChecked();
  await expect(row(page, 'Собрание')).toContainText('14 января · в 18:00');
});

test('стёрли список и набрали другое — чужие галочка и срок не садятся, а срок посреди набора держится', async ({ page }) => {
  await openCapture(page, { clip: '- Позвонить маме\n- Оплатить интернет завтра' });
  await button(page, 'Вставить из буфера').click();
  await page.getByRole('checkbox', { name: 'Позвонить маме' }).click();
  await button(page, 'Править текст').click();
  await field(page).fill('');
  await field(page).pressSequentially('Позвонить врачу');
  await button(page, 'без срока').click();
  const due = page.getByRole('dialog', { name: 'Срок' });
  await due.getByRole('button', { name: 'Сегодня' }).click();
  await due.getByLabel('Время начала').fill('15:00');
  await due.getByRole('button', { name: 'Готово' }).click();
  await field(page).press('End');
  await field(page).pressSequentially(' про анализы\nОплатить парковку');
  await button(page, 'Готово').click();
  await expect(row(page, 'Позвонить врачу про анализы')).toContainText('сегодня · в 15:00');
  await expect(row(page, 'Оплатить парковку')).toContainText('без срока');
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(2);
});

test('наговорённое одной строкой можно оставить одним делом', async ({ page }) => {
  await openCapture(page, { clip: 'забрать посылку потом заехать в аптеку' });
  await button(page, 'Вставить из буфера').click();
  await expect(page.getByRole('checkbox')).toHaveCount(2);
  await button(page, 'Одно дело').click();
  await button(page, 'В задачи').click();
  await expect(page.getByText('Создано', { exact: true })).toBeVisible();
  expect((await tasks(page)).map((x) => x.title)).toEqual(['забрать посылку потом заехать в аптеку']);
});

/** Кнопка встала на место прежней: нажатие сразу считалось бы случайным вторым касанием. */
const settle = (page: Page) => page.waitForTimeout(600);

test('«Разобрать точнее»: список от ИИ — те же строки, «Вернуть мой текст» отменяет', async ({ page }) => {
  const sent: string[] = [];
  await page.route('**/ai/chat', async (route) => {
    sent.push((route.request().postDataJSON() as { messages: { content: string }[] }).messages[0].content);
    await route.fulfill({
      contentType: 'application/json',
      json: { content: 'Вот список:\n- Торт\n- Свечи\n- Гости в субботу в 15:00 !!!', model: 'm', usage: { in: 1, out: 1 } },
    });
  });
  const text = 'торт свечи и в субботу гости к трём это важно';
  await openCapture(page, { shared: text });
  await expect(page.getByText('Текст уйдёт ИИ в Cloudflare')).toBeVisible();
  expect(sent).toEqual([]); // сам по себе текст никуда не уходит
  await button(page, 'Разобрать точнее').click();
  await expect(page.getByRole('checkbox')).toHaveCount(3);
  expect(sent).toEqual([text]);
  await expect(row(page, 'Гости')).toContainText('16 января · в 15:00 · !!!высокий');

  // Поправили список от ИИ — свой текст всё ещё можно вернуть.
  // Строка про выключенные уведомления сдвигает кнопки: каждая следующая встаёт на место
  // прежней, а человек столько и читает.
  await settle(page);
  await button(page, 'Править текст').click();
  await field(page).press('End');
  await field(page).pressSequentially(' и шары\n- Сок');
  await settle(page);
  await button(page, 'Вернуть мой текст').click();
  await expect(field(page)).toHaveValue(text);
  // Дописанное после ИИ не стёрто насовсем: список тоже возвращается.
  await settle(page);
  await button(page, 'Вернуть').click();
  await expect(field(page)).toHaveValue(/^- Торт и шары\n- Сок\n/);
  await settle(page);
  await button(page, 'Вернуть мой текст').click();
  await expect(field(page)).toHaveValue(text);
  await settle(page);

  await button(page, 'Разобрать точнее').click();
  await page.getByRole('checkbox', { name: 'Свечи' }).click();
  await button(page, 'В задачи · 2').click();
  await expect(page.getByText('Создано 2 дела')).toBeVisible();
  expect((await tasks(page)).map((x) => [x.title, x.dueDate, x.dueTime])).toEqual([
    ['Гости', '2027-01-16', '15:00'],
    ['Торт', null, null],
  ]);
});

test('«Вернуть мой текст» остаётся и у текста, набранного поверх прежнего', async ({ page }) => {
  await page.route('**/ai/chat', (route) =>
    route.fulfill({ contentType: 'application/json', json: { content: '- Сдать отчёт начальнику до конца дня\n- Помыть машину\n- Заправить машину\n- Корм коту', model: 'm', usage: {} } }),
  );
  await openCapture(page, { shared: SPEECH });
  await button(page, 'Одно дело').click();
  const text = 'Отчёт сдать до конца дня начальнику\nМашину помыть и заправить перед дачей\nКоту корм';
  await field(page).fill(text);
  await button(page, 'Разобрать точнее').click();
  await expect(page.getByRole('checkbox')).toHaveCount(4);
  await settle(page);
  await button(page, 'Править текст').click();
  await field(page).press('End');
  await field(page).pressSequentially('у');
  await settle(page);
  await button(page, 'Вернуть мой текст').click();
  await expect(row(page, 'Машину помыть и заправить перед дачей')).toBeVisible();
});

test('«Разобрать точнее» не вышло: сказано почему, разбор телефона на месте', async ({ page }) => {
  let fail: 'quota' | 'network' = 'quota';
  await page.route('**/ai/chat', (route) =>
    fail === 'quota' ? route.fulfill({ status: 429, contentType: 'application/json', json: { error: 'quota', message: 'limit' } }) : route.abort(),
  );
  await openCapture(page, { shared: SPEECH });
  await button(page, 'Разобрать точнее').click();
  await expect(page.getByText(/Бесплатный лимит на сегодня исчерпан.*Остался разбор на телефоне/)).toBeVisible();
  for (const title of SPOKEN) await expect(page.getByRole('checkbox', { name: title, exact: true })).toBeChecked();

  fail = 'network';
  await button(page, 'Разобрать точнее').click();
  await expect(page.getByText('Нет связи с сервером. Остался разбор на телефоне')).toBeVisible();
  await expect(button(page, 'В задачи · 5')).toBeEnabled();
});

test('«Разобрать точнее» без согласия: сначала окно, отказ — и текст никуда не ушёл', async ({ page }) => {
  let sent = 0;
  await page.route('**/ai/chat', (route) => {
    sent++;
    return route.abort();
  });
  await openCapture(page, { shared: SPEECH });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { setConsentFlag } = await import('/src/lib/consent.ts');
    await db.settings.update('app', { consentAt: undefined, consentAskedAt: new Date().toISOString() });
    setConsentFlag(false);
  });
  await button(page, 'Разобрать точнее').click();
  await expect(page.getByRole('heading', { name: 'Ассистенту нужно согласие' })).toBeVisible();
  await button(page, 'Не сейчас').click();
  await expect(page.getByRole('checkbox')).toHaveCount(5);
  expect(sent).toBe(0);
});
