import { test, expect, openApp } from './fixtures';

// Задача 38: упражнения с подходами внутри вида, минуты и км по желанию,
// барабан дат со щелчком на каждом дне (канва design/sport-exercises, А/А).

test('шаблон из упражнений без минут: сохраняется, грузится в тренировку, в списке без «0 мин»', async ({ page }) => {
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await page.getByRole('button', { name: 'Из шаблона' }).click();
  await page.getByRole('button', { name: 'Новый шаблон' }).click();
  await page.getByPlaceholder('Например, «День ног»').fill('Утро');
  // Шаблон стартует с силовой и пустыми минутами — сохранять можно сразу.
  await page.getByRole('button', { name: 'Упражнение' }).last().click();
  await page.getByLabel('Название упражнения').last().fill('Отжимания');
  await page.getByLabel('Подходы').last().fill('3');
  await page.getByLabel('Повторы', { exact: true }).last().fill('15');
  // Пустая строка упражнения не сохраняется — это недописанная строка.
  await page.getByRole('button', { name: 'Упражнение' }).last().click();
  await page.getByRole('button', { name: 'Сохранить шаблон' }).click();

  const tpl = page.getByRole('button', { name: /^Утро/ });
  await expect(tpl).toContainText('Силовая');
  await expect(tpl).not.toContainText('мин');
  const stored = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.workoutTemplates.toArray())[0].items;
  });
  expect(stored).toEqual([
    {
      type: 'strength', customLabel: null, customColor: null, minutes: 0, distanceKm: null,
      exercises: [{ name: 'Отжимания', sets: 3, reps: 15 }],
    },
  ]);

  await tpl.click();
  // Упражнение из шаблона читается строкой (канва design/sport-templates, Б);
  // тап раскрывает её для правки.
  const line = page.getByTestId('exercise-row');
  await expect(line).toContainText('Отжимания');
  await expect(line).toContainText('3 × 15');
  await line.click();
  await expect(page.getByLabel('Название упражнения')).toHaveValue('Отжимания');
  // Сегодня сделал на подход больше — правка в тренировке, не в шаблоне.
  await page.getByLabel('Подходы').fill('4');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();

  const row = page.getByRole('button', { name: /^Силовая/ }).first();
  await expect(row).toContainText('Отжимания 4×15');
  await expect(row).not.toContainText('мин');
  // «За 30 дней по видам»: вид без времени — числом занятий, а не «0 мин».
  await expect(page.getByText('1 раз', { exact: true })).toBeVisible();

  // Следующая силовая подсказывает упражнение с прошлого раза.
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await page.getByRole('button', { name: 'Силовая', exact: true }).click();
  await page.getByRole('button', { name: 'Упражнение', exact: true }).click();
  await page.getByRole('button', { name: 'Отжимания', exact: true }).click();
  // 4, а не 3 из шаблона: подсказка берёт подходы с последней тренировки.
  await expect(page.getByTestId('exercise-row')).toContainText('4 × 15');
  await page.getByTestId('exercise-row').click();
  await expect(page.getByLabel('Подходы')).toHaveValue('4');
  await expect(page.getByLabel('Повторы', { exact: true })).toHaveValue('15');
});

// Влад, 21.12.2026: «спрятать все упражнения, которые можно добавить, в иконку
// „+ Упражнение“» (канва design/exercise-picker, Б).
for (const place of ['тренировка', 'шаблон'] as const) {
  test(`подсказки упражнений спрятаны за «+ Упражнение»: ${place}`, async ({ page }) => {
    await openApp(page, '/more/health');
    await page.evaluate(async () => {
      const { addWorkout } = await import('/src/features/health/workoutRepo.ts');
      const { todayKey } = await import('/src/lib/dates.ts');
      await addWorkout({
        date: todayKey(), type: 'strength', minutes: 0, distanceKm: null, effort: null, note: '', source: 'manual',
        groupId: null, customLabel: null, customColor: null,
        exercises: [{ name: 'Отжимания', sets: 4, reps: 15 }, { name: 'Планка', sets: 2, reps: 60, unit: 'sec' }],
      } as never);
    });
    await page.getByRole('button', { name: 'Отметить тренировку' }).click();
    if (place === 'шаблон') {
      await page.getByRole('button', { name: 'Из шаблона' }).click();
      await page.getByRole('button', { name: 'Новый шаблон' }).click();
    }
    // Прошлая была силовой — и форма, и шаблон открываются с силовой.
    const card = page.getByTestId('workout-kind').last();
    await expect(card.getByRole('button', { name: /^Вид: Силовая/ })).toBeVisible();
    const add = card.getByRole('button', { name: 'Упражнение', exact: true });
    const picker = page.locator('body > div.fixed.inset-0.z-50').filter({ has: page.getByRole('heading', { name: 'Добавить упражнение' }) });

    // Подсказки читаются из базы: до этого чипов не было бы и в прежней форме,
    // а «+ Упражнение» открыла бы пустую строку. Ждём те же таблицы и кадр.
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      await Promise.all([db.workouts.toArray(), db.workoutTemplates.toArray()]);
      await new Promise((r) => setTimeout(r, 200));
    });
    await expect(page.getByRole('button', { name: /Отжимания$|Планка$/ })).toHaveCount(0);
    await add.click();
    const rows = picker.locator('.divide-y button');
    await expect(rows).toHaveText(['Новое упражнение', 'Отжимания', 'Планка']);
    for (const row of await rows.all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    // Закрыли крестиком — ничего не добавилось.
    await picker.getByRole('button', { name: 'Закрыть' }).click();
    await expect(picker).toHaveCount(0);
    await expect(card.getByTestId('exercise-row')).toHaveCount(0);

    // Выбор добавляет упражнение с прошлыми подходами и убирает его из списка.
    await add.click();
    await picker.getByRole('button', { name: 'Отжимания' }).click();
    await expect(picker).toHaveCount(0);
    await expect(card.getByTestId('exercise-row')).toHaveText(/Отжимания.*4 × 15/);
    await add.click();
    await expect(rows).toHaveText(['Новое упражнение', 'Планка']);

    // Пустое — первой строкой: сразу с курсором в названии.
    await picker.getByRole('button', { name: 'Новое упражнение' }).click();
    await expect(picker).toHaveCount(0);
    await expect(page.getByLabel('Название упражнения')).toBeFocused();
  });
}

test('барабан дат: щелчок на каждом пройденном дне, выбор — когда лента встала', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-16T12:00:00'));
  // Подменный AudioContext считает щелчки: живой звук в headless не услышать.
  await page.addInitScript(() => {
    const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
    const node = () => ({ connect() {}, start() {}, stop() {}, buffer: null, type: '', frequency: param(), Q: param(), gain: param() });
    class FakeAudio {
      state = 'running';
      sampleRate = 44100;
      destination = {};
      get currentTime() { return performance.now() / 1000; }
      resume() { return Promise.resolve(); }
      createBuffer(_c: number, len: number) { return { getChannelData: () => new Float32Array(len) }; }
      createBufferSource() { (window as unknown as { __ticks: number }).__ticks++; return node(); }
      createBiquadFilter() { return node(); }
      createGain() { return node(); }
      createOscillator() { return node(); }
    }
    (window as unknown as { __ticks: number }).__ticks = 0;
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudio;
  });
  await openApp(page, '/more/health');
  const wheel = page.getByTestId('workout-week');
  await expect(wheel.locator('button').last()).toHaveAttribute('aria-pressed', 'true');

  // Три шага назад по одному дню — три щелчка.
  for (let i = 0; i < 3; i++) {
    await wheel.evaluate((el) => {
      el.scrollLeft -= 48;
    });
    await page.waitForTimeout(60);
  }
  expect(await page.evaluate(() => (window as unknown as { __ticks: number }).__ticks)).toBe(3);
  await expect(page.getByTestId('wheel-caption')).toContainText('Воскресенье, 13 сентября');
  // Выбор доезжает до списка дня после остановки ленты.
  await expect(page.getByRole('heading', { name: '13 сентября, воскресенье' })).toBeVisible();

  // Клавиатура: в порядке фокуса один выбранный день, стрелка листает на день.
  await expect(wheel.locator('button[tabindex="0"]')).toHaveCount(1);
  await wheel.locator('button[aria-pressed="true"]').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('heading', { name: '12 сентября, суббота' })).toBeVisible();
});

test('барабан дат: три стрелки подряд без пауз — три дня, ни одна не теряется', async ({ page }) => {
  // Следующий день считался от дня под полосой, а он меняется, только когда
  // лента проходит середину шага: быстрые нажатия целились в тот же день.
  await page.clock.setFixedTime(new Date('2026-09-16T12:00:00'));
  await openApp(page, '/more/health');
  const wheel = page.getByTestId('workout-week');
  await wheel.locator('button[aria-pressed="true"]').focus();
  // Каждое нажатие — своей задачей, как настоящие: три page.keyboard.press под
  // нагрузкой расходятся дольше, чем доезжает лента, и ошибка бы не проявилась.
  await page.evaluate(async () => {
    for (let i = 0; i < 3; i++) {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    }
  });
  await expect(page.getByTestId('wheel-caption')).toHaveText('Воскресенье, 13 сентября');
  await expect(page.getByRole('heading', { name: '13 сентября, воскресенье' })).toBeVisible();
});
