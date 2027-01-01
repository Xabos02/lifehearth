import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { collectErrors, openApp, test } from './fixtures';

// Общий поиск по приложению.
//
// Экран открывается с главной одним тапом, и раньше он при открытии читал
// девять таблиц целиком — включая всю переписку семьи вместе с фотографиями,
// голосовыми и кусками файлов (они лежат в тех же строках) и все задачи с их
// снимками. Подписки при этом висели живыми: каждое входящее сообщение
// перечитывало всё заново.

async function seed(page: Page) {
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const ts = new Date().toISOString();
    // Задачи с фотографиями: снимки лежат прямо в строке задачи, и полное
    // чтение таблицы поднимает их все. Это и есть тяжесть, которую экран
    // поиска не должен трогать до первого запроса.
    const photo = 'data:image/jpeg;base64,' + 'A'.repeat(120 * 1024);
    await db.tasks.bulkPut([
      { id: 't1', title: 'Забрать колёса', notes: '', done: false, createdAt: ts, updatedAt: ts, deletedAt: null },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `p${i}`, title: `Задача со снимком ${i}`, notes: '', done: false,
        photos: [photo], createdAt: ts, updatedAt: ts, deletedAt: null,
      })),
    ] as never[]);
    await db.notes.put({
      id: 'n1', title: 'Колёса и резина', content: '<p>зимние</p>',
      createdAt: ts, updatedAt: ts, deletedAt: null,
    } as never);

    // Переписка с тяжёлым содержимым: 60 сообщений, каждое десятое — фото.
    const key = await generateKey();
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 'x', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 60, lastReadSeq: 60, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key },
    } as never);
    await db.familyMessages.bulkPut(
      Array.from({ length: 60 }, (_, i) => ({
        clientMsgId: `m${i}`, familyId: 'f1', seq: i + 1, senderMemberId: 'p1',
        text: i === 7 ? 'Колёса лежат в гараже' : `Сообщение ${i}`,
        createdAt: ts, deletedAt: null,
      })) as never[],
    );
  });
}

/** Считать байты, поднятые из базы. Ставится ДО загрузки страницы: после
 *  перехода на другой экран счётчик в window исчезает вместе со страницей.
 *  Счёт стартует заново на каждой загрузке — то есть меряет ровно тот экран,
 *  который открыли. */
async function countReads(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __read: number };
    w.__read = 0;
    const proto = IDBObjectStore.prototype as unknown as {
      getAll: (...a: unknown[]) => IDBRequest;
    };
    const orig = proto.getAll;
    proto.getAll = function (...args: unknown[]) {
      const req = orig.apply(this, args) as IDBRequest;
      req.addEventListener('success', () => {
        try {
          w.__read += JSON.stringify(req.result ?? '').length;
        } catch {
          /* нестрогая оценка — достаточно порядка величины */
        }
      });
      return req;
    };
  });
}

const readBytes = (page: Page) =>
  page.evaluate(() => (window as unknown as { __read: number }).__read);

test('открытие поиска не поднимает базу — читаем только по запросу', async ({ page }) => {
  await openApp(page, '/');
  await seed(page);

  await countReads(page);
  await page.goto('/search');
  await expect(page.getByPlaceholder('Искать везде…')).toBeVisible();
  await page.waitForTimeout(700);

  // Полное чтение подняло бы почти мегабайт одних снимков задач.
  expect(await readBytes(page)).toBeLessThan(200_000);
});

test('находит по задачам, заметкам и переписке', async ({ page }) => {
  await openApp(page, '/');
  await seed(page);
  await page.goto('/search');

  await page.getByPlaceholder('Искать везде…').fill('колёса');

  await expect(page.getByText('Забрать колёса')).toBeVisible();
  await expect(page.getByText('Колёса и резина')).toBeVisible();
  await expect(page.getByText('Колёса лежат в гараже')).toBeVisible();
});

test('рамка фокуса чипа раздела не срезается полосой чипов', async ({ page }) => {
  // overflow-x-auto режет и по вертикали. Полоса была ровно в высоту кнопки,
  // и от рамки фокуса (outline выступает за кнопку) оставались две боковые
  // чёрточки — отступ у полосы уже однажды пропал при смене облика.
  await openApp(page, '/');
  await seed(page);
  await page.goto('/search');
  await page.getByPlaceholder('Искать везде…', { exact: true }).fill('колёса');
  const chip = page.getByRole('button', { name: /^Всё · / });
  await expect(chip).toBeVisible();
  // Поле → крестик очистки → первый чип.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(chip).toBeFocused();

  const ring = await chip.evaluate((el) => {
    const cs = getComputedStyle(el);
    const out = parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset);
    const b = el.getBoundingClientRect();
    const row = el.parentElement!.getBoundingClientRect();
    return { visible: el.matches(':focus-visible'), out, above: b.top - out - row.top, below: row.bottom - b.bottom - out };
  });
  expect(ring.visible).toBe(true);
  expect(ring.out).toBeGreaterThan(0);
  expect(ring.above).toBeGreaterThanOrEqual(0);
  expect(ring.below).toBeGreaterThanOrEqual(0);
});

test('поиск по переписке не различает регистр и «ё» — как внутри чата', async ({ page }) => {
  await openApp(page, '/');
  await seed(page);
  await page.goto('/search');

  await page.getByPlaceholder('Искать везде…').fill('КОЛЕСА');
  await expect(page.getByText('Колёса лежат в гараже')).toBeVisible();
});

test('запрос переживает уход к найденному: «назад» и новый вход из шапки', async ({ page }) => {
  // Прогон 13–17.09: запрос жил только в состоянии экрана и пропадал вместе с
  // ним — после «назад» из найденного поле было пустым.
  //
  // Первая починка писала запрос в адрес (history.replaceState) на каждую
  // букву, а WebKit разрешает не больше 100 таких вызовов за 10 секунд: дальше
  // SecurityError, адрес отставал от поля, и «назад» возвращал обрезанный
  // запрос. Поэтому запрос длиннее сотни букв и набирается посимвольно, без
  // пауз. Этот край ловит только прогон в WebKit
  // (--config=playwright.webkit.config.ts): Chromium лимита не бросает.
  //
  // Второй путь — вкладка «Сегодня» и значок поиска в шапке: у приложения,
  // установленного на экран «Домой», нет кнопки «назад» браузера.
  //
  // Своя задача, а не seed(): там задачи урезаны под поиск (без checklist и
  // прочего), и экран «Задачи», куда ведёт результат, на них падает.
  const errors = collectErrors(page);
  const long = 'колёса '.repeat(22).trim(); // 153 символа
  await openApp(page, '/');
  await page.evaluate(async (notes) => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.tasks.put({
      id: 'w1', title: 'Поменять колёса', notes, projectId: null, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null,
      checklist: [], recurrence: null, tags: [], sortOrder: 1000,
      createdAt: ts, updatedAt: ts, deletedAt: null,
    } as never);
  }, long);
  await page.goto('/search');
  const input = page.getByPlaceholder('Искать везде…', { exact: true });
  const hit = page.getByText('Поменять колёса', { exact: true });
  await input.pressSequentially(long);
  await expect(input).toHaveValue(long);
  await hit.click();
  await expect(page).toHaveURL((url) => url.pathname === '/tasks');
  // Экран дорисовался — «назад» уходит с готовой страницы, а не на лету.
  await expect(page.locator('[data-task-id="w1"]')).toBeVisible();

  await page.goBack();
  await expect(input).toHaveValue(long);
  await expect(hit).toBeVisible();

  await page.getByRole('navigation').getByRole('link', { name: 'Сегодня', exact: true }).click();
  await page.getByRole('link', { name: 'Поиск', exact: true }).click();
  await expect(input).toHaveValue(long);
  await expect(hit).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe('написали иначе: порядок слов, окончание, опечатка', () => {
  async function seedWords(page: Page) {
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const ts = new Date().toISOString();
      const base = { createdAt: ts, updatedAt: ts, deletedAt: null };
      const task = (id: string, title: string, notes = '', dueDate: string | null = null) => ({
        ...base, id, title, notes, projectId: null, goalId: null, priority: 0, dueDate, dueTime: null, duration: null,
        remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1,
      });
      const note = (id: string, title: string, body: string, pinned = false) => ({
        ...base, id, title, content: `${title}<div>${body}</div>`, tags: [], pinned, folderId: null,
      });
      const place = (id: string, title: string, sortOrder: number) => ({
        ...base, id, title, kind: 'place', description: '', source: '', location: '', tags: [], visited: false, sortOrder,
      });
      // Похожее стоит в базе раньше точного: порядок обязан дать поиск.
      await db.tasks.bulkPut([
        task('a1', 'Цветы', '', '2026-01-15'),
        task('b1', 'Купить цветок', 'мама любит цветы', '2026-01-16'),
        // Испорченная дата у чужой записи не мешает искать остальные.
        { ...task('d1', 'Другое'), completedAt: 'вчера' },
        task('c1', 'Оплатить интернет', `${'слово '.repeat(40)}роутер в коридоре`, '2026-01-15'),
      ] as never[]);
      await db.notes.bulkPut([
        note('n1', 'Дача', `${'грядка '.repeat(60)} полить цветы`, true),
        note('n2', 'Подарок', 'красивый цветок'),
        note('n3', `Созвон с мастером: ${'проверить счётчик, '.repeat(5)}забрать ключ от подвала`, 'телефон записан'),
      ] as never[]);
      await db.placeItems.bulkPut([
        place('p1', 'Рынок цветов', 2),
        { ...place('p2', 'Один цветок', 1), source: 'Сосед', location: 'Набережные Челны, Казанский проспект', tags: ['подарок'] },
      ] as never[]);
      const chat = (i: number, title: string, lastMessageText = '') => ({
        ...base, id: `ch${i}`, title, model: 'echo', systemPrompt: '', lastMessageAt: ts, lastMessageText,
      });
      await db.llmChats.bulkPut([
        chat(1, 'Полить на даче все комнатные растения и цветы'), chat(2, 'Какой цветок подарить'), chat(3, 'Связь', `${'слово '.repeat(20)}интернет`),
        chat(4, 'Ужин'), chat(5, 'Отпуск'), chat(6, 'Кот'), chat(7, 'Ремонт'),
      ] as never[]);
    });
  }

  test('общий поиск: точные первыми, близкие под чертой «Похожее»', async ({ page }) => {
    await openApp(page, '/');
    await seedWords(page);
    await page.goto('/search');
    const input = page.getByPlaceholder('Искать везде…', { exact: true });
    const main = page.locator('#app-scroll');
    const rows = main.locator('section .card a');
    const line = page.getByRole('heading', { name: 'Похожее', exact: true });

    // Слова наоборот — точное совпадение: черты нет, подсвечены оба слова, а
    // под названием — срок, а не кусок описания.
    await input.fill('интернет оплатить');
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('mark')).toHaveText(['Оплатить', 'интернет']);
    await expect(rows).toContainText('до 15 января');
    await expect(line).toHaveCount(0);

    // Слова по разным местам: одно в названии, другое в описании.
    await input.fill('роутер интернет');
    await expect(rows.locator('mark')).toHaveText(['интернет', 'роутер']);
    await expect(rows.locator('mark').last()).toBeInViewport();

    await input.fill('интренет');
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('mark')).toHaveText('интернет');
    await expect(line).toBeVisible();

    await input.fill('цветок');
    await expect(rows.locator('p:first-child')).toHaveText(
      ['Купить цветок', 'Подарок', 'Один цветок', 'Цветы', 'Дача', 'Рынок цветов'],
    );
    // В описании слово только похоже — под точным названием остаётся срок.
    await expect(rows.first()).toContainText('до 16 января');
    const top = async (text: string) => (await main.getByText(text, { exact: true }).boundingBox())!.y;
    const y = (await line.boundingBox())!.y;
    expect(await top('Один цветок')).toBeLessThan(y);
    expect(await top('Цветы')).toBeGreaterThan(y);
    // Чип раздела считает и отбирает обе части.
    await page.getByRole('button', { name: 'Задачи · 2', exact: true }).click();
    await expect(rows.locator('p:first-child')).toHaveText(['Купить цветок', 'Цветы']);
    await expect(line).toBeVisible();

    // Одно слово в названии заметки, другое в конце текста — видны оба.
    await page.getByRole('button', { name: 'Всё · 6', exact: true }).click();
    await input.fill('дача поли');
    await expect(rows.locator('mark')).toHaveText(['Дача', 'поли']);

    // Слово в конце длинного названия обрезано на второй строке — его
    // показывает кусок текста ниже.
    await input.fill('подвала');
    await expect(rows.locator('p').last().locator('mark')).toHaveText('подвала');
    await expect(rows.locator('p').last().locator('mark')).toBeInViewport();
    await expect(rows.locator('p').last()).toContainText('телефон записан');

    await input.fill('цветок интернет');
    await expect(page.getByText('Ничего не найдено')).toBeVisible();
  });

  test('«Заметки», «Места» и чаты «ИИ» — тем же правилом', async ({ page }) => {
    await openApp(page, '/');
    await seedWords(page);
    const line = page.getByRole('heading', { name: 'Похожее', exact: true });
    const top = async (row: Locator) => (await row.boundingBox())!.y;
    /** Черта — между точной строкой и похожей. */
    const between = async (rows: Locator) => {
      expect(await top(rows.nth(0))).toBeLessThan(await top(line));
      expect(await top(rows.nth(1))).toBeGreaterThan(await top(line));
    };

    await page.goto('/notes');
    await page.getByPlaceholder('Поиск по заметкам').fill('цветок');
    const notes = page.locator('.card > div');
    await expect(notes).toHaveCount(2);
    // Закреплённая, но только похожая — ниже точной.
    await expect(notes.nth(0)).toContainText('Подарок');
    await expect(notes.nth(1)).toContainText('Дача');
    // Похожее слово видно в строке, а не спрятано в конце длинного текста.
    await expect(notes.nth(1).locator('mark')).toHaveText('цветы');
    await expect(notes.nth(1).locator('mark')).toBeInViewport();
    await between(notes);
    // Точных нет — похожее всё равно показано.
    await page.getByPlaceholder('Поиск по заметкам').fill('подарки');
    await expect(notes).toHaveCount(1);

    await page.goto('/more/places');
    await page.getByPlaceholder('Название, город или от кого').fill('цветок');
    await expect(page.getByRole('article')).toHaveText([/Один цветок/, /Рынок цветов/]);
    const places = page.getByRole('article');
    await expect(places.locator('mark')).toHaveText(['цветок', 'цветов']);
    await between(places);
    // Город, «от кого» и метка подсвечены там, где нашлось.
    for (const [q, mark] of [['казанская', 'Казанский'], ['соседу', 'Сосед'], ['подарки', 'подарок']]) {
      await page.getByPlaceholder('Название, город или от кого').fill(q);
      await expect(places.locator('mark')).toHaveText(mark);
      await expect(places.locator('mark')).toBeInViewport({ ratio: 0.99 });
    }

    await page.goto('/more/ai');
    await page.getByRole('button', { name: 'Список чатов' }).click();
    const chats = page.getByRole('dialog').locator('button .font-medium');
    await page.getByPlaceholder('Поиск по чатам').fill('цветок');
    await expect(chats).toHaveText(['Какой цветок подарить', 'Полить на даче все комнатные растения и цветы']);
    await expect(chats.locator('mark')).toHaveText(['цветок', 'цветы']);
    await expect(chats.locator('mark').last()).toBeInViewport({ ratio: 0.99 });
    // Пока шторка едет, два замера подряд — из разных мест.
    await page.waitForFunction(() => !document.getAnimations().some((a) => (a as CSSAnimation).animationName === 'sheet-up'));
    await between(chats);
    await page.getByPlaceholder('Поиск по чатам').fill('интренет');
    await expect(chats).toHaveText(['Связь']);
    await expect(page.getByRole('dialog').locator('mark')).toBeInViewport();
  });
});

test('по одной букве база не читается', async ({ page }) => {
  await openApp(page, '/');
  await seed(page);
  await countReads(page);
  await page.goto('/search');

  await page.getByPlaceholder('Искать везде…').fill('к');
  await page.waitForTimeout(700);

  expect(await readBytes(page)).toBeLessThan(50_000);
  // Не искали — значит, и «Ничего не найдено» было бы неправдой.
  await expect(page.getByText('Введите ещё букву')).toBeVisible();
});
