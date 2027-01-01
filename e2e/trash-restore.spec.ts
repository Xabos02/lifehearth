import type { Page } from '@playwright/test';
import { test, expect, openApp, answerConfirm } from './fixtures';

// Задача удалённого проекта: где она оказывается после возврата.
//
// Прогон 13–17.09: задачу удалили, потом удалили её проект, потом вернули
// задачу из корзины — и её не было ни в одной секции «Задач». Удаление
// проекта отвязывает только живые задачи («Его задачи останутся без
// проекта»), а лежавшая в корзине хранила ссылку на удалённый проект; секции
// же строятся только по живым проектам. Без срока такую задачу не видно ни на
// «Сегодня», ни в календаре — она пропадала из приложения совсем.
//
// Корень — в раскладке по секциям, и первый тест бьёт в него: живая задача со
// ссылкой на удалённый или стёртый насовсем проект лежит в «Без проекта».
// Так покрыты и задачи, возвращённые из корзины до починки, и правка задачи с
// другого устройства, пришедшая после удаления проекта. Второй тест — про
// саму корзину: возвращая задачу, она снимает мёртвую ссылку и в базе (на
// другие устройства задача уезжает уже без проекта), а ссылку на живой проект
// не трогает. В обоих — контрольные образцы: задача живого проекта остаётся в
// нём, задача архивного прячется вместе с проектом, как и прежде.

/** Проекты и задачи — прямо в базу. deletedAt у задач — чтобы положить их
 *  в корзину. */
async function seed(page: Page, tasksDeleted: boolean) {
  await page.evaluate(async (tasksDeleted) => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: ts, updatedAt: ts, deletedAt: null as string | null });
    const project = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
      ...base(id), name, color: '#5b7cfa', emoji: '📁', sortOrder: 1000, archivedAt: null, ...extra,
    });
    const task = (id: string, title: string, projectId: string) => ({
      ...base(id), title, notes: '', projectId, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null,
      checklist: [], recurrence: null, tags: [], sortOrder: 1000,
      deletedAt: tasksDeleted ? ts : null,
    });
    await db.projects.bulkPut([
      project('p-live', 'Кухня'),
      project('p-del', 'Ремонт', { deletedAt: ts }),
      project('p-arch', 'Дача', { archivedAt: ts }),
    ] as never[]);
    await db.tasks.bulkPut([
      task('t1', 'Купить плитку', 'p-del'),
      // Проекта p-gone в базе нет: его стёрли из корзины насовсем.
      task('t2', 'Позвонить плиточнику', 'p-gone'),
      task('t3', 'Помыть посуду', 'p-live'),
      task('t4', 'Покрасить забор', 'p-arch'),
    ] as never[]);
  }, tasksDeleted);
}

test('живая задача удалённого или стёртого проекта — в «Без проекта»', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, false);

  const none = page.locator('[data-drop-key="__none__"]');
  await expect(none.getByText('Купить плитку', { exact: true })).toBeVisible();
  await expect(none.getByText('Позвонить плиточнику', { exact: true })).toBeVisible();
  // Контроль: задача живого проекта — в его секции; задача архивного проекта
  // скрыта вместе с ним — архив ставит на паузу, а не отвязывает.
  await expect(
    page.locator('[data-drop-key="p-live"]').getByText('Помыть посуду', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Покрасить забор', { exact: true })).toHaveCount(0);

  // Шит заморозки раскладывает по тому же правилу: задача, видная в «Без
  // проекта», предлагается и там — её название на экране второй раз.
  await page.getByRole('button', { name: 'Заморозить задачи', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Заморозить задачи', exact: true })).toBeVisible();
  await expect(page.getByText('Купить плитку', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Позвонить плиточнику', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Помыть посуду', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Покрасить забор', { exact: true })).toHaveCount(0);
});

test('корзина, возвращая задачу, снимает ссылку на удалённый проект и не трогает живой', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, true);

  await page.goto('/more/trash');
  for (const id of ['t1', 't2', 't3']) {
    const row = page.getByTestId(`trash-${id}`);
    await row.getByRole('button', { name: 'Восстановить', exact: true }).click();
    // Следующую — когда строка ушла: пока запись идёт, повторное нажатие
    // корзина глотает (защита от двойного тапа).
    await expect(row).toHaveCount(0);
  }
  const projectIds = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.tasks.bulkGet(['t1', 't2', 't3'])).map((task) => task?.projectId ?? null);
  });
  expect(projectIds).toEqual([null, null, 'p-live']);
  // Проект остался в корзине: его удаляли отдельным решением.
  await expect(page.getByTestId('trash-p-del')).toBeVisible();

  await page.goto('/tasks');
  await expect(
    page.locator('[data-drop-key="p-live"]').getByText('Помыть посуду', { exact: true }),
  ).toBeVisible();
});

// Удалённая привычка пропадала насовсем: корзина о ней не знала, а плашка
// «Вернуть» живёт пять секунд. Отметки удаление не трогает — они и
// возвращаются вместе с ней. Шаблон тренировки терялся так же.
test('привычка возвращается из корзины с отметками, «навсегда» стирает и их', async ({ page }) => {
  await openApp(page, '/more/habits');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { addDaysKey, todayKey } = await import('/src/lib/dates.ts');
    const ts = new Date().toISOString();
    const base = { createdAt: ts, updatedAt: ts, deletedAt: null };
    const habit = (id: string, name: string) => ({
      ...base, id, name, emoji: '💪', color: '#5b7cfa', schedule: { type: 'daily' },
      target: null, unit: '', goalId: null, archivedAt: null, sortOrder: 1000,
    });
    await db.habits.bulkPut([habit('h1', 'Отжимания'), habit('h2', 'Чтение')] as never[]);
    await db.habitLogs.bulkPut(
      ['h1', 'h2'].flatMap((habitId) =>
        [0, -1, -2].map((n) => ({ ...base, id: `${habitId}${n}`, habitId, date: addDaysKey(todayKey(), n), value: null })),
      ) as never[],
    );
    await db.workoutTemplates.put({ ...base, id: 'w1', name: 'Тренировка А', items: [], deletedAt: ts } as never);
  });
  const card = (name: string) => page.getByTestId('habit-row').filter({ hasText: name });
  for (const name of ['Отжимания', 'Чтение']) {
    await card(name).getByRole('link').click();
    await page.getByRole('button', { name: 'Изменить', exact: true }).click();
    await page.getByRole('button', { name: 'Удалить', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }

  await page.goto('/more/trash');
  await expect(page.getByTestId('trash-w1')).toContainText('Тренировка А');
  await page.getByTestId('trash-h1').getByRole('button', { name: 'Восстановить', exact: true }).click();
  await expect(page.getByTestId('trash-h1')).toHaveCount(0);
  await page.getByTestId('trash-h2').getByRole('button', { name: 'Удалить навсегда', exact: true }).click();
  await answerConfirm(page, true);
  await expect(page.getByTestId('trash-h2')).toHaveCount(0);
  expect(
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return [await db.habitLogs.where('habitId').equals('h1').count(), await db.habitLogs.where('habitId').equals('h2').count()];
    }),
  ).toEqual([3, 0]);

  await page.goto('/more/habits');
  await expect(card('Отжимания')).toContainText('рекорд 3');
});

// Удаление цели стирало связь у её задач и материалов, и цель «по задачам»
// возвращалась из корзины с нулём (TODAY-4). Теперь связь остаётся, а пока
// цель в корзине, задача и материал живут как без цели.
test('цель возвращается из корзины со своими задачами и материалами', async ({ page }) => {
  await openApp(page, '/goals');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: ts, updatedAt: ts, deletedAt: null });
    await db.goals.put({
      ...base('g1'), title: 'Ремонт кухни', description: '', color: '#5b7cfa', targetDate: null, status: 'active',
      progressMode: 'tasks', progressManual: 0, targetValue: null, currentValue: null, unitLabel: '', sortOrder: 1,
    } as never);
    const task = (id: string, title: string, completedAt: string | null) => ({
      ...base(id), title, notes: '', projectId: null, goalId: 'g1', priority: 0, dueDate: null, dueTime: null,
      duration: null, remindBefore: null, completedAt, checklist: [], recurrence: null, tags: [], sortOrder: 1000,
    });
    await db.tasks.bulkPut([task('t1', 'Купить плитку', ts), task('t2', 'Позвать мастера', null)] as never[]);
    await db.learningItems.put({
      ...base('l1'), title: 'Книга о ремонте', author: '', kind: 'book', status: 'inProgress', goalId: 'g1',
      progressUnit: 'pages', progressTarget: 100, progressCurrent: 10, notes: '', startedAt: ts, finishedAt: null,
    } as never);
  });
  await page.goto('/goals/g1');
  await page.getByRole('button', { name: 'Изменить', exact: true }).click();
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await answerConfirm(page, true);
  await expect(page.getByText('Цель не найдена')).toBeVisible();

  // Имя удалённой цели у материала не висит.
  await page.goto('/more/learning/l1');
  await expect(page.getByRole('heading', { name: 'Книга о ремонте' })).toBeVisible();
  await expect(page.getByText('цель «Ремонт кухни»')).toHaveCount(0);

  await page.goto('/more/trash');
  await page.getByTestId('trash-g1').getByRole('button', { name: 'Восстановить', exact: true }).click();
  await expect(page.getByTestId('trash-g1')).toHaveCount(0);
  await page.goto('/goals/g1');
  await expect(page.getByText('1 из 2 задач', { exact: true })).toBeVisible();
  await expect(page.getByText('Книга о ремонте', { exact: true })).toBeVisible();
});

// Пока телефон был на прежней версии, она приняла пустую строку удалённого
// навсегда, а файлы под ней оставила: о них она не знает, и они занимали бы
// место невидимо. Файл новее удаления — чей-то свежий, его не трогаем.
test('корзина стирает файлы удалённого навсегда, оставшиеся от прежней версии', async ({ page }) => {
  await openApp(page, '/more/settings');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const at = '2026-12-20T10:00:00.000Z';
    const gone = { createdAt: at, updatedAt: at, deletedAt: at, purgedAt: at };
    await db.notes.bulkPut([
      { ...gone, id: 'n1', title: 'Удалено навсегда', content: '', tags: [], pinned: false },
      { ...gone, id: 'n2', title: 'В корзине', content: 'текст', tags: [], pinned: false, purgedAt: undefined },
    ] as never[]);
    const file = (id: string, noteId: string, updatedAt: string) => ({
      id, noteId, fileId: id, idx: 0, total: 1, name: id, mime: '', size: 1, data: 'data:,x', createdAt: at, updatedAt, deletedAt: null,
    });
    await db.noteFiles.bulkPut([
      file('old', 'n1', '2026-12-19T10:00:00.000Z'), file('new', 'n1', '2026-12-21T10:00:00.000Z'), file('alive', 'n2', '2026-12-19T10:00:00.000Z'),
    ] as never[]);
  });
  await page.goto('/more/trash');
  await expect(page.getByTestId('trash-n2')).toBeVisible();
  await expect(page.getByTestId('trash-n1')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(async () => (await import('/src/db/db.ts')).db.noteFiles.toCollection().primaryKeys()))
    .toEqual(['alive', 'new']);
});

test('«Очистить корзину» спрашивает, сколько записей исчезнет, и убирает все, кроме восстановленной', async ({ page }) => {
  await openApp(page, '/tasks');
  await seed(page, true);
  await page.goto('/more/trash');
  const rows = page.locator('[data-testid^="trash-"]');
  await expect(rows).toHaveCount(5);
  const clear = page.getByRole('button', { name: 'Очистить корзину', exact: true });

  await clear.click();
  expect(await answerConfirm(page, false)).toMatch(/Удалить навсегда 5\u00A0записей\?[\s\S]*на всех ваших устройствах/);
  await expect(rows).toHaveCount(5);

  // Пока вопрос открыт, запись восстановили на другом устройстве.
  await clear.click();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.tasks.update('t3', { deletedAt: null, updatedAt: new Date().toISOString() });
  });
  await answerConfirm(page, true);
  await expect(page.getByText('Корзина пуста')).toBeVisible();
  expect(
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.tasks.toArray()).map((x) => x.title).sort();
    }),
  ).toEqual(['Помыть посуду', 'Удалено навсегда', 'Удалено навсегда', 'Удалено навсегда']);
});
