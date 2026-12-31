import { test, expect, openApp } from './fixtures';

// Файлы любого формата у задачи.
//
// Владелец: «добавить возможность в задачи добавлять не только картинки, но и
// файлы любых форматов и по максимуму объём». Механика та же, что у заметок и
// чата: файл режется на куски по 400 КБ и уезжает синком по частям; предел 8 МБ.

test('файл прикрепляется к задаче, сохраняется чанками и показывается карточкой', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  await expect(page.locator('textarea[placeholder="Название"]')).toBeVisible();
  await page.locator('textarea[placeholder="Название"]').fill('Смета на ремонт');

  await page.locator('input[type="file"]:not([accept])').setInputFiles({
    name: 'смета.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 тестовое содержимое сметы'),
  });
  await expect(page.getByTestId('task-pending-files')).toContainText('смета.pdf');
  await expect(page.getByTestId('task-pending-files')).toContainText('добавится при сохранении');

  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.locator('textarea[placeholder="Название"]')).toHaveCount(0);

  const stored = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const task = (await db.tasks.toArray()).find((t: { title: string }) => t.title === 'Смета на ремонт')!;
    const rows = await db.taskFiles.where('taskId').equals(task.id).toArray();
    return { count: rows.length, name: rows[0]?.name, mime: rows[0]?.mime, total: rows[0]?.total };
  });
  expect(stored.count).toBeGreaterThan(0);
  expect(stored).toMatchObject({ name: 'смета.pdf', mime: 'application/pdf' });
  expect(stored.count).toBe(stored.total);

  // Открыли задачу снова — файл карточкой сразу под текстом задачи.
  await page.getByText('Смета на ремонт').click();
  await expect(page.getByTestId('note-attachments')).toContainText('смета.pdf');
});

test('файл тяжелее предела не принимается, а объясняется', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  await expect(page.locator('textarea[placeholder="Название"]')).toBeVisible();

  await page.locator('input[type="file"]:not([accept])').setInputFiles({
    name: 'огромный.zip',
    mimeType: 'application/zip',
    buffer: Buffer.alloc(9 * 1024 * 1024, 1),
  });
  await expect(page.getByText(/Файл больше/)).toBeVisible();
  await expect(page.getByTestId('task-pending-files')).toHaveCount(0);
});

// Влад, 31.12.2026: «приходится искать, нужно чтобы был быстрый доступ и хорошо
// виден». Кнопки лежали в свёрнутом «Ещё» в самом низу формы, под липким
// подвалом. toBeVisible() такое пропускает — берём то, что в точке под пальцем.
for (const viewport of [{ width: 393, height: 660 }, { width: 320, height: 568 }]) {
  test(`«Фото» и «Файл» видны сразу, без прокрутки и «Ещё» — ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures', 'task-notes-tricks'] });
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const now = new Date().toISOString();
      const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
      const png =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const task = (id: string, o: object) => ({
        ...base(id), notes: '', projectId: null, goalId: null, priority: 0, dueDate: null, dueTime: null, duration: null,
        remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1000, ...o,
      });
      await db.tasks.bulkPut([
        task('t1', { title: 'Купить смеситель', notes: 'Как на фото', tags: ['магазин'], photos: [png] }),
        task('t2', { title: 'Заменить фильтр', tags: ['магазин', 'ремонт'] }),
      ] as never[]);
      await db.taskFiles.put({
        ...base('f1_0'), taskId: 't1', fileId: 'f1', name: 'Замеры.pdf', mime: 'application/pdf', size: 9, idx: 0, total: 1,
        data: 'data:application/pdf;base64,JVBERi0=',
      } as never);
    });
    const sheet = page.getByRole('dialog');
    const underFinger = async (name: string) => {
      await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      expect(await sheet.evaluate((el) => el.scrollTop)).toBe(0);
      return sheet.getByRole('button', { name, exact: true }).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      });
    };

    const buttonsWork = async () => {
      for (const [name, accept] of [['Добавить фото', 'image/*'], ['Прикрепить файл', null]] as const) {
        expect(await underFinger(name), name).toBe(true);
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser'),
          sheet.getByRole('button', { name, exact: true }).click(),
        ]);
        expect(await chooser.element().getAttribute('accept'), name).toBe(accept);
      }
    };
    const close = async () => {
      await sheet.getByRole('button', { name: 'Закрыть', exact: true }).click();
      await expect(sheet).toHaveCount(0);
    };

    await page.getByRole('button', { name: 'Добавить', exact: true }).click();
    await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
    await buttonsWork();
    await close();

    await page.locator('[data-task-id="t2"]').getByText('Заменить фильтр').click();
    await buttonsWork();
    // Открытое пустое поле тега не съедает нажатие: раньше оно сворачивалось
    // под пальцем, и кнопка уезжала на строку вверх.
    await sheet.getByRole('button', { name: '+ тег' }).click();
    await expect(sheet.getByRole('textbox', { name: 'Новый тег' })).toBeFocused();
    await buttonsWork();
    await close();

    // У задачи с вложениями они сами видны сразу, как только её открыли.
    await page.locator('[data-task-id="t1"]').getByText('Купить смеситель').click();
    await expect(sheet.getByTestId('note-attachments')).toContainText('Замеры.pdf');
    for (const name of ['Открыть фото', 'Скачать Замеры.pdf']) expect(await underFinger(name), name).toBe(true);
  });
}
