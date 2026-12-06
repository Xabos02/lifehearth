import { test, expect, openApp } from './fixtures';

// Тактильный отклик кнопки «Скопировать» (components/ui/Haptic.tsx).
// Вибрацию iPhone браузер не воспроизводит — проверяем то, от чего она
// зависит: тап попадает в label спрятанного переключателя (тот
// переключается), обработчик кнопки срабатывает ровно один раз, а Android
// получает vibrate. Тап у края зоны 44×44 — тоже по label: иначе его
// перехватывает ::after из HIT_SLOP_44, и iPhone молчит (index.css).
//
// С облика Abacus (макет 03) «Скопировать» — строка под рядом «Ещё», а не
// мелкий значок у поля. Край зоны 44 проверяем на мелкой кнопке той же формы
// — квадрате пункта чеклиста (20px, HIT_SLOP_44 и та же накладка).

test('«Скопировать название»: переключатель щёлкает, копия одна, вибрация одна — и у края зоны касания', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __vib: unknown[]; __clip: string[] };
    w.__vib = [];
    w.__clip = [];
    navigator.vibrate = (p: VibratePattern) => (w.__vib.push(p), true);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (s: string) => void w.__clip.push(s) },
    });
  });
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.tasks.put({
      id: 't1', createdAt: now, updatedAt: now, deletedAt: null,
      title: 'Купить хлеб', notes: '', projectId: null, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null,
      completedAt: null, checklist: [{ id: 'c1', text: 'Батон', done: false }], recurrence: null, tags: [], sortOrder: 1000,
    } as never);
  });
  const state = () =>
    page.evaluate(() => {
      const w = window as unknown as { __vib: unknown[]; __clip: string[] };
      return { __vib: [...w.__vib], __clip: [...w.__clip] };
    });
  await page.locator('[data-task-id="t1"]').click();
  await expect(page.getByRole('heading', { name: 'Задача' })).toBeVisible();
  await page.getByRole('button', { name: /^Ещё/ }).last().click();

  const copy = page.getByRole('button', { name: 'Скопировать название' });
  const sw = copy.locator('input[type="checkbox"]');
  await expect(sw).toHaveAttribute('switch', '');
  await expect(sw).not.toBeChecked();

  await copy.click();
  await expect(page.getByRole('status')).toHaveText('Скопировано');
  await expect(sw).toBeChecked();
  expect(await state()).toEqual({ __vib: [10], __clip: ['Купить хлеб'] });

  // Край невидимой зоны: кнопка меньше 44px, тап на 20px левее её центра.
  const check = page.locator('[class*="animate-sheet-up"]').getByRole('button', { name: /^Отметить пункт/ }).first();
  // В середину видимой части — не под липкий подвал шторки.
  await check.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = (await check.boundingBox())!;
  expect(box.width).toBeLessThan(40);
  await page.mouse.click(box.x + box.width / 2 - 20, box.y + box.height / 2);
  // Обработчик сработал один раз — пункт отмечен, а не отмечен и снят; его
  // переключатель щёлкнул (подпись кнопки сменилась — ищем по новой).
  const done = page.locator('[class*="animate-sheet-up"]').getByRole('button', { name: /^Снять отметку с пункта/ });
  await expect(done).toHaveCount(1);
  await expect(done.locator('input[type="checkbox"]')).toBeChecked();
  expect((await state()).__vib).toEqual([10, 10]);

  // Пустое название — копировать нечего, щелчка нет.
  await page.locator('textarea[placeholder="Название"]').fill('');
  await expect(sw).toHaveCount(0);
});
