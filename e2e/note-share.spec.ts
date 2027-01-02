import type { Page } from '@playwright/test';
import { answerConfirm, collectErrors, expect, openApp, test, WORKER_MATCH } from './fixtures';

// «Поделиться» у заметки и места, строка заметки — делом со ссылкой обратно
// (lichnoe-10). Системное окно телефона подставное: запоминает, что ему отдали.
// Время страницы — вторник, 12 января 2027, 14:15. Заметки выдуманные.

const NOTE = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const PHOTO_ID = `p-${'a'.repeat(40)}`;
const PIC = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAFElEQVR4nGNMK+9ggAEmBiSAmwMARpwBbRtKMmUAAAAASUVORK5CYII=';
const photo = (mime: string) => `data:image/${mime};base64,${PIC}`;
/** Точка 1×1, какую страницы ставят вместо ещё не загруженного снимка. */
const DOT = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

interface Shared {
  text?: string;
  files: { name: string; type: string; size: number }[];
  /** Вызвано прямо из нажатия: iPhone иначе окно не откроет. */
  tapped: boolean;
}
type Phone = { says: string; takesFiles: boolean; shared: Shared[]; copied: string };

async function start(page: Page, path: string) {
  const sent: { path: string; id: string; at: string }[] = [];
  await page.context().route(WORKER_MATCH, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/schedule' || pathname === '/cancel') {
      const { taskId, fireAt } = route.request().postDataJSON();
      const at = fireAt ? new Date(fireAt).toLocaleString('sv').slice(0, 16) : '';
      if (!taskId.startsWith('pomodoro')) sent.push({ path: pathname, id: taskId, at });
    }
    return route.fulfill({ json: { ok: true }, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.clock.install({ time: new Date(2027, 0, 12, 14, 15, 20) });
  await page.addInitScript(() => {
    const phone: Phone = { says: '', takesFiles: true, shared: [], copied: '' };
    (window as unknown as { phone: Phone }).phone = phone;
    Object.defineProperty(Navigator.prototype, 'canShare', {
      configurable: true,
      value: (d: ShareData) => !d.files?.length || phone.takesFiles,
    });
    Object.defineProperty(Navigator.prototype, 'share', {
      configurable: true,
      value: async ({ text, files = [] }: { text?: string; files?: File[] }) => {
        phone.shared.push({ text, files: files.map(({ name, type, size }) => ({ name, type, size })), tapped: window.event?.type === 'click' });
        if (phone.says) throw new DOMException('нет', phone.says);
      },
    });
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    Object.defineProperty(navigator, 'standalone', { get: () => true });
    const sub = { endpoint: 'https://push.example/x' };
    localStorage.setItem('life-hub-push-sub', JSON.stringify(sub));
    const reg = { pushManager: { getSubscription: async () => null, subscribe: async () => sub }, getNotifications: async () => [] };
    Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve(reg) });
  });
  await openApp(page, path);
  return sent;
}

const phone = <T>(page: Page, fn: (p: Phone) => T) =>
  page.evaluate(`(${fn.toString()})(window.phone)`) as Promise<T>;

async function seedNote(page: Page, content: string, title = 'Ремонт') {
  await page.evaluate(
    async ({ id, title, content }) => {
      const { db } = await import('/src/db/db.ts');
      const ts = new Date().toISOString();
      await db.noteFolders.put({ id: 'f1', name: 'Тайная папка', sortOrder: 1, createdAt: ts, updatedAt: ts, deletedAt: null } as never);
      await db.notes.put({
        id, title, content, tags: ['секрет'], pinned: true, folderId: 'f1', createdAt: ts, updatedAt: ts, deletedAt: null,
      } as never);
    },
    { id: NOTE, title, content },
  );
  await page.goto(`/notes/${NOTE}`);
  await expect(page.locator('.note-editor')).toContainText(title);
}

/** Кусок полного снимка тяжёлой заметки: done — все, иначе первый из двух. */
const seedPhoto = (page: Page, done: boolean) =>
  page.evaluate(
    async ({ noteId, fileId, data, done }) => {
      const { db } = await import('/src/db/db.ts');
      const ts = new Date().toISOString();
      for (const idx of done ? [0, 1] : [0]) {
        const half = data.length / 2;
        await db.noteFiles.put({
          id: `${fileId}_${idx}`, noteId, fileId, idx, total: 2, name: 'Фото 1.jpg', mime: 'image/jpeg', size: 77,
          data: idx ? data.slice(half) : data.slice(0, half), createdAt: ts, updatedAt: ts, deletedAt: null,
        } as never);
      }
    },
    { noteId: NOTE, fileId: PHOTO_ID, data: photo('jpeg'), done },
  );

/** Окно доехало: на въезде нажатия внутри него гасятся (Sheet.tsx). */
const arrived = async (page: Page) => {
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForFunction(() => !document.getAnimations().some((a) => (a as CSSAnimation).animationName === 'sheet-up'));
};
const menu = async (page: Page) => {
  await page.getByRole('button', { name: 'Ещё', exact: true }).click();
  await arrived(page);
  return page.getByRole('dialog', { name: 'Меню' });
};
const share = async (page: Page) => (await menu(page)).getByRole('button', { name: 'Поделиться' }).click();
const toTask = async (page: Page) => (await menu(page)).getByRole('button', { name: 'Сделать задачей' });

/** Поставить курсор в строку с этим текстом или выделить от неё до другой. */
const caret = (page: Page, from: string, to?: string) =>
  page.evaluate(
    ({ from, to }) => {
      const el = document.querySelector<HTMLElement>('.note-editor')!;
      const find = (text: string) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent!.includes(text)) return n as Text;
        throw new Error(`нет строки «${text}»`);
      };
      el.focus();
      const a = find(from);
      if (to) {
        const b = find(to);
        getSelection()!.setBaseAndExtent(a, a.data.indexOf(from), b, b.data.indexOf(to) + to.length);
      } else getSelection()!.collapse(a, a.data.indexOf(from) + 1);
    },
    { from, to },
  );

const tasks = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.tasks.toArray()).filter((t) => !t.deletedAt);
  });

const RICH =
  'Ремонт' +
  '<div>Плитка <b>белая</b>,&nbsp;<i>глянец</i></div><div><br></div>' +
  '<div><a href="https://shop.example/plitka">Магазин</a> и <a href="https://shop.example/kley">shop.example/kley</a></div>' +
  `<div>См. <a href="http://127.0.0.1:${process.env.E2E_PORT ?? 5199}/notes/${OTHER}">смету</a></div>` +
  `<div><img src="${photo('jpeg')}" alt=""></div>` +
  '<ul class="cl"><li data-done="1">Купить клей</li><li>Вызвать мастера завтра в 9</li><li><br></li></ul>' +
  '<ol start="3"><li>Снять старую</li><li>Грунт<ul><li>два слоя</li></ul></li></ol>' +
  // Со страниц картинка приходит и с процентами вместо знаков.
  `<div><img src="${photo('png').replace(PIC, encodeURIComponent(PIC))}" alt=""></div><div>Чек у мастера</div>`;

const RICH_TEXT = [
  'Ремонт',
  'Плитка белая, глянец',
  '',
  'Магазин (https://shop.example/plitka) и shop.example/kley',
  'См. смету',
  '- [x] Купить клей',
  '- [ ] Вызвать мастера завтра в 9',
  '3. Снять старую',
  '4. Грунт',
  '  - два слоя',
  'Чек у мастера',
].join('\n');

test('заметка уходит текстом и двумя фото сразу по нажатию; своё — папка, метка, номера — не уходит', async ({ page }) => {
  const errors = collectErrors(page);
  await start(page, '/notes');
  await seedNote(page, RICH);
  await expect(await menu(page)).toContainText('Текст и 2 фото');
  await page.getByRole('button', { name: 'Поделиться' }).click();
  await expect(page.getByRole('dialog', { name: 'Меню' })).toHaveCount(0);

  const [sent] = await phone(page, (p) => p.shared);
  expect(sent.text).toBe(RICH_TEXT);
  expect(sent.files).toEqual([
    { name: 'Фото 1.jpg', type: 'image/jpeg', size: 77 },
    { name: 'Фото 2.png', type: 'image/png', size: 77 },
  ]);
  expect(sent.tapped).toBe(true);
  expect(JSON.stringify(sent)).not.toMatch(/секрет|Тайная|data-|[0-9a-f]{8}-[0-9a-f]{4}/);

  // Закрыл окно — тишина; настоящий сбой — словами.
  await phone(page, (p) => void (p.says = 'AbortError'));
  await share(page);
  await expect.poll(() => phone(page, (p) => p.shared.length)).toBe(2);
  await expect(page.getByRole('status')).toHaveText('');
  await phone(page, (p) => void (p.says = 'NotAllowedError'));
  await share(page);
  await expect(page.getByRole('status')).toContainText('Не удалось поделиться. Попробуйте ещё раз');
  expect(errors).toEqual([]);
});

test('чужая разметка: отметка, зачёркнутое, ссылки и номера — как на экране; заглушка вместо снимка не уходит', async ({ page }) => {
  await start(page, '/notes');
  await seedNote(
    page,
    'Дача<ul class="cl"><li><br>Хлеб</li><li><br></li></ul><div>Цена <strike>10<b>00</b></strike> 900, скидка~~~~</div>' +
      '<div><a href="https://a.example/1">Каб</a><a href="https://a.example/1"><b>ель</b></a></div>' +
      '<div><a href="https://a.example/2">Смета<br></a></div>' +
      `<div>Было тут: ${new URL(`/life-hub/notes/${OTHER}`, page.url()).href}</div>` +
      `<ol><li>один</li><li>два</li><li>три</li></ol><div><img src="${DOT}" alt=""></div>`,
    'Дача',
  );
  await share(page);
  expect(await phone(page, (p) => p.shared.pop())).toEqual({
    text: 'Дача\n- [ ] Хлеб\nЦена ~~1000~~ 900, скидка~~~~\nКабель (https://a.example/1)\nСмета\n(https://a.example/2)\nБыло тут:\n1. один\n2. два\n3. три',
    files: [],
    tapped: true,
  });
  // В пустом пункте строки нет — остаётся заголовок.
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('.note-editor')!.focus();
    getSelection()!.collapse(document.querySelectorAll('.cl li')[1], 0);
  });
  await expect(await toTask(page)).toContainText('Дача');
  await page.keyboard.press('Escape');
  // Выделение дошло до края ссылки, но её не взяло — адреса нет. Номера — те же, что на экране.
  await caret(page, 'скидка', 'скидка');
  await page.evaluate(() => getSelection()!.extend(document.querySelector('.note-editor a')!.firstChild!, 0));
  await expect(await toTask(page)).toHaveText('Сделать задачейскидка~~~~без срока');
  await page.keyboard.press('Escape');
  await caret(page, 'два', 'три');
  await (await toTask(page)).click();
  await expect(page.getByRole('status')).toContainText('Задача добавлена');
  expect((await tasks(page))[0]).toMatchObject({ title: 'два', notes: expect.stringMatching(/^3\. три\n\nИз заметки/) });
});

test('адрес последним словом становится ссылкой при уходе — выделение и строка с курсором те же', async ({ page }) => {
  await start(page, '/notes/new');
  const editor = page.locator('.note-editor');
  await editor.click();
  for (const line of ['Ремонт', 'Купить клей', 'https://shop.example/kley']) {
    if (line !== 'Ремонт') await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
  await caret(page, 'shop.');
  await page.keyboard.press('Home');
  await expect(editor.locator('a')).toHaveCount(0);
  await expect(await toTask(page)).toContainText('shop.example/kley');
  await expect(editor.locator('a')).toHaveCount(1);
  await page.keyboard.press('Escape');

  // Второй адрес — в конце выделенного.
  await caret(page, 'shop.');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Смета https://shop.example/smeta');
  await caret(page, 'Купить', 'smeta');
  const row = await toTask(page);
  await expect(editor.locator('a')).toHaveCount(2);
  await expect(row).toContainText('Купить клей');
  await row.click();
  await expect(page.getByRole('status')).toContainText('Задача добавлена');
  expect((await tasks(page))[0].notes).toMatch(/^https:\/\/shop.example\/kley\nСмета https:\/\/shop.example\/smeta\n\nИз заметки/);
});

test('тройное нажатие по строке с новым адресом берёт её одну, без ссылки из прежней строки', async ({ page }) => {
  await start(page, '/notes');
  await seedNote(page, 'Дача<div><a href="https://shop.example/plitka">Магазин</a></div><div>Клей</div>', 'Дача');
  const line = page.locator('.note-editor div').last();
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' https://shop.example/kley');
  await line.click({ clickCount: 3, position: { x: 12, y: 10 } });
  await expect(await toTask(page)).toHaveText('Сделать задачейКлей https://shop.example/kleyбез срока');
  await expect(page.locator('.note-editor a')).toHaveCount(2);
});

test('устройство не умеет отправлять файлы — уходит текст, и про фото сказано до и после', async ({ page }) => {
  await start(page, '/notes');
  await seedNote(page, RICH);
  await phone(page, (p) => void (p.takesFiles = false));
  await expect(await menu(page)).toContainText('Только текст · без фото');
  await page.getByRole('button', { name: 'Поделиться' }).click();
  await expect(page.getByRole('status')).toContainText('Фото не ушли: это устройство отправляет только текст');
  expect(await phone(page, (p) => p.shared)).toEqual([{ text: RICH_TEXT, files: [], tapped: true }]);
});

test('полное фото ещё не загрузилось — превью вместо него не уходит; догрузилось при открытом меню — уходит оно', async ({ page }) => {
  await start(page, '/notes');
  await seedPhoto(page, false);
  await seedNote(page, `Дача<div><img src="${photo('gif')}" data-photo="${PHOTO_ID}" alt=""></div>`, 'Дача');
  await expect(await menu(page)).toContainText('Только текст · ещё не загрузилось фото: 1');
  await page.getByRole('button', { name: 'Поделиться' }).click();
  await expect(page.getByRole('status')).toContainText('Не ушло фото: 1. Они ещё не загрузились на это устройство');
  expect(await phone(page, (p) => p.shared.pop())).toEqual({ text: 'Дача', files: [], tapped: true });

  const open = await menu(page);
  await seedPhoto(page, true);
  await expect(open).toContainText('Текст и 1 фото');
  await open.getByRole('button', { name: 'Поделиться' }).click();
  expect(await phone(page, (p) => p.shared.pop())).toEqual({
    text: 'Дача', files: [{ name: 'Фото 1.jpg', type: 'image/jpeg', size: 77 }], tapped: true,
  });
});

test('место уходит названием, описанием, адресом, ссылкой и фото — без «от кого», меток и «Хочу»', async ({ page }) => {
  await start(page, '/more/places');
  await page.evaluate(async ({ photo, other }) => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    const place = {
      kind: 'food', source: 'Сосед', status: 'want', tags: ['секрет'], sortOrder: 2, createdAt: ts, updatedAt: ts, deletedAt: null,
    };
    await db.placeItems.bulkPut([
      { ...place, id: 'p1', title: 'Пекарня', description: `Берите ржаной ${location.origin}/notes/${other}`, location: 'Лесная, 5', link: 'bakery.example', photo },
      { ...place, id: 'p2', title: 'Совет', description: '', location: '', link: '', photo: '', sortOrder: 1 },
    ] as never);
  }, { photo: photo('jpeg'), other: OTHER });
  const card = (name: string) => page.getByRole('article').filter({ hasText: name });
  await card('Пекарня').getByRole('button', { name: 'Поделиться' }).click();
  expect(await phone(page, (p) => p.shared.pop())).toEqual({
    text: 'Пекарня\nБерите ржаной\nЛесная, 5\nhttps://bakery.example',
    files: [{ name: 'Фото 1.jpg', type: 'image/jpeg', size: 77 }],
    tapped: true,
  });
  // Форма места под окном не открылась.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await phone(page, (p) => void (p.says = 'AbortError'));
  await card('Совет').getByRole('button', { name: 'Поделиться' }).click();
  expect(await phone(page, (p) => p.shared.pop())).toEqual({ text: 'Совет', files: [], tapped: true });
  await expect(page.getByRole('status')).toHaveText('');
});

test('строка с часом становится делом: срок, напоминание и ссылка обратно; «Вернуть» всё убирает', async ({ page }) => {
  const sent = await start(page, '/notes');
  await seedNote(page, RICH);
  const before = await page.locator('.note-editor').innerHTML();
  await caret(page, 'Вызвать мастера');
  const row = await toTask(page);
  await expect(row).toContainText('Вызвать мастера');
  await expect(row).toContainText('завтра · в 09:00 · напомню');
  await row.click();
  await expect(page.getByRole('status')).toContainText('Задача добавлена: завтра · в 09:00');

  const [task] = await tasks(page);
  const link = `Из заметки «Ремонт» ${new URL(`/notes/${NOTE}`, page.url()).href}`;
  expect(task).toMatchObject({
    title: 'Вызвать мастера', notes: link, dueDate: '2027-01-13', dueTime: '09:00', remindBefore: 0, completedAt: null, projectId: null,
  });
  await expect.poll(() => sent).toEqual([{ path: '/schedule', id: task.id, at: '2027-01-13 09:00' }]);
  expect(await page.locator('.note-editor').innerHTML()).toBe(before);

  await page.getByRole('button', { name: 'Вернуть', exact: true }).click();
  await expect.poll(() => tasks(page)).toEqual([]);
  await expect.poll(() => sent.at(-1)).toMatchObject({ path: '/cancel', id: task.id });
});

test('выделенное — одно дело: первая строка названием, остальные в заметки; без курсора — заголовок', async ({ page }) => {
  await start(page, '/notes');
  await seedNote(page, RICH);
  await expect(await toTask(page)).toContainText('Ремонт');
  await page.keyboard.press('Escape');
  await caret(page, 'Купить', 'мастера завтра в 9');
  const row = await toTask(page);
  await expect(row).toContainText('Остальное — в заметки дела');
  await row.click();
  await expect(page.getByRole('status')).toContainText('Задача добавлена');
  const [task] = await tasks(page);
  expect(task.title).toBe('Купить клей');
  expect(task.notes).toMatch(/^- \[ \] Вызвать мастера завтра в 9\n\nИз заметки «Ремонт» http/);
});

test('новая заметка: строка становится делом раньше, чем заметка успела сохраниться', async ({ page }) => {
  await start(page, '/notes/new');
  await page.locator('.note-editor').click();
  await page.keyboard.type('Позвонить в банк');
  await (await toTask(page)).click();
  await expect(page.getByRole('status')).toContainText('Задача добавлена');
  await expect(page).toHaveURL(/\/notes\/[0-9a-f-]{36}$/);
  const [task] = await tasks(page);
  expect(task.notes).toBe(`Из заметки «Позвонить в банк» ${page.url()}`);
});

test('в деле — ряд «Из заметки»: открывает её, переживает правку, говорит об удалённой, убирается', async ({ page }) => {
  const errors = collectErrors(page);
  await start(page, '/notes');
  await seedNote(page, RICH);
  await caret(page, 'Чек у мастера');
  await (await toTask(page)).click();
  await expect(page.getByRole('status')).toBeVisible();
  await page.getByRole('button', { name: 'Готово' }).click();

  // В списке дел адреса нет.
  await page.goto('/tasks');
  const open = async () => {
    await page.getByText('Чек у мастера', { exact: true }).click();
    await arrived(page);
  };
  const form = page.getByRole('dialog', { name: 'Задача' });
  const from = form.getByRole('button', { name: /^Из заметки/ });
  await expect(page.getByText('Чек у мастера', { exact: true })).toBeVisible();
  await expect(page.getByText(/Из заметки|http/)).toHaveCount(0);

  await open();
  await expect(form.getByLabel('Заметки', { exact: true })).toHaveValue('');
  await form.getByLabel('Заметки', { exact: true }).fill('Спросить гарантию');
  await form.getByRole('button', { name: 'Сохранить' }).click();
  await expect.poll(async () => (await tasks(page))[0].notes).toMatch(/^Спросить гарантию\n\nИз заметки «Ремонт» http\S+\/notes\/[0-9a-f-]{36}$/);

  // Несохранённое спрашивает и перед уходом в заметку.
  await expect(form).toHaveCount(0);
  await open();
  await form.getByLabel('Заметки', { exact: true }).fill('Передумал');
  await from.click();
  await answerConfirm(page, false);
  await expect(form).toBeVisible();
  await from.click();
  await answerConfirm(page, true);
  await expect(page).toHaveURL(new RegExp(`/notes/${NOTE}$`));
  await expect(page.locator('.note-editor')).toContainText('Чек у мастера');

  // Заметку удалили: название осталось, открывать нечего. Вернули — ряд ожил.
  const setDeleted = (gone: boolean) =>
    page.evaluate(
      async ({ id, gone }) => {
        const { db } = await import('/src/db/db.ts');
        const { remove, restore } = await import('/src/db/repo.ts');
        await (gone ? remove(db.notes, id) : restore(db.notes, id));
      },
      { id: NOTE, gone },
    );
  await page.goto('/tasks');
  await setDeleted(true);
  await open();
  await expect(from).toContainText('Ремонт · удалена');
  await expect(from).toBeDisabled();
  await setDeleted(false);
  await expect(from).toBeEnabled();
  await expect(from).not.toContainText('удалена');

  await form.getByRole('button', { name: 'Убрать ссылку на заметку' }).click();
  await expect(from).toHaveCount(0);
  await form.getByRole('button', { name: 'Сохранить' }).click();
  await expect.poll(async () => (await tasks(page))[0].notes).toBe('Спросить гарантию');
  expect(errors).toEqual([]);
});

test('дело открыли и сохранили как есть — заметки не меняются; абзац вместо названия формы не растягивает', async ({ page }) => {
  await start(page, '/notes');
  await seedNote(page, 'Длинный абзац '.repeat(20), 'Длинный абзац');
  const link = (name: string, id: string) => `Из заметки «${name}» ${new URL(`/notes/${id}`, page.url()).href}`;
  // Такое оставляет прежняя версия: дописали после ссылки, вставили строку другого дела.
  const notes = `  - рулетка\n${link('Дача', OTHER)}\n${link('Ремонт', NOTE)}\nи карандаш`;
  await page.evaluate(async (notes) => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.tasks.put({
      id: 't1', createdAt: ts, updatedAt: ts, deletedAt: null, title: 'Полка', notes, projectId: null, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1,
    } as never);
  }, notes);
  await page.goto('/tasks');
  await page.getByText('Полка', { exact: true }).click();
  await arrived(page);
  const form = page.getByRole('dialog', { name: 'Задача' });
  await expect(form.getByLabel('Заметки', { exact: true })).toHaveValue(`  - рулетка\n${link('Дача', OTHER)}\n\nи карандаш`);
  const from = form.getByRole('button', { name: /^Из заметки/ });
  await expect(from).toContainText('Длинный абзац');
  expect((await from.boundingBox())!.height).toBeLessThan(90);
  const before = (await tasks(page))[0].updatedAt;
  await page.clock.runFor(2000);
  await form.getByRole('button', { name: 'Сохранить' }).click();
  await expect.poll(async () => (await tasks(page))[0].updatedAt).not.toBe(before);
  expect((await tasks(page))[0].notes).toBe(notes);
});

test('пустой заметкой не делятся и делом её не делают', async ({ page }) => {
  await start(page, '/notes/new');
  const open = await menu(page);
  await expect(open.getByRole('button', { name: 'Удалить' })).toBeVisible();
  await expect(open.getByRole('button', { name: 'Поделиться' })).toHaveCount(0);
  await expect(open.getByRole('button', { name: 'Сделать задачей' })).toHaveCount(0);
});
