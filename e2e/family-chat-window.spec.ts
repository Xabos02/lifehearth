import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openApp, test } from './fixtures';

// Лента чата рисует хвост переписки, а не всю её историю.
//
// Замер до этой правки на 1500 сообщениях (переписка семьи примерно за год):
// 14 000 узлов в разметке, лента высотой 186 000 пикселей, прокрутка вешала
// вкладку на десятки секунд. Тест держит границу: сколько бы ни накопилось,
// на экране остаётся обозримое окно, а прошлое доливается при подъёме.

async function seedChat(page: Page, count: number) {
  await page.evaluate(async (count) => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    const ts = new Date().toISOString();
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key },
    } as never);
    await db.familyMembers.bulkPut([
      { id: 'me', familyId: 'f1', seq: 1, displayName: 'Влад', color: '#5b7cfa', joinedAt: ts, leftAt: null, removedAt: null },
      { id: 'p1', familyId: 'f1', seq: 2, displayName: 'Отец', color: '#10b981', joinedAt: ts, leftAt: null, removedAt: null },
    ] as never[]);
    const msgs = Array.from({ length: count }, (_, i) => ({
      clientMsgId: `m${i}`,
      familyId: 'f1',
      seq: i + 1,
      senderMemberId: i % 2 ? 'me' : 'p1',
      text: `Сообщение ${i}`,
      createdAt: new Date(Date.now() - (count - i) * 60_000).toISOString(),
      deliveryState: 'sent',
    }));
    await db.familyMessages.bulkPut(msgs as never[]);
  }, count);
  await page.goto('/more/family?g=f1');
}

/** Сколько пузырей сообщений реально в разметке. */
function bubbles(page: Page) {
  return page.getByText(/^Сообщение \d+$/);
}

test('длинная переписка не грузит в ленту всю историю', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedChat(page, 300);

  // Последнее сообщение на экране — чат открывается с конца.
  await expect(page.getByText('Сообщение 299')).toBeVisible();

  const shown = await bubbles(page).count();
  // Окно, а не вся история: точное число — деталь реализации, важна граница.
  expect(shown).toBeGreaterThan(10);
  expect(shown).toBeLessThan(120);

  // Самого первого сообщения в разметке нет — оно за пределами окна.
  await expect(page.getByText('Сообщение 0', { exact: true })).toHaveCount(0);
});

test('подъём к началу доливает прошлые сообщения и не роняет позицию', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedChat(page, 300);
  await expect(page.getByText('Сообщение 299')).toBeVisible();

  const before = await bubbles(page).count();
  const lane = page.locator('[class*="overscroll-contain"]').first();

  await lane.evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll', { bubbles: true }));
  });

  // Долилась следующая страница переписки.
  await expect.poll(async () => bubbles(page).count()).toBeGreaterThan(before);

  // И человек не улетел в начало: прокрутка сместилась на высоту дорисованного,
  // то есть сообщение, на которое он смотрел, осталось на месте.
  const top = await lane.evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(100);
});

test('подъём уходит глубже предела чтения из базы', async ({ page }) => {
  // Лента не только рисует окно — она и читает из базы хвост, иначе каждое
  // входящее сообщение поднимало бы из базы все фотографии и голосовые
  // переписки. Здесь важно, что одно окно не заперло другое: человек,
  // листающий вглубь, должен доходить до сообщений старше предела чтения,
  // а не упираться в невидимую стену.
  await openApp(page, '/more/family');
  await seedChat(page, 900);
  await expect(page.getByText('Сообщение 899')).toBeVisible();

  const lane = page.locator('[class*="overscroll-contain"]').first();
  const target = page.getByText('Сообщение 340', { exact: true });

  // Поднимаемся страницами, пока не дойдём до цели. Она лежит на 560 сообщений
  // от конца — заведомо глубже, чем читается за один раз.
  //
  // Ждём появления самой цели, а не роста числа пузырей после каждого рывка:
  // долив идёт через слой раскладки, и под нагрузкой полного прогона он
  // случался позже, чем ожидание успевало сдаться. Проверять надо то, ради
  // чего тест написан, — что вглубь истории вообще можно дойти.
  await expect
    .poll(
      async () => {
        if (await target.count()) return true;
        await lane.evaluate((el) => {
          el.scrollTop = 0;
          el.dispatchEvent(new Event('scroll', { bubbles: true }));
        });
        return false;
      },
      { timeout: 30_000, intervals: [150] },
    )
    .toBe(true);
});

// Докрутка к новому: человек стоял у низа — видит пришедшее, не трогая ленту.
// Переписка 300 длиннее окна ленты (60): пришло новое — ушло самое старое, и
// число сообщений на экране не меняется. 20 — короче окна.
const feed = (page: Page) => page.locator('[class*="overscroll-contain"]').first();
const below = (page: Page) => feed(page).evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
const atBottom = (page: Page) => expect.poll(() => below(page)).toBeLessThanOrEqual(1);

async function openChat(page: Page, count: number) {
  await openApp(page, '/more/family', { seenHints: ['chat-gestures'] });
  await seedChat(page, count);
  await expect(page.getByText(`Сообщение ${count - 1}`, { exact: true })).toBeVisible();
  await atBottom(page);
}

/** Записать сообщения одной пачкой; seq null — моё ещё отправляется. */
type Row = { id: string; seq: number | null; from: 'me' | 'p1'; text?: string; image?: string; system?: boolean; reaction?: { targetId: string; emoji: string } };
const put = (page: Page, rows: Row[]) =>
  page.evaluate(async (rows) => {
    const { db } = await import('/src/db/db.ts');
    await db.familyMessages.bulkPut(
      rows.map((m) => ({
        clientMsgId: m.id, familyId: 'f1', seq: m.seq, senderMemberId: m.from, text: m.text ?? '', image: m.image, system: m.system, reaction: m.reaction,
        createdAt: new Date().toISOString(), deliveryState: m.seq === null ? 'pending' : 'sent',
      })) as never[],
    );
  }, rows);

/** Высокий снимок для сообщения с фото. */
const snapshot = (page: Page) =>
  page.evaluate(() => {
    const c = document.createElement('canvas');
    [c.width, c.height] = [900, 1200];
    c.getContext('2d')!.fillRect(0, 0, 900, 1200);
    return c.toDataURL('image/jpeg');
  });

/** Сообщение стоит у верха ленты: 56 — место под метку «Непрочитанные». */
const atTop = (page: Page, id: string) =>
  expect.poll(async () => {
    const [m, box] = [await page.locator(`[data-msg-id="${id}"]`).boundingBox(), (await feed(page).boundingBox())!];
    return m ? Math.abs(m.y - box.y - 56) : Infinity;
  }).toBeLessThanOrEqual(1);

/** Гонка Safari наверняка: событие прокрутки приходит, когда фото уже
 *  раскрылось и отодвинуло низ, а лента его ещё не догнала. */
const scrollEventOnPhoto = () =>
  document.addEventListener('load', (e) => {
    if (e.target instanceof HTMLImageElement) document.querySelector('[class*="overscroll-contain"]')?.dispatchEvent(new Event('scroll'));
  }, true);

const tall = Array.from({ length: 9 }, (_, i) => `строка ${i + 1}`).join('\n');

for (const count of [20, 300]) {
  for (const own of [true, false]) {
    test(`высокое новое сообщение видно до конца: в переписке ${count}, ${own ? 'своё' : 'чужое'}`, async ({ page }) => {
      await openChat(page, count);
      await put(page, [{ id: 'tall', seq: count + 1, from: own ? 'me' : 'p1', text: tall }]);
      await expect(page.getByText(/строка 9/)).toBeVisible();
      await atBottom(page);
    });
  }

  test(`моё ещё отправляется, а чужие приходят перед ним — лента идёт за ними: в переписке ${count}`, async ({ page }) => {
    await openChat(page, count);
    await put(page, [{ id: 'mine', seq: null, from: 'me', text: 'моё, отправляется' }]);
    await expect(page.getByText('моё, отправляется')).toBeVisible();
    await atBottom(page);
    for (const k of [1, 2, 3]) {
      await put(page, [{ id: `his${k}`, seq: count + k, from: 'p1', text: `ответ ${k}\n${tall}` }]);
      await expect(page.getByText(new RegExp(`ответ ${k}`))).toBeVisible();
      await atBottom(page);
    }
  });
}

test('событие прокрутки попало между новым сообщением и докруткой — лента всё равно доезжает', async ({ page }) => {
  await openChat(page, 20);
  // Сообщения подряд: прокрутка от прошлого сообщает о себе, когда новое уже в
  // разметке. Ловим этот миг наверняка — сразу за изменением разметки.
  await feed(page).evaluate((el) => {
    new MutationObserver(() => el.dispatchEvent(new Event('scroll'))).observe(el, { childList: true, subtree: true });
  });
  await put(page, [{ id: 'tall', seq: 21, from: 'p1', text: tall }]);
  await expect(page.getByText(/строка 9/)).toBeVisible();
  await atBottom(page);
});

test('новое фото видно целиком: низ уезжает, когда оно раскрылось', async ({ page }) => {
  await openChat(page, 300);
  for (const k of [1, 2, 3]) {
    await put(page, [{ id: `ph${k}`, seq: 300 + k, from: k % 2 ? 'me' : 'p1', image: await snapshot(page) }]);
    const photo = page.locator(`[data-msg-id="ph${k}"] img`);
    await expect.poll(async () => (await photo.boundingBox())?.height ?? 0).toBeGreaterThan(200);
    await atBottom(page);
  }
});

test('пришло больше экрана разом — лента встаёт на первое новое, а не мимо него', async ({ page }) => {
  await openChat(page, 300);
  await put(page, Array.from({ length: 15 }, (_, i) => ({ id: `n${i}`, seq: 301 + i, from: 'p1' as const, text: `Новое ${i}\nвторая строка` })));
  await atTop(page, 'n0');
  expect(await below(page)).toBeGreaterThan(300);
});

test('пачка началась со служебной строки — лента встаёт на неё, а не мимо всех новых', async ({ page }) => {
  await openChat(page, 300);
  await put(page, [
    { id: 'sys', seq: 301, from: 'p1', text: 'Пропущенный звонок', system: true },
    ...Array.from({ length: 15 }, (_, i) => ({ id: `n${i}`, seq: 302 + i, from: 'p1' as const, text: `Новое ${i}\nвторая строка` })),
  ]);
  await expect(page.getByText('Новое 0')).toBeInViewport();
  await atTop(page, 'sys');
});

test('вход в чат, где внизу фото: лента у низа, когда они раскрылись', async ({ page }) => {
  await openChat(page, 300);
  const image = await snapshot(page);
  await put(page, [1, 2, 3].map((k) => ({ id: `ph${k}`, seq: 300 + k, from: 'me', image })));
  await page.addInitScript(scrollEventOnPhoto);
  await page.goto('/more/family?g=f1');
  await expect.poll(async () => (await page.locator('[data-msg-id="ph3"] img').boundingBox())?.height ?? 0).toBeGreaterThan(200);
  await atBottom(page);
});

test('пришло несколько фото разом — лента стоит на первом, когда они раскрылись', async ({ page }) => {
  await openChat(page, 300);
  const image = await snapshot(page);
  await page.evaluate(scrollEventOnPhoto);
  await put(page, [1, 2, 3, 4].map((k) => ({ id: `ph${k}`, seq: 300 + k, from: 'p1', image })));
  await expect.poll(async () => (await page.locator('[data-msg-id="ph1"] img').boundingBox())?.height ?? 0).toBeGreaterThan(200);
  await atTop(page, 'ph1');
});

test('«К последним сообщениям» доводит до самого низа, даже если там нераскрытое фото', async ({ page }) => {
  await openChat(page, 300);
  await put(page, [
    ...Array.from({ length: 15 }, (_, i) => ({ id: `n${i}`, seq: 301 + i, from: 'p1' as const, text: `Новое ${i}\n${tall}` })),
    { id: 'ph', seq: 316, from: 'p1', image: await snapshot(page) },
  ]);
  await atTop(page, 'n0');
  await page.getByRole('button', { name: 'К последним сообщениям' }).click();
  await expect.poll(async () => (await page.locator('[data-msg-id="ph"] img').boundingBox())?.height ?? 0).toBeGreaterThan(200);
  await atBottom(page);
});

test('сервер подтвердил моё сообщение — чуть приподнятая лента стоит на месте', async ({ page }) => {
  await openChat(page, 300);
  await put(page, [{ id: 'mine', seq: null, from: 'me', text: 'моё' }]);
  await expect(page.getByText('моё', { exact: true })).toBeVisible();
  await atBottom(page);
  await feed(page).evaluate((el) => { el.scrollTop -= 100; });
  await page.waitForTimeout(300); // кадр на событие прокрутки
  await put(page, [{ id: 'mine', seq: 301, from: 'me', text: 'моё' }]);
  await page.waitForTimeout(300);
  expect(Math.abs((await below(page)) - 100)).toBeLessThanOrEqual(1);
});

test('последнему сообщению поставили реакцию, открыли клавиатуру — отправленное видно', async ({ page }) => {
  await openChat(page, 20);
  await put(page, [{ id: 'like', seq: 21, from: 'p1', reaction: { targetId: 'm19', emoji: '❤️' } }]);
  await expect(page.getByText('❤️')).toBeVisible();
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width, height: height - 300 });
  await page.waitForTimeout(300); // кадр на смену высоты
  await put(page, [{ id: 'mine', seq: null, from: 'me', text: 'моё' }]);
  await expect(page.getByText('моё', { exact: true })).toBeInViewport();
  await atBottom(page);
});

test('клавиатура закрылась, и человек снова у низа — новое сообщение видно', async ({ page }) => {
  await openChat(page, 20);
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width, height: height - 300 });
  await atBottom(page);
  await feed(page).evaluate((el) => { el.scrollTop -= 330; });
  await expect.poll(() => below(page)).toBeGreaterThan(300);
  await page.waitForTimeout(300); // кадр на событие прокрутки: лента узнала, что низ ушёл
  await page.setViewportSize({ width, height });
  await expect.poll(() => below(page)).toBeLessThan(120);
  await put(page, [{ id: 'new', seq: 21, from: 'p1', text: tall }]);
  await expect(page.getByText(/строка 9/)).toBeVisible();
  await atBottom(page);
});

test('листаешь старое — новое сообщение ленту не двигает', async ({ page }) => {
  await openChat(page, 300);
  await feed(page).evaluate((el) => {
    el.scrollTop = el.scrollHeight - el.clientHeight - 900;
  });
  const seen = page.getByText('Сообщение 280', { exact: true });
  const y = async () => Math.round((await seen.boundingBox())!.y);
  await page.waitForTimeout(300); // кадр на событие прокрутки: лента должна узнать, что низ ушёл
  const was = await y();
  await put(page, [{ id: 'tall', seq: 301, from: 'p1', text: 'новое\n'.repeat(9) }]);
  await expect(page.getByText(/^новое/)).toHaveCount(1);
  await page.waitForTimeout(300);
  expect(Math.abs((await y()) - was)).toBeLessThanOrEqual(1);
});
