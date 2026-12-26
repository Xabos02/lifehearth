import type { Page } from '@playwright/test';
import { expect, openApp, test } from './fixtures';

// «Отменить» в заметке идёт разумными шагами: слово, отметка, вставка.
//
// Стек отмены браузера этого не умеет. WebKit (iPhone) склеивает весь набор за
// заход в один шаг — одно нажатие стирало всё, и через полсекунды стёртое
// записывало автосохранение. А отметка чек-листа и диктовка в этот стек не
// попадают вовсе: «Отменить» после отметки стирало набранный текст (разбор
// 1.98.0: N13, NEW-N-2, NOTES-6, N16). Прогонять и в WebKit:
// npx playwright test notes-undo --config=playwright.webkit.config.ts

const editor = (page: Page) => page.locator('.note-editor');
const undo = (page: Page) => page.getByRole('button', { name: 'Отменить', exact: true }).tap();
/** Строки заметки без неразрывных пробелов, которыми движки держат хвост строки. */
const lines = async (page: Page) =>
  (await editor(page).innerText()).split('\n').map((l) => l.replace(/\u00A0/g, ' ')).filter((l) => l.trim());

async function newNote(page: Page) {
  await openApp(page, '/notes/new');
  await editor(page).tap();
}

test('набор отменяется по слову, а не весь разом, и возвращается обратно', async ({ page }) => {
  await newNote(page);
  await page.keyboard.type('Купить краску');
  await page.keyboard.press('Enter');
  await page.keyboard.type('белую матовую');
  await undo(page);
  expect(await lines(page)).toEqual(['Купить краску', 'Белую ']);
  await undo(page);
  expect(await lines(page)).toEqual(['Купить краску']);
  await undo(page);
  expect(await lines(page)).toEqual(['Купить ']);

  // Лишнее «Отменить» возвращается: с клавиатуры и пунктом «⋯» — на iPhone
  // клавиш нет, а в полосе восьмой кнопке места нет.
  await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
  expect(await lines(page)).toEqual(['Купить краску']);
  await page.getByRole('button', { name: 'Ещё', exact: true }).tap();
  await page.getByRole('button', { name: 'Вернуть отменённое' }).tap();
  expect(await lines(page)).toEqual(['Купить краску', 'Белую ']);

  // Клавиатурная отмена — тот же стек, а не браузерный: иначе она стирала бы
  // из заметки то, чего там уже нет.
  await editor(page).focus();
  await page.keyboard.press('ControlOrMeta+KeyZ');
  expect(await lines(page)).toEqual(['Купить краску']);
});

test('курсор после отмены стоит там, где шла правка', async ({ page }) => {
  await newNote(page);
  await page.keyboard.type('Раз два');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Три четыре');
  await undo(page);
  await page.keyboard.type('пять');
  expect(await lines(page)).toEqual(['Раз два', 'Три пять']);
});

test('«Отменить» после отметки в чек-листе снимает отметку, а не стирает текст (N13)', async ({ page }) => {
  await newNote(page);
  await page.keyboard.type('Покупки');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Список задач' }).tap();
  await page.keyboard.type('Молоко');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Сыр');
  const first = page.locator('.note-editor ul.cl > li').first();
  const box = (await first.boundingBox())!;
  await page.touchscreen.tap(box.x + 12, box.y + box.height / 2);
  await expect(first).toHaveAttribute('data-done', '1');
  await undo(page);
  await expect(first).not.toHaveAttribute('data-done', '1');
  expect(await lines(page)).toEqual(['Покупки', 'Молоко', 'Сыр']);
});

test('вставка отменяется целиком одним нажатием', async ({ page }) => {
  await newNote(page);
  await page.keyboard.type('Список');
  await page.keyboard.press('Enter');
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'первая\nвторая\nтретья');
    document
      .querySelector('.note-editor')!
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  expect(await lines(page)).toEqual(['Список', 'первая', 'вторая', 'третья']);
  await undo(page);
  expect(await lines(page)).toEqual(['Список']);
});

test('«Отменить» в только что открытой заметке ничего не меняет — и дату тоже (NOTES-6)', async ({ page }) => {
  await openApp(page, '/notes');
  const stamp = '2026-11-01T10:00:00.000Z';
  await page.evaluate(async (stamp) => {
    const { db } = await import('/src/db/db.ts');
    await db.notes.put({
      id: 'old', title: 'Старая', content: 'Старая<div>строка</div>', tags: [], pinned: false, folderId: null,
      createdAt: stamp, updatedAt: stamp, deletedAt: null,
    } as never);
  }, stamp);
  await page.goto('/notes/old');
  await expect(editor(page)).toContainText('строка');
  await undo(page);
  await page.waitForTimeout(1000);
  expect(
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.notes.get('old'))?.updatedAt;
    }),
  ).toBe(stamp);
});

// Распознаватель подставной: в headless настоящий не работает. Говорит то,
// что лежит в window.__say, как только его запустили.
test.describe('диктовка (N16)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      class FakeSpeech {
        onresult: ((e: unknown) => void) | null = null;
        onend: (() => void) | null = null;
        start() {
          setTimeout(() => {
            this.onresult?.({ results: [[{ transcript: (window as unknown as { __say: string }).__say }]] });
            this.onend?.();
          }, 50);
        }
        stop() {}
      }
      Object.assign(window, { SpeechRecognition: FakeSpeech, webkitSpeechRecognition: FakeSpeech });
      // Поддельный iPhone диктовать не даёт — там подсказка про клавиатуру.
      Object.defineProperty(navigator, 'userAgent', { get: () => 'Android' });
      Object.defineProperty(navigator, 'platform', { get: () => 'Linux' });
    });
  });

  const dictate = async (page: Page, say: string) => {
    await page.evaluate((say) => Object.assign(window, { __say: say }), say);
    await page.getByRole('button', { name: 'Ещё', exact: true }).tap();
    await page.getByRole('button', { name: 'Диктовать', exact: true }).tap();
  };

  test('встаёт в курсор, и «Отменить» убирает её', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Покупки');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Купить молоко');
    // Курсор — перед «молоко».
    for (let i = 0; i < 'молоко'.length; i++) await page.keyboard.press('ArrowLeft');
    await dictate(page, 'хлеб');
    await expect.poll(() => lines(page)).toEqual(['Покупки', 'Купить хлеб молоко']);
    await page.getByRole('button', { name: 'Отменить', exact: true }).tap();
    expect(await lines(page)).toEqual(['Покупки', 'Купить молоко']);
  });

  test('на новой пустой строке остаётся на ней, без курсора — в конец', async ({ page }) => {
    await newNote(page);
    await page.keyboard.type('Покупки');
    await page.keyboard.press('Enter');
    await dictate(page, 'хлеб');
    await expect.poll(() => lines(page)).toEqual(['Покупки', 'хлеб']);
    await page.getByRole('button', { name: 'Готово', exact: true }).tap();
    await page.getByText('Покупки').tap();
    await expect(page.locator('.note-editor')).toContainText('хлеб');
    await dictate(page, 'сыр');
    await expect(page.locator('.note-editor')).toContainText('сыр');
    expect((await lines(page)).join(' ')).toBe('Покупки хлеб сыр');
  });
});
