import { test, expect, openApp, openFamilyCard, seedFamilyChats, seedReminder, openFoldersDrawer, seedMeasures, openNoteFolder, folderRow, seedLiveWorkout, seedPast, TRAINING_A_ITEMS } from './fixtures';
import type { Page } from '@playwright/test';

// Зона касания меньше 44×44 — самый частый дефект мобильной вёрстки и
// отдельный пункт в HIG. Считаем не по размеру самой кнопки: в приложении
// есть HIT_SLOP_44 — невидимый псевдоэлемент, который расширяет зону, не
// раздувая вид. Поэтому меряем ::after вместе с кнопкой.

const SCREENS = ['/', '/tasks', '/notes', '/calendar', '/goals', '/home',
  '/more/finance', '/more/habits', '/more/cycle', '/more/settings',
  // Аудит нашёл здесь кнопки 21×21 и 37×37 — экраны просто не были в списке.
  '/more/ai', '/more/focus', '/more/learning', '/more/energy', '/more/places',
  '/more/health', '/stats', '/stats/week',
  '/home/profile', '/share'];

/** Дождаться, пока открытые шторки доедут.
 *
 *  Пока шторка выезжает, её сдвиг дробный, и браузер отдаёт края кнопок с
 *  точностью float32: сегменты приоритета в семейной задаче высотой ровно 44
 *  на 82-м, 87-м и 91-м мс въезда мерились как 43.99997, и проверка 44×44
 *  падала на них (перепроверка 12.10 — 1 прогон из 10). Приём тот же, что
 *  settledTop в sheet-drag.spec: ждём конца анимаций самой панели. */
async function sheetsAtRest(page: Page) {
  await page.evaluate(async () => {
    await Promise.all([...document.querySelectorAll('[class*="animate-sheet-up"]')]
      .flatMap((el) => el.getAnimations())
      .map((a) => a.finished));
  });
}

/** rootSel — как у overlapsOn: берётся последний подходящий контейнер. Нужен,
 *  когда шторка открыта поверх другой и мерить надо только верхнюю. */
async function small(page: Page, rootSel = 'body'): Promise<string[]> {
  await sheetsAtRest(page);
  return page.evaluate((rootSel) => {
    const bad: string[] = [];
    const root = [...document.querySelectorAll(rootSel)].at(-1)!;
    for (const el of root.querySelectorAll('button, a[href], [role="button"], select')) {
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.opacity === '0' || cs.pointerEvents === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      let w = r.width;
      let h = r.height;
      // HIT_SLOP_44 живёт на ::after с отрицательными отступами — computed
      // размеры псевдоэлемента дают реальную зону.
      const a = getComputedStyle(el, '::after');
      if (a.content !== 'none' && a.position === 'absolute') {
        const pw = parseFloat(a.width);
        const ph = parseFloat(a.height);
        if (Number.isFinite(pw) && pw > w) w = pw;
        if (Number.isFinite(ph) && ph > h) h = ph;
      }
      if (w < 44 || h < 44) {
        const label = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30);
        bad.push(`«${label}» ${Math.round(w)}×${Math.round(h)} [${(el.getAttribute('class') || '').slice(0, 50)}]`);
      }
    }
    return bad;
  }, rootSel);
}

/** Насыпать экранам содержимого.
 *
 *  Аудит ходил по адресам с ПУСТОЙ базой — и не видел ни строки задачи, ни
 *  заголовка проекта, ни карандаша подпроекта: на пустом экране их просто нет.
 *  Сторож смотрел на пустые состояния и был доволен. Поэтому мелкие кнопки в
 *  самом нагруженном разделе приложения дожили до ручного разбора. */
async function seedForAudit(page: Page) {
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    const task = (id: string, title: string, projectId: string | null, extra = {}) => ({
      ...base(id), title, notes: '', projectId, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null,
      completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1000, ...extra,
    });
    const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    await db.projects.bulkPut([
      { ...base('a1'), name: 'Бизнес', color: '#5b7cfa', emoji: '💼', sortOrder: 1000, archivedAt: null, parentId: null },
      { ...base('a2'), name: 'Поставщики', color: '#f59e0b', emoji: '📦', sortOrder: 1000, archivedAt: null, parentId: 'a1' },
    ] as never[]);
    await db.tasks.bulkPut([
      task('at1', 'Позвонить поставщику', 'a1'),
      // Просроченная: у неё появляется кнопка «пропустить», которой нет у обычной.
      task('at2', 'Отправить документы', 'a1', { dueDate: yesterday }),
      task('at3', 'Сверить остатки', 'a2'),
      task('at4', 'Задача без проекта', null),
      task('at5', 'Уже сделано', 'a1', { completedAt: now }),
      // Спящие задачи ручного повтора: ↻ у строки и «Запустить все» у
      // заголовков проекта, подпроекта и «Без проекта».
      task('at6', 'Генеральная уборка', 'a1', { recurrence: { type: 'manual' }, completedAt: now }),
      task('at7', 'Помыть машину', 'a2', { recurrence: { type: 'manual' }, completedAt: now }),
      task('at8', 'Полить цветы', null, { recurrence: { type: 'manual' }, completedAt: now }),
    ] as never[]);
    await db.goals.bulkPut([
      { ...base('ag1'), title: 'Закончить обучение', description: '', targetDate: null, status: 'active', metric: null, sortOrder: 0 },
    ] as never[]);
    await db.notes.bulkPut([
      { ...base('an1'), title: 'Заметка', content: '<div>Заметка</div>', tags: [], pinned: false, folderId: null },
    ] as never[]);
    // Ответ ИИ с карточкой «Изменения в данных»: строки-ссылки, «Отменить»,
    // «Оставить»/«Удалить» у предложенного удаления (20.11.2026).
    await db.llmChats.put({ ...base('ac1'), title: 'Чат', model: 'm', systemPrompt: '', lastMessageAt: now, dataTools: true } as never);
    await db.llmMessages.put({
      ...base('am1'), chatId: 'ac1', role: 'assistant', content: 'Готово.', model: 'm', tokensIn: 1, tokensOut: 1,
      costRub: 0, status: 'done', error: null, finishReason: 'stop',
      actions: [
        { op: 'create', kind: 'task', ids: ['at4'], title: 'Задача без проекта', state: 'done' },
        { op: 'create', kind: 'note', ids: ['an1'], title: 'Заметка', state: 'undone' },
        { op: 'delete', kind: 'task', ids: ['at1'], title: 'Позвонить поставщику', state: 'pending' },
      ],
    } as never);
  });
}

test('зона касания не меньше 44×44', async ({ page }) => {
  await openApp(page);
  await seedForAudit(page);
  const bad = new Set<string>();
  for (const path of SCREENS) {
    await page.evaluate((p) => {
      history.pushState({}, '', p);
      dispatchEvent(new PopStateEvent('popstate'));
    }, path);
    await page.waitForTimeout(400);
    for (const b of await small(page)) bad.add(`${path}: ${b}`);
  }
  expect([...bad], `мелких зон: ${bad.size}`).toEqual([]);
});

test('расширение зоны касания не сдвигает кнопки', async ({ page }) => {
  // HIT_SLOP_44 несёт relative — а Tailwind решает конфликт двух position не
  // по порядку в атрибуте class, а по порядку правил в CSS. На элементе,
  // который уже absolute, relative побеждал, и кнопка уезжала из своего угла
  // в поток. Так крестик на карточке «Защитите свои данные» переехал от
  // правого верхнего угла к заголовку — тест на 44×44 этого не видел, зона-то
  // стала правильной.
  await openApp(page);
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll('button, a[href]')) {
      const cs = getComputedStyle(el);
      const after = getComputedStyle(el, '::after');
      const hasSlop = after.content !== 'none' && after.position === 'absolute'
        && parseFloat(after.width) >= 40;
      if (!hasSlop) continue;
      // У элемента с расширенной зоной position обязан остаться тем, что
      // задумал автор: relative допустим, static — нет (значит его сбросили),
      // absolute/fixed — значит автор позиционировал сам и relative не пришёл.
      if (cs.position === 'static') {
        out.push(`${el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 20)}: position static`);
      }
      // Кнопка с классом absolute обязана остаться absolute.
      // Утилиту ищем как отдельный класс, а не подстрокой: сам хит-слоп несёт
      // after:absolute, и наивный поиск по слову объявлял нарушением каждую
      // кнопку с расширенной зоной.
      const classes = (el.getAttribute('class') || '').split(/\s+/);
      const cls = classes.join(' ');
      void cls;
      if (classes.includes('absolute') && cs.position !== 'absolute') {
        out.push(`${el.getAttribute('aria-label') || '?'}: класс absolute, а position ${cs.position}`);
      }
      if (classes.includes('fixed') && cs.position !== 'fixed') {
        out.push(`${el.getAttribute('aria-label') || '?'}: класс fixed, а position ${cs.position}`);
      }
    }
    return out;
  });
  expect(bad).toEqual([]);
});

// Зоны касания соседних кнопок не должны налезать друг на друга.
//
// 44×44 — только половина требования. Кнопка шириной 36px с расширенной до 44
// зоной выходит на 4px за свои края в каждую сторону; поставь такие в ряд с
// зазором 4px — и зоны сомкнутся. Палец, целящийся в одну, попадает в соседнюю,
// причём внешне всё выглядит просторно: перекрываются невидимые части.
//
// Так лупа «Искать в переписке» отбирала нажатия у кнопки звонка. Звонок —
// не та кнопка, которую прощают за случайное нажатие: он поднимает трезвон у
// человека на том конце.
test('семейный чат: зоны касания не меньше 44 и не налезают друг на друга', async ({ page }) => {
  await openApp(page, '/more/family');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    const ts = new Date().toISOString();
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 1, lastReadSeq: 1, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key },
    } as never);
    await db.familyMembers.bulkPut([
      { id: 'me', familyId: 'f1', seq: 1, displayName: 'Влад', color: '#5b7cfa', joinedAt: ts, leftAt: null, removedAt: null },
      { id: 'p1', familyId: 'f1', seq: 2, displayName: 'Отец', color: '#10b981', joinedAt: ts, leftAt: null, removedAt: null },
    ] as never[]);
  });
  await page.goto('/more/family?g=f1');
  await expect(page.getByRole('button', { name: 'Искать в переписке' })).toBeVisible();

  const overlaps = await overlapsOn(page);
  expect(overlaps).toEqual([]);

  // Экран семьи не входит в список аудита 44×44 выше — тот ходит по адресам
  // без семьи, а без неё шапка чата не рисуется вовсе.
  expect(await small(page), 'мелкие зоны в семейном чате').toEqual([]);
});

test('напоминания на «Сегодня»: «+» и карандаш не заходят на соседей', async ({ page }) => {
  await openApp(page, '/');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = { createdAt: now, updatedAt: now, deletedAt: null, sortOrder: 1000 };
    await db.reminderSections.put({ ...base, id: 's1', title: 'Правила', collapsed: false } as never);
    await db.reminderItems.put({ ...base, id: 'r1', sectionId: 's1', text: 'Пить воду' } as never);
  });
  await expect(page.getByRole('button', { name: 'Пить воду' })).toBeVisible();

  expect(await overlapsOn(page)).toEqual([]);
  expect(await small(page), 'мелкие зоны в напоминаниях').toEqual([]);
});

/** Пары кнопок, чьи зоны касания налезают друг на друга, на текущем экране.
 *
 *  rootSel — где искать: по умолчанию #root, но шиты рисуются порталом в
 *  body, и для них передаётся контейнер шторки (берётся последний
 *  подходящий — верхняя из открытых). */
async function overlapsOn(page: Page, rootSel = '#root'): Promise<string[]> {
  await sheetsAtRest(page);
  return page.evaluate((rootSel) => {
    /** Реальная зона касания: сама кнопка плюс расширяющий ::after. */
    const hitRect = (el: Element) => {
      const r = el.getBoundingClientRect();
      const a = getComputedStyle(el, '::after');
      let w = r.width;
      let h = r.height;
      if (a.content !== 'none' && a.position === 'absolute') {
        const pw = parseFloat(a.width);
        const ph = parseFloat(a.height);
        if (Number.isFinite(pw) && pw > w) w = pw;
        if (Number.isFinite(ph) && ph > h) h = ph;
      }
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      return { left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2 };
    };
    const root = [...document.querySelectorAll(rootSel)].at(-1)!;
    // Шторку меряем в покое — прокрученной к началу, как она открывается.
    // Шапка с «Закрыть» липкая: стоит панели уехать, и под шапкой оказываются
    // ряды содержимого. Шапка их закрывает (своего z-index у рядов нет),
    // пальцу они недоступны, а по координатам их зоны лежат на зоне крестика.
    // Уводит панель сам Playwright: после неудачных попыток клика («not
    // stable» — шторка ещё едет) следующая, уже на устойчивой шторке, делает
    // scrollIntoView с выравниванием по кругу низ → центр → верх, даже если
    // кнопка и так видна. Две неудачи — центр, и под нагрузкой тест падал с
    // «Закрыть» и «Гири» налезают на 11×44px (11.10, 3 из 3), а на коде
    // после e3d2bd7 — с «Закрыть» и «Убрать» на 32×13px (12.10). Проверку
    // это не ослабляет, пока в шторке нет других липких элементов: соседи в
    // потоке едут вместе, прокрутка меняет только положение шапки над
    // содержимым — а его здесь и проверяем, в покое.
    const panel = root.querySelector<HTMLElement>('[class*="animate-sheet-up"]');
    const scrolled = panel?.scrollTop ?? 0;
    if (panel) panel.scrollTop = 0;
    const btns = [...root.querySelectorAll('button, a[href]')].filter((el) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.visibility !== 'hidden' && cs.pointerEvents !== 'none' && r.width > 0 && r.height > 0;
    });
    const bad: string[] = [];
    for (let i = 0; i < btns.length; i++) {
      for (let j = i + 1; j < btns.length; j++) {
        const a = btns[i];
        const b = btns[j];
        // Плавающие элементы лежат ПОВЕРХ списка по замыслу: кнопка «+» и
        // таб-бар прибиты к экрану, а не стоят в потоке. Их перекрытие с
        // содержимым — вопрос компоновки («лента должна кончаться выше
        // кнопки»), а не промаха пальцем, и меряется оно не здесь.
        const floating = (el: Element) => {
          const pos = getComputedStyle(el).position;
          return pos === 'fixed' || pos === 'sticky';
        };
        if (floating(btns[i]) || floating(btns[j])) continue;
        // Липкий подвал шторки (форма задачи, макет Abacus 03) — так же поверх
        // ленты: ряды под ним он закрывает. Его кнопки сравниваем только между
        // собой. Узнаём по липкому предку, прибитому к низу: шапка прибита к
        // верху, и её крестик по-прежнему сравнивается со всем содержимым.
        const footerOf = (el: Element) => {
          for (let cur = el.parentElement; cur && cur !== root; cur = cur.parentElement) {
            const cs = getComputedStyle(cur);
            if (cs.position === 'sticky' && cs.bottom !== 'auto') return cur;
          }
          return null;
        };
        if (footerOf(a) !== footerOf(b)) continue;
        // И только соседей ВНУТРИ одной прокручиваемой области. Зона нижней
        // видимой строки списка вылезает за его край и формально накрывает
        // таб-бар — но там она обрезана и пальцу недоступна: это артефакт
        // замера, а не промах.
        const scrollerOf = (el: Element | null): Element | null => {
          let cur = el?.parentElement ?? null;
          while (cur) {
            const oy = getComputedStyle(cur).overflowY;
            if (oy === 'auto' || oy === 'scroll') return cur;
            cur = cur.parentElement;
          }
          return null;
        };
        if (scrollerOf(btns[i]) !== scrollerOf(btns[j])) continue;
        // Вложенные друг в друга — законный случай (кнопка внутри кликабельной
        // карточки), меряем только соседей.
        if (a.contains(b) || b.contains(a)) continue;
        // Бейдж на своём хозяине — тоже: крестик «удалить фото» сидит на углу
        // миниатюры-кнопки по замыслу, и его зона лежит на ней так же, как
        // сам крестик. Узнаём по паре «общий родитель + один из двух absolute»;
        // с СОСЕДНЕЙ миниатюрой такой бейдж по-прежнему сравнивается.
        const badge = (el: Element) => getComputedStyle(el).position === 'absolute';
        if (a.parentElement === b.parentElement && (badge(a) || badge(b))) continue;
        const ra = hitRect(a);
        const rb = hitRect(b);
        const dx = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const dy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        // Не «> 0», а от полупикселя. Кружки цвета стоят с шагом ровно 44 —
        // зоны соседей касаются краями. Пока шторка выезжает, её сдвиг
        // дробный, браузер отдаёт координаты с точностью float32, и край
        // одного ряда оказывается на 0,00003px ниже края другого: тест видел
        // «налезают на 44×0px» (деплой 1.39.0 25.09). Пальцу такой зазор не
        // заметен, в отчёте он и печатался как 0.
        if (dx >= 0.5 && dy >= 0.5) {
          const name = (el: Element) =>
            (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24);
          bad.push(`«${name(a)}» и «${name(b)}» налезают на ${Math.round(dx)}×${Math.round(dy)}px`);
        }
      }
    }
    // Вернуть, как было: замер не должен двигать экран под следующими шагами.
    if (panel) panel.scrollTop = scrolled;
    return bad;
  }, rootSel);
}

test('раздел «Задачи»: зоны касания не налезают друг на друга', async ({ page }) => {
  // Заголовкам, «Выполненным» и кнопкам добавления подняли высоту до нормы —
  // а рядом с заголовком стоит карандаш. Здесь и проверяется, что от лечения
  // одного не заболело другое: невидимые зоны не должны перекрываться.
  await openApp(page, '/tasks');
  await seedForAudit(page);
  await page.goto('/tasks');
  await expect(page.getByText('Позвонить поставщику')).toBeVisible();

  // Исключений больше нет. Было одно: у просроченной задачи «пропустить»
  // стояло СЛЕВА от чекбокса, в двенадцати пикселях, при зонах по 44 — и
  // считалось неизбежным, потому что развести их на левом краю телефона
  // негде. Кнопка уехала вправо, и вопрос снялся вместе с другой бедой того же
  // расположения — сдвигом левого края списка. С 21.12.2026 справа от неё
  // стоит «Скопировать текст задачи»: центры через 44, зоны край в край.
  expect(await overlapsOn(page)).toEqual([]);

  // У свёрнутого проекта от карточки остаётся нижняя строка (задача 76): «+»
  // и карандаш шапки встают прямо над «Добавить задачу» и «Подпроект».
  await page.locator('[data-drop-key="a1"]').getByRole('button', { name: /Бизнес/ }).first().click();
  await expect(page.getByText('Позвонить поставщику')).toHaveCount(0);
  await expect(page.locator('[data-drop-key="a2"]')).toHaveCount(0);
  // Клик докручивает ленту к «Бизнесу» (над ним теперь «Без проекта»), и
  // верх списка уходит под липкую шапку экрана: пальцу он там недоступен, а
  // по координатам ложится на «Заморозить задачи». Меряем ленту в начале —
  // как шторки в overlapsOn.
  await page.evaluate(() => { document.getElementById('app-scroll')!.scrollTop = 0; });
  expect(await overlapsOn(page)).toEqual([]);
});

test('просроченная задача не ломает левый край списка', async ({ page }) => {
  // «Пропустить» стояло первым в строке и сдвигало вправо всё остальное на
  // 32px: у просроченной задачи чекбокс оказывался не на одной вертикали с
  // соседними, и ровный край списка ломался ровно там, где взгляд и так
  // тревожно останавливается.
  await openApp(page, '/tasks');
  await seedForAudit(page);
  await page.goto('/tasks');
  await expect(page.getByText('Отправить документы', { exact: true })).toBeVisible();

  // Сравниваем внутри ОДНОЙ секции: задача в подпроекте отступает вместе со
  // своей папкой, и это законно — сдвиг уровня, а не поломка края.
  const bySection = await page.evaluate(() => {
    const groups: Record<string, { title: string; left: number }[]> = {};
    for (const row of document.querySelectorAll('[data-task-id]')) {
      const section = row.closest('[data-drop-key]');
      const key = section?.getAttribute('data-drop-key') ?? 'нет секции';
      const el = row.querySelector('button');
      if (!el) continue;
      (groups[key] ??= []).push({
        title: row.querySelector('p')?.textContent?.trim() ?? '',
        left: Math.round(el.getBoundingClientRect().left),
      });
    }
    return groups;
  });

  const broken = Object.entries(bySection)
    .filter(([, rows]) => new Set(rows.map((r) => r.left)).size > 1)
    .map(([key, rows]) => `${key}: ${JSON.stringify(rows)}`);
  expect(broken, 'внутри секции чекбоксы стоят на разной вертикали').toEqual([]);
  // Страховка от пустого замера: секция с просроченной задачей обязана быть.
  expect(Object.values(bySection).flat().length).toBeGreaterThan(2);
});

/** Контейнер открытой шторки (Sheet рисуется порталом в body, вне #root). */
const SHEET = 'body > div.fixed.inset-0.z-50';

const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// Экраны и шиты, которых аудит по адресам не видит: корзина и «Заморожено»
// без записей пусты, шиты открываются тапом, редактор заметки живёт по адресу
// с id. Каждое место здесь — из сквозного прогона: кнопки 22–36px и ряды, где
// зоны соседей налезали друг на друга (три IconButton в шапке при gap-1
// стояли центрами в 32px).
test('шиты и экраны с содержимым: зоны не меньше 44 и не налезают', async ({ page }) => {
  await openApp(page, '/tasks');
  await seedForAudit(page);
  await page.evaluate(async (png) => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.tasks.update('at3', { frozenAt: now });
    await db.tasks.update('at1', {
      photos: [png, png],
      checklist: [
        { id: 'c1', text: 'Первый пункт', done: false },
        { id: 'c2', text: 'Второй пункт', done: true },
      ],
    });
    await db.tasks.update('at5', { deletedAt: now });
    await db.notes.put({
      id: 'an2', createdAt: now, updatedAt: now, deletedAt: now,
      title: 'Удалённая', content: '<div>Удалённая</div>', tags: [], pinned: false, folderId: null,
    } as never);
    await db.placeItems.put({
      id: 'ap1', createdAt: now, updatedAt: now, deletedAt: null,
      title: 'Кафе на углу', kind: 'food', description: '', source: '',
      location: 'Тверская, 1', link: 'example.com', photo: png, tags: [], status: 'want', sortOrder: 0,
    } as never);
  }, PNG_1PX);

  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };

  // «Заморожено» и шит задачи с фото, чеклистом и формой нового проекта.
  await page.goto('/tasks');
  await expect(page.getByText('Заморожено')).toBeVisible();
  await check('задачи с заморозкой');
  await page.getByText('Позвонить поставщику', { exact: true }).click();
  // «Временная» и копирование — под рядом «Ещё», новый проект — пунктом списка
  // проектов (макет Abacus 03). Раскрыт и составной ряд повторения: сегменты и
  // дни недели.
  await expect(page.getByRole('button', { name: 'Удалить фото' }).first()).toBeVisible();
  await page.getByRole('button', { name: /^Ещё/ }).last().click();
  await expect(page.getByRole('switch', { name: 'Временная' })).toBeVisible();
  await page.getByLabel('Проект', { exact: true }).selectOption({ label: '+ Новый проект' });
  await expect(page.getByRole('radiogroup', { name: 'Цвет' }).getByRole('radio').first()).toBeVisible();
  await page.getByRole('button', { name: /^Повторение/ }).click();
  await page.getByRole('button', { name: 'Неделя', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Пн', exact: true })).toBeVisible();
  await check('шит задачи', SHEET);

  await page.goto('/more/trash');
  await expect(page.getByRole('button', { name: 'Удалить навсегда' }).first()).toBeVisible();
  await check('корзина');

  await page.goto('/more/places');
  await expect(page.getByText('Открыть ссылку')).toBeVisible();
  await check('места');
  await page.getByText('Кафе на углу', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Удалить фото' })).toBeVisible();
  await check('шит места', SHEET);

  // Ряды цветов: выбранный кружок увеличивался вместе со своей зоной.
  await page.goto('/more/finance');
  await page.getByRole('button', { name: /^(Цель накопления|Новая цель)$/ }).click();
  await expect(page.getByRole('radiogroup', { name: 'Цвет' }).getByRole('radio').first()).toBeVisible();
  await check('шит цели накопления', SHEET);

  await page.goto('/notes/an1');
  await expect(page.getByRole('button', { name: 'Готово' })).toBeVisible();
  await check('редактор заметки');
  await page.goto('/notes');
  await page.getByRole('button', { name: 'Ещё', exact: true }).click();
  await page.getByRole('button', { name: 'Выбрать заметки' }).click();
  await expect(page.getByRole('button', { name: 'Готово' })).toBeVisible();
  await check('заметки, режим выбора');

  await page.goto('/more/ai');
  await expect(page.getByRole('button', { name: 'Новый чат' })).toBeVisible();
  await check('ИИ');

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// «Выбрать заметки», «Новая папка» и «Изменить папку» — в шторке «⋯» шапки
// (design/notes-header): в шапке им не хватало места под имя папки. Отдельным
// тестом, а не шагом длинного сценария выше: тот и так идёт ~20 с при лимите 30.
test('заметки: шторка «⋯» и режим выбора на 320px — не меньше 44 и не налезают', async ({ page }) => {
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };
  await page.setViewportSize({ width: 320, height: 660 });
  await openApp(page, '/notes');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.noteFolders.put({ id: 'tf1', name: 'Документы и счета', emoji: '🏠', color: '#5b7cfa', parentId: null, sortOrder: 1000, createdAt: ts, updatedAt: ts, deletedAt: null } as never);
    await db.notes.put({ id: 'tn1', createdAt: ts, updatedAt: ts, deletedAt: null, title: 'Счёт за свет', content: '<p>Счёт за свет</p>', tags: [], pinned: false, folderId: 'tf1' } as never);
  });
  await page.goto('/notes');
  // Три полоски слева от заголовка (шторка папок) и «⋯» справа.
  await check('шапка «Заметок»');
  await openFoldersDrawer(page);
  await check('шторка папок', SHEET);
  await folderRow(page, 'Документы и счета').click();
  await page.getByRole('button', { name: 'Ещё', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Изменить папку' })).toBeVisible();
  await check('меню «⋯» папки', SHEET);
  // На 320px заголовок «Выбрано: N» спорит с «Все» и «Готово» за ширину —
  // кнопки не должны сжиматься и сходиться центрами ближе 44px.
  await page.getByRole('button', { name: 'Выбрать заметки' }).click();
  await expect(page.getByRole('button', { name: 'Готово' })).toBeVisible();
  await check('режим выбора в папке');
  await page.getByRole('button', { name: 'Выбрать все' }).click();
  await expect(page.getByRole('button', { name: 'Снять все' })).toBeVisible();
  await check('режим выбора, всё отмечено');

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// Текстовые кнопки во всю ширину — «Отмена» под «Исключить», «Переместить
// папку» и «Удалить папку» в шторке папки, «Отмена» на «Куда перенести?».
// При py-2 в них было 41.5px: не 38, как по text-sm, — на <button> кегль не
// работает (`font: inherit` вне слоёв в index.css), кнопка берёт 17px родителя.
// HIT_SLOP_44 тут не годится: его квадрат 44×44 стоит по центру, а у края
// широкой кнопки высота осталась бы 41.5. Все открываются только действием.
test('текстовые кнопки шторок исключения и папки: не меньше 44 и не налезают', async ({ page }) => {
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };

  await openApp(page, '/more/family');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    const ts = new Date().toISOString();
    // ownerSecret — иначе кнопки исключения нет вовсе (её видит только создатель).
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key }, ownerSecret: 's',
    } as never);
    await db.familyMembers.bulkPut([
      { id: 'me', familyId: 'f1', seq: 1, displayName: 'Влад', color: '#5b7cfa', joinedAt: ts, leftAt: null, removedAt: null },
      { id: 'p1', familyId: 'f1', seq: 2, displayName: 'Отец', color: '#10b981', joinedAt: ts, leftAt: null, removedAt: null },
    ] as never[]);
  });
  await page.goto('/more/family?g=f1');
  await openFamilyCard(page);
  await page.getByRole('button', { name: 'Исключить Отец' }).click();
  await expect(page.locator(SHEET).getByRole('button', { name: 'Исключить', exact: true })).toBeEnabled();
  // Только верхняя шторка: под ней карточка группы, у неё свой тест.
  await check('шторка исключения', SHEET);

  await page.goto('/notes');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.noteFolders.put({ id: 'nf1', name: 'Быт', emoji: '🏠', color: '#5b7cfa', parentId: null, sortOrder: 1000, createdAt: ts, updatedAt: ts, deletedAt: null } as never);
  });
  await openNoteFolder(page, 'Быт');
  await page.getByRole('button', { name: 'Ещё', exact: true }).click();
  await page.getByRole('button', { name: 'Изменить папку' }).click();
  await expect(page.getByRole('button', { name: 'Удалить папку' })).toBeVisible();
  await check('шторка папки', SHEET);
  await page.getByRole('button', { name: 'Переместить папку' }).click();
  await expect(page.getByRole('heading', { name: 'Куда перенести?' })).toBeVisible();
  await check('куда перенести');

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// Свой симптом и «Не считать этот цикл» живут в шторках, а длинное имя без
// пробелов на 320px могло вытолкнуть чип за край вместе с его зоной.
test('женские дни: свой симптом и шторка цикла на 320px — не меньше 44 и не налезают', async ({ page }) => {
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
    const wide = await page.evaluate((sel) => {
      const el = [...document.querySelectorAll(sel)].pop();
      return el ? [...el.querySelectorAll('button, button *')].filter((b) => b.getBoundingClientRect().right > innerWidth - 16).length : 0;
    }, root ?? '#root');
    if (wide) bad.push(`${where}: вылезло за поле справа — ${wide}`);
  };
  await page.setViewportSize({ width: 320, height: 660 });
  await page.clock.setFixedTime(new Date('2026-07-25T12:00:00'));
  await openApp(page, '/more/cycle');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const repo = await import('/src/lib/cycle/cycleRepo.ts');
    const ts = new Date().toISOString();
    await repo.addCustomSymptom('Ш'.repeat(40));
    await repo.addCustomSymptom('Звон в ушах');
    await db.cycleDays.bulkPut(['2026-06-12', '2026-07-10'].map((date) => ({
      date, bleeding: 'medium' as const, isBleedingDay: 1 as const, symptomKeys: [], createdAt: ts, updatedAt: ts, source: 'user' as const,
    })));
    await repo.rebuildCycles();
  });
  await page.getByRole('button', { name: 'Отметить сегодня', exact: true }).click();
  await check('отметки дня', SHEET);
  await page.getByRole('button', { name: '+ Свой симптом', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Добавить', exact: true })).toBeVisible();
  await check('поле своего симптома', SHEET);

  await page.goto('/more/cycle/settings');
  await expect(page.getByRole('button', { name: 'Звон в ушах', exact: true })).toBeVisible();
  await check('настройки раздела');
  await page.getByRole('button', { name: 'Звон в ушах', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Убрать симптом', exact: true })).toBeVisible();
  await check('шторка симптома', SHEET);

  await page.goto('/more/cycle/year');
  await expect(page.getByTestId('year-cycle')).toBeVisible();
  await check('обзор года');
  await page.getByTestId('year-cycle').click();
  await expect(page.getByRole('button', { name: 'Не считать этот цикл', exact: true })).toBeVisible();
  await check('шторка цикла', SHEET);

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// Места из работы 20.09, которых аудит не видел: шторки спорта открываются
// тапом, форма семейной задачи живёт внутри группы, экран приоритета — только
// до первой отметки. Сверка 24.09 нашла тут кнопки 28–32px без расширения и
// стрелки «Поднять»/«Опустить», где зона нижней лежала поверх верхней: тап по
// «Поднять» опускал раздел.
test('шторки спорта, семейная задача, экран приоритета: зоны не меньше 44 и не налезают', async ({ page }) => {
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };

  await openApp(page, '/more/health');
  await page.getByRole('button', { name: 'Отметить тренировку' }).click();
  await page.getByRole('button', { name: 'Добавить ещё вид' }).click();
  await expect(page.getByRole('button', { name: 'Убрать' }).first()).toBeVisible();
  await check('новая тренировка', SHEET);
  await page.getByRole('button', { name: 'Из шаблона' }).click();
  await page.getByRole('button', { name: 'Новый шаблон' }).click();
  await page.getByRole('button', { name: 'Другой вид тренировки' }).click();
  await expect(page.getByRole('button', { name: 'Убрать' }).last()).toBeVisible();
  // Строка упражнения (задача 38): поля подходов и повторов вплотную к «×»;
  // «Подробнее» раскрыто — единицы, вес и отдых тоже в замере.
  await page.getByRole('button', { name: 'Упражнение' }).last().click();
  await expect(page.getByRole('button', { name: 'Убрать упражнение' })).toBeVisible();
  await page.getByRole('button', { name: /^Подробнее/ }).click();
  await expect(page.getByLabel('Вес')).toBeVisible();
  await check('новый шаблон', SHEET);

  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    const ts = new Date().toISOString();
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key },
    } as never);
    await db.familyMembers.bulkPut([
      { id: 'me', familyId: 'f1', seq: 1, displayName: 'Влад', color: '#5b7cfa', joinedAt: ts, leftAt: null, removedAt: null },
      { id: 'p1', familyId: 'f1', seq: 2, displayName: 'Отец', color: '#10b981', joinedAt: ts, leftAt: null, removedAt: null },
    ] as never[]);
  });
  await page.goto('/more/family?g=f1&t=tasks');
  await page.getByRole('button', { name: 'Новая задача' }).click();
  await expect(page.getByRole('radio', { name: 'Без цвета' })).toBeVisible();
  await check('семейная задача', SHEET);

  await openApp(page, '/', { sectionsPriorityDone: null });
  await expect(page.getByText('Что для вас важнее всего?')).toBeVisible();
  // Только сам экран: он лежит поверх «Главной», и её строки под ним с
  // кнопкой «Готово» формально пересекаются, но пальцу недоступны.
  await check('экран приоритета', 'div[class*="z-[82]"]');

  // Окно согласия (задача 34): коротко, подробно, у обновившегося — две
  // кнопки друг под другом; настройки и семья на паузе.
  await openApp(page, '/', { consentAt: null });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    await db.sync.put({
      id: 'config', accountId: 'acc', authToken: 'tok', key: await generateKey(), enabled: true,
      lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
    } as never);
  });
  await page.goto('/');
  const consent = page.getByRole('dialog', { name: 'Что уходит с телефона' });
  await expect(consent.getByText('Сейчас у вас включено')).toBeVisible();
  await check('окно согласия', 'div[class*="z-[84]"]');
  await consent.getByRole('button', { name: 'Подробно, по каждой функции' }).click();
  await check('окно согласия, подробно', 'div[class*="z-[84]"]');
  await consent.getByRole('button', { name: 'Коротко' }).click();
  await consent.getByRole('button', { name: 'Не принимать — поставить на паузу' }).click();
  await expect(consent).toBeHidden();
  await page.goto('/more/settings');
  await expect(page.getByText('Внешнее на паузе')).toBeVisible();
  await check('настройки на паузе');
  await page.goto('/more/family');
  await expect(page.getByRole('button', { name: 'Прочитать и принять' })).toBeVisible();
  await check('семья на паузе');

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// Форма задачи с вложениями (канва design/task-attach, Б): крестики миниатюр
// стоят под рядом тегов, под ними — плашка файла и кнопки «Фото», «Файл».
// Тегов — на два ряда: нижний ближе всего к крестикам.
test('форма задачи с фото и файлом: зоны не меньше 44 и не налезают', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures', 'task-notes-tricks'] });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await db.tasks.put({
      ...base('t1'), title: 'Купить смеситель', notes: '', projectId: null, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null, checklist: [],
      recurrence: null, tags: ['магазин', 'ремонт', 'кухня', 'срочно'], sortOrder: 1000, photos: [png, png, png, png, png],
    } as never);
    await db.taskFiles.put({
      ...base('f1_0'), taskId: 't1', fileId: 'f1', name: 'Замеры.pdf', mime: 'application/pdf', size: 9, idx: 0, total: 1,
      data: 'data:application/pdf;base64,JVBERi0=',
    } as never);
  });
  await page.locator('[data-task-id="t1"]').getByText('Купить смеситель').click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByTestId('note-attachments')).toContainText('Замеры.pdf');
  await expect(sheet.getByRole('button', { name: 'Удалить фото' })).toHaveCount(5);
  await sheet.locator('input[type="file"]:not([accept])').setInputFiles({
    name: 'смета.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4'),
  });
  await expect(sheet.getByTestId('task-pending-files')).toContainText('смета.pdf');
  expect([...(await small(page, SHEET)), ...(await overlapsOn(page, SHEET))]).toEqual([]);
});

// Шаблоны тренировок (15.11.2026, канва design/sport-templates): чипы и ссылка
// в карточке дня, список с карандашом, редактор со свёрнутыми видами,
// раскрытое упражнение (числа, чипы единиц, стрелки порядка) и барабан
// общего времени. Обход по адресам видит вкладку без шаблонов, шторки — тапом.
test('шаблоны тренировок: карточка дня, список, редактор, барабан — не меньше 44 и не налезают', async ({ page }) => {
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };
  await openApp(page, '/more/health');
  await page.evaluate(async () => {
    const { addTemplate } = await import('/src/features/health/templateRepo.ts');
    const kind = (type: string, minutes: number, exercises: object[]) => ({ type, customLabel: null, customColor: null, minutes, distanceKm: null, exercises });
    await addTemplate({
      name: 'Тренировка А — сила и удар',
      totalMinutes: 70,
      note: 'Запас 1–2 повтора',
      items: [
        kind('strength', 45, [
          { name: 'Подтягивания с поясом', sets: 4, reps: 6, repsTo: 8, weight: '+10–15 кг', rest: '2 мин', note: 'Разминка 1×5–6' },
          { name: 'Брусья с поясом', sets: 4, reps: 8, repsTo: 10, weight: '+15–20 кг', rest: '2 мин' },
          { name: 'Face Pulls', sets: 3, reps: 15 },
        ]),
        kind('boxing', 11, [{ name: 'Раунд 1', sets: null, reps: 3, unit: 'min', rest: '1 мин' }]),
      ],
    } as never);
    for (const name of ['Тренировка Б — взрыв и серийность', 'Контрольный день']) {
      await addTemplate({ name, items: [kind('strength', 0, [])] } as never);
    }
  });
  await expect(page.getByRole('button', { name: 'По шаблону: Контрольный день' })).toBeVisible();
  await check('карточка дня с шаблонами');

  await page.getByTestId('day-templates').getByRole('button', { name: 'Шаблоны', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Изменить шаблон «Контрольный день»' })).toBeVisible();
  await check('список шаблонов', SHEET);

  await page.getByRole('button', { name: 'Изменить шаблон «Тренировка А — сила и удар»' }).click();
  await expect(page.getByTestId('exercise-row')).toHaveCount(4);
  await check('редактор шаблона, свёрнут', SHEET);
  await page.getByRole('button', { name: /^Общее время/ }).click();
  await expect(page.getByTestId('duration-wheel')).toBeVisible();
  await check('барабан общего времени', SHEET);
  // Среднее упражнение: обе стрелки порядка активны.
  await page.getByTestId('exercise-row').nth(1).click();
  await expect(page.getByRole('button', { name: 'Опустить упражнение' })).toBeEnabled();
  await check('раскрытое упражнение', SHEET);
  await page.getByRole('button', { name: /^Вид: Бокс/ }).click();
  await check('раскрытый вид', SHEET);

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// Список чатов «Семьи»: строки чатов, «Общие задачи», «Новый личный чат» и
// кнопка шапки. Обход SCREENS видит семью пустой (экран подключения), поэтому
// список засеивается здесь; «Новый чат» — шторка, её мерим отдельно.
test('ИИ: список чатов, модель и настройки чата — не меньше 44 и не налезают', async ({ page }) => {
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };
  await openApp(page, '/more/ai');
  await seedForAudit(page);
  await page.goto('/more/ai');
  for (const [button, title] of [['Список чатов', 'Чаты'], ['Модель', 'Модель'], ['Настройки чата', 'Настройки чата']]) {
    await page.getByRole('button', { name: button, exact: true }).click();
    await expect(page.locator(SHEET).getByRole('heading', { name: title })).toBeVisible();
    await check(`«${title}»`, SHEET);
    await page.locator(SHEET).getByRole('button', { name: 'Закрыть' }).click();
    await expect(page.locator(SHEET)).toHaveCount(0);
  }
  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

test('список чатов семьи и «Новый чат»: не меньше 44 и не налезают', async ({ page }) => {
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };
  await openApp(page, '/more/family');
  await seedFamilyChats(page);
  await page.goto('/more/family');
  await expect(page.getByRole('heading', { name: 'Личные' })).toBeVisible();
  await check('список чатов');
  await page.getByRole('button', { name: 'Новый личный чат' }).click();
  await expect(page.getByRole('heading', { name: 'Новый чат' })).toBeVisible();
  await check('«Новый чат»', SHEET);
  // «Пригласить по QR» — своя шторка с полем имени и кнопкой.
  await page.getByRole('button', { name: /Пригласить по QR/ }).click();
  await expect(page.getByRole('heading', { name: 'Новый личный чат' })).toBeVisible();
  await check('«Новый личный чат»', SHEET);
  // Чат, где ждём собеседника: «Показать QR» в плашке над перепиской.
  await page.goto('/more/family?g=p-wait');
  await expect(page.getByRole('button', { name: 'Показать QR' })).toBeVisible();
  await check('чат ждёт собеседника');
  // «Управление группами»: ручка, название, выход — рядом в одной строке.
  await page.goto('/more/family');
  await page.getByRole('button', { name: 'Управление группами' }).click();
  await expect(page.getByRole('button', { name: 'Перетащить' })).toHaveCount(4);
  await check('«Управление группами»', SHEET);
  // Лента: цитата в пузыре и кнопка «вниз» — в пустом чате выше их нет.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const createdAt = new Date().toISOString();
    await db.familyMessages.bulkPut(Array.from({ length: 30 }, (_, i) => ({
      clientMsgId: `q${i}`, familyId: 'f1', seq: 10 + i, senderMemberId: 'mom', text: `Строка ${i}`, createdAt, status: 'acked', deletedAt: null,
      ...(i === 3 ? { replyTo: { id: 'a1', name: 'Папа', text: 'Кто в субботу едет на дачу?' } } : {}),
    })) as never[]);
  });
  await page.goto('/more/family?g=f1');
  await page.locator('[class*="overscroll-contain"]').evaluate((el) => (el.scrollTop = 0));
  await expect(page.getByRole('button', { name: 'К последним сообщениям' })).toBeVisible();
  await check('лента с цитатой');
  // Полоса задач: раскрытая лежит поверх ленты, поэтому меряется сама.
  await page.getByTestId('task-strip').locator('[aria-expanded]').click();
  await expect(page.getByTestId('task-strip').getByRole('listitem')).toHaveCount(3);
  await check('полоса задач', '[data-testid="task-strip"]');
  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// Карточка группы (бывшая вкладка «Участники») открывается нажатием на
// название в шапке чата, и аудит по адресам её не видел. Живой замер 11.10: строки участников 36px в высоту
// (кнопка — это аватар size-9 и имя, без своего отступа) и «Выйти из группы»
// 34px. Группа засеяна с секретом владельца (ownerSecret): без него у чужой
// строки нет «Исключить», и перекрытие не мерилось бы у самого плотного ряда —
// имя, «Исключить» и «Позвонить» рядом.
test('карточка группы: строки участников и «Выйти из группы» не меньше 44 и не налезают', async ({ page }) => {
  await openApp(page, '/more/family');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    const ts = new Date().toISOString();
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key }, ownerSecret: 's',
    } as never);
    await db.familyMembers.bulkPut([
      { id: 'me', familyId: 'f1', seq: 1, displayName: 'Влад', color: '#5b7cfa', joinedAt: ts, leftAt: null, removedAt: null },
      { id: 'p1', familyId: 'f1', seq: 2, displayName: 'Отец', color: '#10b981', joinedAt: ts, leftAt: null, removedAt: null },
    ] as never[]);
  });
  await page.goto('/more/family?g=f1');
  await openFamilyCard(page);
  await expect(page.getByRole('button', { name: 'Исключить Отец' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Выйти из группы' })).toBeVisible();
  // Экран, а не шторка: MembersTab рисуется в #root, порталом в body — только
  // шторки поверх неё. Поэтому overlapsOn — с корнем по умолчанию.
  const bad = [...await small(page), ...await overlapsOn(page)];
  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
  // Действие по строке — только «изменить своё имя». Чужая строка была пустой
  // кнопкой: мигала на нажатие и объявлялась скринридеру как кнопка. Теперь
  // это блок — и той же высоты, что своя строка, иначе строки разъедутся.
  const own = page.getByRole('button', { name: /Влад · вы/ });
  await expect(own).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Отец · / })).toHaveCount(0);
  // clientHeight, а не boundingBox: у первой строки нижняя граница divide-y.
  const height = (l: typeof own) => l.locator('..').evaluate((el) => el.clientHeight);
  expect(await height(page.getByRole('button', { name: 'Позвонить Отец' }))).toBe(await height(own));
});

test('фотопанель «Задач» и просмотр снимка: зоны не меньше 44 и не налезают', async ({ page }) => {
  await openApp(page, '/tasks');
  // Снимки крайних пропорций вперемешку — именно на них плитки мельчают.
  await page.evaluate(async () => {
    const { addBoardPhoto } = await import('/src/lib/photoBoard.ts');
    const shapes: Array<[number, number]> = [[1179, 2556], [1600, 400], [800, 600], [600, 800], [1600, 900], [700, 700], [1179, 2556], [1200, 800], [400, 1600]];
    for (const [i, [w, h]] of shapes.entries()) {
      const c = document.createElement('canvas');
      c.width = 40;
      c.height = 40;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = `hsl(${i * 40} 60% 50%)`;
      ctx.fillRect(0, 0, 40, 40);
      await addBoardPhoto(c.toDataURL('image/png'), w / h);
    }
  });
  await page.goto('/tasks');
  await expect(page.locator('section[aria-label="Фотопанель"] button')).toHaveCount(9);

  const bad: string[] = [];
  for (const b of await small(page)) bad.push(`фотопанель: ${b}`);
  for (const o of await overlapsOn(page)) bad.push(`фотопанель: ${o}`);
  await page.locator('section[aria-label="Фотопанель"] button').first().click();
  await expect(page.getByRole('button', { name: 'Удалить фото' })).toBeVisible();
  for (const b of await small(page, '[data-testid="photo-viewer"]')) bad.push(`просмотр: ${b}`);
  for (const o of await overlapsOn(page, '[data-testid="photo-viewer"]')) bad.push(`просмотр: ${o}`);
  expect(bad).toEqual([]);
});

// Редактор заметки в облике Abacus (макет 05, 20.11.2026): в шапке закрепить,
// «⋯» и «Готово», внизу семь кнопок по 44 — на 320px им остаётся 4px запаса;
// у вложения рядом «Скачать» и тихий крестик удаления.
test('редактор заметки на 320px: шапка, полоса, вложение и меню «⋯» — не меньше 44 и не налезают', async ({ page }) => {
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };
  await page.setViewportSize({ width: 320, height: 660 });
  // Без подсказки редактора: ниже лента докручивается до конца, и её крестик
  // ушёл бы под липкую шапку — замер принял бы это за налезание.
  await openApp(page, '/notes', { seenHints: ['note-editor-tricks'] });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.notes.put({
      id: 'te1', createdAt: ts, updatedAt: ts, deletedAt: null, title: 'Счёт за свет',
      content: 'Счёт за свет<div>Оплатить до 25-го</div>', tags: [], pinned: true, folderId: null,
    } as never);
    await db.noteFiles.put({
      id: 'tef1', createdAt: ts, updatedAt: ts, deletedAt: null, noteId: 'te1', fileId: 'tef', idx: 0, total: 1,
      name: 'квитанция-за-ноябрь-2026.pdf', mime: 'application/pdf', size: 120_000,
      data: 'data:application/pdf;base64,JVBERi0=',
    } as never);
  });
  await page.goto('/notes/te1');
  await expect(page.getByRole('button', { name: 'Скачать квитанция-за-ноябрь-2026.pdf' })).toBeVisible();
  // Вложение стоит под текстом, а полоса прибита к низу экрана: в начале
  // ленты они лежат друг на друге по координатам, хотя пальцу полоса
  // закрывает вложение. Докручиваем до конца — так человек до него и доходит.
  await page.evaluate(() => {
    const s = document.getElementById('app-scroll')!;
    s.scrollTop = s.scrollHeight;
  });
  await check('редактор заметки');
  await page.getByRole('button', { name: 'Ещё', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Удалить', exact: true })).toBeVisible();
  await check('меню «⋯» редактора', SHEET);

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// Живая тренировка (канва design/workout-live, вариант Б, 13.12.2026; §21):
// экран подхода с кнопками музыки (три по 56 рядом с «Заметкой»), отдых с
// «+30 сек», итог, «Перед стартом», «Вся программа» (кружки 36 с шагом 44) и
// строка над таб-баром. Плавающий «+» сравнивается со строкой отдельно:
// overlapsOn его пропускает, а галочка строки стоит прямо под ним.
test('живая тренировка: экран, отдых, итог, шторки и строка над таб-баром — не меньше 44 и не налезают', async ({ page }) => {
  const LIVE = '[data-testid="live-workout"]';
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };
  await openApp(page, '/more/health', { workoutMusic: true });
  const main = page.getByTestId('live-main-button');

  // Прошлая запись — с ней на экране строка «В прошлый раз».
  await seedPast(page, ['Подтягивания с поясом'], true);
  await seedLiveWorkout(page);
  await page.goto('/more/health');
  await expect(main).toHaveText('Подход 2 из 4 — готово');
  await expect(page.getByRole('link', { name: 'Следующий трек' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^В прошлый раз/ })).toBeVisible();
  await check('подход', LIVE);

  await page.getByRole('button', { name: 'Вес и повторы' }).click();
  await expect(page.locator(SHEET).getByText(/^В прошлый раз/)).toBeVisible();
  await check('вес и повторы', SHEET);
  await page.locator(SHEET).getByRole('button', { name: 'Закрыть' }).click();
  await expect(page.locator(SHEET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Заметка' }).click();
  await expect(page.locator(SHEET)).toContainText('Уже записано · 1');
  await check('заметка', SHEET);
  await page.locator(SHEET).getByRole('button', { name: /Пояс натирает/ }).click();
  await expect(page.locator(SHEET).getByRole('button', { name: 'Удалить' })).toBeVisible();
  await check('правка заметки', SHEET);
  await page.locator(SHEET).getByRole('button', { name: 'Закрыть' }).click();
  await expect(page.locator(SHEET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Вся программа' }).click();
  await expect(page.getByRole('button', { name: 'Снять отметку: Дорожка, подход 1' })).toBeVisible();
  await check('вся программа', SHEET);

  await seedLiveWorkout(page, { restMs: 100_000 });
  await page.goto('/more/health');
  await expect(main).toHaveText('Пропустить отдых');
  await check('отдых', LIVE);

  await seedLiveWorkout(page, { view: 'finish', plan: true });
  await page.goto('/more/health');
  await expect(page.getByTestId('live-made').getByText('по плану')).toBeVisible();
  await check('итог', LIVE);

  await seedLiveWorkout(page, { view: 'mini' });
  await page.goto('/more/health');
  const mini = page.getByTestId('live-mini');
  await expect(mini).toContainText('подход 2 из 4');
  await check('строка над таб-баром');
  const fab = page.getByRole('button', { name: 'Отметить тренировку' });
  await expect(fab).toBeVisible();
  // Галочка строки (зона 44) и «+» над ней.
  const [f, g] = await Promise.all([fab.boundingBox(), mini.getByRole('button', { name: 'Отметить подход' }).boundingBox()]);
  const gy = g!.y + g!.height / 2;
  const gx = g!.x + g!.width / 2;
  const dx = Math.min(f!.x + f!.width, gx + 22) - Math.max(f!.x, gx - 22);
  const dy = Math.min(f!.y + f!.height, gy + 22) - Math.max(f!.y, gy - 22);
  if (dx >= 0.5 && dy >= 0.5) bad.push(`строка: «+» и «Отметить подход» налезают на ${Math.round(dx)}×${Math.round(dy)}px`);

  await page.goto('/');
  await expect(page.getByTestId('sport-today-live')).toContainText('Идёт тренировка');
  await check('«Идёт тренировка» на «Сегодня»', '[data-testid="sport-today-live"]');

  await page.evaluate(() => localStorage.removeItem('life-hub-workout-live'));
  await page.evaluate(async (items) => {
    const { addTemplate } = await import('/src/features/health/templateRepo.ts');
    await addTemplate({ name: 'Тренировка А', items } as never);
  }, TRAINING_A_ITEMS);
  await page.goto('/more/health');
  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await page.getByRole('button', { name: 'Начать тренировку' }).click();
  await expect(page.getByTestId('live-start-sheet')).toBeVisible();
  await check('перед стартом', SHEET);

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// Кружки цвета 36px и свёрнутые «На паузе · N» «Целей»: форм цели, проекта и
// привычки обход по адресам не открывает, а засеянная цель была одна, активная.
test('цели, проект, привычка: формы с кружками цвета и свёрнутые секции — не меньше 44 и не налезают', async ({ page }) => {
  await openApp(page, '/goals');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.goals.bulkPut(['active', 'paused', 'completed'].map((status, i) => ({
      id: `g${i}`, createdAt: now, updatedAt: now, deletedAt: null, title: `Цель ${i}`, description: '', color: '#5b7cfa',
      targetDate: null, status, progressMode: 'manual', progressManual: 0, targetValue: null, currentValue: null, unitLabel: '', sortOrder: i,
    })) as never[]);
  });
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };
  const color = page.getByRole('radiogroup', { name: 'Цвет' }).getByRole('radio').first();

  await expect(page.getByRole('button', { name: /На паузе/ })).toBeVisible();
  await check('цели');
  await page.getByRole('button', { name: 'Новая цель', exact: true }).click();
  await expect(color).toBeVisible();
  await check('форма цели', SHEET);

  await page.goto('/more/habits');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(color).toBeVisible();
  await check('форма привычки', SHEET);

  await page.goto('/tasks');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Новый проект' }).click();
  await expect(color).toBeVisible();
  await check('форма проекта', SHEET);

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});

// Карточка напоминания — самая частая встреча с приложением на ходу, одной
// рукой: на узком экране четыре кнопки стоят вплотную.
test('карточка напоминания на 320px: не меньше 44 и не налезают', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await seedReminder(page);
  await page.goto('/?remind=r1');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect([...(await small(page, SHEET)), ...(await overlapsOn(page, SHEET))]).toEqual([]);
  // Подписи — в одну строку: кнопки ряда одной высоты и без переноса «Через / час».
  const label = page.locator(SHEET).getByRole('button', { name: /^Через час/ });
  expect((await label.boundingBox())!.height).toBeLessThan(80); // с переносом — 94
});

// «Включить» встаёт под строкой ввода между «+», стрелкой и списком (den-2): на
// 320px подпись рядом с ней занимает три строки.
test('«Уведомления выключены» у дела с часом на 320px: не меньше 44 и не налезает', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  const bad: string[] = [];
  for (const path of ['/tasks', `/share?text=${encodeURIComponent('- Забрать посылку завтра в 18\n- Помыть окна')}`]) {
    await page.goto(path);
    if (path === '/tasks') await page.getByPlaceholder('Что нужно сделать?').fill('Забрать посылку завтра в 18');
    await expect(page.getByRole('button', { name: 'Включить', exact: true })).toBeVisible();
    bad.push(...(await small(page)), ...(await overlapsOn(page)));
  }
  expect(bad).toEqual([]);
});

// История замеров (telo-9): нажимается вся карточка, а «+ замер» лежит поверх
// неё; список дней, цель и формы открываются только отсюда. На 320px ряды с
// длинной подписью и числом спорят за ширину сильнее всего.
test('замеры на 320px: карточки, история, замер, цель и свой показатель — не меньше 44 и не налезают', async ({ page }) => {
  const bad: string[] = [];
  const check = async (where: string, root?: string) => {
    for (const b of await small(page, root)) bad.push(`${where}: ${b}`);
    for (const o of await overlapsOn(page, root)) bad.push(`${where}: ${o}`);
  };
  const sheet = page.locator(SHEET).last();
  const close = async () => {
    const open = await page.locator(SHEET).count();
    await sheet.getByRole('button', { name: 'Закрыть' }).click();
    await expect(page.locator(SHEET)).toHaveCount(open - 1);
  };
  await page.setViewportSize({ width: 320, height: 660 });
  await openApp(page, '/more/health');
  await seedMeasures(page);
  await page.getByRole('button', { name: 'Замеры' }).click();
  await expect(page.getByTestId('own-measures')).toContainText('Талия');
  // Большая карточка нажимается целиком, «+ замер» лежит внутри неё, поверх:
  // это не промах. Поэтому у вкладки — только величина, налезание — у строк.
  for (const b of await small(page)) bad.push(`вкладка: ${b}`);
  await check('строки своих показателей', '[data-testid="own-measures"]');

  await page.getByTestId('measure-weight').getByRole('button', { name: 'Вес', exact: true }).click();
  await expect(page.getByTestId('measure-goal-line')).toHaveCount(1);
  await check('история веса', SHEET);
  await page.getByTestId('measure-point').click();
  await expect(sheet.getByRole('button', { name: 'Удалить замер за этот день' })).toBeVisible();
  await check('правка дня', SHEET);
  await close();
  await page.getByRole('button', { name: /^Цель/ }).click();
  await expect(sheet.getByRole('button', { name: 'Убрать цель' })).toBeVisible();
  await check('цель', SHEET);
  await close();
  await close();

  await page.getByTestId('own-measures').getByRole('button', { name: /^Талия/ }).click();
  await page.getByRole('button', { name: 'Название и единица' }).click();
  await expect(sheet.getByRole('button', { name: 'Удалить показатель' })).toBeVisible();
  await check('название и единица', SHEET);
  await close();
  await check('история своего', SHEET);

  expect(bad, `мелких зон и перекрытий: ${bad.length}`).toEqual([]);
});
