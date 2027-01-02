import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openApp, seedFamilyChats, test } from './fixtures';

// «Два личных чата» (выпуск 2 «Семьи»). Две разные путаницы:
// 1) личный чат, заведённый до 1.82 (пометки pair тогда не было), стоял первым и
//    потому считался общей группой: карточка «Личный чат» в разделе «Группа»;
// 2) второй личный чат с тем же человеком: общей личности между чатами нет,
//    поэтому перед созданием приложение показывает уже начатые и спрашивает.

test.beforeEach(async ({ page }) => {
  await openApp(page, '/more/family');
  await seedFamilyChats(page);
});

type Seed = { id: string; name: string; people: [id: string, name: string][]; owner?: boolean; pair?: boolean; order?: number };

/** Добавить чаты к засеянным. people — кроме меня. */
const addChats = (page: Page, chats: Seed[]) =>
  page.evaluate(async (chats) => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const at = new Date(Date.now() - 86_400_000).toISOString();
    for (const c of chats) {
      const key = await generateKey();
      await db.family.put({
        id: c.id, familyId: c.id, familyToken: 't', familyKey: key, familyName: c.name, selfMemberId: `me-${c.id}`,
        lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: at, keyEpoch: 0, keyRing: { '0': key }, sortOrder: c.order ?? 50,
        ...(c.owner ? { ownerSecret: 's', ownerMemberId: `me-${c.id}` } : {}),
        ...(c.pair ? { pair: true } : {}),
      } as never);
      await db.familyMembers.bulkPut(
        [[`me-${c.id}`, 'Влад'], ...c.people].map(([id, displayName]) => ({
          id, familyId: c.id, seq: 1, displayName, color: '#4ade80', joinedAt: at, leftAt: null, removedAt: null,
        })) as never[],
      );
    }
  }, chats);

/** Убрать засеянную общую группу: остаются только личные. Засеянные личные
 *  пометки не несут и названы как обычные группы на двоих: без неё первая из
 *  них по правилу «первая не личная — общая» сама встала бы в «Группу». */
const dropGroup = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.family.delete('f1');
    await db.family.toCollection().modify({ pair: true });
    await db.familyMembers.where('familyId').equals('f1').delete();
  });

const chatCount = (page: Page) =>
  page.evaluate(async () => (await import('/src/db/db.ts')).db.family.count());

const groupHeading = (page: Page) => page.getByRole('heading', { name: /^Групп/ });

test.describe('старый личный чат без пометки', () => {
  test('куда никто не вошёл — в «Личных» и честно ждёт, а не «Группа» с общими задачами', async ({ page }) => {
    await dropGroup(page);
    await addChats(page, [{ id: 'old', name: 'Личный чат', people: [], owner: true, order: -1 }]);
    await page.goto('/more/family');
    const row = page.getByRole('button', { name: /^Личный чат.*Ждём, пока войдёт/ });
    await expect(row).toBeVisible();
    await expect(groupHeading(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Общие задачи/ })).toHaveCount(0);
    // И внутри он личный: приглашение — «в личный чат», а не «в группу».
    await row.click();
    await page.getByRole('button', { name: 'Показать QR' }).click();
    await expect(page.getByRole('heading', { name: 'Пригласить в личный чат' })).toBeVisible();
  });

  test('с собеседником — под его именем; название на английском — тоже личный', async ({ page }) => {
    await dropGroup(page);
    await addChats(page, [
      { id: 'old', name: 'Личный чат', people: [['petya', 'Петя']], order: -2 },
      { id: 'old-en', name: 'Personal chat', people: [['john', 'Джон']], order: -1 },
    ]);
    await page.goto('/more/family');
    await expect(page.getByRole('button', { name: /^Петя/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Джон/ })).toBeVisible();
    await expect(groupHeading(page)).toHaveCount(0);
    await expect(page.getByText(/^(Личный чат|Personal chat)/)).toHaveCount(0);
  });

  test('семья из двоих с общими задачами остаётся группой, даже если старый личный чат стоит раньше', async ({ page }) => {
    await dropGroup(page);
    await addChats(page, [
      { id: 'old', name: 'Личный чат', people: [['petya', 'Петя']], order: -2 },
      { id: 'two', name: 'Семья', people: [['wife', 'Жена']], order: -1 },
    ]);
    await page.goto('/more/family');
    await expect(groupHeading(page)).toHaveText('Группа');
    await expect(page.getByRole('button', { name: /Семья.*2 участника/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Общие задачи/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Петя/ })).toBeVisible();
  });

  test('его новое приглашение несёт пометку: у собеседника чат тоже будет личным', async ({ page }) => {
    await addChats(page, [{ id: 'old', name: 'Личный чат', people: [], owner: true }]);
    const pair = await page.evaluate(async () => {
      const { createFamilyInvite } = await import('/src/lib/family/familyLifecycle.ts');
      const { peekInvite } = await import('/src/lib/crypto.ts');
      return peekInvite((await createFamilyInvite('old'))!.code).pair;
    });
    expect(pair).toBe(true);
  });
});

test.describe('второй личный чат с тем же человеком', () => {
  const ask = (page: Page) => page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Начать новый чат' }) });
  const openNew = async (page: Page) => {
    await page.goto('/more/family');
    await page.getByRole('button', { name: 'Новый личный чат' }).click();
  };

  test('человек из двух групп: чат уже начат — приложение спрашивает и открывает его, второго нет', async ({ page }) => {
    await addChats(page, [{ id: 'f2', name: 'Дача', people: [['anya3', 'Аня'], ['uncle', 'Дядя']] }]);
    await openNew(page);
    const was = await chatCount(page);
    await page.getByRole('button', { name: /Аня.*Дача.*Начать чат/ }).click();
    await expect(page.getByRole('heading', { name: 'Чат с именем «Аня» уже есть' })).toBeVisible();
    // Одноимённый — первым и с подписью, хотя с Мамой переписывались позже.
    await expect(ask(page).getByRole('listitem').first()).toContainText(/Аня.*То же имя/);
    await ask(page).getByRole('button', { name: /Аня/ }).click();
    await expect(page).toHaveURL(/g=p-anya/);
    expect(await chatCount(page)).toBe(was);
  });

  test('в личном чате он назвался иначе: список уже начатых показан до создания', async ({ page }) => {
    await openNew(page);
    const was = await chatCount(page);
    await page.getByRole('button', { name: /Папа.*Начать чат/ }).click();
    await expect(page.getByRole('heading', { name: 'Может, такой чат уже есть?' })).toBeVisible();
    for (const name of [/Мама/, /Аня/, /Бабушка|Личный чат|Влад и Бабушка/]) await expect(ask(page).getByRole('button', { name })).toBeVisible();
    expect(await chatCount(page), 'до ответа чат не создаётся').toBe(was);
    await ask(page).getByRole('button', { name: /Аня/ }).click();
    await expect(page).toHaveURL(/g=p-anya/);
    expect(await chatCount(page)).toBe(was);
  });

  test('человек новый: «Начать новый чат» создаёт чат и показывает QR', async ({ page }) => {
    await openNew(page);
    const was = await chatCount(page);
    await page.getByRole('button', { name: /Папа.*Начать чат/ }).click();
    await expect(ask(page)).toBeVisible();
    await page.waitForTimeout(600); // сразу после вопроса кнопка касаний не принимает
    await ask(page).getByRole('button', { name: 'Начать новый чат' }).dblclick(); // второе касание второй чат не заводит
    await expect(page.getByRole('heading', { name: 'Пригласить в личный чат' })).toBeVisible();
    expect(await chatCount(page)).toBe(was + 1);
  });

  test('длинное имя без пробелов не распирает вопрос вбок', async ({ page }) => {
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      await db.familyMembers.update('dad', { displayName: 'ОченьДлинноеИмяБезПробеловКотороеНеРвётся' });
    });
    await page.setViewportSize({ width: 320, height: 568 });
    await openNew(page);
    await page.getByRole('button', { name: /ОченьДлинное.*Начать чат/ }).click();
    await expect(ask(page)).toBeVisible();
    expect(await ask(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('«Пригласить по QR» с именем, с которым чат уже есть, — тоже вопрос; закрыли — ничего не создано, имя на месте', async ({ page }) => {
    await openNew(page);
    const was = await chatCount(page);
    await page.getByRole('button', { name: /Пригласить по QR/ }).click();
    const who = page.getByPlaceholder('Например, Мама');
    await who.fill(' мама');
    await page.getByRole('button', { name: 'Показать QR' }).click();
    await expect(page.getByRole('heading', { name: 'Чат с именем «мама» уже есть' })).toBeVisible();

    await ask(page).getByRole('button', { name: 'Закрыть' }).click();
    await expect(ask(page)).toHaveCount(0);
    await expect(who).toHaveValue(' мама');
    expect(await chatCount(page)).toBe(was);

    await page.getByRole('button', { name: 'Показать QR' }).click();
    await ask(page).getByRole('button', { name: /Мама/ }).click();
    await expect(page).toHaveURL(/g=p-mom/);
    // Собеседник давно в чате — приглашать его заново незачем.
    await expect(page.getByPlaceholder('Сообщение…')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Пригласить в личный чат' })).toHaveCount(0);
    expect(await chatCount(page)).toBe(was);
  });

  test('второе касание «Показать QR» на вопрос не отвечает: «Начать новый чат» встаёт на то же место', async ({ page }) => {
    await openNew(page);
    const was = await chatCount(page);
    await page.getByRole('button', { name: /Пригласить по QR/ }).click();
    await page.getByPlaceholder('Например, Мама').fill('Мама');
    // Часы стоят: как ни медленна машина, второе касание приходит «сразу».
    await page.evaluate(() => { const at = Date.now(); Date.now = () => at; });
    await page.getByRole('button', { name: 'Показать QR' }).click();
    await ask(page).getByRole('button', { name: 'Начать новый чат' }).click();
    await page.waitForTimeout(300); // чат создаётся не сразу
    expect(await chatCount(page)).toBe(was);
    await expect(ask(page)).toBeVisible();

    await page.evaluate(() => { const at = Date.now() + 600; Date.now = () => at; });
    await ask(page).getByRole('button', { name: 'Начать новый чат' }).click();
    await expect(page.getByRole('heading', { name: 'Пригласить в личный чат' })).toBeVisible();
    expect(await chatCount(page)).toBe(was + 1);
  });

  test('ждущий приглашения чат открывается с QR', async ({ page }) => {
    await openNew(page);
    await page.getByRole('button', { name: /Папа.*Начать чат/ }).click();
    await ask(page).getByRole('button', { name: /Ждём, пока войдёт/ }).click();
    await expect(page).toHaveURL(/g=p-wait/);
    await expect(page.getByRole('heading', { name: 'Пригласить в личный чат' })).toBeVisible();
  });

  test('удалённый собеседником чат не предлагаем и за «уже есть» не считаем', async ({ page }) => {
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      await db.family.update('p-mom', { groupDeletedAt: new Date().toISOString() });
      await db.family.bulkDelete(['p-anya', 'p-wait']);
    });
    await openNew(page);
    const was = await chatCount(page);
    // Живых личных чатов нет — спрашивать не о чем, чат создаётся сразу.
    await page.getByRole('button', { name: /Мама.*Начать чат/ }).click();
    await expect(page.getByRole('heading', { name: 'Пригласить в личный чат' })).toBeVisible();
    expect(await chatCount(page)).toBe(was + 1);
  });
});
