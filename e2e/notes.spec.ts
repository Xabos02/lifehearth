import { test, expect, openApp, answerConfirm, openFoldersDrawer, openNoteFolder, folderRow } from './fixtures';
import type { Page } from '@playwright/test';

// Раздел заметок целиком: структура редактора, вставка, форматирование, папки.
//
// Заметка — один contenteditable, а не «поле заголовка + поле текста».
// Заголовок здесь это ведущий «голый» текст: стиль задаёт база .note-editor, а
// любой блочный тег его сбрасывает. Пока человек печатает руками, инвариант
// держится сам; вставка из буфера приносит чужую разметку и ломала его.


/** Кнопка форматирования из панели «Aa»: открывает панель, если та закрыта. */
async function fmtBtn(page: Page, name: string) {
  const btn = page.getByRole('button', { name, exact: true });
  if (!(await btn.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Формат' }).click();
  }
  await btn.click();
}

async function newNote(page: Page) {
  await openApp(page, '/notes/new');
  await page.locator('.note-editor').click();
}

/** Вставка через синтетическое событие: реальный буфер обмена в headless
 *  недоступен, а обработчик приложения слушает именно paste. */
async function paste(page: Page, text: string, html?: string) {
  await page.evaluate(
    ({ text, html }) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      if (html) dt.setData('text/html', html);
      document
        .querySelector('.note-editor')!
        .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    { text, html },
  );
  await page.waitForTimeout(200);
}

/** Кегль первой строки. Заголовок крупный, тело — обычное. */
async function firstLineSize(page: Page) {
  return page.evaluate(() => {
    const el = document.querySelector('.note-editor')!;
    const n = el.firstChild;
    const probe = n && n.nodeType === Node.ELEMENT_NODE ? (n as Element) : el;
    return parseFloat(getComputedStyle(probe).fontSize);
  });
}

test.describe('заголовок заметки', () => {
  test('набранный руками — крупный', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Заголовок руками');
    expect(await firstLineSize(page)).toBeGreaterThan(20);
  });

  // Каждый источник кладёт в буфер свою разметку, и раньше половина из них
  // молча превращала заголовок в обычный текст.
  const SOURCES: [string, string | undefined][] = [
    ['мессенджер (только текст)', undefined],
    ['браузер', '<div>Заголовок из буфера</div>'],
    ['редактор документов', '<p>Заголовок из буфера</p>'],
    ['мелкий шрифт в источнике', '<span style="font-size:11px">Заголовок из буфера</span>'],
    ['несколько строк', '<div>Заголовок из буфера</div><div>Вторая строка</div>'],
  ];
  for (const [label, html] of SOURCES) {
    test(`вставка: ${label} — тоже крупный`, async ({ page }) => {
      await newNote(page);
      await paste(page, 'Заголовок из буфера', html);
      expect(await firstLineSize(page)).toBeGreaterThan(20);
    });
  }

  test('вставка нескольких строк оставляет тело обычным', async ({ page }) => {
    // Обратная проверка: развернуть ведущий блок — не значит развернуть всё.
    await newNote(page);
    await paste(page, 'Заголовок\nВторая', '<div>Заголовок</div><div>Вторая строка</div>');
    const bodySize = await page.evaluate(() => {
      const el = document.querySelector('.note-editor')!;
      const body = el.querySelector('div');
      return body ? parseFloat(getComputedStyle(body).fontSize) : null;
    });
    expect(bodySize).toBeLessThan(20);
  });

  test('заметка со списка не ломается', async ({ page }) => {
    // Если заметка начинается со списка, заголовка у неё просто нет —
    // вытаскивать первый пункт наружу ради заголовка нельзя.
    await newNote(page);
    await paste(page, 'Первый', '<ul><li>Первый</li><li>Второй</li></ul>');
    const items = await page.locator('.note-editor li').count();
    expect(items).toBe(2);
  });
});

test.describe('папки', () => {
  test('создать папку, перенести заметку, вернуться в общий список', async ({ page }) => {
    // Полный путь человека: у него уже есть заметка, он заводит папку и
    // раскладывает. Проверяем именно связку, а не отдельные экраны.
    await newNote(page);
    await page.keyboard.type('Договор с поставщиком');
    await page.waitForTimeout(900); // автосохранение
    await openApp(page, '/notes');

    await page.getByRole('button', { name: 'Ещё', exact: true }).click();
    await page.getByRole('button', { name: 'Новая папка' }).click();
    await page.getByPlaceholder('Например, «Работа»').fill('Работа');
    await page.getByRole('button', { name: 'Создать папку' }).click();
    await expect(page.getByPlaceholder('Например, «Работа»')).toHaveCount(0);

    // Долгое нажатие по заметке — перенос.
    const row = page.getByText('Договор с поставщиком').first();
    await row.hover();
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await expect(page.getByText('Куда перенести?')).toBeVisible();

    await page.getByRole('button', { name: /Работа/ }).click();
    await expect(page.getByText('Куда перенести?')).toHaveCount(0);

    // Заметка ушла из корня в папку (папки — в шторке слева).
    await expect(page.getByText('Договор с поставщиком')).toHaveCount(0);
    await openNoteFolder(page, 'Работа');
    await expect(page.getByText('Договор с поставщиком')).toBeVisible();
  });

  test('поиск ищет по всем заметкам, а не по открытой папке', async ({ page }) => {
    // Поиск, молча ограниченный невидимой папкой, читается как «заметка
    // пропала» — это худшее, что может сделать раздел с заметками.
    await newNote(page);
    await page.keyboard.type('Уникальное слово фонарь');
    await page.waitForTimeout(900);
    await openApp(page, '/notes');
    await page.getByPlaceholder(/Поиск/i).fill('фонарь');
    await expect(page.getByText('Уникальное слово фонарь')).toBeVisible();
  });

  test('поиск находит заметку, УБРАННУЮ в папку, из общего списка', async ({ page }) => {
    // Тест выше эту поломку не ловил: он ищет заметку, лежащую в корне, и
    // корневой список не пуст. А ветка пустого состояния проверяла именно его —
    // стоило разложить всё по папкам, и поиск по любому слову рисовал «Пока нет
    // заметок» вместо найденного.
    await newNote(page);
    await page.keyboard.type('Спрятанная заметка про якорь');
    await page.waitForTimeout(900);
    await openApp(page, '/notes');

    await page.getByRole('button', { name: 'Ещё', exact: true }).click();
    await page.getByRole('button', { name: 'Новая папка' }).click();
    await page.getByPlaceholder('Например, «Работа»').fill('Архив');
    await page.getByRole('button', { name: 'Создать папку' }).click();

    // Долгим нажатием отправляем единственную заметку в папку — корень пустеет.
    const row = page.getByText('Спрятанная заметка про якорь').first();
    await row.hover();
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await page.getByRole('button', { name: /Архив/ }).click();
    // Корневой список заметок пуст (папка с заметкой — не в счёт: экран с
    // папками больше не притворяется пустым).
    await expect(page.getByText('Спрятанная заметка про якорь')).toHaveCount(0);

    // И ищем её из корня.
    await page.getByPlaceholder(/Поиск/i).fill('якорь');
    await expect(page.getByText('Пока нет заметок')).toHaveCount(0);
    await expect(page.getByText('Спрятанная заметка про якорь')).toBeVisible();
  });

  test('стрелка «Назад» на экране «Куда перенести?» возвращает к списку', async ({ page }) => {
    // Экран переноса — состояние внутри /notes, а не отдельный маршрут. Ссылка
    // на собственный адрес компонент не размонтирует: стрелка выглядела рабочей
    // и не делала ничего, а «Отмена» лежит под длинным списком папок.
    await newNote(page);
    await page.keyboard.type('Заметка для переноса');
    await page.waitForTimeout(900);
    await openApp(page, '/notes');

    const row = page.getByText('Заметка для переноса').first();
    await row.hover();
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await expect(page.getByRole('heading', { name: 'Куда перенести?' })).toBeVisible();

    await page.getByRole('button', { name: 'Назад' }).click();
    await expect(page.getByRole('heading', { name: 'Куда перенести?' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Заметки' })).toBeVisible();
  });

  test('удаление папки не удаляет заметки', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Важная заметка внутри папки');
    await page.waitForTimeout(900);
    await openApp(page, '/notes');
    await page.getByRole('button', { name: 'Ещё', exact: true }).click();
    await page.getByRole('button', { name: 'Новая папка' }).click();
    await page.getByPlaceholder('Например, «Работа»').fill('Временная');
    await page.getByRole('button', { name: 'Создать папку' }).click();

    const row = page.getByText('Важная заметка внутри папки').first();
    await row.hover();
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await page.getByRole('button', { name: /Временная/ }).click();

    await openNoteFolder(page, 'Временная');
    await page.getByRole('button', { name: 'Ещё', exact: true }).click();
    await page.getByRole('button', { name: 'Изменить папку' }).click();
    await page.getByRole('button', { name: 'Удалить папку' }).click();
    await answerConfirm(page, true);
    await page.waitForTimeout(500);

    // Заметка вернулась в общий список, а не исчезла вместе с папкой.
    await expect(page.getByText('Важная заметка внутри папки')).toBeVisible();
  });
});

test.describe('редактор', () => {
  test('чек-лист: создаётся, отмечается тапом, переживает перезагрузку', async ({ page }) => {
    // Список дел — главное, чего в редакторе не было. Проверяем весь путь:
    // кнопка, ввод, отметка галочкой и сохранение состояния.
    await newNote(page);
    await page.keyboard.type('Покупки');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Список задач' }).click();
    await page.keyboard.type('Молоко');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Хлеб');
    await expect(page.locator('.note-editor ul.cl > li')).toHaveCount(2);

    // Тап по галочке первого пункта — по левому краю, где она нарисована.
    const first = page.locator('.note-editor ul.cl > li').first();
    const box = (await first.boundingBox())!;
    await page.mouse.click(box.x + 10, box.y + box.height / 2);
    await expect(first).toHaveAttribute('data-done', '1');

    // Отметка обязана пережить сохранение: она в атрибуте, а санитайзер режет
    // всё, чего нет в списке разрешённых.
    await page.waitForTimeout(900);
    await page.reload();
    await page.waitForTimeout(900);
    await expect(page.locator('.note-editor ul.cl > li[data-done="1"]')).toHaveCount(1);
  });

  test('зона галочки — 44×44, без просветов между пунктами и не на тексте (N15)', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Дела');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Список задач' }).click();
    await page.keyboard.type('Банк');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Почта');
    const items = page.locator('.note-editor ul.cl > li');
    const [a, b] = [(await items.nth(0).boundingBox())!, (await items.nth(1).boundingBox())!];
    expect(a.height).toBeGreaterThanOrEqual(44);
    expect(b.y - (a.y + a.height)).toBeLessThan(1);
    const text = await items.nth(1).evaluate((li) => {
      const r = document.createRange();
      r.selectNodeContents(li);
      return r.getBoundingClientRect().x;
    });
    expect(text - b.x).toBeGreaterThanOrEqual(44);
    // Края зоны второго пункта: углы сверху слева и снизу справа.
    await page.touchscreen.tap(b.x + 1, b.y + 1);
    await expect(items.nth(1)).toHaveAttribute('data-done', '1');
    await page.touchscreen.tap(b.x + 43, b.y + b.height - 1);
    await expect(items.nth(1)).not.toHaveAttribute('data-done', '1');
    await expect(items.nth(0)).not.toHaveAttribute('data-done', '1');
  });

  test('тап по тексту пункта ставит каретку, а не отмечает', async ({ page }) => {
    // Зона галочки узкая намеренно: шире — и она начнёт перехватывать тапы по
    // тексту, когда человек хочет просто поправить слово.
    await newNote(page);
    await page.keyboard.type('Дела');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Список задач' }).click();
    await page.keyboard.type('Позвонить в банк');
    const li = page.locator('.note-editor ul.cl > li').first();
    const box = (await li.boundingBox())!;
    await page.mouse.click(box.x + box.width - 12, box.y + box.height / 2);
    await expect(li).not.toHaveAttribute('data-done', '1');
  });

  test('подзаголовок и цитата включаются и выключаются', async ({ page }) => {
    // Без повторного нажатия из блочного формата нельзя выйти, не удаляя
    // строку — это и была бы ловушка.
    await newNote(page);
    await page.keyboard.type('Заметка');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Раздел');
    await fmtBtn(page, 'Подзаголовок');
    await expect(page.locator('.note-editor h2')).toHaveCount(1);
    await fmtBtn(page, 'Подзаголовок');
    await expect(page.locator('.note-editor h2')).toHaveCount(0);

    await fmtBtn(page, 'Цитата');
    await expect(page.locator('.note-editor blockquote')).toHaveCount(1);
    await fmtBtn(page, 'Цитата');
    await expect(page.locator('.note-editor blockquote')).toHaveCount(0);
  });

  test('зачёркнутый текст сохраняется', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Заголовок');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Отменённый пункт');
    // Выделяем ровно набранную строку посимвольно. Shift+Home трактуется
    // движками по-разному: часть браузеров тянет выделение до начала
    // документа и захватывает заголовок — тогда зачёркнутым оказывается не
    // то, что проверяет тест.
    for (let i = 0; i < 'Отменённый пункт'.length; i++) {
      await page.keyboard.press('Shift+ArrowLeft');
    }
    await fmtBtn(page, 'Зачёркнутый');
    await page.waitForTimeout(900);
    await page.reload();
    await page.waitForTimeout(900);
    // Проверяем смысл, а не разметку: важно, что весь выделенный текст
    // остался зачёркнутым после перезагрузки. Число тегов — деталь движка
    // (одни браузеры дают один <s>, другие дробят на несколько), и привязка
    // к нему делала тест ложно-красным там, где с заметкой всё в порядке.
    await expect
      .poll(async () =>
        page
          .locator('.note-editor s, .note-editor strike')
          .allInnerTexts()
          .then((parts) => parts.join('').replace(/\s+/g, ' ').trim()),
      )
      .toBe('Отменённый пункт');
  });

  test('кнопка списка не уносит каретку в начало строки', async ({ page }) => {
    // execCommand пересобирает блок и ставит каретку в НАЧАЛО нового
    // контейнера. Из-за этого «написал строку → нажал список → продолжил
    // набор» дописывало текст ПЕРЕД уже написанным: «Покупки» + «молоко»
    // давало «МолокоПокупки» одним пунктом.
    await newNote(page);
    await page.keyboard.type('Заголовок');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Покупки');
    await fmtBtn(page, 'Маркированный список');
    await page.keyboard.type(' на неделю');
    const item = await page.locator('.note-editor li').first().textContent();
    expect(item).toBe('Покупки на неделю');
  });

  test('второй пункт списка начинается с заглавной буквы', async ({ page }) => {
    // Клавиатура iOS капитализирует по пунктуации: заглавная идёт после точки.
    // В списке точек нет — люди пишут пункты без них, — и второй пункт начинался
    // со строчной, хотя каждый пункт это отдельное предложение.
    await newNote(page);
    await page.keyboard.type('Покупки');
    await page.keyboard.press('Enter'); // заголовок остаётся заголовком
    await fmtBtn(page, 'Маркированный список');
    await page.keyboard.type('молоко');
    await page.keyboard.press('Enter');
    await page.keyboard.type('хлеб');
    await page.keyboard.press('Enter');
    await page.keyboard.type('сыр');

    const items = await page.locator('.note-editor li').allTextContents();
    expect(items).toEqual(['Молоко', 'Хлеб', 'Сыр']);
  });

  test('регистр в СЕРЕДИНЕ строки не трогаем', async ({ page }) => {
    // Обратная сторона: подниматься должна только первая буква строки. Иначе
    // «и т.д.» превратилось бы в «И т.Д.», а это хуже, чем строчная в начале.
    await newNote(page);
    await page.keyboard.type('Заголовок');
    await page.keyboard.press('Enter');
    await fmtBtn(page, 'Маркированный список');
    await page.keyboard.type('купить хлеб и молоко');
    const item = await page.locator('.note-editor li').first().textContent();
    expect(item).toBe('Купить хлеб и молоко');
  });

  test('первая строка заметки тоже с заглавной', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('заголовок заметки');
    await expect(page.locator('.note-editor')).toContainText('Заголовок заметки');
  });

  test('блочная команда с начала строки не утаскивает текст в заголовок', async ({ page }) => {
    // Самое дорогое, что нашёл предполётный аудит, и внёс это я сам, когда чинил
    // прыжок каретки. Смещение по видимому тексту на границе строк
    // неоднозначно: «конец строки N» и «начало строки N+1» — одно число, а
    // восстановление разрешало ничью в пользу предыдущей строки. Предыдущая
    // строка часто и есть заголовок: в списке заметок появлялось «Покупкихлеб».
    await newNote(page);
    await page.keyboard.type('Заголовок');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Покупки');
    await page.keyboard.press('Home'); // каретка в начало строки
    await fmtBtn(page, 'Маркированный список');
    await page.keyboard.type('хлеб');

    const html = await page.locator('.note-editor').innerHTML();
    expect(html, `заголовок испорчен: ${html}`).toContain('Заголовок<');
    expect(html).not.toContain('Заголовокхлеб');
    expect(html).not.toContain('ЗаголовокХлеб');
  });

  test('автозаглавную можно отменить — «iPhone» пишется как надо', async ({ page }) => {
    // Без отмены строку НЕЛЬЗЯ начать со строчной вообще: «iPhone» → «IPhone»,
    // почта → «Vasya@example.com», «example.ru» → «Example.ru». Стереть и
    // набрать заново не помогало — поднимало снова. iOS так не делает: она
    // запоминает отказ.
    await newNote(page);
    await page.keyboard.type('Товары');
    await page.keyboard.press('Enter');
    await page.keyboard.type('i');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('iPhone 15');
    await expect(page.locator('.note-editor')).toContainText('iPhone 15');
    await expect(page.locator('.note-editor')).not.toContainText('IPhone');
  });

  test('почта в начале строки не капитализируется после отмены', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Контакты');
    await page.keyboard.press('Enter');
    await page.keyboard.type('v');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('vasya@example.com');
    await expect(page.locator('.note-editor')).toContainText('vasya@example.com');
  });

  test('кнопка «Список задач» тоже не уносит каретку', async ({ page }) => {
    // Правка каретки жила внутри exec(), а чек-лист вызывается своим
    // обработчиком — и проходил мимо. Получалось, что одна кнопка списка
    // чинена, а соседняя, самая ходовая, нет.
    await newNote(page);
    await page.keyboard.type('Дела');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Купить');
    await page.getByRole('button', { name: 'Список задач' }).click();
    await page.keyboard.type(' хлеб');

    const item = await page.locator('.note-editor li').first().textContent();
    expect(item).toBe('Купить хлеб');
  });

  test('вставка из веба не приносит чужие классы', async ({ page }) => {
    // В конфиге санитайзера стоял ALLOWED_CLASSES — такой опции у DOMPurify
    // нет вовсе (она из sanitize-html), и незнакомые ключи он молча
    // игнорирует. То есть class проходил целиком, а приложение на Tailwind с
    // глобальными утилитами: фрагмент с class="hidden" давал сохранённый, но
    // невидимый текст, class="fixed inset-0 z-50" — блок поверх экрана.
    await newNote(page);
    await page.keyboard.type('Заголовок');
    await paste(
      page,
      'вставленный текст',
      '<p class="hidden">вставленный текст</p><div class="fixed inset-0 z-50">поверх</div>',
    );

    const html = await page.locator('.note-editor').innerHTML();
    expect(html, `чужие классы уцелели: ${html}`).not.toContain('hidden');
    expect(html).not.toContain('fixed');

    // И текст при этом видно — санитайз чистит атрибут, а не содержимое.
    await expect(page.getByText('вставленный текст')).toBeVisible();
  });

  test('класс чек-листа санитайз переживает', async ({ page }) => {
    // Обратная сторона: единственный класс, который нужен приложению, обязан
    // остаться — иначе чек-лист после сохранения перестанет быть чек-листом.
    await newNote(page);
    await page.keyboard.type('Список');
    await page.getByRole('button', { name: 'Список задач' }).click();
    await page.keyboard.type('пункт');
    await page.waitForTimeout(900);
    await page.reload();
    await expect(page.locator('.note-editor ul.cl')).toHaveCount(1);
  });

  test('панель форматирования не выталкивает страницу вбок', async ({ page }) => {
    // Кнопок стало девять, в ширину телефона они не помещаются. Прокручиваться
    // должна панель, а не страница.
    await newNote(page);
    const scrollable = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(scrollable).toBe(false);
  });
});

test.describe('низ заметки не прячется под панелью', () => {
  test('длинную заметку можно доскроллить: последняя строка видна над панелью форматирования', async ({
    page,
  }) => {
    await newNote(page);
    // Достаточно строк, чтобы контент гарантированно ушёл за экран 660px.
    // Вставляем как HTML: plain-text не порождает блочных строк в contenteditable.
    const lines = Array.from({ length: 60 }, (_, i) => `Строка ${i + 1}`);
    await paste(page, lines.join('\n'), 'Заголовок' + lines.map((l) => `<div>${l}</div>`).join(''));
    await page.keyboard.press('Escape'); // убрать фокус — интересует чистый скролл, без каретки

    // Скроллим контейнер до упора вниз — как палец, доводящий заметку до конца.
    await page.evaluate(() => {
      const s = document.getElementById('app-scroll')!;
      s.scrollTop = s.scrollHeight;
    });
    await page.waitForTimeout(200);

    const gap = await page.evaluate(() => {
      const blocks = document.querySelectorAll('.note-editor > div');
      const last = blocks[blocks.length - 1]!.getBoundingClientRect();
      // Панель — fixed-элемент с кнопками форматирования; ищем по ref-классам
      // ненадёжно, берём её как ближайший fixed к низу с кнопками внутри.
      // Панель — fixed у самого низа И невысокая: фильтр по top отсекает
      // fixed-каркас всего приложения (он тоже прибит к низу, но top=0).
      const toolbar = [...document.querySelectorAll('div')].find((d) => {
        if (getComputedStyle(d).position !== 'fixed' || !d.querySelector('button')) return false;
        const r = d.getBoundingClientRect();
        return r.bottom >= window.innerHeight - 1 && r.top > window.innerHeight * 0.6;
      })!;
      return toolbar.getBoundingClientRect().top - last.bottom;
    });
    // Последняя строка целиком ВЫШЕ верха панели — раньше распорки не было,
    // и низ заметки физически нельзя было увидеть.
    expect(gap).toBeGreaterThanOrEqual(0);
  });
});

test.describe('вставка простого текста — буквально', () => {
  test('символы разметки из буфера не интерпретируются как HTML', async ({ page }) => {
    await newNote(page);
    // Типичный фрагмент из ответа ИИ: угловые скобки, амперсанд, числовая
    // сущность. Всё это обязано отобразиться ровно как скопировано.
    await paste(page, 'Заголовок\nусловие a<b и b>c\nкоманда <script>нет</script>\nсущность &#8594; и &amp;');
    const text = await page.locator('.note-editor').innerText();
    expect(text).toContain('a<b и b>c');
    expect(text).toContain('<script>нет</script>');
    expect(text).toContain('&#8594;');
    expect(text).toContain('&amp;');
  });
});

// Фото и файлы в заметке. Фото — инлайн в тексте (сжатый JPEG dataURL, как в
// чате), файлы — вложения чанками в noteFiles (лимит D1-колонки — 2 МБ на
// запись синка, файл целиком в неё не лезет).
/** Поле скрепки — без accept. Рядом с 20.11.2026 второе, камеры
 *  (accept="image/*" capture): голый input[type="file"] нашёл бы оба. */
const CLIP_INPUT = 'input[type="file"]:not([accept])';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test.describe('фото и файлы в заметке', () => {
  test('заметка из одного фото сохраняется и переживает перезагрузку', async ({ page }) => {
    await newNote(page);
    await page
      .locator(CLIP_INPUT)
      .setInputFiles({ name: 'фото.png', mimeType: 'image/png', buffer: PNG_1PX });
    // Сжатие кладёт фото в текст встроенным JPEG.
    await expect(page.locator('.note-editor img')).toHaveAttribute('src', /^data:image\//);
    // Автосейв обязан сохранить заметку БЕЗ текста: фото — уже содержимое.
    await expect(page).toHaveURL(/\/notes\/[0-9a-f-]{36}/, { timeout: 5000 });
    await page.reload();
    await expect(page.locator('.note-editor img')).toHaveAttribute('src', /^data:image\//);
  });

  test('фото, с которым заметка не поместится на сервере, — с предупреждением', async ({ page }) => {
    // Вставлялось молча: заметка переставала уходить на другие устройства вместе
    // со всем, что в неё дописывали потом.
    await openApp(page, '/notes');
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const ts = new Date().toISOString();
      const photo = `<img src="data:image/jpeg;base64,${'A'.repeat(1_199_400)}" alt="">`;
      await db.notes.put({
        id: 'n1', title: 'Дача', content: `<div>Дача</div><div>${photo}</div>`, tags: [], pinned: false, folderId: null,
        createdAt: ts, updatedAt: ts, deletedAt: null,
      } as never);
    });
    const open = async () => {
      await page.goto('/notes/n1');
      await expect(page.locator('.note-editor img')).toHaveCount(1);
    };
    const add = () => page.locator(CLIP_INPUT).setInputFiles({ name: 'фото.png', mimeType: 'image/png', buffer: PNG_1PX });
    const warning = page.getByRole('dialog', { name: 'Заметка станет слишком тяжёлой' });

    // Обмен включён: спросили до вставки, отказ ничего не меняет.
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const { generateKey } = await import('/src/lib/crypto.ts');
      await db.sync.put({
        id: 'config', accountId: 'acc', authToken: 'tok', key: await generateKey(), enabled: true,
        lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
      } as never);
    });
    await open();
    await add();
    await expect(warning).toContainText('вставьте фото в другую заметку');
    await warning.getByRole('button', { name: 'Не вставлять' }).click();
    await expect(warning).toHaveCount(0);
    // Закрыли мимо кнопок — тоже «нет».
    await add();
    await warning.getByRole('button', { name: 'Закрыть' }).click();
    await expect(warning).toHaveCount(0);
    await expect(page.locator('.note-editor img')).toHaveCount(1);
    await add();
    await warning.getByRole('button', { name: 'Всё равно вставить' }).click();
    await expect(page.locator('.note-editor img')).toHaveCount(2);

    // Обмена нет — нет и предела: вставляем без вопросов.
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      await db.sync.clear();
    });
    await add();
    await expect(page.locator('.note-editor img')).toHaveCount(3);
    await expect(warning).toHaveCount(0);
  });

  test('внешняя картинка отрезается санитайзом, встроенная остаётся', async ({ page }) => {
    await newNote(page);
    const inline = `data:image/png;base64,${PNG_1PX.toString('base64')}`;
    await paste(
      page,
      'Заголовок',
      `<div>Заголовок</div><img src="https://evil.example/pixel.png"><img src="${inline}">`,
    );
    // Чужой URL — трекинг-пиксель или битая без сети картинка; встроенная —
    // легитимное фото. Санитайз обязан отличать одно от другого.
    await expect(page.locator('.note-editor img')).toHaveCount(1);
    await expect(page.locator('.note-editor img')).toHaveAttribute('src', /^data:image\//);
    await expect(page).toHaveURL(/\/notes\/[0-9a-f-]{36}/, { timeout: 5000 });
    await page.reload();
    await expect(page.locator('.note-editor img')).toHaveCount(1);
    await expect(page.locator('.note-editor img')).toHaveAttribute('src', /^data:image\//);
  });

  test('файл, на котором кончилось место, не остаётся обрывком, и об этом сказано (N9)', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Договор');
    await expect(page.getByText('Сохранено', { exact: true })).toHaveClass(/opacity-100/);
    // Первый кусок пишется, на втором место кончается.
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      let n = 0;
      db.noteFiles.hook('creating', () => {
        if (++n > 1) throw new DOMException('full', 'QuotaExceededError');
      });
    });
    await page
      .locator('input[type="file"]:not([accept])')
      .setInputFiles({ name: 'скан.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(2_500_000, 1) });
    await expect(page.getByText(/Не удалось сохранить файл/)).toBeVisible();
    const left = await page.evaluate(async () => (await import('/src/db/db.ts')).db.noteFiles.count());
    expect(left).toBe(0);
  });

  test('картинка через ту же кнопку уходит в текст, а не вложением', async ({ page }) => {
    // Кнопка вложения одна на всё: куда попадёт выбранное, решает тип файла.
    // Раньше кнопок было две, и обе открывали одинаковое системное меню iOS —
    // выбранное через «Файл» фото приезжало карточкой вложения вместо текста.
    await newNote(page);
    await page
      .locator(CLIP_INPUT)
      .setInputFiles({ name: 'снимок.png', mimeType: 'image/png', buffer: PNG_1PX });

    await expect(page.locator('.note-editor img')).toHaveAttribute('src', /^data:image\//);
    await expect(page.getByTestId('note-attachments')).toHaveCount(0);
  });

  test('файл прикладывается карточкой, переживает перезагрузку и удаляется', async ({ page }) => {
    await newNote(page);
    await page
      .locator(CLIP_INPUT)
      .setInputFiles({
        name: 'отчёт.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('привет из файла', 'utf8'),
      });
    const card = page.getByTestId('note-attachments');
    await expect(card).toContainText('отчёт.txt');
    // Размер и «Скачать» (облик Abacus, макет 05); тип файла теперь
    // показывает значок в плитке, а не слово.
    await expect(card).toContainText(/28\sБ/);
    await expect(card.getByRole('button', { name: 'Скачать отчёт.txt' })).toBeEnabled();
    // Вложение к пустой заметке создаёт саму заметку — иначе файлу не к чему
    // прикрепиться и перезагрузка его потеряла бы.
    await expect(page).toHaveURL(/\/notes\/[0-9a-f-]{36}/, { timeout: 5000 });
    await page.reload();
    await expect(page.getByTestId('note-attachments')).toContainText('отчёт.txt');

    await page.getByRole('button', { name: 'Удалить отчёт.txt' }).click();
    await answerConfirm(page, true);
    await expect(page.getByTestId('note-attachments')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.note-editor')).toBeVisible();
    await expect(page.getByTestId('note-attachments')).toHaveCount(0);
  });
});

// Вложенные папки — как в Apple Notes: папка создаётся на текущем уровне,
// каждый экран показывает один уровень, назад ведёт к родителю, содержимое
// удалённой папки поднимается на уровень выше.
test.describe('вложенные папки', () => {
  async function makeFolder(page: Page, name: string, label = 'Новая папка') {
    // «Новая папка» и «Изменить папку» — в меню «⋯» шапки (design/notes-header).
    await page.getByRole('button', { name: 'Ещё', exact: true }).click();
    await page.getByRole('button', { name: label }).click();
    await page.getByPlaceholder('Например, «Работа»').fill(name);
    await page.getByRole('button', { name: 'Создать папку' }).click();
  }

  test('папка в папке: создание, заметка внутри, навигация по уровням', async ({ page }) => {
    await openApp(page, '/notes');
    await makeFolder(page, 'Работа');
    await openNoteFolder(page, 'Работа');
    // Внутри папки той же кнопкой создаётся вложенная.
    await makeFolder(page, 'Проекты', 'Новая вложенная папка');
    await openNoteFolder(page, 'Проекты');

    // Заметка, созданная из подпапки, попадает в подпапку.
    await page.getByRole('button', { name: 'Добавить' }).click();
    await page.locator('.note-editor').click(); // дождаться редактор и фокус
    await page.keyboard.type('План дня');
    await page.waitForTimeout(900); // автосохранение
    await page.getByRole('link', { name: /Назад/ }).click(); // назад из редактора
    await expect(page.getByText('План дня')).toBeVisible();

    // Назад — по уровням: из «Проекты» в «Работа», оттуда в корень.
    await page.getByRole('button', { name: /Работа/ }).click();
    await expect(page.getByText('План дня')).toHaveCount(0);
    await page.getByRole('button', { name: /Все заметки/ }).click();
    // В шторке — всё дерево: подпапка под родителем, счётчик родителя
    // считает заметку в глубине.
    await openFoldersDrawer(page);
    await expect(folderRow(page, 'Проекты')).toBeVisible();
    await expect(folderRow(page, 'Работа')).toContainText('1');

    // Структура переживает перезагрузку.
    await page.reload();
    await openNoteFolder(page, 'Проекты');
    await expect(page.getByText('План дня')).toBeVisible();
  });

  test('удаление папки поднимает заметки и подпапки на уровень выше', async ({ page }) => {
    await openApp(page, '/notes');
    await makeFolder(page, 'Родитель');
    await openNoteFolder(page, 'Родитель');
    await makeFolder(page, 'Вложенная', 'Новая вложенная папка');

    // Заметка прямо в «Родителе».
    await page.getByRole('button', { name: 'Добавить' }).click();
    await page.locator('.note-editor').click(); // дождаться редактор и фокус
    await page.keyboard.type('Заметка родителя');
    await page.waitForTimeout(900);
    await page.getByRole('link', { name: /Назад/ }).click();

    await page.getByRole('button', { name: 'Ещё', exact: true }).click();
    await page.getByRole('button', { name: 'Изменить папку' }).click();
    await page.getByRole('button', { name: 'Удалить папку' }).click();
    // Вопрос — шитом ConfirmHost, а не window.confirm: без ответа папка не
    // удалялась, а проверки ниже проходили на экране самой папки.
    await answerConfirm(page, true);

    // Мы в корне; заметка — в общем списке, вложенная папка стала корневой.
    await expect(page.getByRole('heading', { name: 'Заметки', exact: true })).toBeVisible();
    await expect(page.getByText('Заметка родителя')).toBeVisible();
    await openFoldersDrawer(page);
    await expect(folderRow(page, 'Родитель')).toHaveCount(0);
    await expect(folderRow(page, 'Вложенная')).toBeVisible();
    await expect(folderRow(page, 'Вложенная')).not.toHaveAttribute('style', /padding-left/);
  });

  test('перенос заметки в подпапку — всё дерево в одном списке', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Кочующая заметка');
    await page.waitForTimeout(900);
    await openApp(page, '/notes');
    await makeFolder(page, 'Верх');
    await openNoteFolder(page, 'Верх');
    await makeFolder(page, 'Глубина', 'Новая вложенная папка');
    await page.getByRole('button', { name: /Все заметки/ }).click();

    // Долгое нажатие — перенос; подпапка доступна из дерева сразу, без
    // проваливания по уровням.
    const row = page.getByText('Кочующая заметка').first();
    await row.hover();
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await expect(page.getByText('Куда перенести?')).toBeVisible();
    await page.getByRole('button', { name: /Глубина/ }).click();

    await openNoteFolder(page, 'Глубина');
    await expect(page.getByText('Кочующая заметка')).toBeVisible();
  });

  test('перенос папки в другую: содержимое едет с ней, себя в целях нет', async ({ page }) => {
    // Путь человека: два корневых раздела, один решил вложить в другой.
    // Раньше это было невозможно — только создать новую на месте.
    await openApp(page, '/notes');
    await makeFolder(page, 'Архив');
    await makeFolder(page, 'Работа');
    await openNoteFolder(page, 'Работа');
    // Заметка внутри переносимой папки — поедет вместе с ней.
    await page.getByRole('button', { name: 'Добавить' }).click();
    await page.locator('.note-editor').click();
    await page.keyboard.type('Договор аренды');
    await page.waitForTimeout(900);
    await page.getByRole('link', { name: /Назад/ }).click();

    await page.getByRole('button', { name: 'Ещё', exact: true }).click();
    await page.getByRole('button', { name: 'Изменить папку' }).click();
    await page.getByRole('button', { name: 'Переместить папку' }).click();
    await expect(page.getByRole('heading', { name: 'Куда перенести?' })).toBeVisible();
    // Сама «Работа» целью не предлагается — вложить папку в себя нельзя.
    await expect(page.getByRole('button', { name: /Работа/ })).toHaveCount(0);
    await page.getByRole('button', { name: /Архив/ }).click();

    // Экран остался на «Работе», но назад теперь ведёт в «Архив».
    await expect(page.getByText('Договор аренды')).toBeVisible();
    await page.getByRole('button', { name: /Архив/ }).click();
    await expect(page.getByRole('heading', { name: 'Архив', exact: true })).toBeVisible();

    // В шторке «Работа» — под «Архивом» (отступ уровня), а не в корне;
    // счётчик «Архива» видит заметку в глубине.
    await openFoldersDrawer(page);
    await expect(folderRow(page, 'Работа')).toHaveAttribute('style', /padding-left: 40px/);
    await expect(folderRow(page, 'Архив')).toContainText('1');
  });
});

// Полоса редактора — как в Apple Notes: несколько входов без горизонтального
// скролла, стили текста собраны за кнопкой «Aa». Вложение одно на всё: две
// кнопки открывали одинаковое системное меню и путали.
test.describe('панель инструментов', () => {
  test('полоса помещается без скролла, «Aa» открывает и закрывает стили', async ({ page }) => {
    await newNote(page);
    // Кнопки полосы видны сразу.
    // Семь входов макета 05 (решение Влада 20.11.2026).
    for (const name of ['Формат', 'Список задач', 'Маркированный', 'Фото', 'Вложить', 'Отменить', 'Скрыть клавиатуру']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    // Контейнер полосы не скроллится вбок.
    const overflow = await page.evaluate(() => {
      const bar = document.querySelector('[aria-label="Формат"]')!.parentElement!;
      return bar.scrollWidth - bar.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);

    // Стили спрятаны, пока «Aa» не нажата.
    await expect(page.getByTestId('format-panel')).toHaveCount(0);
    await page.getByRole('button', { name: 'Формат' }).click();
    await expect(page.getByTestId('format-panel')).toBeVisible();
    // Слова-стили с собственной типографикой + начертания и списки.
    for (const name of ['Подзаголовок', 'Обычный текст', 'Цитата', 'Жирный', 'Курсив', 'Зачёркнутый', 'Маркированный список', 'Нумерованный список']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Формат' }).click();
    await expect(page.getByTestId('format-panel')).toHaveCount(0);
  });

  test('жирный из панели «Aa» применяется и сохраняется', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Заголовок');
    await page.keyboard.press('Enter');
    await page.keyboard.type('важное слово');
    // Выделяем ровно набранную строку: Shift+Home в части движков тянет
    // выделение до начала документа и захватывает заголовок.
    for (let i = 0; i < 'важное слово'.length; i++) {
      await page.keyboard.press('Shift+ArrowLeft');
    }
    await fmtBtn(page, 'Жирный');
    await page.waitForTimeout(900);
    await page.reload();
    await page.waitForTimeout(400);
    // Смысл вместо разметки: важно, что нужный текст жирный и пережил
    // перезагрузку, а не сколько тегов создал движок.
    await expect
      .poll(async () =>
        page
          .locator('.note-editor b, .note-editor strong')
          .allInnerTexts()
          .then((parts) => parts.join('').replace(/\s+/g, ' ').trim()),
      )
      // Первая буква строки поднимается в заглавную самим редактором —
      // ожидаем ровно то, что человек видит на экране.
      .toBe('Важное слово');
  });

  // Новые входы полосы (макет 05): маркированный список одной кнопкой, снимок
  // камеры — в текст, «Скрыть клавиатуру» снимает фокус и этим сохраняет.
  test('маркированный список, камера и «Скрыть клавиатуру» с полосы', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Покупки');
    await page.keyboard.press('Enter');
    await page.keyboard.type('хлеб');
    const bullets = page.getByRole('button', { name: 'Маркированный', exact: true });
    await bullets.click();
    await expect(page.locator('.note-editor ul:not(.cl) > li')).toHaveText(['Хлеб']);
    await expect(bullets).toHaveAttribute('aria-pressed', 'true');
    // Повторное нажатие снимает список, текст строки остаётся.
    await bullets.click();
    await expect(page.locator('.note-editor ul')).toHaveCount(0);
    await expect(page.locator('.note-editor')).toContainText('Хлеб');

    // Камера: съёмка (capture), снимок встаёт в текст, а не вложением.
    await expect(page.getByTestId('note-camera-input')).toHaveAttribute('capture', 'environment');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Фото', exact: true }).click();
    await (await chooser).setFiles({ name: 'снимок.png', mimeType: 'image/png', buffer: PNG_1PX });
    await expect(page.locator('.note-editor img')).toHaveAttribute('src', /^data:image\//);
    await expect(page.getByTestId('note-attachments')).toHaveCount(0);

    await page.locator('.note-editor').click();
    await expect(page.locator('.note-editor')).toBeFocused();
    await page.getByRole('button', { name: 'Скрыть клавиатуру' }).click();
    await expect(page.locator('.note-editor')).not.toBeFocused();
    await expect(page).toHaveURL(/\/notes\/[0-9a-f-]{36}/, { timeout: 5000 });
  });

  test('«Обычный» возвращает заголовок к тексту', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Заметка');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Раздел');
    await fmtBtn(page, 'Подзаголовок');
    await expect(page.locator('.note-editor h2')).toHaveCount(1);
    await fmtBtn(page, 'Обычный текст');
    await expect(page.locator('.note-editor h2')).toHaveCount(0);
  });
});

test.describe('карточка списка', () => {
  test('превью: первая строка режется только когда она и есть заголовок', async ({ page }) => {
    await openApp(page, '/notes');
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const ts = new Date().toISOString();
      await db.notes.bulkPut([
        // Обычная заметка редактора: заголовок = первая строка контента.
        {
          id: 'pv1', createdAt: ts, updatedAt: ts, deletedAt: null,
          title: 'Список покупок',
          content: '<p>Список покупок</p><p>молоко, хлеб, сыр</p>',
          tags: [], pinned: false, folderId: null,
        },
        // Заметка с собственным именем: контент начинается сразу с сути.
        {
          id: 'pv2', createdAt: ts, updatedAt: ts, deletedAt: null,
          title: 'Поставщик',
          content: '<p>Предоплата 100%, отгрузка из Люберец</p>',
          tags: [], pinned: false, folderId: null,
        },
      ] as never[]);
    });
    await page.reload();

    // У обычной — превью без дубля заголовка: текст после первой строки.
    // Строка — ряд общей карточки-списка (облик Abacus, макет 04), а не своя .card.
    const usual = page.locator('.card > div', { hasText: 'Список покупок' });
    await expect(usual.getByText('молоко, хлеб, сыр')).toBeVisible();
    await expect(usual.getByText('Список покупок')).toHaveCount(1);
    // У именованной — превью есть и начинается с первой строки контента.
    const named = page.locator('.card > div', { hasText: 'Поставщик' });
    await expect(named.getByText('Предоплата 100%')).toBeVisible();
  });

  // Облик Abacus, макет 04 (решение Влада 20.11.2026): дата относительная,
  // у заметки с фото — миниатюра, без заголовка — «Без названия», над списком
  // переключатель порядка, и выбор переживает перезагрузку.
  test('строка: относительная дата, миниатюра, «Без названия»; «По названию» запоминается', async ({ page }) => {
    await openApp(page, '/notes');
    await page.evaluate(async (png) => {
      const { db } = await import('/src/db/db.ts');
      const ago = (days: number) => {
        const d = new Date();
        d.setDate(d.getDate() - days);
        return d.toISOString();
      };
      const note = (id: string, days: number, title: string, content: string) => ({
        id, createdAt: ago(days), updatedAt: ago(days), deletedAt: null, title, content, tags: [], pinned: false, folderId: null,
      });
      await db.notes.bulkPut([
        note('r1', 0, 'Банк', `<p>Банк</p><p><img src="${png}"></p>`),
        note('r2', 1, 'Арбуз', '<p>Арбуз</p><p>сладкий</p>'),
        note('r3', 10, '', '<p>Голосовая заметка</p>'),
      ] as never[]);
    }, `data:image/png;base64,${PNG_1PX.toString('base64')}`);
    await page.reload();

    const rows = page.locator('.card > div');
    // По дате: новые сверху; сегодня — время, вчера — «Вчера».
    await expect(rows).toHaveText([/^Банк\d{2}:\d{2}/, /^АрбузВчера · сладкий/, /^Без названия\d+ .+ · Голосовая заметка/]);
    await expect(rows.first().locator('img')).toHaveAttribute('src', /^data:image\/png/);

    await page.getByRole('button', { name: 'По дате' }).click();
    await page.getByRole('button', { name: 'По названию' }).click();
    // А→Я, «Без названия» — в конце.
    await expect(rows).toHaveText([/^Арбуз/, /^Банк/, /^Без названия/]);
    await page.reload();
    await expect(page.getByRole('button', { name: 'По названию' })).toBeVisible();
    await expect(rows).toHaveText([/^Арбуз/, /^Банк/, /^Без названия/]);
  });
});

test('поиск: «е» вместо «ё», строка таблицы, место совпадения, папка и возврат к запросу', async ({ page }) => {
  await openApp(page, '/notes');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    const base = { createdAt: ts, updatedAt: ts, deletedAt: null };
    await db.noteFolders.put({ ...base, id: 'sf', name: 'Дача', emoji: '📁', color: '#5b7cfa', parentId: null, sortOrder: 1 } as never);
    const note = (id: string, title: string, body: string, folderId: string | null) =>
      ({ ...base, id, title, content: `${title}<div>${body}</div>`, tags: [], pinned: false, folderId });
    await db.notes.bulkPut([
      note('s1', 'Посадки', `${'грядка '.repeat(60)} свёкла в углу`, 'sf'),
      note('s2', 'Прайс', 'Джаммеры\u00A0\u00A0800', null),
      note('s3', 'Прочее', 'ничего такого', null),
    ] as never[]);
  });
  await page.goto('/notes');
  const input = page.getByPlaceholder('Поиск по заметкам');
  const rows = page.locator('.card > div');

  await input.fill('джаммеры 800');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Прайс');

  await input.fill('свекла');
  await expect(rows).toHaveCount(1);
  // Найденное слово видно в строке, а не спрятано в конце длинного текста.
  await expect(rows.locator('mark')).toHaveText('свёкла');
  await expect(rows.locator('mark')).toBeInViewport();
  await expect(rows.getByText('Дача', { exact: true })).toBeVisible();

  // Из найденной заметки возвращаемся к результатам, а не к полному списку…
  await rows.click();
  await page.getByRole('button', { name: 'Готово', exact: true }).click();
  await expect(input).toHaveValue('свекла');
  await expect(rows).toHaveCount(1);
  // …а с другого экрана — к списку заметок.
  const nav = page.getByRole('navigation');
  await nav.getByRole('link', { name: 'Сегодня', exact: true }).click();
  await nav.getByRole('link', { name: 'Заметки', exact: true }).click();
  await expect(input).toHaveValue('');
});

test('длинное имя папки в кнопке «назад» не раздвигает экран (NOTES-8)', async ({ page }) => {
  await openApp(page, '/notes');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    const base = { createdAt: ts, updatedAt: ts, deletedAt: null, emoji: '📁', color: '#5b7cfa', sortOrder: 1 };
    await db.noteFolders.bulkPut([
      { ...base, id: 'lp', name: 'Документы'.repeat(8), parentId: null },
      { ...base, id: 'lc', name: 'Акты', parentId: 'lp' },
    ] as never[]);
  });
  await page.goto('/notes');
  await openNoteFolder(page, 'Акты');
  const back = page.locator('main, #app-scroll').getByRole('button', { name: /^(Документы)+$/ }).first();
  await expect(back).toBeVisible();
  const box = (await back.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(box.height).toBeLessThan(50);
});

test('битая заметка не роняет весь список', async ({ page }) => {
  // Запись без content приезжает синком с устройства другой версии или из
  // восстановленной копии. Раньше первая такая заметка валила экран целиком
  // («Что-то пошло не так»): превью считалось через undefined.replace — и
  // человек терял доступ сразу ко всем своим заметкам, а не к одной битой.
  await openApp(page, '/notes');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.notes.bulkPut([
      // Без content вовсе — ровно то, что приезжает с чужой версии схемы.
      { id: 'broken1', createdAt: ts, updatedAt: ts, deletedAt: null, title: 'Без содержимого', tags: [], pinned: false, folderId: null },
      { id: 'ok1', createdAt: ts, updatedAt: ts, deletedAt: null, title: 'Целая заметка', content: '<p>Текст на месте</p>', tags: [], pinned: false, folderId: null },
    ] as never[]);
  });
  await page.goto('/notes');

  // Экран жив, и на нём обе заметки: битая не прячется и не мешает соседке.
  await expect(page.getByText('Что-то пошло не так')).toHaveCount(0);
  await expect(page.getByText('Целая заметка')).toBeVisible();
  await expect(page.getByText('Без содержимого')).toBeVisible();

  // Поиск по заметкам тоже переживает битую запись.
  await openApp(page, '/search');
  await page.getByPlaceholder('Искать везде…').fill('Текст');
  await expect(page.getByText('Что-то пошло не так')).toHaveCount(0);
  await expect(page.getByText('Целая заметка')).toBeVisible();
});
