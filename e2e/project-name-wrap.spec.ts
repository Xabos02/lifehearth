import { test, expect, openApp } from './fixtures';

// Длинное имя проекта и подпроекта видно целиком.
//
// Влад, 21.12.2026: «название проектов должно быть без ограничений, если
// название длинное — растягиваться на всю длину рамки, если этого не хватает —
// переноситься вниз и продолжаться». До правки имя подпроекта резалось
// многоточием у кнопок (из 538px видно 107), а имя проекта в четыре строки
// вылезало из шапки в 20px: первая и последняя строки не были видны.
// Канва design/project-name-wrap: у проекта — вариант Б (кнопки уходят строкой
// ниже), у подпроекта в строке остались только имя и иногда ↻.

const LONG = {
  p1: 'Открытие второй точки на Белорусской: аренда, ремонт и набор команды',
  s1: 'Поставщики оборудования и расходных материалов из Китая',
  // Одно слово без пробелов: переносить не по чему, но и терять нельзя.
  d1: 'https://example.com/ochen-dlinnyj-adres-bez-probelov-dlya-proverki',
};

for (const width of [320, 375, 393]) {
  test(`длинное имя — во всю рамку и вниз, короткое — в одну строку (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 852 });
    await openApp(page, '/tasks');
    await page.evaluate(async (long) => {
      const { db } = await import('/src/db/db.ts');
      const now = new Date().toISOString();
      const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
      const project = (id: string, name: string, parentId: string | null, sortOrder: number) =>
        ({ ...base(id), name, color: '#5b7cfa', emoji: '📁', parentId, sortOrder, archivedAt: null });
      const task = (id: string, projectId: string, extra = {}) =>
        ({ ...base(id), title: `Задача ${id}`, notes: '', projectId, goalId: null, priority: 0, dueDate: null,
          dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null,
          tags: [], sortOrder: 1, ...extra });
      await db.projects.bulkPut([
        project('p1', long.p1, null, 1),
        project('s1', long.s1, 'p1', 1),
        project('d1', long.d1, 's1', 1),
        project('s2', 'Реклама', 'p1', 2),
        project('p2', 'Дом', null, 2),
      ] as never[]);
      await db.tasks.bulkPut([
        task('t1', 'p1'),
        // Спящая ручная задача даёт в шапке ↻ — единственную кнопку подпроекта.
        task('t2', 's1', { recurrence: { type: 'manual' }, completedAt: now }),
        task('t3', 'd1'), task('t4', 's2'), task('t5', 'p2'),
      ] as never[]);
    }, LONG);
    await page.goto('/tasks');
    await expect(page.locator('[data-task-id="t5"]')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    const heads = await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>('[data-drop-key]')].map((sec) => {
          const head = sec.firstElementChild as HTMLElement;
          const [toggle, ...actions] = [...head.querySelectorAll('button')];
          const name = head.querySelector('h2, h3')!;
          // Меряем сами буквы, а не коробку: обрезанный текст шире и выше неё.
          const range = document.createRange();
          range.selectNodeContents(name);
          const text = range.getBoundingClientRect();
          const box = (el: Element) => {
            const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
            return { left, right, top, bottom, width, height };
          };
          return [sec.dataset.dropKey!, {
            head: box(head),
            toggle: box(toggle),
            text: { left: text.left, right: text.right, top: text.top, bottom: text.bottom },
            actions: actions.map(box),
            next: head.nextElementSibling ? box(head.nextElementSibling) : null,
            clipped: [name, name.parentElement!].some((el) => getComputedStyle(el).overflow !== 'visible'),
          }];
        }),
      ),
    );

    for (const id of ['p1', 's1', 'd1']) {
      const h = heads[id];
      expect(h.clipped, `${id}: имя обрезано`).toBe(false);
      // Имя занимает всю ширину шапки: поля не больше 16 с каждой стороны, а у
      // «Поставщиков» справа ещё ↻ (44, из них 12 заходят в поле).
      const beside = id === 's1' ? 32 : 0;
      expect(h.actions.length, id).toBe({ p1: 2, s1: 1, d1: 0 }[id]);
      expect(h.head.width - h.toggle.width, `${id}: имя не во всю рамку`).toBeLessThanOrEqual(32 + beside);
      // Кнопка — внутри рамки, буквы — внутри кнопки: ни вбок, ни вверх, ни вниз.
      expect(h.toggle.right, `${id}: имя вышло за рамку`).toBeLessThanOrEqual(h.head.right + 0.5);
      expect(h.text.left, id).toBeGreaterThanOrEqual(h.toggle.left);
      expect(h.text.right, id).toBeLessThanOrEqual(h.toggle.right + 0.5);
      expect(h.text.top, id).toBeGreaterThanOrEqual(h.toggle.top);
      expect(h.text.bottom, id).toBeLessThanOrEqual(h.toggle.bottom);
      // Содержимое секции — ниже имени, кнопки — тоже.
      expect(h.next!.top, `${id}: имя налезает на список`).toBeGreaterThan(h.text.bottom);
      for (const a of h.actions) {
        const apart = a.top >= h.toggle.bottom - 0.5 || a.left >= h.toggle.right - 0.5;
        expect(apart, `${id}: кнопка налезает на имя`).toBe(true);
        expect(Math.min(a.width, a.height)).toBeGreaterThanOrEqual(44);
      }
    }
    // Имя в несколько строк и правда было: иначе проверка выше пустая.
    expect(heads.s1.text.bottom - heads.s1.text.top).toBeGreaterThan(30);

    // Короткое имя — как раньше: в одну строку с кнопками, высота прежняя.
    expect(Math.round(heads.s2.head.height)).toBe(44);
    expect(Math.round(heads.p2.head.height)).toBe(20);
    for (const id of ['s2', 'p2'])
      for (const a of heads[id].actions) {
        expect(a.left).toBeGreaterThanOrEqual(heads[id].toggle.right - 0.5);
        expect(Math.abs((a.top + a.bottom) / 2 - (heads[id].toggle.top + heads[id].toggle.bottom) / 2)).toBeLessThan(1);
      }

    // Вбок лента не поехала (прокрутка живёт в #app-scroll, а не у страницы).
    expect(await page.evaluate(() => {
      const sc = document.getElementById('app-scroll')!;
      return sc.scrollWidth <= sc.clientWidth;
    })).toBe(true);

    // «Добавить задачу» в нижних строках — целиком: на 320px рядом с папкой и
    // карандашом ей мало одной строки.
    const labels = page.locator('[data-drop-key] button span', { hasText: /^Добавить задачу$/ });
    expect(await labels.count()).toBe(5);
    for (const l of await labels.all())
      expect(await l.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight <= el.parentElement!.clientHeight)).toBe(true);
  });
}

test('отметка задачи ручного повтора не двигает список: место под ↻ занято заранее', async ({ page }) => {
  // ↻ появляется с первой отметкой. Название средней длины при этом уходило на
  // вторую строку, и список уезжал из-под пальца — у проекта на 44px.
  await page.setViewportSize({ width: 375, height: 852 });
  await openApp(page, '/tasks');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    const project = (id: string, name: string, parentId: string | null) =>
      ({ ...base(id), name, color: '#5b7cfa', emoji: '📁', parentId, sortOrder: 1, archivedAt: null });
    const task = (id: string, projectId: string, sortOrder: number) =>
      ({ ...base(id), title: `Задача ${id}`, notes: '', projectId, goalId: null, priority: 0, dueDate: null,
        dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [],
        recurrence: { type: 'manual' }, tags: [], sortOrder });
    await db.projects.bulkPut([
      project('p1', 'Уборка и стирка дома', null),
      project('s1', 'Ежедневный в ночную смену', 'p1'),
    ] as never[]);
    await db.tasks.bulkPut([task('t1', 'p1', 1), task('t2', 'p1', 2), task('t3', 's1', 1), task('t4', 's1', 2)] as never[]);
  });
  await page.goto('/tasks');
  await expect(page.locator('[data-task-id="t4"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  // Раскладка та самая: с местом под ↻ оба имени уже не в одну строку. Станут
  // шрифт или отступы уже — сдвигаться будет нечему, и проверка ниже пустая.
  const headH = (id: string) =>
    page.locator(`[data-drop-key="${id}"] > :first-child`).evaluate((el) => el.getBoundingClientRect().height);
  expect(await headH('p1'), 'имя проекта помещается рядом с кнопками').toBeGreaterThan(44);
  expect(await headH('s1'), 'имя подпроекта помещается в одну строку').toBeGreaterThan(50);
  const launch = page.getByRole('button', { name: 'Запустить все' });
  const top = async (id: string) => (await page.locator(`[data-task-id="${id}"]`).boundingBox())!.y;
  for (const [tapped, next, shown] of [['t1', 't2', 1], ['t3', 't4', 2]] as const) {
    // Запускать нечего — кнопки нет ни на экране, ни для читалки.
    await expect(launch).toHaveCount(shown - 1);
    const gap = (await top(tapped)) - (await page.locator('[data-drop-key="p1"]').boundingBox())!.y;
    await page.locator(`[data-task-id="${tapped}"]`).getByRole('button').first().click();
    await expect(launch).toHaveCount(shown);
    const after = (await top(tapped)) - (await page.locator('[data-drop-key="p1"]').boundingBox())!.y;
    expect(Math.abs(after - gap), `${tapped}: список уехал`).toBeLessThan(1);
    await expect(page.locator(`[data-task-id="${next}"]`)).toBeVisible();
  }
});

test('форма проекта: «так будет в списке» показывает длинное имя целиком', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.getByRole('button', { name: 'Новый проект' }).click();
  await page.getByPlaceholder('Например, «Ремонт»').fill(LONG.p1);
  const preview = page.locator('span', { hasText: LONG.p1 }).last();
  await expect(preview).toBeVisible();
  const m = await preview.evaluate((el) => ({
    clipped: getComputedStyle(el).overflow !== 'visible',
    lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)),
  }));
  expect(m.clipped).toBe(false);
  expect(m.lines).toBeGreaterThan(1);
});
