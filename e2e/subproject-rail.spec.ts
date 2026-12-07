import { test, expect, openApp } from './fixtures';

// Вложенность подпроекта видна глазом.
//
// С 20.11.2026 — облик Abacus (макет 02, решение Влада): подпроект стоит
// ВНУТРИ карточки родителя строкой «⌄ РАЗРАБОТКА 0», а его задачи — в
// контейнере с отступом и золотой линией слева. Это заменило решение 10.09
// (рельс цвета подпроекта с загнутыми концами), и тест держит уже новый облик:
// подпроект в карточке родителя, отступ от её края и линия на месте, —
// чтобы следующий разбор не вынес подпроект обратно отдельным блоком под
// карточку и не снял линию как «лишнюю рамку».

test('подпроект — внутри карточки родителя, его задачи — с отступом и золотой линией', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.projects.bulkPut([
      { id: 'p1', name: 'Бизнес', color: '#5b7cfa', emoji: '📁', parentId: null, sortOrder: 1, archivedAt: null, createdAt: ts, updatedAt: ts, deletedAt: null },
      { id: 'p2', name: 'Разработка', color: '#ef4444', emoji: '📁', parentId: 'p1', sortOrder: 2, archivedAt: null, createdAt: ts, updatedAt: ts, deletedAt: null },
    ] as never[]);
    await db.tasks.put({
      id: 't1', title: 'Собрать сборку', notes: '', projectId: 'p2', goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null,
      checklist: [], recurrence: null, tags: [], sortOrder: 1000, createdAt: ts, updatedAt: ts, deletedAt: null,
    } as never);
  });
  await page.reload();
  await expect(page.getByText('Собрать сборку')).toBeVisible();

  const m = await page.evaluate(() => {
    const sub = document.querySelector('[data-sub-of="p1"]') as HTMLElement;
    const card = sub.closest('.card') as HTMLElement | null;
    const row = sub.querySelector('[data-task-id="t1"]') as HTMLElement;
    // Контейнер задач подпроекта — ближайший предок строки с левой границей.
    let rail: HTMLElement | null = row.parentElement;
    while (rail && rail !== sub && parseFloat(getComputedStyle(rail).borderLeftWidth) === 0) rail = rail.parentElement;
    const s = getComputedStyle(rail!);
    const probe = document.createElement('i');
    probe.style.color = 'var(--lh-accent-border)';
    document.body.append(probe);
    const gold = getComputedStyle(probe).color;
    probe.remove();
    return {
      inParentCard: Boolean(card && card.closest('[data-drop-key="p1"]')),
      railIsSub: rail === sub,
      leftWidth: s.borderLeftWidth,
      leftColor: s.borderLeftColor,
      gold,
      indent: rail!.getBoundingClientRect().left - card!.getBoundingClientRect().left,
    };
  });

  // Подпроект — в карточке своего родителя, а не отдельным блоком.
  expect(m.inParentCard).toBe(true);
  // Линия — у контейнера задач, а не у всего подпроекта со строкой-заголовком.
  expect(m.railIsSub).toBe(false);
  expect(m.leftWidth).toBe('2px');
  expect(m.leftColor).toBe(m.gold);
  // Отступ от края карточки (ml-5) — вложенность видна и без линии.
  expect(m.indent).toBeGreaterThanOrEqual(16);
});
