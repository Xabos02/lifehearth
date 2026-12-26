import { test, expect, openApp } from './fixtures';

// Полоса дня на «Сегодня»: погода и закрытые привычки ячейками.
//
// Главное, что здесь проверяется, — полоса берёт на себя только СДЕЛАННОЕ:
// галочка привычки ставится одним тапом прямо с «Сегодня», и пока дело не
// сделано, список обязан оставаться развёрнутым. Силы сюда не сворачиваются:
// их строка стоит внизу экрана (today-block-order.spec.ts, energy.spec.ts).
//
// Про погоду: она в полосе может быть, а может не быть — запрос уходит в сеть,
// которой в тестах нет, но ответ прошлого запуска мог осесть в кэше. Поэтому
// проверяется ячейка привычек, а не полоса целиком.

test('привычки: список сворачивается только когда все закрыты', async ({ page }) => {
  await openApp(page, './');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.habits.bulkPut([
      { ...base('hb1'), name: 'Отжимания', emoji: '💪', color: '#57c07a', goalId: null, schedule: { type: 'daily', interval: 1 }, sortOrder: 1000, archivedAt: null },
      { ...base('hb2'), name: 'Дыхание', emoji: '🌬️', color: '#4a9de0', goalId: null, schedule: { type: 'daily', interval: 1 }, sortOrder: 2000, archivedAt: null },
    ] as never[]);
  });
  await page.goto('./');

  // Две привычки на сегодня — список развёрнут, галочки под рукой.
  await expect(page.getByText('Отжимания')).toBeVisible();
  await expect(page.getByText('Дыхание')).toBeVisible();

  // Закрываем одну: список ОСТАЁТСЯ — вторая ещё ждёт.
  const counter = page.getByRole('heading', { name: /Привычки/ });
  await page.getByText('Отжимания').click();
  // Ждём отметку по счётчику, а не по таймеру: клик по строке перерисовывает
  // список, и второй клик вслепую уходит мимо движущегося элемента.
  await expect(counter).toContainText('1/2');
  await expect(page.getByText('Дыхание')).toBeVisible();

  // Закрываем вторую: список ОСТАЁТСЯ на месте — галочку, поставленную по
  // ошибке, снимают там же, где поставили.
  await page.getByText('Дыхание').click();
  await expect(counter).toContainText('2/2');
  await expect(page.getByText('Отжимания')).toBeVisible();

  // Сворачивается со следующего открытия экрана.
  await page.reload();
  const band = page.getByLabel('Сегодня коротко');
  await expect(band).toContainText('Привычки');
  await expect(band).toContainText('2 из 2');
  await expect(page.getByText('Отжимания')).toHaveCount(0);

  // И разворачивается обратно по тапу.
  await band.getByRole('button', { name: 'Показать привычки' }).click();
  await expect(page.getByText('Отжимания')).toBeVisible();
});
