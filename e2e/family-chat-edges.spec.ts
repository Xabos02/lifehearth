import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { answerConfirm, openApp, openFamilyCard, seedFamilyChats, test } from './fixtures';

// Крайние случаи переписки и карточки группы (тестирование 1.98.0): длинные
// ссылки, удалённое в цитате, чужое переименование поверх набранного, выход
// владельца, отказ микрофона.

async function openGroup(page: Page) {
  await openApp(page, '/more/family');
  await seedFamilyChats(page);
}

/** Сообщения группы «Наши»: строки поверх того, что положила фикстура. */
async function put(page: Page, rows: Record<string, unknown>[]) {
  await page.evaluate(async (rows) => {
    const { db } = await import('/src/db/db.ts');
    const createdAt = new Date().toISOString();
    await db.familyMessages.bulkPut(
      rows.map((r) => ({ familyId: 'f1', createdAt, status: 'acked', deletedAt: null, text: '', ...r })) as never[],
    );
  }, rows);
}

const chat = '/more/family?g=f1';

test('длинная ссылка переносится внутри пузыря и не уводит его за край экрана', async ({ page }) => {
  await openGroup(page);
  const link = `https://example.com/${'a'.repeat(160)}`;
  await put(page, [
    { clientMsgId: 'l1', seq: 5, senderMemberId: 'mom', text: link },
    { clientMsgId: 'l2', seq: 6, senderMemberId: 'me', text: link },
  ]);
  await page.goto(chat);
  for (const id of ['l1', 'l2']) {
    const box = (await page.locator(`[data-msg-id="${id}"] a`).evaluate((a) => {
      const r = a.closest('.cursor-pointer')!.getBoundingClientRect();
      return { left: r.left, right: r.right, width: innerWidth };
    }));
    expect(box.left, `${id}: начало за левым краем`).toBeGreaterThanOrEqual(0);
    expect(box.right, `${id}: конец за правым краем`).toBeLessThanOrEqual(box.width);
  }
});

test('удалённое «у всех» не читается в цитатах — ни рядом, ни из старой переписки', async ({ page }) => {
  await openGroup(page);
  const gone = new Date().toISOString();
  await put(page, [
    { clientMsgId: 'old', seq: 3, senderMemberId: 'dad', text: 'Код от сейфа 4815', deletedAt: gone },
    // Дальше окна чтения (400): сама удалённая строка в ленту не попадает.
    ...Array.from({ length: 450 }, (_, i) => ({ clientMsgId: `n${i}`, seq: 10 + i, senderMemberId: 'dad', text: `Строка ${i}` })),
    { clientMsgId: 'near', seq: 500, senderMemberId: 'dad', text: 'Код от сейфа 1623', deletedAt: gone },
    { clientMsgId: 'r1', seq: 501, senderMemberId: 'mom', text: 'Записала', replyTo: { id: 'old', name: 'Папа', text: 'Код от сейфа 4815' } },
    { clientMsgId: 'r2', seq: 502, senderMemberId: 'mom', text: 'И этот', replyTo: { id: 'near', name: 'Папа', text: 'Код от сейфа 1623' } },
    { clientMsgId: 'live', seq: 503, senderMemberId: 'dad', text: 'Ключ под ковриком' },
  ]);
  await page.goto(chat);
  await expect(page.locator('[data-msg-id="r1"]')).toContainText('Записала');
  await expect(page.getByText('Сообщение удалено')).toHaveCount(2);
  await expect(page.getByText(/Код от сейфа/)).toHaveCount(0);

  // Удалили, пока человек набирал ответ: цитата не уходит вместе с ответом.
  await page.getByText('Ключ под ковриком').click();
  await page.getByRole('button', { name: 'Ответить' }).click();
  await expect(page.getByRole('button', { name: 'Отменить ответ' })).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.familyMessages.update('live', { deletedAt: new Date().toISOString() });
  });
  await expect(page.getByRole('button', { name: 'Отменить ответ' })).toHaveCount(0);
});

test('название и имя: набранное не сбрасывается, а нетронутое поле показывает пришедшее', async ({ page }) => {
  await openGroup(page);
  await page.goto(chat);
  await openFamilyCard(page);
  /** Как приход с сервера: другой участник или другое моё устройство. */
  const arrive = (familyName: string, displayName: string) =>
    page.evaluate(async ([familyName, displayName]) => {
      const { db } = await import('/src/db/db.ts');
      await db.family.update('f1', { familyName });
      await db.familyMembers.update('me', { displayName });
    }, [familyName, displayName]);

  await page.getByRole('button', { name: 'Переименовать группу' }).click();
  const name = page.getByPlaceholder('Например, «Наша семья»');
  await expect(name).toHaveValue('Наши');
  await arrive('Дача', 'Влад');
  await expect(name).toHaveValue('Дача');
  await name.fill('Дом у озера');
  await arrive('Гараж', 'Влад');
  await expect(page.getByRole('heading', { name: 'Гараж' })).toBeAttached();
  await expect(name).toHaveValue('Дом у озера');
  await page.keyboard.press('Escape');
  await page.reload();

  await page.getByRole('button', { name: /Влад · вы/ }).click();
  const mine = page.getByPlaceholder('Например, Влад');
  await expect(mine).toHaveValue('Влад');
  await arrive('Гараж', 'Владислав');
  await expect(mine).toHaveValue('Владислав');
});

test('владелец перед выходом узнаёт, что управлять группой станет некому; черновик уходит вместе с группой', async ({ page }) => {
  await openGroup(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.family.update('f1', { ownerSecret: 's' });
  });
  await page.goto(chat);
  await page.getByPlaceholder('Сообщение…').fill('недописанное');
  const draft = () => page.evaluate(() => localStorage.getItem('life-hub-chat-draft') ?? '');
  expect(await draft()).toContain('недописанное');

  await page.goto('/more/family');
  await page.getByRole('button', { name: 'Управление группами' }).click();
  await page.getByRole('button', { name: 'Выйти из группы' }).first().click();
  expect(await answerConfirm(page, false)).toContain('Вы владелец');
  await page.goto(chat);
  await openFamilyCard(page);
  await page.getByRole('button', { name: 'Выйти из группы' }).click();
  expect(await answerConfirm(page, true)).toContain('Вы владелец');
  await expect(page.getByRole('heading', { name: 'Личные' })).toBeVisible();
  expect(await draft()).not.toContain('недописанное');
});

test('голосовое без микрофона: сказано, в чём дело и что сделать', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException('x', (window as unknown as { micError: string }).micError);
    };
  });
  await openGroup(page);
  await page.goto(chat);
  for (const [error, text] of [
    ['NotAllowedError', /^Нет доступа к микрофону\. Разрешите/],
    ['NotFoundError', /^Микрофон не найден/],
    ['NotReadableError', /^Микрофон занят/],
  ] as const) {
    await page.evaluate((e) => Object.assign(window, { micError: e }), error);
    await page.getByRole('button', { name: 'Записать голосовое' }).click();
    await expect(page.getByText(text)).toBeVisible();
  }
});
