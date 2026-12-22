import { test, expect, openApp } from './fixtures';
import type { Page } from '@playwright/test';

// Свёрнутый проект прячет всё, что внутри: и свои задачи, и подпроекты.
//
// Влад, 21.12.2026: «нужно, чтобы подзадачи показывались в проекте, если они
// развёрнуты, а если не развёрнуты — не должны быть видны… внизу последняя
// строка с возможностью добавить папку пусть будет всегда видна и всегда в
// конце». Это отменило его же решение от 22.10.2026 «подпроекты остаются на
// экране» (канва design/project-collapse): у проекта без своих задач шеврон
// тогда не менял на экране почти ничего. Своя свёрнутость у каждого
// подпроекта осталась.

async function seed(page: Page) {
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.projects.clear();
    await db.tasks.clear();
    await db.projects.bulkPut([
      { ...base('p1'), name: 'Бизнес', color: '#5b7cfa', emoji: '💼', sortOrder: 1000, archivedAt: null },
      { ...base('s1'), name: 'Поставщики', color: '#e0803a', emoji: '📦', sortOrder: 1100, archivedAt: null, parentId: 'p1' },
      { ...base('ss1'), name: 'Китай', color: '#d94f70', emoji: '🚢', sortOrder: 1110, archivedAt: null, parentId: 's1' },
    ] as never[]);
    const task = (id: string, title: string, projectId: string) => ({
      ...base(id), title, notes: '', projectId, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null,
      completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1000,
    });
    await db.tasks.bulkPut([
      task('t1', 'Посчитать маржу', 'p1'),
      task('t2', 'Сверить прайс', 's1'),
      task('t3', 'Узнать срок доставки', 'ss1'),
    ] as never[]);
  });
  await page.goto('/tasks');
  await expect(page.locator('[data-task-id="t3"]')).toBeVisible();
}

/** Заголовок секции: кнопка с её именем внутри data-хука секции. Имя — без
 *  учёта регистра: у подпроекта оно набрано капителью через CSS. */
const header = (page: Page, id: string, name: string) =>
  page
    .locator(`[data-drop-key="${id}"]`)
    .getByRole('button', { name: new RegExp(name, 'i') })
    .first();

test('свернул проект — внутри ничего не видно, нижняя строка осталась последней', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await seed(page);
  const p1 = header(page, 'p1', 'Бизнес');
  const s1 = header(page, 's1', 'Поставщики');
  const card = page.locator('[data-drop-key="p1"] > .card');
  const addRow = card.locator(':scope > :last-child');

  // Развёрнут: число — свои задачи, у подпроекта рядом своё; последняя строка
  // карточки — «Добавить задачу · Подпроект».
  await expect(p1).toHaveAccessibleName('Бизнес 1');
  await expect(addRow.getByRole('button', { name: 'Добавить задачу', exact: true })).toBeVisible();

  // Подпроект сворачивается сам и уносит своего потомка третьего уровня.
  await s1.click();
  await expect(page.locator('[data-task-id="t2"]')).toHaveCount(0);
  await expect(page.locator('[data-drop-key="ss1"]')).toHaveCount(0);
  await expect(page.locator('[data-task-id="t1"]')).toBeVisible();
  await expect(s1).toHaveAccessibleName('Поставщики 2');

  await p1.click();
  await expect(p1).toHaveAttribute('aria-expanded', 'false');
  // Число — всё, что спрятано: иначе проект, где задачи лежат только в
  // подпроектах, выглядел бы пустым («Распорядок 0» у Влада при 24 задачах).
  await expect(p1).toHaveAccessibleName('Бизнес 3');
  await expect(page.locator('[data-task-id="t1"]')).toHaveCount(0);
  await expect(page.locator('[data-drop-key="s1"]')).toHaveCount(0);
  // Свёрнут: в карточке только нижняя строка, обе её кнопки живы.
  await expect(card.locator(':scope > *')).toHaveCount(1);
  await expect(addRow.getByRole('button', { name: 'Добавить задачу', exact: true })).toBeVisible();
  await expect(addRow.getByRole('button', { name: 'Добавить подпроект' })).toBeVisible();

  // Развернули — у подпроекта осталось его собственное состояние.
  await p1.click();
  await expect(page.locator('[data-task-id="t1"]')).toBeVisible();
  await expect(s1).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('[data-task-id="t2"]')).toHaveCount(0);
});

test('новый подпроект в свёрнутом проекте — проект раскрывается и показывает его', async ({ page }) => {
  // Без этого не менялось ничего: подпроект скрыт, счётчик считает задачи.
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await seed(page);
  const p1 = header(page, 'p1', 'Бизнес');
  await p1.click();
  await expect(page.locator('[data-drop-key="s1"]')).toHaveCount(0);

  await page.locator('[data-drop-key="p1"]').getByRole('button', { name: 'Добавить подпроект' }).click();
  await page.getByPlaceholder('Например, «Ремонт»').fill('Логистика');
  await page.getByRole('button', { name: 'Сохранить' }).click();

  await expect(p1).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-sub-of="p1"]').filter({ hasText: 'Логистика' })).toBeVisible();
});

test('новая задача свёрнутый проект не раскрывает: она видна в его числе', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await seed(page);
  // Проектов выше столько, что «Бизнес» за нижним краем: докрутить должны к нему.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.projects.bulkPut(Array.from({ length: 9 }, (_, i) => (
      { id: `x${i}`, createdAt: now, updatedAt: now, deletedAt: null, name: `Проект ${i}`, color: '#5b7cfa', emoji: '📁', sortOrder: i, archivedAt: null }
    )) as never[]);
  });
  const p1 = header(page, 'p1', 'Бизнес');
  await p1.click();
  await expect(p1).toHaveAccessibleName('Бизнес 3');
  await page.locator('#app-scroll').evaluate((el) => el.scrollTo(0, 0));
  await expect(p1).not.toBeInViewport();

  // Задача — в подпроект, которого на экране нет.
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  await page.locator('textarea[placeholder="Название"]').fill('Позвонить на склад');
  await page.getByLabel('Проект', { exact: true }).selectOption('s1');
  await page.getByRole('button', { name: 'Сохранить' }).click();

  await expect(p1).toHaveAccessibleName('Бизнес 4');
  await expect(p1).toHaveAttribute('aria-expanded', 'false');
  await expect(p1).toBeInViewport();
});

test('проект, переложенный через форму в свёрнутый, не пропадает с экрана', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await seed(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.projects.put({ ...base('p2'), name: 'Реклама', color: '#4ade80', emoji: '📁', sortOrder: 2000, archivedAt: null } as never);
    // Проект выше экрана: докрутка по нижнему краю увозила его имя наверх.
    await db.tasks.bulkPut(Array.from({ length: 20 }, (_, i) => ({
      ...base(`r${i}`), title: `Объявление ${i}`, notes: '', projectId: 'p2', goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null,
      completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: i,
    })) as never[]);
  });
  const p1 = header(page, 'p1', 'Бизнес');
  await p1.click();
  await expect(p1).toHaveAttribute('aria-expanded', 'false');

  await page.locator('[data-drop-key="p2"]').getByRole('button', { name: 'Редактировать проект' }).click();
  await page.locator('select').filter({ has: page.locator('option', { hasText: 'Верхний уровень' }) }).selectOption('p1');
  await page.getByRole('button', { name: 'Сохранить' }).click();

  await expect(p1).toHaveAttribute('aria-expanded', 'true');
  const moved = header(page, 'p2', 'Реклама');
  await expect(page.locator('[data-drop-key="p2"]')).toHaveAttribute('data-sub-of', 'p1');
  await expect(moved).toBeInViewport();

  // Обратно наверх — тоже на экране, хоть место теперь другое.
  await page.locator('[data-drop-key="p2"]').getByRole('button', { name: 'Редактировать подпроект: Реклама' }).click();
  await page.locator('select').filter({ has: page.locator('option', { hasText: 'Верхний уровень' }) }).selectOption('');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.locator('section[data-drop-key="p2"]')).toBeVisible();
  await expect(moved).toBeInViewport();
});

test('в строке подпроекта — только имя; папка, карандаш и «+» — в его нижней строке', async ({ page }) => {
  // Влад, 21.12.2026, обвёл их красным на снимке: «убрать то, что выделено».
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await seed(page);
  const s1 = page.locator('[data-drop-key="s1"]');
  await expect(s1.locator(':scope > div').first().getByRole('button')).toHaveCount(1);

  // Последняя строка раскрытого подпроекта — все три действия.
  const row = s1.locator(':scope > div').nth(1).locator(':scope > :last-child');
  await expect(row.getByRole('button', { name: 'Добавить задачу в подпроект: Поставщики' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Добавить подпроект: Поставщики' })).toBeVisible();
  await row.getByRole('button', { name: 'Редактировать подпроект' }).click();
  await expect(page.getByPlaceholder('Например, «Ремонт»')).toHaveValue('Поставщики');
  await page.getByRole('button', { name: 'Закрыть' }).click();

  // Свёрнутый подпроект — одна строка, без кнопок.
  await header(page, 's1', 'Поставщики').click();
  await expect(s1.getByRole('button')).toHaveCount(1);
});

test('задача, отпущенная на свёрнутый проект, — в его список', async ({ page }) => {
  await openApp(page, '/tasks', {
    seenHints: ['tasks-quick-add', 'tasks-gestures'],
    collapsedProjects: ['p1'],
  });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.projects.clear();
    await db.tasks.clear();
    await db.projects.bulkPut([
      { ...base('p1'), name: 'Бизнес', color: '#5b7cfa', emoji: '💼', sortOrder: 1000, archivedAt: null },
      { ...base('s1'), name: 'Поставщики', color: '#e0803a', emoji: '📦', sortOrder: 1100, archivedAt: null, parentId: 'p1' },
      { ...base('p2'), name: 'Дом', color: '#3aa35e', emoji: '🏠', sortOrder: 2000, archivedAt: null },
    ] as never[]);
    const task = (id: string, title: string, projectId: string) => ({
      ...base(id), title, notes: '', projectId, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null,
      completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1000,
    });
    await db.tasks.bulkPut([task('t2', 'Сверить прайс', 's1'), task('t3', 'Полить цветы', 'p2')] as never[]);
    // Баннер установки опускает список в нижнюю зону разгона.
    localStorage.setItem('life-hub-install-dismissed', '1');
  });
  await page.goto('/tasks');
  await expect(page.locator('[data-task-id="t3"]')).toBeVisible();
  await expect(page.locator('[data-drop-key="s1"]')).toHaveCount(0);

  await page.getByText('Полить цветы', { exact: true }).hover();
  await page.mouse.down();
  await expect(page.locator('.fixed.z-\\[70\\]'), 'перенос не стартовал — плашки нет').toBeVisible({ timeout: 2000 });
  const box = (await page.locator('[data-drop-key="p1"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  await expect(page.locator('[data-drop-key="p1"]')).toHaveClass(/(^|\s)ring-lh-accent(\s|$)/);
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        return (await db.tasks.get('t3'))?.projectId ?? null;
      }),
    )
    .toBe('p1');
});

test('задача, отпущенная на «Добавить задачу» под подпроектами, — в сам проект', async ({ page }) => {
  // С 20.11.2026 подпроекты стоят внутри карточки родителя, а под ними —
  // снова его своё: «+ Добавить задачу» (облик Abacus, макет 02). Правило
  // «ниже первого подпроекта — ближайший подпроект» отдало бы эту строку
  // подпроекту: задачу, отпущенную на строке проекта, уносило бы в чужой список.
  //
  // Экран повыше: с нижними строками подпроектов (21.12.2026) «Добавить
  // задачу» проекта уходила в нижнюю зону разгона, и список ехал под пальцем.
  await page.setViewportSize({ width: 393, height: 1000 });
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  // Баннер установки опускает список в нижнюю зону разгона (см. тест выше).
  await page.evaluate(() => localStorage.setItem('life-hub-install-dismissed', '1'));
  await seed(page);

  const add = page.locator('[data-drop-key="p1"]').getByRole('button', { name: 'Добавить задачу', exact: true });
  await expect(add).toBeVisible();
  const grip = page.getByText('Сверить прайс', { exact: true });
  await grip.hover();
  await page.mouse.down();
  await expect(page.locator('.fixed.z-\\[70\\]'), 'перенос не стартовал — плашки нет').toBeVisible({ timeout: 2000 });

  const box = (await add.boundingBox())!;
  const zone = await page.evaluate(() => {
    const r = document.querySelector('[data-app-scroll]')!.getBoundingClientRect();
    return { bottom: r.bottom - 72 };
  });
  expect(box.y + box.height / 2, '«Добавить задачу» в нижней зоне разгона — сетап не тот').toBeLessThan(zone.bottom);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  await expect(page.locator('[data-drop-key="p1"]')).toHaveClass(/(^|\s)ring-lh-accent(\s|$)/);
  await expect(page.locator('[data-drop-key="s1"]')).not.toHaveClass(/(^|\s)ring-lh-accent(\s|$)/);
  await page.mouse.up();

  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        return (await db.tasks.get('t2'))?.projectId ?? null;
      }),
    )
    .toBe('p1');
});
