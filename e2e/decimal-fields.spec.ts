import { test, expect, openApp } from './fixtures';

// Поле type="number" глотало запятую, когда язык браузера не русский: «299,90»
// превращалось в 29 990 ₽, цель «42,2» — в 422, занятие «1,5 ч» — в 15 часов.
// Пробел тысяч «55 000» обязан читаться так же, как «55000».

const typeIn = async (field: import('@playwright/test').Locator, value: string) => {
  await field.click();
  await field.fill('');
  await field.pressSequentially(value);
};

test('финансы: «299,90» и «55 000» записываются тем, что набрали', async ({ page }) => {
  await openApp(page, '/more/finance');
  for (const [title, sum] of [['Музыка', '299,90'], ['Аренда', '55 000']]) {
    await page.getByRole('button', { name: 'Добавить', exact: true }).click();
    await page.getByLabel('Название').fill(title);
    await typeIn(page.getByLabel('Сумма, ₽'), sum);
    await page.getByRole('button', { name: 'Сохранить' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  const saved = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return Object.fromEntries((await db.expenseItems.toArray()).map((e) => [e.title, e.amount]));
  });
  expect(saved).toEqual({ Музыка: 299.9, Аренда: 55000 });
  // Открыли правку — сумма стоит с запятой, и сохранить без правок ничего не портит.
  await page.getByText('Музыка').click();
  await expect(page.getByLabel('Сумма, ₽')).toHaveValue('299,9');
});

test('накопления: цель и пополнение принимают запятую', async ({ page }) => {
  await openApp(page, '/more/finance');
  await page.getByRole('button', { name: 'Цель накопления', exact: true }).click();
  await page.getByLabel('Название').fill('Отпуск');
  await typeIn(page.getByLabel('Цель, ₽'), '1000,50');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await page.getByRole('button', { name: 'Пополнить', exact: true }).click();
  await typeIn(page.getByLabel('Сумма, ₽'), '10,5');
  await page.getByRole('dialog').getByRole('button', { name: 'Пополнить', exact: true }).last().click();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        return [(await db.savingsGoals.toArray())[0]?.targetAmount, (await db.savingsDeposits.toArray())[0]?.amount];
      }),
    )
    .toEqual([1000.5, 10.5]);
});

test('цель «42,2» и прогресс «10,5» — не 422 и не 105', async ({ page }) => {
  await openApp(page, '/goals');
  await page.getByRole('button', { name: 'Новая цель' }).click();
  await page.getByLabel('Название').fill('Полумарафон');
  await page.getByText('Числовой', { exact: true }).click();
  await typeIn(page.getByLabel('Целевое значение'), '42,2');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await page.getByText('Полумарафон').click();
  const progress = page.locator('input[inputmode="decimal"]');
  await typeIn(progress, '10,5');
  await progress.blur();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        const g = (await db.goals.toArray())[0];
        return [g?.targetValue, g?.currentValue];
      }),
    )
    .toEqual([42.2, 10.5]);
  await expect(progress).toHaveValue('10,5');
  // Минус и «10к» — не прочитано: прежнее значение остаётся, а не обнуляется.
  for (const raw of ['-5', '10к']) {
    await typeIn(progress, raw);
    await progress.blur();
    await expect(progress).toHaveValue('10,5');
  }
  expect(await page.evaluate(async () => (await (await import('/src/db/db.ts')).db.goals.toArray())[0]?.currentValue)).toBe(10.5);
});

test('занятие «1,5» часа — это полтора часа', async ({ page }) => {
  await openApp(page, '/more/learning');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByLabel('Название').fill('Книга');
  await page.getByText('В процессе', { exact: true }).last().click();
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await page.getByText('В процессе', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Записать занятие' }).click();
  await typeIn(page.getByLabel('Или своё время, часов'), '1,5');
  await expect(page.getByRole('button', { name: /^Записать 1\s*ч\s*30/ })).toBeVisible();
  // «1:30» становилось ста тридцатью часами: двоеточие выбрасывалось на вводе.
  await page.getByLabel('Или своё время, часов').fill('');
  await typeIn(page.getByLabel('Или своё время, часов'), '1:30');
  await expect(page.getByRole('button', { name: /^Записать 1\s*ч\s*30/ })).toBeVisible();
});

test('привычка: «8 500» — это 8500, а нечитаемое «2-3» отметку дня не стирает', async ({ page }) => {
  await openApp(page, '/more/habits');
  await page.evaluate(async () => {
    const { create } = await import('/src/db/repo.ts');
    const { db } = await import('/src/db/db.ts');
    await create(db.habits, {
      name: 'Шаги', emoji: '👟', color: '#ef4444', schedule: { type: 'daily' }, target: 10000, unit: 'шагов', goalId: null, archivedAt: null, sortOrder: 0,
    } as never);
  });
  const value = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.habitLogs.toArray()).filter((l) => !l.deletedAt).map((l) => l.value);
    });
  const open = () => page.getByRole('button', { name: 'Ввести значение' }).click();
  const save = page.getByRole('button', { name: 'Сохранить' });
  await open();
  await typeIn(page.getByLabel(/^Сколько сегодня/), '8 500');
  await save.click();
  await expect.poll(value).toEqual([8500]);
  await open();
  for (const raw of ['2-3', '-5', '8 тыс']) {
    await typeIn(page.getByLabel(/^Сколько сегодня/), raw);
    await expect(save, raw).toBeDisabled();
  }
  expect(await value()).toEqual([8500]);
});

test('«340 стр» в цели книги — 340 страниц, стёртое поле прогресс не срезает', async ({ page }) => {
  await openApp(page, '/more/learning');
  await page.evaluate(async () => {
    const { create } = await import('/src/db/repo.ts');
    const { db } = await import('/src/db/db.ts');
    await create(db.learningItems, {
      title: 'Детство', author: '', kind: 'book', status: 'inProgress', goalId: null, progressUnit: 'pages',
      progressTarget: 300, progressCurrent: 120, notes: '', dueDate: null, startedAt: null, finishedAt: null,
    } as never);
  });
  const saved = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const i = (await db.learningItems.toArray())[0];
      return [i.progressTarget, i.progressCurrent];
    });
  await page.getByText('Детство').click();
  const edit = async (value: string) => {
    await page.getByRole('button', { name: /Изменить|Редактировать/ }).first().click();
    await typeIn(page.getByLabel('Всего страниц'), value);
    await page.getByRole('button', { name: 'Сохранить' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  await edit('340 стр');
  expect(await saved()).toEqual([340, 120]);
  await edit('');
  expect(await saved()).toEqual([340, 120]);
  // «- 340 стр» становилось целью в одну страницу и срезало прогресс до единицы.
  await page.getByRole('button', { name: /Изменить|Редактировать/ }).first().click();
  for (const raw of ['- 340 стр', '340-350', '10к']) {
    await typeIn(page.getByLabel('Всего страниц'), raw);
    await expect(page.getByRole('button', { name: 'Сохранить' }), raw).toBeDisabled();
  }
  expect(await saved()).toEqual([340, 120]);
});
