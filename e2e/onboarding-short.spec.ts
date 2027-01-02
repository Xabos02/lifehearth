import type { Page } from '@playwright/test';
import { test, expect, openApp } from './fixtures';

// Короткое знакомство: на iPhone первой идёт установка на экран «Домой», внутри
// установленного — два слайда и сразу первое дело (канва design/onboarding-short,
// вариант А).
//
// Настройки не засеваются: проверяется именно чистый первый запуск, как у
// человека, который только что получил ссылку. Устройство в конфиге — iPhone с
// Safari; его версии — подменой строки браузера, разбор всех её видов — в
// useInstallBanner.test.ts.
test.use({ locale: 'ru-RU' });

const safari = (v: string) =>
  `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v} Mobile/15E148 Safari/604.1`;

/** Приложение открыто значком с экрана «Домой». */
const installed = (page: Page) =>
  page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const pickGender = async (page: Page) => {
  await expect(heading(page, 'Ваш пол')).toBeVisible();
  await page.getByRole('radio', { name: 'Мужской' }).click();
  await button(page, 'Продолжить').click();
};
const tasks = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey, addDaysKey } = await import('/src/lib/dates.ts');
    const day = { [todayKey()]: 'сегодня', [addDaysKey(todayKey(), 1)]: 'завтра' };
    return (await db.tasks.toArray()).map((x) => [x.title, day[x.dueDate!] ?? x.dueDate, x.dueTime]);
  });

/** Мелкие и налезающие зоны касания и бледный текст на открытом экране, в обеих
 *  темах. Нормы — PROTOCOL §1.2 и §5.1. */
async function audit(page: Page, where: string): Promise<string[]> {
  const bad: string[] = [];
  for (const theme of ['dark', 'light']) {
    await page.evaluate((x) => document.documentElement.classList.toggle('light', x === 'light'), theme);
    await page.waitForTimeout(400); // цвета меняются с переходом
    bad.push(
      ...(await page.evaluate((at) => {
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
        const rgba = (css: string) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = css;
          ctx.fillRect(0, 0, 1, 1);
          return [...ctx.getImageData(0, 0, 1, 1).data];
        };
        const over = (f: number[], b: number[]) => [0, 1, 2].map((i) => (f[i] * f[3] + b[i] * (255 - f[3])) / 255);
        const lum = (c: number[]) =>
          c.slice(0, 3).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
        const bgOf = (el: Element | null): number[] => {
          if (!el) return [0, 0, 0];
          const c = rgba(getComputedStyle(el).backgroundColor);
          return c[3] === 255 ? c : over(c, bgOf(el.parentElement));
        };
        const out: string[] = [];
        // Верхний экран знакомства: остальные лежат под ним.
        const root = [...document.querySelectorAll('.fixed.inset-0')].filter((e) => e.querySelector('h2'))
          .sort((a, b) => (+getComputedStyle(b).zIndex || 0) - (+getComputedStyle(a).zIndex || 0))[0];
        for (const el of root.querySelectorAll('*')) {
          if (el.closest(':disabled') || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
          const bg = bgOf(el);
          const [a, b] = [lum(over(rgba(getComputedStyle(el).color), bg)), lum(bg)].sort((x, y) => y - x);
          const k = (a + 0.05) / (b + 0.05);
          if (k < 4.5) out.push(`${at}: «${el.textContent!.slice(0, 30)}» ${k.toFixed(2)}:1`);
        }
        const zones = [...root.querySelectorAll('button')].map((el) => ({ el, r: el.getBoundingClientRect() }));
        for (const { el, r } of zones) {
          if (r.width < 44 || r.height < 44) out.push(`${at}: «${el.textContent}» ${r.width}×${r.height}`);
          for (const o of zones)
            if (o.el !== el && r.left < o.r.right && o.r.left < r.right && r.top < o.r.bottom && o.r.top < r.bottom)
              out.push(`${at}: «${el.textContent}» налезает на «${o.el.textContent}»`);
        }
        return out;
      }, `${where} (${theme})`)),
    );
  }
  return bad;
}

test('Safari на iPhone: первой идёт установка, «Посмотреть так» пускает внутрь и запоминается', async ({ page }) => {
  await page.goto('/');
  await expect(heading(page, 'Поставьте на экран «Домой»')).toBeVisible();
  await button(page, 'Посмотреть так').click();
  await expect(heading(page, 'Ваш пол')).toBeVisible();
  // Перезагрузка посреди знакомства не возвращает к установке.
  await page.reload();
  await pickGender(page);
  await expect(heading(page, 'Всё в одном месте')).toBeVisible();
  await button(page, 'Далее').click();
  await expect(heading(page, 'Семья')).toBeVisible();
  // Первое дело здесь не спрашиваем: оно осталось бы в Safari.
  await button(page, 'Начать').click();
  await expect(heading(page, 'Что для вас важнее всего?')).toBeVisible();
});

test('установленное приложение: пол, два слайда — и первое дело на «Сегодня»', async ({ page }) => {
  await installed(page);
  await page.goto('/');
  // Экраны до первого дела: 3 вместо прежних 11.
  await pickGender(page);
  await expect(heading(page, 'Всё в одном месте')).toBeVisible();
  await expect(page.getByText('Шаг 1 из 2')).toBeVisible();
  expect(await audit(page, 'слайд 1')).toEqual([]);
  await button(page, 'Далее').click();
  await expect(heading(page, 'Семья')).toBeVisible();
  await button(page, 'Далее').click();

  await expect(heading(page, 'Запишите одно дело')).toBeVisible();
  const save = button(page, 'Записать');
  await expect(save).toBeDisabled();
  // «Назад» возвращает к слайду, а не в начало, и не стирает набранное.
  const field = page.getByRole('textbox', { name: 'Первое дело' });
  await field.fill('Полить цветы');
  await button(page, 'Назад').click();
  await expect(heading(page, 'Семья')).toBeVisible();
  await button(page, 'Далее').click();
  await expect(field).toHaveValue('Полить цветы');
  expect(await audit(page, 'первое дело')).toEqual([]);
  // Над клавиатурой iPhone (336 из 852) остаётся 516.
  const box = (await save.boundingBox())!;
  expect(box.y + box.height).toBeLessThan(500);
  // Двойное касание: дело одно, а второй тап не достаётся порядку разделов — на
  // этом месте встанет его «глаз» и спрятал бы раздел.
  await save.evaluate(async (b: HTMLElement) => {
    const r = b.getBoundingClientRect();
    b.click();
    b.click();
    await new Promise((done) => setTimeout(done, 250));
    document.elementFromPoint(r.right - 21, r.top + r.height / 2)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  // Дальше — порядок разделов и согласие, как раньше, и приложение с делом.
  await expect(heading(page, 'Что для вас важнее всего?')).toBeVisible();
  await expect(page.getByText('Последний шаг')).toHaveCount(0); // за ним ещё согласие
  await expect(page.getByText('Скрыто', { exact: true })).toHaveCount(0);
  await button(page, 'Готово').click();
  await button(page, 'Не сейчас').click();
  await expect(page.locator('[data-task-id]').getByText('Полить цветы')).toBeVisible();
  expect(await tasks(page)).toEqual([['Полить цветы', 'сегодня', null]]);
});

test('срок первого дела: кнопкой «Завтра» и словами', async ({ page }) => {
  await installed(page);
  await openApp(page, '/', { onboardingDone: null });
  const toTask = async () => {
    await button(page, 'Далее').click();
    await button(page, 'Далее').click();
  };
  await toTask();
  const field = page.getByRole('textbox', { name: 'Первое дело' });
  await field.fill('Полить цветы');
  await page.getByRole('radio', { name: 'Завтра' }).click();
  await button(page, 'Записать').click();
  await expect(heading(page, 'Запишите одно дело')).toHaveCount(0);
  expect(await tasks(page)).toEqual([['Полить цветы', 'завтра', null]]);

  const again = async () => {
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      await db.tasks.clear();
      await db.settings.update('app', { onboardingDone: null });
    });
    await toTask();
  };
  // Дописан только час — день по-прежнему решает кнопка.
  await again();
  await field.fill('Полить цветы');
  await page.getByRole('radio', { name: 'Завтра' }).click();
  await field.fill('Полить цветы в 10');
  await expect(page.getByText('завтра · в 10:00')).toBeVisible();
  await button(page, 'Записать').click();
  await expect(heading(page, 'Запишите одно дело')).toHaveCount(0);
  expect(await tasks(page)).toEqual([['Полить цветы', 'завтра', '10:00']]);
  // Час есть — напомнит само, как и из строки новой задачи.
  await page.getByRole('link', { name: 'Задачи' }).click();
  await expect(page.getByLabel('Напоминание включено')).toBeVisible();

  await again();
  await page.getByRole('radio', { name: 'Завтра' }).click();
  await field.fill('Полить цветы сегодня в 10');
  await expect(page.getByText('сегодня · в 10:00')).toBeVisible();
  // Срок назван словами — кнопки «Сегодня / Завтра» уступают место тому, что понято.
  await field.fill('Полить цветы завтра в 10');
  await expect(page.getByText('завтра · в 10:00')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Сегодня' })).toHaveCount(0);
  await field.press('Enter');
  await expect(heading(page, 'Запишите одно дело')).toHaveCount(0);
  expect(await tasks(page)).toEqual([['Полить цветы', 'завтра', '10:00']]);
});

test('«Пропустить»: со слайда — к первому делу, с него — дальше, дело не заводится', async ({ page }) => {
  await installed(page);
  await page.goto('/');
  await pickGender(page);
  await button(page, 'Пропустить').click();
  await expect(heading(page, 'Запишите одно дело')).toBeVisible();
  await button(page, 'Пропустить').click();
  await expect(heading(page, 'Что для вас важнее всего?')).toBeVisible();
  expect(await tasks(page)).toEqual([]);
});

test('«Обучение» из настроек: без установки, а с готовыми делами — и без первого дела', async ({ page }) => {
  await openApp(page, '/more/settings');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { create } = await import('/src/db/repo.ts');
    await create(db.tasks, {
      title: 'Своё дело', notes: '', projectId: null, goalId: null, priority: 0, dueDate: null, startDate: null,
      dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 0,
    });
  });
  await installed(page);
  for (const inSafari of [true, false]) {
    if (!inSafari) await page.goto('/more/settings'); // теперь открыто значком
    await page.getByRole('button', { name: /^Обучение/ }).click();
    await expect(heading(page, 'Всё в одном месте')).toBeVisible();
    await expect(heading(page, 'Поставьте на экран «Домой»')).toHaveCount(0);
    await button(page, 'Далее').click();
    await button(page, 'Начать').click();
    await expect(page.locator('.fixed.z-\\[80\\]')).toHaveCount(0);
  }
});

for (const [name, userAgent, steps, first] of [
  ['Safari 27', safari('27.0'), 4, 'Меню страницы слева от адреса'],
  ['Safari 26', safari('26.2'), 4, 'Три точки справа от адреса'],
  ['Safari 18', safari('18.6'), 3, 'Поделиться'],
] as const)
  test.describe(name, () => {
    test.use({ userAgent });
    test(`${name}: шаги начинаются с его кнопки`, async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('listitem')).toHaveCount(steps);
      await expect(page.getByRole('listitem').first()).toContainText(first);
      await expect(page.getByRole('listitem').last()).toContainText('Откройте LifeHearth новым значком');
      // С 26-й «На экран „Домой“» бывает спрятан: человек уже в Safari, и совет «откройте Safari» тут лишний.
      await expect(page.getByText('круглую кнопку со стрелкой вниз')).toHaveCount(steps === 4 ? 1 : 0);
      expect(await audit(page, name)).toEqual([]);
    });
  });

test.describe('другой браузер на iPhone', () => {
  test.use({
    userAgent: safari('26.0').replace('Version/26.0', 'CriOS/140.0.7339.39'),
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  test('просит открыть ссылку в Safari и копирует адрес', async ({ page, baseURL }) => {
    await page.goto('/');
    await expect(heading(page, 'Откройте ссылку в Safari')).toBeVisible();
    expect(await audit(page, 'не Safari')).toEqual([]);
    await button(page, 'Скопировать адрес').click();
    await expect(button(page, 'Скопировано')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(baseURL);
    await button(page, 'Посмотреть так').click();
    await expect(heading(page, 'Ваш пол')).toBeVisible();
  });
});

test.describe('не iPhone', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' });
  test('знакомство начинается сразу, и первое дело спрашивают', async ({ page }) => {
    await page.goto('/');
    await pickGender(page);
    await button(page, 'Далее').click();
    await button(page, 'Далее').click();
    await expect(heading(page, 'Запишите одно дело')).toBeVisible();
  });
});
