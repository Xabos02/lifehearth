import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openApp, seedFamilyChats, test } from './fixtures';

// Задача видна прямо в чате (канва design/family-chat-tasks, вариант А):
// тонкая полоса под именем, по касанию — все открытые задачи этого чата с
// отметкой на месте, «Задача» в скрепке, счётчик у личных чатов в списке.
//
// До этого от переписки до задачи было три касания, а в самой переписке о
// поставленной задаче не было ни слова.

interface T {
  title: string;
  /** Срок в днях от сегодня. */
  due?: number;
  who?: string;
  notes?: string;
  done?: boolean;
}

/** Задачи группы, в порядке списка: первая — наверху. */
async function putTasks(page: Page, familyId: string, tasks: T[]) {
  await page.evaluate(
    async ({ familyId, tasks }) => {
      const { db } = await import('/src/db/db.ts');
      const { addDaysKey, todayKey } = await import('/src/lib/dates.ts');
      await db.familyTasks.bulkPut(
        tasks.map((x, i) => ({
          id: `${familyId}-${i}`, familyId, seq: 1, title: x.title, notes: x.notes ?? '', priority: 0,
          dueDate: x.due === undefined ? null : addDaysKey(todayKey(), x.due), dueTime: null, remindBefore: null, color: null,
          assigneeId: x.who ?? null, createdBy: 'me', sortOrder: 1000 - i,
          completedAt: x.done ? new Date().toISOString() : null, completedBy: x.done ? 'me' : null, deletedAt: null,
        })) as never[],
      );
    },
    { familyId, tasks },
  );
}

/** Длинная переписка с мамой: ленте есть куда прокручиваться. */
async function putLongChat(page: Page) {
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.familyMessages.bulkPut(
      Array.from({ length: 40 }, (_, i) => ({
        clientMsgId: `l${i}`, familyId: 'p-mom', seq: 10 + i, senderMemberId: i % 2 ? 'mom2' : 'me-mom', text: `Строка ${i}`,
        createdAt: new Date(Date.now() - (40 - i) * 1000).toISOString(), status: 'acked', deletedAt: null,
      })) as never[],
    );
    await db.family.update('p-mom', { lastReadSeq: 99 });
  });
}

const MOM: T[] = [
  { title: 'Отвезти машину на техосмотр', due: 1, who: 'mom2', notes: 'Документы в бардачке' },
  { title: 'Купить масло', due: -1, who: 'mom2' },
  { title: 'Вернуть дрель', who: 'mom2', done: true },
];

const strip = (page: Page) => page.getByTestId('task-strip');
const head = (page: Page) => strip(page).locator('button[aria-expanded]');
const input = (page: Page) => page.getByPlaceholder('Сообщение…');
const row = (page: Page, title: string) => strip(page).getByRole('listitem').filter({ hasText: title });
const height = (page: Page) => head(page).evaluate((el) => el.getBoundingClientRect().height);
const taskRow = (page: Page, title: string) =>
  page.evaluate(async (title) => {
    const { db } = await import('/src/db/db.ts');
    return (await db.familyTasks.toArray()).find((x) => x.title === title);
  }, title);
/** Верх сообщения на экране. */
const topOf = (page: Page, id: string) =>
  page.locator(`[data-msg-id="${id}"]`).evaluate((el) => el.getBoundingClientRect().top);
/** Сколько пикселей ленты ещё ниже видимого края. */
const below = (page: Page) =>
  page.locator('[class*="overscroll-contain"][class*="px-1"]').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

test.beforeEach(async ({ page }) => {
  await openApp(page, '/more/family', { seenHints: ['chat-gestures'] });
  await seedFamilyChats(page);
});

test('полоса под именем: название, исполнитель, срок и «ещё N»; задач нет — полосы нет', async ({ page }) => {
  await putTasks(page, 'p-mom', MOM);
  await page.goto('/more/family?g=p-mom');
  await expect(head(page)).toContainText('Отвезти машину на техосмотр');
  await expect(head(page)).toContainText('→ Мама · Завтра');
  // Выполненная не в счёт: открытых две, одна на полосе.
  await expect(head(page)).toContainText('ещё 1');
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  // Полоса сразу под шапкой, над перепиской.
  const headerBottom = await page.locator('header').evaluate((el) => el.getBoundingClientRect().bottom);
  const top = await head(page).evaluate((el) => el.getBoundingClientRect().top);
  expect(Math.abs(top - headerBottom)).toBeLessThan(1);
  await expect(input(page)).toBeInViewport();

  // Группа: задача «всем».
  await page.goto('/more/family?g=f1');
  await expect(head(page)).toContainText('→ всем');
  await expect(head(page)).toContainText('ещё 2');

  // Открытых нет — нет и полосы.
  await putTasks(page, 'p-anya', [{ title: 'Уже сделано', done: true }]);
  await page.goto('/more/family?g=p-anya');
  await expect(input(page)).toBeVisible();
  await expect(strip(page)).toHaveCount(0);
});

test('длинное название: 52 точки и ничего не вылезает; просроченный срок — красным', async ({ page }) => {
  await putTasks(page, 'p-mom', [
    { title: 'Отвезти машину на техосмотр и забрать страховку в офисе на Ленинградке до шести вечера', due: -1, who: 'mom2' },
    { title: 'Вторая' },
  ]);
  for (const width of [393, 375, 320]) {
    await page.setViewportSize({ width, height: 667 });
    await page.goto('/more/family?g=p-mom');
    await expect(head(page)).toBeVisible();
    expect(await height(page), `${width}px`).toBeCloseTo(52, 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width}px`).toBeLessThanOrEqual(width);
    await expect(head(page).getByText('ещё 1')).toBeInViewport({ ratio: 1 });
  }
  await expect(head(page).locator('.text-danger')).toContainText('Вчера');

  // Длинное имя обрезается само, а срок виден целиком.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.familyMembers.update('mom2', { displayName: 'Александра Константиновна' });
  });
  for (const width of [393, 320]) {
    await page.setViewportSize({ width, height: 667 });
    await expect(head(page)).toContainText('Константиновна');
    const due = await head(page).locator('.text-danger').boundingBox();
    const more = await head(page).getByText('ещё 1').boundingBox();
    expect(due!.x + due!.width, `${width}px`).toBeLessThanOrEqual(more!.x);
    expect(await height(page), `${width}px`).toBeCloseTo(52, 1);
  }
});

test('касание раскрывает задачи в чате: срок, заметка, отметка на месте; лента не двигается', async ({ page }) => {
  await putTasks(page, 'p-mom', MOM);
  await putLongChat(page);
  await page.goto('/more/family?g=p-mom');
  await expect(head(page)).toBeVisible();
  await expect.poll(() => below(page)).toBeLessThan(2);
  const before = await topOf(page, 'l39');

  await head(page).click();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(head(page)).toContainText('Задачи · 2');
  await expect(strip(page).getByRole('listitem')).toHaveCount(2);
  await expect(row(page, 'Отвезти машину')).toContainText('Документы в бардачке');
  await expect(row(page, 'Купить масло')).toContainText('Вчера');
  // Задачи других чатов сюда не попадают.
  await expect(strip(page).getByText('Купить молоко')).toHaveCount(0);
  expect(await topOf(page, 'l39')).toBeCloseTo(before, 0);
  await expect(input(page)).toBeInViewport();

  // Отметка — та же, что во вкладке задач; строка остаётся до сворачивания:
  // промахнулся — снял тут же.
  await row(page, 'Купить масло').getByRole('button', { name: 'Выполнить' }).click();
  await expect(row(page, 'Купить масло').getByRole('button', { name: 'Снять отметку' })).toBeVisible();
  await expect(head(page)).toContainText('Задачи · 1');
  await expect.poll(async () => (await taskRow(page, 'Купить масло'))?.completedBy).toBe('me-mom');
  await row(page, 'Купить масло').getByRole('button', { name: 'Снять отметку' }).click();
  await expect.poll(async () => (await taskRow(page, 'Купить масло'))?.completedAt).toBeNull();
  await row(page, 'Купить масло').getByRole('button', { name: 'Выполнить' }).click();
  await expect(head(page)).toContainText('Задачи · 1');
  // Сделанное уже не горит красным.
  await expect(row(page, 'Купить масло').locator('.text-danger')).toHaveCount(0);

  await head(page).click();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(head(page)).toContainText('Отвезти машину');
  await expect(head(page)).not.toContainText('ещё');
  // Свернул — выполненное из списка ушло.
  await head(page).click();
  await expect(strip(page).getByRole('listitem')).toHaveCount(1);
});

test('отметил последнюю: список не обрывается, полоса уходит при сворачивании, переписка на месте', async ({ page }) => {
  await putTasks(page, 'p-mom', [MOM[0]]);
  await putLongChat(page);
  await page.goto('/more/family?g=p-mom');
  await expect.poll(() => below(page)).toBeLessThan(2);
  const before = await topOf(page, 'l39');
  await head(page).click();
  await row(page, 'Отвезти машину').getByRole('button', { name: 'Выполнить' }).click();
  await expect(row(page, 'Отвезти машину').getByRole('button', { name: 'Снять отметку' })).toBeVisible();
  await expect(head(page)).toContainText('Всё выполнено');
  await head(page).click();
  await expect(strip(page)).toHaveCount(0);
  await expect.poll(() => topOf(page, 'l39')).toBeCloseTo(before, 0);

  // Пришла новая — полоса возвращается свёрнутой.
  await putTasks(page, 'p-mom', [{ title: 'Полить цветы' }]);
  await expect(head(page)).toContainText('Полить цветы');
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');

  // Последнюю закрыл другой, пока список раскрыт: то же самое.
  await head(page).click();
  await putTasks(page, 'p-mom', [{ title: 'Полить цветы', done: true }]);
  await expect(strip(page)).toHaveCount(0);
  await putTasks(page, 'p-mom', [{ title: 'Купить корм' }]);
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
});

test('поле ввода растёт: посередине читаемое место стоит, у низа видно последнее сообщение', async ({ page }) => {
  await putLongChat(page);
  await page.goto('/more/family?g=p-mom');
  await expect.poll(() => below(page)).toBeLessThan(2);
  const tall = (await input(page).boundingBox())!.height;
  await input(page).fill('1\n2\n3\n4\n5');
  await expect.poll(async () => (await input(page).boundingBox())!.height).toBeGreaterThan(tall + 40);
  await expect.poll(() => below(page)).toBeLessThan(2);
  await input(page).fill('');
  await expect.poll(async () => (await input(page).boundingBox())!.height).toBeCloseTo(tall, 0);
  await expect.poll(() => below(page)).toBeLessThan(2);

  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
  await page.locator('[class*="overscroll-contain"][class*="px-1"]').evaluate((el) => (el.scrollTop -= 500));
  const mid = await topOf(page, 'l25');
  await input(page).fill('1\n2\n3\n4\n5');
  await expect.poll(async () => (await input(page).boundingBox())!.height).toBeGreaterThan(tall + 40);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
  expect(await topOf(page, 'l25')).toBeCloseTo(mid, 0);
});

test('полоса появилась и ушла — читаемое место ленты не прыгает, и у низа, и посередине', async ({ page }) => {
  await putLongChat(page);
  await page.goto('/more/family?g=p-mom');
  await expect(page.getByText('Строка 39')).toBeInViewport();
  await expect.poll(() => below(page)).toBeLessThan(2);
  const complete = (done: boolean) =>
    page.evaluate(async (done) => {
      const { db } = await import('/src/db/db.ts');
      await db.familyTasks.update('p-mom-0', { completedAt: done ? new Date().toISOString() : null });
    }, done);

  const last = await topOf(page, 'l39');
  await putTasks(page, 'p-mom', [{ title: 'Полить цветы' }]);
  await expect(head(page)).toBeVisible();
  await expect.poll(() => topOf(page, 'l39')).toBeCloseTo(last, 0);
  await complete(true);
  await expect(strip(page)).toHaveCount(0);
  await expect.poll(() => topOf(page, 'l39')).toBeCloseTo(last, 0);

  // Листает старое: сообщение под глазами остаётся там же. Кадр — чтобы лента
  // узнала новую высоту: скрипт успевает прокрутить её раньше, палец — нет.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
  await page.locator('[class*="overscroll-contain"][class*="px-1"]').evaluate((el) => (el.scrollTop -= 500));
  const mid = await topOf(page, 'l25');
  await complete(false);
  await expect(head(page)).toBeVisible();
  await expect.poll(() => topOf(page, 'l25')).toBeCloseTo(mid, 0);
  await complete(true);
  await expect(strip(page)).toHaveCount(0);
  await expect.poll(() => topOf(page, 'l25')).toBeCloseTo(mid, 0);
});

test('«Задача» в скрепке: в личном чате исполнитель уже выбран, задача сразу на полосе', async ({ page }) => {
  await page.goto('/more/family?g=p-mom');
  await page.getByRole('button', { name: 'Прикрепить' }).click();
  await page.getByRole('button', { name: 'Задача', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Новая задача' })).toBeVisible();
  await page.getByPlaceholder('Название задачи').fill('Забрать посылку');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(head(page)).toContainText('Забрать посылку');
  await expect(head(page)).toContainText('→ Мама');
  expect((await taskRow(page, 'Забрать посылку'))?.assigneeId).toBe('mom2');

  // Общий чат: кому — решает человек, как и раньше «всем».
  await page.goto('/more/family?g=f1');
  await page.getByRole('button', { name: 'Прикрепить' }).click();
  await page.getByRole('button', { name: 'Задача', exact: true }).click();
  await page.getByPlaceholder('Название задачи').fill('Помыть окна');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(head(page)).toContainText('Помыть окна');
  expect((await taskRow(page, 'Помыть окна'))?.assigneeId).toBeNull();
});

test('раскрытая полоса: правка, «Новая задача», «Все задачи» и обратно в чат', async ({ page }) => {
  await putTasks(page, 'p-mom', [{ title: 'Полить цветы' }]);
  await page.goto('/more/family?g=p-mom');
  await head(page).click();
  // Строка открывает саму задачу; «всем» у существующей не подменяется собеседником.
  await row(page, 'Полить цветы').getByRole('button', { name: /Полить цветы/ }).click();
  await expect(page.getByPlaceholder('Название задачи')).toHaveValue('Полить цветы');
  await page.getByPlaceholder('Название задачи').fill('Полить фикус');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(row(page, 'Полить фикус')).toContainText('→ всем');

  // Escape закрывает форму, а не форму вместе со списком под ней.
  await row(page, 'Полить фикус').getByRole('button', { name: /Полить фикус/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');

  await strip(page).getByRole('button', { name: 'Новая задача' }).click();
  await page.getByPlaceholder('Название задачи').fill('Купить корм');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(row(page, 'Купить корм')).toContainText('→ Мама');

  await strip(page).getByRole('button', { name: 'Все задачи' }).click();
  await expect(page.getByRole('heading', { name: 'Общие задачи' })).toBeVisible();
  // «Назад» — в чат, откуда пришли, а не в список.
  await page.getByRole('link', { name: 'Назад' }).click();
  await expect(input(page)).toBeVisible();
  await expect(head(page)).toContainText('ещё 1');
});

test('свернуть можно касанием ленты, полем ввода и Escape — меню сообщения при этом не открывается', async ({ page }) => {
  await putTasks(page, 'p-mom', MOM);
  await page.goto('/more/family?g=p-mom');
  await head(page).click();
  const box = (await page.locator('[data-msg-id="b3"]').boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + box.height / 2);
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Ответить' })).toHaveCount(0);

  // Одно касание поля и сворачивает, и ставит курсор.
  await head(page).click();
  await input(page).click();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(input(page)).toBeFocused();

  await head(page).focus();
  await page.keyboard.press('Enter');
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(head(page)).toBeFocused();

  // Со строки задачи — тоже.
  await page.keyboard.press('Enter');
  await row(page, 'Отвезти машину').getByRole('button', { name: /Отвезти машину/ }).focus();
  await page.keyboard.press('Escape');
  await expect(head(page)).toBeFocused();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');

  // Safari не даёт кнопке фокус по касанию: Escape и поле, где курсор уже
  // стоит, работают и тогда.
  const tapNoFocus = () => head(page).evaluate((el: HTMLElement) => el.click());
  await head(page).evaluate((el: HTMLElement) => el.blur());
  await tapNoFocus();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
  await input(page).focus();
  await tapNoFocus();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'true');
  await input(page).click();
  await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
});

test('много задач на низком экране: прокручивается список, «Новая задача» и поле ввода на виду', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 568 });
  await putTasks(page, 'p-mom', Array.from({ length: 20 }, (_, i) => ({ title: `Дело ${i}`, notes: 'Строка заметки\n'.repeat(12) })));
  await page.goto('/more/family?g=p-mom');
  await head(page).click();
  await expect(strip(page).getByRole('button', { name: 'Новая задача' })).toBeInViewport({ ratio: 1 });
  await expect(input(page)).toBeInViewport({ ratio: 1 });
  const footer = await strip(page).getByRole('button', { name: 'Новая задача' }).evaluate((el) => el.getBoundingClientRect().bottom);
  expect(footer).toBeLessThanOrEqual(await input(page).evaluate((el) => el.getBoundingClientRect().top));
  const last = row(page, 'Дело 19').getByRole('button', { name: 'Выполнить' });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
});

test('список чатов: у личного — сколько задач открыто, карточка группы прежняя', async ({ page }) => {
  await putTasks(page, 'p-mom', MOM);
  await page.goto('/more/family');
  await expect(page.getByRole('button', { name: /Мама.*Как ты сегодня\?.*2 активные задачи.*2 непрочитанных/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Аня.*активн/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Общие задачи.*3 активных/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Наши.*активн/ })).toHaveCount(0);
});

test('собеседник ещё не вошёл — задачу поставить можно, она «всем»; группы больше нет — нет ни полосы, ни счётчика', async ({ page }) => {
  await page.goto('/more/family?g=p-wait');
  await page.getByRole('button', { name: 'Прикрепить' }).click();
  await page.getByRole('button', { name: 'Задача', exact: true }).click();
  await page.getByPlaceholder('Название задачи').fill('Привезти варенье');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(head(page)).toContainText('→ всем');
  await expect(page.getByRole('button', { name: 'Показать QR' })).toBeVisible();

  // Нужен новый ключ: писать по-прежнему можно — и полоса на месте.
  await putTasks(page, 'p-mom', MOM);
  const patch = (changes: Record<string, string | undefined>) =>
    page.evaluate(async (changes) => {
      const { db } = await import('/src/db/db.ts');
      await db.family.update('p-mom', changes);
    }, changes);
  await patch({ unverifiedAt: new Date().toISOString() });
  await page.goto('/more/family?g=p-mom');
  await expect(page.getByRole('button', { name: 'Ввести приглашение' })).toBeVisible();
  await expect(head(page)).toBeVisible();

  await patch({ unverifiedAt: undefined, removedAt: new Date().toISOString() });
  await page.goto('/more/family?g=p-mom');
  await expect(page.getByText('Вас исключили из этой группы.', { exact: false })).toBeVisible();
  await expect(page.getByText('Как ты сегодня?')).toBeVisible();
  await expect(strip(page)).toHaveCount(0);
  await patch({ removedAt: undefined, groupDeletedAt: new Date().toISOString() });
  await page.goto('/more/family?g=p-mom');
  await expect(page.getByText('Как ты сегодня?')).toBeVisible();
  await expect(strip(page)).toHaveCount(0);
  await patch({ removedAt: new Date().toISOString(), groupDeletedAt: undefined });
  await page.goto('/more/family');
  await expect(page.getByRole('button', { name: /Мама.*Вас исключили/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Мама.*активн/ })).toHaveCount(0);
});
