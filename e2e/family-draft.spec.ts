import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openApp, test, openFamilyCard, backToFamilyChat } from './fixtures';

// Недописанное сообщение переживает уход с экрана.
//
// Экран чата размонтируется при переходе на «Участников», при сворачивании
// приложения, при переключении группы. Набранный текст исчезал молча — на
// телефоне это половина сообщения, которую надо набирать заново.

async function seedFamily(page: Page) {
  await page.evaluate(async () => {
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
    await db.familyMessages.bulkPut([
      {
        clientMsgId: 'a1', familyId: 'f1', seq: 1, senderMemberId: 'p1',
        text: 'Заберёшь колёса в субботу?', createdAt: ts, deletedAt: null,
      },
    ] as never[]);
  });
  await page.goto('/more/family?g=f1');
}

const input = (page: Page) => page.getByPlaceholder('Сообщение…');

test('недописанное сообщение возвращается после ухода на другую вкладку', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedFamily(page);

  await input(page).fill('Заберу, но позже — сначала на');
  await openFamilyCard(page);
  await expect(input(page)).toHaveCount(0);

  await backToFamilyChat(page);
  await expect(input(page)).toHaveValue('Заберу, но позже — сначала на');
});

test('отправленное сообщение черновик не оставляет', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedFamily(page);

  await input(page).fill('Готово');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(input(page)).toHaveValue('');

  await openFamilyCard(page);
  await backToFamilyChat(page);
  // Пустое поле, а не «Готово» второй раз.
  await expect(input(page)).toHaveValue('');
});

test('выбранная цитата тоже возвращается', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedFamily(page);

  // Открываем меню сообщения и отвечаем на него.
  await page.getByText('Заберёшь колёса в субботу?').click();
  await page.getByRole('button', { name: 'Ответить' }).click();
  await expect(page.getByText('Заберёшь колёса в субботу?')).toHaveCount(2); // в ленте и в шапке ввода

  await openFamilyCard(page);
  await backToFamilyChat(page);

  // Цитата на месте: сообщение по-прежнему показано дважды.
  await expect(page.getByText('Заберёшь колёса в субботу?')).toHaveCount(2);
});

test('поле ввода растёт под длинный текст', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedFamily(page);

  const one = await input(page).evaluate((el) => el.getBoundingClientRect().height);
  await input(page).fill(
    'Первая строка длинного сообщения\nвторая строка\nтретья строка\nчетвёртая',
  );
  const many = await input(page).evaluate((el) => el.getBoundingClientRect().height);
  expect(many).toBeGreaterThan(one + 20);
});

test('шрифт поля ввода не меньше 16px: иначе iOS увеличивает всю страницу', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedFamily(page);
  const size = await input(page).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(size).toBeGreaterThanOrEqual(16);
});

// Правка своего сообщения занимает то же поле, где лежит недописанное.
async function seedMine(page: Page) {
  await seedFamily(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.familyMessages.put({
      clientMsgId: 'a2', familyId: 'f1', seq: 2, senderMemberId: 'me',
      text: 'Заберу утром', createdAt: new Date().toISOString(), deletedAt: null,
    } as never);
  });
  await expect(page.getByText('Заберу утром')).toBeVisible();
}

const openEdit = async (page: Page) => {
  await page.getByText('Заберу утром').click();
  await page.getByRole('button', { name: 'Редактировать' }).click();
};

test('после правки сообщения недописанное возвращается в поле', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedMine(page);
  await input(page).fill('И ещё: купи');
  await openEdit(page);
  await input(page).fill('Заберу вечером');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('Заберу вечером')).toBeVisible();
  await expect(input(page)).toHaveValue('И ещё: купи');

  // Передумал править — то же самое.
  await page.getByText('Заберу вечером').click();
  await page.getByRole('button', { name: 'Редактировать' }).click();
  await page.getByRole('button', { name: 'Отменить редактирование' }).click();
  await expect(input(page)).toHaveValue('И ещё: купи');

  // Начал править, а нажал «Ответить» — в поле не чужой текст, а своё.
  await page.getByText('Заберу вечером').click();
  await page.getByRole('button', { name: 'Редактировать' }).click();
  await page.getByText('Заберёшь колёса в субботу?').click();
  await page.getByRole('button', { name: 'Ответить' }).click();
  await expect(input(page)).toHaveValue('И ещё: купи');
});

test('«Редактировать» и «Ответить» ставят курсор в поле, а правка без правок не помечает «изменено»', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedMine(page);
  await openEdit(page);
  await expect(input(page)).toBeFocused();
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(input(page)).toHaveValue('');
  await expect(page.getByText('изменено')).toHaveCount(0);

  await input(page).blur();
  await page.getByText('Заберёшь колёса в субботу?').click();
  await page.getByRole('button', { name: 'Ответить' }).click();
  await expect(input(page)).toBeFocused();
});

test('после правки сообщения возвращается и цитата ответа', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedMine(page);
  await page.getByText('Заберёшь колёса в субботу?').click();
  await page.getByRole('button', { name: 'Ответить' }).click();
  await input(page).fill('Да, в семь');
  await openEdit(page);
  await expect(page.getByRole('button', { name: 'Отменить ответ' })).toHaveCount(0);
  await input(page).fill('Заберу вечером');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(input(page)).toHaveValue('Да, в семь');
  await expect(page.getByRole('button', { name: 'Отменить ответ' })).toBeVisible();
});

test('время под сообщением видно целиком, когда ушло на свою строку', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedFamily(page);
  const time = page.locator('span.float-right').first();
  await expect(time).toBeVisible();
  const hidden = await time.evaluate((el) => {
    const bottom = el.getBoundingClientRect().bottom;
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).overflowY !== 'visible' && bottom > p.getBoundingClientRect().bottom) return true;
    }
    return false;
  });
  expect(hidden).toBe(false);
});
