import type { Locator, Page } from '@playwright/test';
import { test, expect, openApp, seedFamilyChats } from './fixtures';

// Здесь уходящий слой нужен настоящий: остальные спеки его не видят (fixtures.ts).
test.use({ leaving: true });

// Системное «уменьшение движения» должно гасить анимации ВСЕ, включая те, что
// заданы инлайновым style: до атрибута style утилита motion-reduce: не
// дотягивается в принципе, а таких мест в приложении пять.
test.describe('уменьшение движения', () => {
  test('анимации и переходы выключены', async ({ page }) => {
    await openApp(page);
    // emulateMedia на странице, а не test.use({reducedMotion}) на контексте:
    // через use эмуляция до страницы не доезжала, и тест «проходил», ничего
    // не включив. Проверка ниже как раз для того, чтобы такое не повторилось.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    const slow = await page.evaluate(() => {
      const bad: string[] = [];
      for (const el of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(el);
        const ms = (v: string) =>
          v.split(',').map((x) => (x.includes('ms') ? parseFloat(x) : parseFloat(x) * 1000));
        for (const d of [...ms(cs.transitionDuration), ...ms(cs.animationDuration)]) {
          if (d > 1) {
            bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} = ${d}ms`);
            break;
          }
        }
      }
      return bad.slice(0, 5);
    });
    expect(slow).toEqual([]);
  });
});

test('при обычных настройках анимации на месте', async ({ page }) => {
  // Обратная проверка: если блок reduce случайно применится всем, интерфейс
  // станет дёрганым, а тест выше об этом не скажет — он и так зелёный.
  await openApp(page);
  const any = await page.evaluate(() =>
    [...document.querySelectorAll('body *')].some((el) => {
      const d = getComputedStyle(el).transitionDuration;
      return d.split(',').some((x) => (x.includes('ms') ? parseFloat(x) : parseFloat(x) * 1000) > 1);
    }),
  );
  expect(any).toBe(true);
});

test('фокус клавиатуры видно даже там, где обводка снята', async ({ page }) => {
  await openApp(page, '/more/focus');
  await page.waitForTimeout(400);
  const visible = await page.evaluate(() => {
    // Поле с outline-none: индикация фокуса обязана пробиться сквозь утилиту.
    const el = document.querySelector<HTMLElement>('input.outline-none, input[class*="outline-none"]');
    if (!el) return 'поле с outline-none не найдено';
    el.focus();
    if (!el.matches(':focus-visible')) return 'нет :focus-visible';
    // У текстовых полей обводку снимает index.css (она ложилась второй рамкой
    // поверх собственной подсветки поля), а фокус показывает кольцо —
    // box-shadow по форме поля. Годится любая из двух индикаций, лишь бы
    // фокус не пропадал бесследно.
    const cs = getComputedStyle(el);
    const outlined = parseFloat(cs.outlineWidth) > 0 && cs.outlineStyle !== 'none';
    const ringed = cs.boxShadow !== 'none' && cs.boxShadow !== '';
    return outlined || ringed ? 'видно' : `не видно: outline=${cs.outlineWidth}, shadow=${cs.boxShadow}`;
  });
  expect(visible).toBe('видно');
});

// ── Уход слоя и смена экрана (telo-13) ─────────────────────────────
//
// Вход анимировался, а выход был мгновенным: шторка пропадала рывком, даже
// когда её вели пальцем. Мерим не «есть ли анимация», а где слой стоит в каждом
// кадре: мигание — это кадр, в котором он не там, где был палец.

type Frame = { x: number; y: number; opacity: number; scroll: number; ms: number; easing: string };

/** Писать положение элемента каждый кадр, пока он есть в документе. */
async function record(page: Page, selector: string) {
  await page.evaluate((sel) => {
    const log: Frame[] = [];
    (window as unknown as { __frames: Frame[] }).__frames = log;
    const tick = () => {
      const el = document.querySelector(sel);
      if (el) {
        const r = el.getBoundingClientRect();
        let opacity = 1;
        let timing = { ms: 0, easing: '' };
        for (let n: Element | null = el; n; n = n.parentElement) {
          opacity *= Number(getComputedStyle(n).opacity);
          for (const a of n.getAnimations()) {
            const t = a.effect!.getTiming();
            if (Number(t.duration) > timing.ms) timing = { ms: Number(t.duration), easing: t.easing! };
          }
        }
        log.push({ x: r.left, y: r.top, opacity, scroll: el.scrollTop, ...timing });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, selector);
}
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);

/** Замедлить все анимации страницы: иначе нажатие в 200 мс ухода не попадает. */
async function slowMotion(page: Page, rate: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: rate });
}

const PANEL = '[class*="animate-sheet-up"]';
const title = (page: Page) => page.locator('textarea[placeholder="Название"]');

async function openTaskSheet(page: Page) {
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('button', { name: 'Новая задача', exact: true }).click();
  await expect(title(page)).toBeVisible();
  // Выбор «Что создать?» ещё уходит — ждём, пока останется одна форма.
  await expect(page.locator(PANEL)).toHaveCount(1);
  return page.locator(PANEL).evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((a) => a.finished));
    return el.getBoundingClientRect().top;
  });
}

/** Дождаться, пока всё доедет. */
const settled = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));

const rising = (ys: number[]) => ys.every((y, i) => i === 0 || y >= ys[i - 1] - 0.5);

test.describe('уход слоя', () => {
  test('шторка по крестику уезжает вниз, а не пропадает', async ({ page }) => {
    await openApp(page, '/tasks');
    const top = await openTaskSheet(page);
    await page.locator(PANEL).evaluate((el) => el.scrollTo(0, 60));
    await record(page, PANEL);
    await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await expect(title(page)).toHaveCount(0);

    const log = await frames(page);
    const ys = log.map((f) => f.y);
    expect(rising(ys), `панель дёрнулась вверх: ${ys}`).toBe(true);
    expect(log.map((f) => f.scroll).filter((y) => y !== 60), 'форма перемоталась на ходу').toEqual([]);
    expect(Math.max(...log.map((f) => f.ms)), 'уходит дольше 200 мс').toBeLessThanOrEqual(200);
    const height = page.viewportSize()!.height;
    expect(ys.at(-1), 'панель пропала, не уехав').toBeGreaterThan(top + (height - top) * 0.6);
  });

  test('смахнутая шторка уходит с того места, где её отпустили', async ({ page }) => {
    await openApp(page, '/tasks');
    const top = await openTaskSheet(page);
    const grip = (await page.locator(PANEL).locator('.cursor-grab').boundingBox())!;
    const at = { x: grip.x + 40, y: grip.y + grip.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x, at.y + 180, { steps: 10 });
    await record(page, PANEL);
    await page.mouse.up();
    await expect(title(page)).toHaveCount(0);

    const ys = (await frames(page)).map((f) => f.y);
    // 12px — порог жеста: панель стоит на пути пальца за его вычетом.
    expect(ys[0]).toBeGreaterThanOrEqual(top + 168 - 1);
    expect(rising(ys), `панель прыгнула назад: ${ys}`).toBe(true);
    expect(ys.at(-1)).toBeGreaterThan(top + 168 + 60);
  });

  test('уходящая шторка не держит ни касаний, ни данных, ни диктора', async ({ page }) => {
    await openApp(page, '/tasks');
    await openTaskSheet(page);
    await title(page).fill('Купить хлеб');
    await slowMotion(page, 0.02);
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();

    // Панель ещё едет (на такой скорости — десять секунд), а запись уже есть.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { db } = await import('/src/db/db.ts');
          return (await db.tasks.toArray()).filter((t) => t.title === 'Купить хлеб').length;
        }),
      )
      .toBe(1);
    await expect(page.locator(PANEL), 'проверка пустая: панель уже ушла').toHaveCount(1);

    // Касание по тому же месту экрана достаётся тому, что под ней.
    await page.getByRole('button', { name: 'Добавить', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Что создать?' })).toBeVisible();
    // Нажатие в Playwright ждёт, пока кнопку перестанут загораживать: дождись оно
    // ухода панели — тест был бы зелёным и с глухой кнопкой.
    await expect(page.locator('[data-leaving]'), 'касание прошло, только когда панель ушла').toHaveCount(1);
  });

  test('второй тап по «Сохранить» уходящей шторки ничего не записывает', async ({ page }) => {
    // Замок от двойного тапа у форм снимается вместе с закрытием: прими панель
    // нажатие на ходу — занятие записалось бы дважды.
    await openApp(page, '/tasks');
    await openTaskSheet(page);
    await title(page).fill('Купить хлеб');
    await slowMotion(page, 0.02);
    const save = page.getByRole('button', { name: 'Сохранить', exact: true });
    const box = (await save.boundingBox())!;
    const at = [box.x + 40, box.y + box.height / 2] as const;
    await page.mouse.click(...at);
    await expect(page.locator('[data-leaving]')).toHaveCount(1);
    // Кнопка ещё на экране почти там же — и всё-таки нажать её уже нельзя.
    const under = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-leaving]') ?? null, at);
    expect(under).toBeNull();
    await page.mouse.click(...at);
    await page.locator(PANEL).getByText('Сохранить', { exact: true }).evaluate((b) => (b.closest('button') as HTMLElement).click());
    await page.waitForTimeout(300);
    expect(
      await page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        return (await db.tasks.toArray()).filter((t) => t.title === 'Купить хлеб').length;
      }),
    ).toBe(1);
  });

  test('Escape, пока верхняя шторка уходит, закрывает нижнюю', async ({ page }) => {
    await openApp(page, '/more/health');
    await page.getByRole('button', { name: 'Отметить тренировку' }).click();
    await page.getByRole('button', { name: 'Из шаблона' }).click();
    await expect(page.getByRole('dialog', { name: 'Шаблоны тренировок' })).toBeVisible();
    await slowMotion(page, 0.02);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Шаблоны тренировок' })).toHaveCount(0);
    await expect(page.locator(PANEL), 'проверка пустая: верхняя уже ушла').toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('боковая шторка уходит влево', async ({ page }) => {
    await openApp(page, '/notes');
    await page.getByRole('button', { name: 'Папки', exact: true }).click();
    const drawer = page.locator('[class*="animate-drawer-in"]');
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await record(page, '[class*="animate-drawer-in"]');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    const log = await frames(page);
    expect(log.at(-1)!.x).toBeLessThan(-150);
    expect(new Set(log.map((f) => f.y)).size, 'поехала и вниз').toBe(1);
  });

  test('шторка открывается и закрывается двадцать раз подряд', async ({ page }) => {
    test.slow();
    await openApp(page, '/tasks');
    for (let i = 0; i < 20; i++) {
      await page.getByRole('button', { name: 'Добавить', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Что создать?' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    // Ни забытых слоёв, ни забытого запрета прокрутки.
    await expect(page.locator(PANEL)).toHaveCount(0);
    expect(await page.evaluate(() => document.querySelector<HTMLElement>('[data-app-scroll]')!.style.overflowY)).toBe('');
    await openTaskSheet(page);
  });

  test('при «Уменьшении движения» шторка гаснет на месте', async ({ page }) => {
    await openApp(page, '/tasks');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const top = await openTaskSheet(page);
    await record(page, PANEL);
    await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await expect(title(page)).toHaveCount(0);

    const log = await frames(page);
    expect(log.map((f) => f.y).filter((y) => Math.abs(y - top) > 0.5)).toEqual([]);
    expect(log.at(-1)!.opacity, 'пропала сразу, а не погасла').toBeLessThan(0.5);
  });

  test('при «Уменьшении движения» смахнутая шторка гаснет там, где её отпустили', async ({ page }) => {
    // «Шаблоны» закрываются не сразу, а спросив себя о несохранённом: к уходу
    // панель уже получала исходное место и прыгала наверх.
    await openApp(page, '/more/health');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: 'Отметить тренировку' }).click();
    await page.getByRole('button', { name: 'Из шаблона' }).click();
    const sheet = page.getByRole('dialog', { name: 'Шаблоны тренировок' });
    await expect(sheet.getByText('Шаблонов пока нет.')).toBeVisible(); // список приходит из базы и двигает шапку
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const grip = (await sheet.locator('.cursor-grab').boundingBox())!;
    const at = { x: grip.x + 40, y: grip.y + grip.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x, at.y + 132, { steps: 10 });
    await sheet.evaluate((el) => el.setAttribute('data-thrown', ''));
    await record(page, '[data-thrown]');
    await page.mouse.up();
    await expect(page.locator('[data-thrown]')).toHaveCount(0);

    const log = await frames(page);
    expect(log.at(-1)!.opacity, 'пропала сразу, а не погасла').toBeLessThan(0.5);
    const ys = log.map((f) => f.y);
    expect(Math.max(...ys) - Math.min(...ys), `панель сдвинулась: ${ys}`).toBeLessThan(1);
  });

  /** Довести открытую шторку пальцем до самого низа экрана: панели остаются
   *  считаные пиксели, и брошенная, она уходит куда быстрее затемнения. */
  async function dragDown(page: Page, sheet: Locator) {
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const grip = (await sheet.locator('.cursor-grab').boundingBox())!;
    const at = { x: grip.x + 40, y: grip.y + grip.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x, page.viewportSize()!.height - 4, { steps: 4 });
  }

  test('после броска затемнение догорает, а панель не возвращается', async ({ page }) => {
    await openApp(page, '/tasks');
    for (const part of ['[class*="bg-black/60"]', PANEL]) {
      await page.getByRole('button', { name: 'Добавить', exact: true }).click();
      await dragDown(page, page.getByRole('dialog', { name: 'Что создать?' }));
      await record(page, part);
      await page.mouse.up();
      await expect(page.locator(PANEL)).toHaveCount(0);
      const log = await frames(page);
      if (part === PANEL) {
        expect(Math.max(...log.map((f) => f.ms)), 'бросок не в счёт: панель ушла обычным ходом').toBeLessThan(150);
        expect(rising(log.map((f) => f.y)), `панель вернулась: ${log.map((f) => f.y)}`).toBe(true);
      } else expect(log.at(-1)!.opacity).toBeLessThan(0.15);
    }
  });

  test('остывший бросок не в счёт: палец постоял или форма успела спросить', async ({ page }) => {
    await openApp(page, '/tasks');
    await page.getByRole('button', { name: 'Добавить', exact: true }).click();
    await dragDown(page, page.getByRole('dialog', { name: 'Что создать?' }));
    await page.waitForTimeout(150);
    await record(page, PANEL);
    await page.mouse.up();
    await expect(page.locator(PANEL)).toHaveCount(0);
    expect(Math.max(...(await frames(page)).map((f) => f.ms))).toBe(200);

    await openTaskSheet(page);
    await title(page).fill('Купить хлеб');
    await dragDown(page, page.locator(PANEL));
    await page.mouse.up();
    const yes = page.getByRole('button', { name: 'Закрыть без сохранения', exact: true });
    await expect(yes).toBeVisible();
    await page.waitForTimeout(300); // панель вернулась наверх, а бросок устарел
    await record(page, PANEL);
    await yes.click();
    await expect(title(page)).toHaveCount(0);
    expect((await frames(page)).at(-1)!.easing).toBe('cubic-bezier(0.32, 0.72, 0.3, 1)');
  });

  test('всплывающая строка уходит вниз', async ({ page }) => {
    await openApp(page, '/tasks');
    await openTaskSheet(page);
    await title(page).fill('Купить хлеб');
    await page.locator(PANEL).getByRole('button', { name: /^Ещё/ }).last().click();
    await page.getByRole('button', { name: 'Скопировать название' }).click();
    const toast = page.getByRole('status').getByText('Скопировано');
    await expect(toast).toBeVisible();
    await record(page, '[role="status"] > div');
    await expect(toast).toHaveCount(0);

    const log = await frames(page);
    expect(rising(log.map((f) => f.y))).toBe(true);
    expect(log.at(-1)!.y).toBeGreaterThan(log[0].y + 20);
    expect(log.at(-1)!.opacity).toBeLessThan(0.5);
  });
});

test.describe('смена экрана', () => {
  const HEADING = '#app-scroll h1';

  /** «Здоровье» в первые строки «Ещё» не входит — список раскрываем. */
  async function openHome(page: Page) {
    await openApp(page, '/home');
    const more = page.getByRole('button', { name: /Показать ещё/ });
    while (await more.isVisible().catch(() => false)) await more.click();
    await expect(page.getByRole('link', { name: /Здоровье/ })).toBeVisible();
  }

  /** Где стоял заголовок нового экрана в каждом кадре, пока он вставал на место. */
  async function headingPath(page: Page, name: string | RegExp, go: () => Promise<void>) {
    await record(page, HEADING);
    const before = (await frames(page)).length;
    await go();
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
    await settled(page);
    const rest = (await page.locator(HEADING).boundingBox())!.x;
    return (await frames(page)).slice(before).map((f) => Math.round(f.x - rest));
  }

  test('вглубь — справа, назад — слева, вкладка — без проезда', async ({ page }) => {
    await openHome(page);
    const deeper = await headingPath(page, 'Здоровье', () => page.getByRole('link', { name: /Здоровье/ }).click());
    expect(Math.max(...deeper), `${deeper}`).toBeGreaterThan(8);
    expect(Math.max(...(await frames(page)).map((f) => f.ms)), 'едет дольше 200 мс').toBe(200);

    const back = await headingPath(page, 'Ещё', () => page.getByRole('link', { name: 'Назад: Ещё' }).click());
    expect(Math.min(...back), `${back}`).toBeLessThan(-8);

    const tab = await headingPath(page, 'Задачи', () => page.locator('nav [data-tab="tasks"]').click());
    expect(tab.filter((x) => x !== 0)).toEqual([]);

    // Системное «назад» анимирует сам Safari — второго проезда быть не должно.
    const system = await headingPath(page, 'Ещё', () => page.evaluate(() => history.back()));
    expect(system.filter((x) => x !== 0)).toEqual([]);
  });

  test('наверх не стрелкой — тоже слева', async ({ page }) => {
    await openApp(page, '/share?title=Рецепт');
    const up = await headingPath(page, /^Сегодня/, () => page.getByRole('button', { name: 'Закрыть', exact: true }).click());
    expect(Math.min(...up), `${up}`).toBeLessThan(-8);

    // И подменой адреса: материал удалили — открылся список.
    await openApp(page, '/more/learning');
    const item = (deletedAt: string | null) =>
      page.evaluate(async (deletedAt) => {
        const { db } = await import('/src/db/db.ts');
        const at = new Date().toISOString();
        await db.learningItems.put({
          id: 'l', createdAt: at, updatedAt: at, deletedAt, title: 'Повесть', author: '', kind: 'book', status: 'inProgress',
          goalId: null, progressUnit: 'pages', progressTarget: 100, progressCurrent: 0, notes: '', startedAt: null, finishedAt: null,
        } as never);
      }, deletedAt);
    await item(null);
    await page.getByText('Повесть', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Повесть', level: 1 })).toBeVisible();
    await settled(page);
    const list = await headingPath(page, 'Обучение', () => item(new Date().toISOString()));
    expect(Math.min(...list), `${list}`).toBeLessThan(-8);

    // Но не когда на мёртвый адрес привело системное «назад» — его уже проиграл Safari.
    await item(null);
    await page.getByText('Повесть', { exact: true }).click();
    await page.getByRole('link', { name: /^Назад/ }).click();
    await expect(page.getByRole('heading', { name: 'Обучение', level: 1 })).toBeVisible();
    await item(new Date().toISOString());
    await settled(page);
    const dead = await headingPath(page, 'Обучение', async () => {
      await page.evaluate(() => history.back());
      await page.waitForFunction(() => history.state.idx === 2 && location.pathname === '/more/learning');
      await page.waitForTimeout(100);
    });
    expect(dead.filter((x) => x !== 0)).toEqual([]);
  });

  test('пуш о чате, которого больше нет: список не дёргается в другую сторону', async ({ page }) => {
    await openApp(page, '/home');
    await seedFamilyChats(page);
    await page.locator('nav').getByRole('link', { name: 'Семья' }).click();
    await expect(page.getByText('Наши').first()).toBeVisible();
    const path = await headingPath(page, 'Семья', async () => {
      await page.evaluate(() =>
        navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-url', url: '/more/family?g=gone' } })),
      );
      await page.waitForFunction(() => location.search === '' && history.state.idx === 2);
      await page.waitForTimeout(100);
    });
    expect(Math.max(...path), 'проверка пустая: перехода не было').toBeGreaterThan(8);
    expect(Math.min(...path), `${path}`).toBeGreaterThanOrEqual(0);
  });

  test('первое сохранение новой заметки экран не двигает', async ({ page }) => {
    // Адрес меняется под тем же экраном, посреди набора.
    await openApp(page, '/notes');
    await page.getByRole('button', { name: 'Добавить', exact: true }).click();
    await page.locator('.note-editor').click();
    await settled(page);
    await page.evaluate(() => {
      const moved: string[] = [];
      (window as unknown as { __moved: string[] }).__moved = moved;
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...a: Parameters<typeof animate>) {
        moved.push(JSON.stringify(a[0]));
        return animate.apply(this, a);
      };
    });
    await page.keyboard.type('Список дел');
    await expect(page).toHaveURL(/\/notes\/(?!new)[^/]+$/);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as unknown as { __moved: string[] }).__moved)).toEqual([]);
  });

  test('кнопка «+» на переходе стоит, даже если лента прокручивается', async ({ page }) => {
    // Прибитое внутри едущего экрана считает края от него и уезжает с лентой:
    // открытое из поиска место прокручивало список, и «+» пропадал с экрана.
    await openHome(page);
    await page.evaluate(() => {
      const at: { heading: number; plus: number }[] = [];
      (window as unknown as { __plus: typeof at }).__plus = at;
      const tick = () => {
        const plus = document.querySelector('[aria-label="Отметить тренировку"]');
        const heading = document.querySelector('#app-scroll h1');
        if (plus && heading) {
          at.push({ heading: heading.getBoundingClientRect().left, plus: plus.getBoundingClientRect().top });
          document.getElementById('app-scroll')!.scrollTop = 40;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.setViewportSize({ width: 393, height: 420 }); // чтобы ленте было куда листаться
    await page.getByRole('link', { name: /Здоровье/ }).click();
    await expect(page.getByRole('button', { name: 'Отметить тренировку' })).toBeVisible();
    await settled(page);
    await page.waitForTimeout(100);
    const log = await page.evaluate(() => (window as unknown as { __plus: { heading: number; plus: number }[] }).__plus);
    expect(await page.evaluate(() => document.getElementById('app-scroll')!.scrollTop), 'лента не листалась').toBeGreaterThan(0);
    expect(Math.max(...log.map((f) => f.heading)), 'экран не ехал').toBeGreaterThan(log.at(-1)!.heading + 1);
    const ys = log.map((f) => f.plus);
    expect(Math.max(...ys) - Math.min(...ys), `«+» ездил: ${ys}`).toBeLessThan(1);
  });

  test('чат ИИ въезжает как все: каркас вбок не уводит', async ({ page }) => {
    // scrollIntoView при открытии крутил всех предков, а экран в этот миг сдвинут.
    await openHome(page);
    await page.evaluate(() => {
      const log: number[] = [];
      (window as unknown as { __left: number[] }).__left = log;
      const sc = document.getElementById('app-scroll')!;
      const tick = () => {
        log.push(sc.scrollLeft);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const path = await headingPath(page, 'Новый чат', () => page.getByRole('link', { name: /^ИИ/ }).click());
    expect(Math.max(...path), 'экран не ехал').toBeGreaterThan(8);
    expect(Math.max(...(await page.evaluate(() => (window as unknown as { __left: number[] }).__left)))).toBe(0);
  });

  test('системное «назад» с открытой шторкой: она уходит вместе с экраном', async ({ page }) => {
    await openHome(page);
    await page.locator('nav [data-tab="tasks"]').click();
    await openTaskSheet(page);
    await page.evaluate((sel) => {
      const seen: string[] = [];
      (window as unknown as { __seen: string[] }).__seen = seen;
      const tick = () => {
        if (location.pathname === '/home' && document.querySelector(sel)) seen.push('шторка поверх прежнего экрана');
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      history.back();
    }, PANEL);
    await expect(page.getByRole('heading', { name: 'Ещё', level: 1 })).toBeVisible();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)).toEqual([]);
  });

  test('при «Уменьшении движения» экран не едет', async ({ page }) => {
    await openHome(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const path = await headingPath(page, 'Здоровье', () => page.getByRole('link', { name: /Здоровье/ }).click());
    expect(path.filter((x) => x !== 0)).toEqual([]);
  });
});

test('ИИ: «К последнему сообщению» при «Уменьшении движения» не едет', async ({ page }) => {
  await openApp(page, '/more/ai');
  await expect(page.getByPlaceholder('Сообщение…')).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const chat = (await db.llmChats.toArray())[0];
    const now = new Date().toISOString();
    await db.llmMessages.bulkPut(
      Array.from({ length: 40 }, (_, i) => ({
        id: `m${i}`, createdAt: now, updatedAt: now, deletedAt: null,
        chatId: chat.id, role: i % 2 ? 'assistant' : 'user', content: `Реплика ${i}`,
        model: null, tokensIn: null, tokensOut: null, costRub: null, status: 'done', error: null,
      })) as never[],
    );
  });
  const feed = page.locator('main .overflow-y-auto').first();
  const down = page.getByRole('button', { name: 'К последнему сообщению' });
  const distance = () => feed.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  const AT_BOTTOM = 20; // лента кончается отступом 16px под последней репликой
  /** Сколько осталось до низа сразу после нажатия — в том же кадре. */
  const press = async () => {
    await feed.evaluate((el) => el.scrollTo({ top: 0 }));
    await expect(down).toBeVisible();
    return down.evaluate((b: HTMLButtonElement) => {
      b.click();
      const el = document.querySelector('main .overflow-y-auto')!;
      return el.scrollHeight - el.clientHeight - el.scrollTop;
    });
  };

  // Самопроверка: без настройки прокрутка плавная — в том же кадре она ещё наверху.
  expect(await press()).toBeGreaterThan(100);
  await expect.poll(distance).toBeLessThan(AT_BOTTOM);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await press()).toBeLessThan(AT_BOTTOM);
});
