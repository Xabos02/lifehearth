import { test, expect, openApp, answerConfirm } from './fixtures';
import type { Page } from '@playwright/test';

// История замеров (telo-9): карточка открывает график и список, старый замер
// правится или удаляется из списка, у замера бывает цель, а показатель можно
// завести свой. Каждый тест — путь человека от карточки до результата.

const TODAY = '2026-12-27';

/** Вес раз в неделю весь год, от 90 до 78 кг, и опечатка месячной давности. */
async function seedYear(page: Page) {
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00`));
  await openApp(page, '/more/health');
  await page.evaluate(async (today) => {
    const { logMeasure } = await import('/src/features/health/measures.ts');
    const { addDaysKey } = await import('/src/lib/dates.ts');
    for (let week = 52; week >= 0; week--) await logMeasure('weight', addDaysKey(today, -week * 7), 78 + Math.round((week * 120) / 52) / 10);
    await logMeasure('weight', addDaysKey(today, -30), 178.9);
  }, TODAY);
  await page.getByRole('button', { name: 'Замеры' }).click();
}

const sheet = (page: Page) => page.getByRole('dialog').last();
const profileWeight = (page: Page) =>
  page.evaluate(async () => (await (await import('/src/db/db.ts')).db.settings.get('app'))?.profile?.weightKg);

test('вес за год: виден график с числами, весна читается касанием', async ({ page }) => {
  await seedYear(page);
  // Нажимается вся карточка, а не только название.
  await page.getByTestId('measure-weight').click({ position: { x: 60, y: 60 } });
  const chart = page.getByTestId('measure-chart');
  await expect(page.getByTestId('measure-point')).toContainText('78,0 кг');
  await expect(page.getByTestId('measure-point')).toContainText('Сегодня');
  await page.getByRole('button', { name: 'Год', exact: true }).click();
  await expect(chart.getByRole('img')).toHaveAttribute('aria-label', /^Вес: среднее .* · −12,0\sкг за это время · замеров: 54$/);

  // Треть года от левого края — конец апреля.
  const box = (await chart.boundingBox())!;
  await page.mouse.click(box.x + box.width / 3, box.y + 40);
  await expect(page.getByTestId('measure-point')).toContainText(/(апреля|мая)$/);
  await expect(page.getByTestId('measure-point')).toContainText('86,');

  // Прокрутка шторки начинается и с графика: выбранный день от неё не прыгает.
  const spring = await page.getByTestId('measure-point').textContent();
  await chart.dispatchEvent('pointerdown', { clientX: box.x + box.width - 1, clientY: box.y + 40 });
  await expect(page.getByTestId('measure-point')).toContainText('Сегодня');
  await chart.dispatchEvent('pointercancel');
  await expect(page.getByTestId('measure-point')).toHaveText(spring!);
});

test('опечатка месячной давности исправляется из списка, профиль остаётся на последнем весе', async ({ page }) => {
  await seedYear(page);
  await page.getByTestId('measure-weight').getByRole('button', { name: 'Вес', exact: true }).click();
  const list = page.getByTestId('measure-list');
  await list.getByRole('button', { name: /27 ноября/ }).click();
  await expect(sheet(page)).toContainText('27 ноября');
  const field = sheet(page).getByLabel('Вес, кг');
  await expect(field).toHaveValue('178,9');
  await field.fill('78,9');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  // Возвращает в тот же список, а не на вкладку.
  await expect(list.getByRole('button', { name: /27 ноября/ })).toContainText('78,9');
  expect(await profileWeight(page)).toBe(78);

  // А теперь удалить другой старый — и он пропадает из списка.
  await list.getByRole('button', { name: /20 декабря/ }).click();
  await sheet(page).getByRole('button', { name: 'Удалить замер за этот день' }).click();
  await answerConfirm(page, true);
  await expect(list.getByRole('button', { name: /20 декабря/ })).toHaveCount(0);
  expect(await profileWeight(page)).toBe(78);
});

test('список доходит до самых старых замеров', async ({ page }) => {
  await seedYear(page);
  await page.evaluate(async (today) => {
    const { logMeasure } = await import('/src/features/health/measures.ts');
    const { addDaysKey } = await import('/src/lib/dates.ts');
    for (let d = 1; d <= 20; d++) await logMeasure('weight', addDaysKey(today, -d), 78.1);
    await logMeasure('weight', '2024-03-01', 95);
  }, TODAY);
  await page.getByTestId('measure-weight').getByRole('button', { name: 'Вес', exact: true }).click();
  const list = page.getByTestId('measure-list');
  await expect(list.getByRole('button')).toHaveCount(60);
  await page.getByRole('button', { name: 'Показать ещё' }).click();
  await expect(list.getByRole('button').last()).toHaveText(/1\s+марта\s+2024/);
  await expect(page.getByRole('button', { name: 'Показать ещё' })).toHaveCount(0);
});

test('цель по весу: линия на графике и «до цели осталось» на карточке', async ({ page }) => {
  await seedYear(page);
  const card = page.getByTestId('measure-weight');
  await card.getByRole('button', { name: 'Вес', exact: true }).click();
  await expect(page.getByTestId('measure-goal-line')).toHaveCount(0);
  const goal = page.getByRole('button', { name: /^Цель/ });
  await goal.click();
  await sheet(page).getByLabel('Цель, кг').fill('75,6');
  // Направление подставлено по нынешнему весу, но видно и меняется.
  await expect(sheet(page).getByRole('button', { name: 'Не больше' })).toHaveAttribute('aria-pressed', 'true');
  // Крестик не выбрасывает набранное молча.
  await sheet(page).getByRole('button', { name: 'Закрыть' }).click();
  expect(await answerConfirm(page, false)).toContain('Закрыть без сохранения?');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(goal).toContainText('до цели осталось 2,4 кг');
  await expect(page.getByTestId('measure-goal-line')).toHaveCount(1);
  await sheet(page).getByRole('button', { name: 'Закрыть' }).click();
  await expect(card).toContainText('до цели осталось 2,4 кг');

  await card.getByRole('button', { name: '+ замер' }).click();
  // Записанное за день подставляется из базы: набирать раньше — попасть в середину.
  await expect(sheet(page).getByLabel('Вес, кг')).toHaveValue('78');
  await sheet(page).getByLabel('Вес, кг').fill('75,5');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(card).toContainText('цель достигнута');

  // «Сохранить» без правок ничего не меняет.
  await card.getByRole('button', { name: 'Вес', exact: true }).click();
  await goal.click();
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(goal).toContainText('цель достигнута');
  await goal.click();
  await sheet(page).getByRole('button', { name: 'Убрать цель' }).click();
  await expect(goal).toContainText('Поставить');
  await sheet(page).getByRole('button', { name: 'Закрыть' }).click();
  await expect(card).not.toContainText('цел');
});

test('цель «не меньше»: перевыполненная сегодня завтра не «достигнута» при недоборе', async ({ page }) => {
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00`));
  await openApp(page, '/more/health');
  await page.evaluate(async () => {
    const { logMeasure } = await import('/src/features/health/measures.ts');
    await logMeasure('sleep', '2026-12-27', 8.5);
  });
  await page.getByRole('button', { name: 'Замеры' }).click();
  const card = page.getByTestId('measure-sleep');
  await card.getByRole('button', { name: 'Сон', exact: true }).click();
  await page.getByRole('button', { name: /^Цель/ }).click();
  await sheet(page).getByLabel('Часы').fill('8');
  await expect(sheet(page).getByRole('button', { name: 'Не меньше' })).toHaveAttribute('aria-pressed', 'true');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(card).toContainText('цель достигнута');
  await page.getByTestId('measure-point').click();
  await expect(sheet(page).getByLabel('Минуты')).toHaveValue('30');
  await sheet(page).getByLabel('Часы').fill('6');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(card).toContainText('до цели осталось 1 ч 30 м');

  // Передумал — другая сторона, и открытая снова форма её помнит.
  await page.getByRole('button', { name: /^Цель/ }).click();
  await sheet(page).getByRole('button', { name: 'Не больше' }).click();
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(card).toContainText('цель достигнута');
  await page.getByRole('button', { name: /^Цель/ }).click();
  await expect(sheet(page).getByRole('button', { name: 'Не больше' })).toHaveAttribute('aria-pressed', 'true');
  // Новое число выбранную сторону не меняет.
  await sheet(page).getByLabel('Часы').fill('9');
  await expect(sheet(page).getByRole('button', { name: 'Не больше' })).toHaveAttribute('aria-pressed', 'true');
});

test('свой показатель: завести, записать, переименовать, удалить', async ({ page }) => {
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00`));
  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Замеры' }).click();
  const own = page.getByTestId('own-measures');
  await own.getByRole('button', { name: 'Добавить показатель' }).click();
  await expect(sheet(page).getByRole('button', { name: 'Сохранить' })).toBeDisabled();
  await sheet(page).getByLabel('Название').fill('Талия');
  await sheet(page).getByLabel('Единица, если есть').fill('см');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();

  // Замеров ещё нет — записать первый можно прямо из истории.
  await own.getByRole('button', { name: /^Талия/ }).click();
  await sheet(page).getByRole('button', { name: '+ замер' }).click();
  // Чего поле не понимает, то не записывается другим числом: 2,5, 530, 12080, 12.
  for (const odd of ['-2,5', '5:30', '120/80', '12 тыс']) {
    await sheet(page).getByLabel('Талия, см').fill(odd);
    await expect(sheet(page).getByRole('button', { name: 'Сохранить' }), odd).toBeDisabled();
  }
  await sheet(page).getByLabel('Талия, см').fill('82,5');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(own).toContainText(/82,5\s*см/);

  await expect(page.getByTestId('measure-point')).toContainText('82,5 см');
  await page.getByRole('button', { name: 'Название и единица' }).click();
  await sheet(page).getByLabel('Название').fill('Обхват талии');
  await sheet(page).getByRole('button', { name: 'Сохранить' }).click();
  await expect(sheet(page)).toHaveAttribute('aria-label', 'Обхват талии');
  await expect(page.getByTestId('measure-point')).toContainText('82,5 см');

  await page.getByRole('button', { name: 'Название и единица' }).click();
  await sheet(page).getByRole('button', { name: 'Удалить показатель' }).click();
  await answerConfirm(page, true);
  // Вместе с показателем закрывается и его история.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(own).not.toContainText('Обхват');
});

test('давление: в истории парой, день правится целиком', async ({ page }) => {
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00`));
  await openApp(page, '/more/health');
  await page.evaluate(async () => {
    const { logMeasure } = await import('/src/features/health/measures.ts');
    await logMeasure('bpSys', '2026-12-20', 130);
    await logMeasure('bpDia', '2026-12-20', 85);
    await logMeasure('bpSys', '2026-12-26', 120);
    await logMeasure('bpDia', '2026-12-26', 80);
    await logMeasure('bpSys', '2026-12-10', 125); // записано наполовину
  });
  await page.getByRole('button', { name: 'Замеры' }).click();
  await page.getByTestId('measure-bpSys').getByRole('button', { name: 'Давление', exact: true }).click();
  const list = page.getByTestId('measure-list');
  await expect(list.getByRole('button')).toHaveText([/Вчера120 \/ 80/, /20 декабря130 \/ 85/, /10 декабря125 \/ —/]);
  await list.getByRole('button', { name: /20 декабря/ }).click();
  await expect(sheet(page).getByLabel('Верхнее')).toHaveValue('130');
  await expect(sheet(page).getByLabel('Нижнее')).toHaveValue('85');
  await sheet(page).getByRole('button', { name: 'Удалить замер за этот день' }).click();
  await answerConfirm(page, true);
  await expect(list.getByRole('button')).toHaveCount(2);
});
