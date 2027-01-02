import { test, expect, openApp, openFamilyCard, seedFamilyChats, seedReminder, openFoldersDrawer, seedMeasures, seedLiveWorkout, seedPast, TRAINING_A_ITEMS, TRAINING_A_SETS } from './fixtures';
import type { Locator, Page } from '@playwright/test';

// Контраст текста и иконок — по пикселям в живом браузере.
//
// Проверять таблицу токенов бесполезно: она показывает потенциал, а не факт.
// Один и тот же цвет лежит на трёх поверхностях и на собственной подложке, и
// на каждой контраст свой. Плюс кнопки залиты градиентом — там backgroundColor
// прозрачный, и «цвет фона» приходится брать из стопов.
//
// Два подводных камня, на которых первая версия этой проверки врала:
//  — getComputedStyle отдаёт цвет строкой 'oklch(0.7 0.185 20)', и наивный
//    парсер читает три числа как RGB. Считаем через canvas: он разворачивает
//    любой CSS-цвет в те пиксели, которые видит человек;
//  — фон надо брать с САМОГО элемента, а не с родителя, иначе у кнопки
//    находится фон карточки под ней.
// Отсюда самопроверка ниже: белое на чёрном обязано дать 21.

const SCREENS = ['/', '/tasks', '/notes', '/calendar', '/goals', '/stats', '/stats/week', '/home',
  '/more/finance', '/more/focus', '/more/habits', '/more/learning', '/more/energy',
  '/more/places', '/more/family', '/more/cycle', '/more/settings',
  '/more/health', '/more/ai'];

// Пустой раздел ИИ не набран индиго ни в одном тексте: пока у светлой темы
// не было своего --lh-ai-accent, текст раздела шёл на 2.65–2.74, а страж на
// пустом разделе был зелёным. Индиговый текст — след инструментов и
// «Дописать» на подложке /15, «Данные» на /12 — появляется только у ответа,
// поэтому ответ засеваем. И второй, упавший: «Повторить» — красный на
// подложке, лежащей на красной же карточке ошибки.
async function seedAiReply(page: Page) {
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.llmChats.put({
      ...base('ai-c'), title: 'Чат', model: 'm', systemPrompt: '', lastMessageAt: now, dataTools: true,
    } as never);
    await db.llmMessages.put({
      ...base('ai-m'), chatId: 'ai-c', role: 'assistant', content: 'Ответ', model: 'm',
      tokensIn: 1, tokensOut: 1, costRub: 0, status: 'done', error: null,
      finishReason: 'length', toolTrace: [{ tool: 'list_tasks', count: 3 }],
      // Карточка «Изменения в данных» (20.11.2026) — все три состояния строки:
      // сделано с «Отменить», отменено, удаление ждёт кнопки (красный).
      actions: [
        { op: 'create', kind: 'template', ids: ['x1'], title: 'Фулбоди А', state: 'done' },
        { op: 'create', kind: 'task', ids: ['x2'], title: 'Купить протеин', state: 'undone' },
        { op: 'delete', kind: 'task', ids: ['x3'], title: 'Старый план', state: 'pending' },
      ],
    } as never);
    await db.llmMessages.put({
      ...base('ai-e'), chatId: 'ai-c', role: 'assistant', content: '', model: 'm',
      tokensIn: 0, tokensOut: 0, costRub: 0, status: 'error', error: 'Нет связи',
    } as never);
  });
}

interface Finding { что: string; класс: string; контраст: number; нужно: number }

async function scan(page: Page, root = page.locator('body')): Promise<Finding[]> {
  return root.evaluate((rootEl) => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 1;
    const ctx = cv.getContext('2d', { willReadFrequently: true })!;
    const px = (css: string): number[] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const lum = ([r, g, b]: number[]) => {
      const f = (c: number) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return +((x + 0.05) / (y + 0.05)).toFixed(2);
    };
    if (ratio([0, 0, 0], [255, 255, 255]) !== 21) throw new Error('замер контраста сломан');

    const over = (fg: number[], bg: number[]) =>
      [0, 1, 2].map((i) => Math.round(fg[i] * fg[3] + bg[i] * (1 - fg[3])));
    const stops = (img: string) =>
      (img && img !== 'none'
        ? (img.match(/(?:rgba?|oklch|oklab|hsla?)\([^)]*\)|#[0-9a-f]{3,8}/gi) || [])
        : []
      ).map(px).filter((c) => c[3] > 0);
    // Заливка — непрозрачный фон, который заметно отличается от каждой
    // поверхности темы: кнопка, пузырь, аватар, плашка. Глиф на ней — 4.5
    // при любом размере (CLAUDE.md, PROTOCOL §1.2); пол 3 для иконок — про
    // поверхности. Без этого белая стрелка на индиговой кнопке ИИ (3.33)
    // проходила как иконка. Подкрашенная поверхность — плитка .tile-lh,
    // подложка /15–/20 — отличается от своей на 1.23–1.45 и заливкой не
    // считается; настоящие заливки — от 3.
    const rootCs = getComputedStyle(document.documentElement);
    const surfaces = ['--app-bg', '--app-surface', '--app-surface-2', '--app-elevated',
      '--lh-bg', '--lh-surface', '--lh-surface-2'].map((v) => px(rootCs.getPropertyValue(v)));
    const distinct = (c: number[]) => surfaces.every((s) => ratio(c, s) >= 1.5);
    const bgOf = (el: Element): { bgs: number[][]; fill: boolean } => {
      const stack: number[][] = [];
      let grad: number[][] = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        const g = stops(cs.backgroundImage);
        if (g.length) { grad = g; break; }
        const c = px(cs.backgroundColor);
        if (c[3] > 0) stack.push(c);
        if (c[3] >= 0.999) break;
      }
      const opaque = stack[stack.length - 1];
      const fill = grad.length > 0 ? grad.some(distinct) : opaque !== undefined && opaque[3] >= 0.999 && distinct(opaque);
      const bases = grad.length ? grad : [[14, 14, 21, 1]];
      return {
        fill,
        bgs: bases.map((base) => {
          let out = [base[0], base[1], base[2]];
          for (let i = stack.length - 1; i >= 0; i--) out = over(stack[i], out);
          return out;
        }),
      };
    };

    // opacity на строке гасит и текст, и его подложку, а в цвете её не видно:
    // «Выполненные» под opacity-60 шли на 2.5 при зелёном страже. Группа
    // смешивается с тем, что под ней; вложенные прозрачности перемножаются.
    const faded = (el: Element) => {
      let k = 1;
      let under: number[] = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        const own = Number(getComputedStyle(n).opacity);
        // Пульс звонка гаснет и загорается сам — это движение, а не цвет.
        if (own === 1 || n.getAnimations().length) continue;
        k *= own;
        under = bgOf(n.parentElement ?? n).bgs[0];
      }
      return k < 1 ? { k, under } : null;
    };

    const found: Finding[] = [];
    // Корень — тоже кандидат: у чипа на подложке текст лежит прямо в нём.
    for (const el of [rootEl, ...rootEl.querySelectorAll('*')]) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
      const ownText = [...el.childNodes]
        .filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join('');
      const isIcon = el.tagName === 'svg';
      // Подсказка пустого поля — тоже текст, но узла у неё нет.
      const hint = (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !el.value ? el.placeholder : '';
      if (!ownText && !isIcon && !hint) continue;
      const ps = getComputedStyle(el, '::placeholder');
      const fg = px(hint ? ps.color : isIcon ? (cs.stroke !== 'none' ? cs.stroke : cs.color) : cs.color);
      if (hint) fg[3] *= Number(ps.opacity);
      const { bgs, fill } = bgOf(el);
      // Прозрачность неактивной кнопки нормой не меряется (WCAG 1.4.3). Дни
      // барабана в «Спорте» гаснут к краям намеренно: выбранный — посередине,
      // остальные скрыты от читалки, та же дата есть в календаре.
      const fade = el.closest(':disabled, [aria-disabled="true"], button[aria-hidden="true"]') ? null : faded(el);
      const dim = (c: number[]) => (fade ? over([...c, fade.k], fade.under) : c);
      const c = Math.min(...bgs.map((bg) => ratio(dim(over(fg, bg)), dim(bg))));
      const size = parseFloat(cs.fontSize) || 17;
      const bold = Number(cs.fontWeight) >= 600;
      // Пороги WCAG AA: 3.0 для крупного текста и графики, 4.5 для обычного;
      // на заливке — 4.5 всему.
      const need = !fill && (isIcon || size >= 24 || (bold && size >= 19)) ? 3 : 4.5;
      if (c < need) {
        found.push({
          что: (isIcon ? `иконка ${el.getAttribute('class') ?? ''}` : ownText || `подсказка ${hint}`).slice(0, 40),
          класс: (el.getAttribute('class') || '').slice(0, 70),
          контраст: c, нужно: need,
        });
      }
    }
    return found;
  });
}

async function auditScreens(
  page: Page,
  theme: 'dark' | 'light',
  screens: string[],
): Promise<string[]> {
  await page.evaluate((t) => document.documentElement.classList.toggle('light', t === 'light'), theme);
  const bad: string[] = [];
  for (const path of screens) {
    // Переход внутри приложения, без перезагрузки: она сбросила бы класс темы,
    // и «светлая» проверялась бы вхолостую.
    await page.evaluate((p) => {
      history.pushState({}, '', p);
      dispatchEvent(new PopStateEvent('popstate'));
    }, path);
    await page.waitForTimeout(400);
    for (const f of await scan(page)) {
      bad.push(`${path} — «${f.что}» ${f.контраст}:1 (нужно ${f.нужно}) [${f.класс}]`);
    }
  }
  return bad;
}

// Текущее состояние экрана — в обеих темах, без перехода по адресу.
async function scanThemes(page: Page, where: string, root?: Locator): Promise<string[]> {
  const bad: string[] = [];
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => document.documentElement.classList.toggle('light', t === 'light'), theme);
    // Цвета меняются с переходом — мерить посреди него значит мерить смесь тем.
    await page.waitForTimeout(400);
    for (const f of await scan(page, root)) bad.push(`${where} (${theme}) — «${f.что}» ${f.контраст}:1 (нужно ${f.нужно})`);
  }
  return bad;
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: контраст текста и иконок не ниже AA`, async ({ page }) => {
    await openApp(page);
    await seedAiReply(page);
    const bad = await auditScreens(page, theme, SCREENS);
    expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
  });
}

// Пустой раздел семьи — экран подключения, и обход SCREENS не видел ни
// своего пузыря чата (золото, а метки, цитата и ссылки в нём оставались
// белыми от индигового: 1.82–2.29), ни инициалов на цвете участника (белое
// на #ffffff — 1.0), ни свёрнутого звонка (белое на зелёном — 1.75). Цвета
// участников — те, на которых белый глиф и проваливался: белый, лаймовый и
// голубой, где старый порог яркости тоже выбирал белый (2.65).
test('семья: свои сообщения, участники, звонок и форма задачи — контраст в обеих темах', async ({ page }) => {
  await page.route(/\/family\/ticket/, (r) => r.fulfill({ json: { ticket: 't' } }));
  await page.routeWebSocket(/\/family\/ws/, (ws) => {
    ws.onMessage((m) => {
      // Мама прочитала всё — у своих сообщений двойная галочка «прочитано».
      if (JSON.parse(String(m)).type === 'hello') {
        ws.send(JSON.stringify({ type: 'ready', online: ['me'], reads: [{ memberId: 'mom', seq: 99 }] }));
      }
    });
  });
  await openApp(page, '/more/family');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    const ts = new Date().toISOString();
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 4, lastReadSeq: 4, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key },
    } as never);
    const member = (id: string, displayName: string, color: string) =>
      ({ id, familyId: 'f1', seq: 1, displayName, color, joinedAt: ts, leftAt: null, removedAt: null });
    await db.familyMembers.bulkPut([
      member('me', 'Влад', '#ffffff'), member('mom', 'Мама', '#a3e635'), member('dad', 'Папа', '#7c9aff'),
    ] as never[]);
    const msg = (clientMsgId: string, seq: number | null, senderMemberId: string, text: string, extra = {}) =>
      ({ clientMsgId, familyId: 'f1', seq, senderMemberId, text, createdAt: ts, deletedAt: null, status: 'acked', ...extra });
    await db.familyMessages.bulkPut([
      msg('m1', 1, 'mom', 'Билеты на субботу взяла'),
      msg('m2', 2, 'me', 'Отлично, маршрут: https://example.com/route', {
        replyTo: { id: 'm1', name: 'Мама', text: 'Билеты на субботу взяла' }, editedAt: ts,
      }),
      msg('m3', 3, 'me', '', { audio: 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=', audioDur: 14 }),
      msg('m4', 4, 'me', '', {
        file: { fileId: 'fl', name: 'Билеты.pdf', mime: 'application/pdf', size: 120000, chunksTotal: 1 },
        fileData: 'data:application/pdf;base64,JVBERi0=',
      }),
      msg('m5', null, 'me', 'Во сколько выезжаем?', { status: 'pending' }),
    ] as never[]);
    await db.familyTasks.put({
      id: 't1', familyId: 'f1', seq: 5, title: 'Купить хлеб', notes: '', priority: 0, dueDate: null, dueTime: null,
      remindBefore: null, color: '#a3e635', assigneeId: 'mom', createdBy: 'me', completedAt: null,
      completedBy: null, deletedAt: null, sortOrder: 1000,
    } as never);
  });
  await page.goto('/more/family?g=f1');
  await expect(page.getByText('Во сколько выезжаем?')).toBeVisible();
  await expect(page.getByText('Билеты.pdf')).toBeVisible();
  // Связь поднялась — отметка «прочитано» дошла до своих сообщений.
  await expect(page.locator('.lucide-fa-check-double').first()).toBeVisible();

  // Подпись автора на цвете участника (лаймовый «Мама») — та, что проваливала
  // контраст; без неё скан чата прошёл бы мимо.
  await expect(page.locator('p.member-color', { hasText: 'Мама' })).toBeVisible();
  const bad: string[] = [];
  bad.push(...(await scanThemes(page, 'чат')));

  // Полоса задач: свёрнутая уже в замере чата, здесь раскрытая — просроченный
  // срок, заметка и отмеченная строка.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const t1 = (await db.familyTasks.get('t1'))!;
    await db.familyTasks.bulkPut([
      { ...t1, dueDate: '2026-01-01', notes: 'Чёрный, нарезанный' },
      { ...t1, id: 't2', title: 'Купить молоко', color: null, sortOrder: 900 },
    ]);
  });
  const strip = page.getByTestId('task-strip');
  await expect(strip.getByText('ещё 1')).toBeVisible();
  bad.push(...(await scanThemes(page, 'полоса задач')));
  await strip.locator('[aria-expanded]').click();
  await strip.getByRole('button', { name: 'Выполнить' }).last().click();
  await expect(strip.getByRole('button', { name: 'Снять отметку' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'полоса задач раскрыта')));
  await strip.locator('[aria-expanded]').click();

  // «Кому позвонить» — из шапки чата: в карточке группы трубка у каждого.
  await page.getByRole('button', { name: 'Позвонить', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Кому позвонить' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'кому позвонить')));
  await page.getByRole('button', { name: 'Закрыть' }).click();
  await expect(page.getByRole('heading', { name: 'Кому позвонить' })).toBeHidden();

  await openFamilyCard(page);
  await expect(page.getByText('Папа')).toBeVisible();
  bad.push(...(await scanThemes(page, 'участники')));

  await page.getByRole('button', { name: 'Задачи' }).click();
  await page.getByRole('button', { name: 'Изменить задачу', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Мама', exact: true })).toBeVisible();
  bad.push(...(await scanThemes(page, 'форма задачи')));
  await page.getByRole('button', { name: 'Закрыть' }).click();
  await expect(page.getByRole('button', { name: 'Мама', exact: true })).toBeHidden();

  // Звонок без сети не поднять — состояние «идёт разговор» ставится напрямую,
  // и оверлей сворачивается настоящей кнопкой.
  await page.evaluate(async () => {
    const { callManager } = await import('/src/lib/family/familyCall.ts');
    (callManager as unknown as { set(p: object): void })
      .set({ status: 'active', familyId: 'f1', peerId: 'mom', peerName: 'Мама', startedAt: Date.now() });
  });
  await page.getByRole('button', { name: 'Свернуть звонок' }).click();
  await expect(page.getByRole('button', { name: /Развернуть звонок/ })).toBeVisible();
  bad.push(...(await scanThemes(page, 'свёрнутый звонок')));

  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Список чатов «Семьи» и карточки: аватары на цвете участника (в том числе
// белый — его кругу нужна граница), золотой бейдж и время непрочитанного,
// пунктир «Нового личного чата». Обход SCREENS видит семью пустой — экран
// подключения, — поэтому список засеивается здесь.
test('семья: список чатов, карточка личного чата и «Новый чат» — контраст в обеих темах', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedFamilyChats(page);
  await page.goto('/more/family');
  await expect(page.getByRole('heading', { name: 'Личные' })).toBeVisible();
  // Золотой бейдж и время непрочитанного уже нарисованы — их и мерим.
  await expect(page.getByRole('button', { name: /Мама.*2 непрочитанных/ })).toBeVisible();
  // Счётчик задач у личного чата — рядом с бейджем.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.familyTasks.put({ ...(await db.familyTasks.get('t1'))!, id: 'pt', familyId: 'p-mom' });
  });
  await expect(page.getByRole('button', { name: /Мама.*1 активная задача/ })).toBeVisible();
  const bad: string[] = [];
  bad.push(...(await scanThemes(page, 'список чатов')));

  await page.getByRole('button', { name: 'Новый личный чат' }).click();
  await expect(page.getByRole('heading', { name: 'Новый чат' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'новый чат')));
  await page.getByRole('button', { name: /Пригласить по QR/ }).click();
  await expect(page.getByRole('heading', { name: 'Новый личный чат' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'новый личный чат')));
  await page.getByRole('button', { name: 'Закрыть' }).click();
  await expect(page.getByRole('heading', { name: 'Новый личный чат' })).toBeHidden();

  // Плашка «ждём» с «Показать QR» над перепиской личного чата.
  await page.goto('/more/family?g=p-wait');
  await expect(page.getByRole('button', { name: 'Показать QR' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'чат ждёт собеседника')));

  await page.goto('/more/family?g=p-anya&t=members');
  await expect(page.getByRole('button', { name: 'Выйти из чата' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Аня', level: 1, exact: true })).toBeVisible();
  bad.push(...(await scanThemes(page, 'карточка личного чата')));
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Кнопка «Отправить» в ИИ активна только с текстом в поле, а плитка с искрой
// видна только в пустом чате — обход SCREENS видел кнопку погашенной и
// плитку не видел вовсе. Белая стрелка на индиго #8B7CF6 давала 3.33.
// Жёлтый баннер «нужно новое приглашение» есть только у устройства, которое
// сервер не признал (familyChat: unverifiedAt), — обход экранов до него не
// доходит. Текст и кнопка лежат на warning/10.
test('семья: баннер «нужно новое приглашение» — AA в обеих темах', async ({ page }) => {
  await openApp(page, '/more/family');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    const ts = new Date().toISOString();
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key }, unverifiedAt: ts,
    } as never);
    await db.familyMembers.put(
      { id: 'me', familyId: 'f1', seq: 1, displayName: 'Влад', color: '#5b7cfa', joinedAt: ts, leftAt: null, removedAt: null } as never,
    );
  });
  await page.goto('/more/family?g=f1');
  await expect(page.getByRole('button', { name: 'Ввести приглашение' })).toBeVisible();
  const bad = await scanThemes(page, 'баннер');
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

test('ИИ: кнопка «Отправить» и плитка пустого чата — глиф на заливке', async ({ page }) => {
  await openApp(page, '/more/ai');
  await page.getByPlaceholder('Сообщение…').fill('Что у меня по задачам?');
  await expect(page.getByRole('button', { name: 'Отправить' })).toBeEnabled();
  const bad: string[] = [];
  bad.push(...(await scanThemes(page, 'ИИ')));
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Правила печати в index.css перекрашивают классы экрана под белый лист. После
// перевода на lh-* они смотрели на старые text-muted / divide-hairline, и
// вторичный текст тёмной темы уходил в «Отчёт для врача» почти белым на белом.
test('печать «Отчёта для врача»: текст читается на белом листе', async ({ page }) => {
  await openApp(page, '/more/cycle/report');
  await expect(page.locator('h1').first()).toHaveText(/Отчёт для врача/);
  await page.emulateMedia({ media: 'print' });
  const bad = (await scan(page)).map((f) => `«${f.что}» ${f.контраст}:1 (нужно ${f.нужно}) [${f.класс}]`);
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Окно согласия и экраны паузы (задача 34) закрывают обычные экраны и
// показываются только без согласия — обход SCREENS под фикстурой их не видит.
// Плашка «Сейчас у вас включено» лежит на жёлтой подложке: серый текст на ней
// в тёмной теме давал 4.42 (посчитано на канве), поэтому там основной цвет.
test('окно согласия и пауза: контраст не ниже AA в обеих темах', async ({ page }) => {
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
  const dialog = page.getByRole('dialog', { name: 'Что уходит с телефона' });
  await expect(dialog.getByText('Сейчас у вас включено')).toBeVisible();

  const bad: string[] = [];
  const both = async (where: string) => { bad.push(...(await scanThemes(page, where))); };
  await both('окно, коротко');
  await dialog.getByRole('button', { name: 'Подробно, по каждой функции' }).click();
  await both('окно, подробно');
  await dialog.getByRole('button', { name: 'Коротко' }).click();
  await dialog.getByRole('button', { name: 'Не принимать — поставить на паузу' }).click();
  await expect(dialog).toBeHidden();
  await page.goto('/more/settings');
  await expect(page.getByText('Внешнее на паузе')).toBeVisible();
  await both('настройки на паузе');
  await page.goto('/more/family');
  await both('семья на паузе');

  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Светлое золото подбиралось по одному фону, а лежит ещё на surface-2 и на своей
// подложке lh-accent-dim — там #8A6D1F давал 3.69–4.30, а обход SCREENS был
// зелёным: такие пары появляются только в состоянии. «Больше не показывать»
// — под крестиком подсказки, «Завтра» — под свайпом задачи, выбранный симптом
// и «сегодня» в календаре — после отметки дня, «Учитывается в сводке» — в шите
// расхода.
test('золото на своей подложке и на surface-2: контраст в обеих темах', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    await db.tasks.put({
      id: 'gt1', createdAt: now, updatedAt: now, deletedAt: null, title: 'Задача', notes: '',
      projectId: null, goalId: null, priority: 0, dueDate: null, dueTime: null, duration: null,
      remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1000,
    } as never);
  });
  await page.goto('/tasks');
  const bad: string[] = [];

  await page.getByRole('button', { name: 'Скрыть подсказку' }).first().click();
  await expect(page.getByRole('button', { name: 'Больше не показывать' })).toBeVisible();
  const row = (await page.getByText('Задача', { exact: true }).first().boundingBox())!;
  const y = row.y + row.height / 2;
  await page.mouse.move(row.x + 150, y);
  await page.mouse.down();
  await page.mouse.move(row.x + 20, y, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Завтра', exact: true })).toBeVisible();
  bad.push(...(await scanThemes(page, 'задачи: подсказка и свайп')));

  await page.goto('/more/cycle');
  await page.getByRole('button', { name: 'Отметить сегодня', exact: true }).click();
  await page.getByRole('button', { name: 'Усталость' }).click();
  await expect(page.getByRole('button', { name: 'Усталость' })).toHaveAttribute('aria-pressed', 'true');
  bad.push(...(await scanThemes(page, 'отметка дня: выбранный симптом')));
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.locator('[aria-current="date"]')).toBeVisible();
  bad.push(...(await scanThemes(page, 'календарь цикла: сегодня')));

  await page.goto('/more/finance');
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Учитывается в сводке' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'шит расхода')));

  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Серый --lh-text-secondary на золотой подложке не держит AA ни в одной теме:
// поверх bg / surface / surface-2 — 4.30 / 4.62 / 4.09 в светлой и 4.77 /
// 4.40 / 4.05 в тёмной (канва design/muted-on-gold). Такие пары живут только
// в состоянии: цитата во входящем ответе и своя реакция в семейном чате,
// открытый чат и выбранная модель в шторках ИИ, цель переноса в «Задачах».
// Меряется всё, что лежит на подложке, — а у цели переноса вся секция: её
// подсветка от правки потеряла заливку, и мерить по классу было бы нечего.
async function scanRoots(page: Page, where: string, roots: () => Promise<Locator[]>): Promise<string[]> {
  const bad: string[] = [];
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => document.documentElement.classList.toggle('light', t === 'light'), theme);
    await page.waitForTimeout(400);
    const found = await roots();
    expect(found.length, `${where}: подложки нет — мерить нечего`).toBeGreaterThan(0);
    for (const root of found) {
      for (const f of await scan(page, root)) bad.push(`${where} (${theme}) — «${f.что}» ${f.контраст}:1 (нужно ${f.нужно})`);
    }
  }
  return bad;
}
const tints = (within: Locator) => () => within.locator('.bg-lh-accent-dim').all();

test('чат: цитата и своя реакция на золотой подложке — AA в обеих темах', async ({ page }) => {
  await openApp(page, '/more/family');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    const ts = new Date().toISOString();
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 6, lastReadSeq: 6, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key },
    } as never);
    await db.familyMembers.bulkPut([
      { id: 'me', familyId: 'f1', seq: 1, displayName: 'Влад', color: '#5b7cfa', joinedAt: ts, leftAt: null, removedAt: null },
      { id: 'p1', familyId: 'f1', seq: 2, displayName: 'Мама', color: '#10b981', joinedAt: ts, leftAt: null, removedAt: null },
    ] as never[]);
    const msg = (id: string, seq: number, sender: string, text: string, over: Record<string, unknown> = {}) => ({
      clientMsgId: id, familyId: 'f1', seq, senderMemberId: sender, text, status: 'acked', deletedAt: null,
      createdAt: new Date(Date.now() - (10 - seq) * 60000).toISOString(), ...over,
    });
    // Ответ Мамы с цитатой и «👍» от обоих: число на чипе видно от двух.
    await db.familyMessages.bulkPut([
      msg('m1', 3, 'me', 'Купить к ужину хлеб?'),
      msg('m2', 4, 'p1', 'Да, и молоко', { replyTo: { id: 'm1', name: 'Влад', text: 'Купить к ужину хлеб?' } }),
      msg('r1', 5, 'me', '', { reaction: { targetId: 'm2', emoji: '👍' } }),
      msg('r2', 6, 'p1', '', { reaction: { targetId: 'm2', emoji: '👍' } }),
    ] as never[]);
  });
  await page.goto('/more/family?g=f1');
  await expect(page.getByText('Да, и молоко')).toBeVisible();
  const bad = await scanRoots(page, 'чат', tints(page.locator('body')));
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

test('ИИ: открытый чат и выбранная модель на золотой подложке — AA в обеих темах', async ({ page }) => {
  // Шторки рисуются вне обёртки раздела, поэтому подложка в них золотая.
  await openApp(page, '/');
  // Засев до захода в раздел: пустой раздел заводит свой чат, и открытым
  // оказался бы он, а не засеянный.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { MODELS } = await import('/src/lib/ai/models.ts');
    const now = new Date().toISOString();
    await db.llmChats.put({
      id: 'ai-c', createdAt: now, updatedAt: now, deletedAt: null, title: 'План', model: MODELS.at(-1)!.id,
      systemPrompt: '', lastMessageAt: now, lastMessageText: 'Перенесите на четверг', dataTools: false,
    } as never);
  });
  const sheet = page.locator('[class*="animate-sheet-up"]');
  await page.goto('/more/ai');
  await page.getByRole('button', { name: 'Список чатов' }).click();
  await expect(sheet.getByText('Перенесите на четверг')).toBeVisible();
  const bad = await scanRoots(page, 'список чатов', tints(sheet));
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  await expect(sheet).toHaveCount(0);
  await page.getByRole('button', { name: 'Модель', exact: true }).click();
  await expect(sheet).toBeVisible();
  bad.push(...(await scanRoots(page, 'модель', tints(sheet))));
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Форма задачи в облике Abacus (макет 03): золото в рядах («За 15 мин»,
// «Добавить пункт», «Запустить фокус»), выбранные чип и сегмент, отмеченный
// пункт чеклиста, «Удалить» на своей подложке, теги, раскрытое «Ещё».
test('форма задачи: ряды, чипы, чеклист и подвал — AA в обеих темах', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.projects.put({ ...base('fp'), name: 'Работа', color: '#e0b04a', emoji: '💼', sortOrder: 1000, archivedAt: null } as never);
    await db.tasks.put({
      ...base('ft'), title: 'Подготовить питч', notes: 'Сверить цифры', projectId: 'fp', goalId: null, priority: 2,
      dueDate: todayKey(), dueTime: '15:00', duration: 120, remindBefore: 15, completedAt: null,
      checklist: [{ id: 'c1', text: 'Структура', done: true }, { id: 'c2', text: 'Метрики', done: false }],
      recurrence: null, tags: ['работа'], sortOrder: 1000, temporary: true,
    } as never);
  });
  await page.goto('/tasks');
  await page.getByText('Подготовить питч', { exact: true }).first().click();
  await page.getByRole('button', { name: /^Ещё/ }).last().click();
  await expect(page.getByRole('switch', { name: /Временная/ })).toBeVisible();
  const bad = await scanThemes(page, 'форма задачи');
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

test('карточка напоминания: кнопки, время и заметка — AA в обеих темах', async ({ page }) => {
  await seedReminder(page);
  await page.goto('/?remind=r1');
  await expect(page.getByRole('dialog')).toBeVisible();
  const bad = await scanThemes(page, 'карточка напоминания', page.getByRole('dialog'));
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

test('дело с часом при выключенных уведомлениях: предупреждение и «Включить» — AA в обеих темах', async ({ page }) => {
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add', 'tasks-gestures'] });
  const bad: string[] = [];
  for (const path of ['/tasks', `/share?text=${encodeURIComponent('- Забрать посылку завтра в 18\n- Помыть окна')}`]) {
    await page.goto(path);
    if (path === '/tasks') await page.getByPlaceholder('Что нужно сделать?').fill('Забрать посылку завтра в 18');
    await expect(page.getByText('Уведомления выключены — не напомню')).toBeVisible();
    bad.push(...(await scanThemes(page, path.split('?')[0])));
  }
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

test('задачи: цель переноса — AA в обеих темах', async ({ page }) => {
  // Без подсказки и баннера установки: в облике Abacus (20.11.2026) список
  // выше, и с ними наведение на «Пробежку» прокручивало «Бизнес» за верх
  // экрана — палец уходил в пустоту, цель не загоралась.
  await page.addInitScript(() => {
    try {
      localStorage.setItem('life-hub-install-dismissed', '1');
    } catch {
      /* приватный режим */
    }
  });
  await openApp(page, '/tasks', { seenHints: ['tasks-quick-add'] });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.projects.bulkPut([
      { ...base('p1'), name: 'Бизнес', color: '#5b7cfa', emoji: '💼', sortOrder: 1000, archivedAt: null, parentId: null },
      { ...base('s1'), name: 'Поставщики', color: '#f59e0b', emoji: '📦', sortOrder: 1000, archivedAt: null, parentId: 'p1' },
      { ...base('p2'), name: 'Здоровье', color: '#3aa35e', emoji: '🏃', sortOrder: 2000, archivedAt: null, parentId: null },
    ] as never[]);
    const task = (id: string, title: string, projectId: string, completedAt: string | null = null) => ({
      ...base(id), title, notes: '', projectId, goalId: null, priority: 0, dueDate: null, dueTime: null,
      duration: null, remindBefore: null, completedAt, checklist: [], recurrence: null, tags: [], sortOrder: 1000,
    });
    // Выполненная задача и подпроект — чтобы в цели были «Выполненные»,
    // «Подпроект» и серое имя подпроекта.
    await db.tasks.bulkPut([
      task('dt1', 'Позвонить поставщику', 'p1'), task('dt2', 'Сверить счёт', 'p1', now),
      task('dt3', 'Пробежка', 'p2'), task('dt4', 'Заказать образцы', 's1'),
    ] as never[]);
  });
  await page.goto('/tasks');
  await page.getByText('Пробежка', { exact: true }).first().hover();
  await page.mouse.down();
  await expect(page.locator('.fixed.z-\\[70\\]'), 'перенос не стартовал').toBeVisible({ timeout: 2000 });
  const target = page.locator('[data-drop-key="p1"]');
  const box = (await target.boundingBox())!;
  expect(box.y, 'цель на экране — иначе палец уходит в пустоту').toBeGreaterThan(0);
  await page.mouse.move(box.x + box.width / 2, box.y + 20, { steps: 4 });
  await expect(target).toHaveClass(/(^|\s)ring-lh-accent(\s|$)/);
  const bad = await scanRoots(page, 'цель переноса', async () => [target]);
  await page.mouse.up();
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

test('задачи: спящая задача ручного повтора и ↻ на золотой подложке — AA в обеих темах', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.projects.put({ ...base('p1'), name: 'Дом', color: '#5b7cfa', emoji: '📁', sortOrder: 1000, archivedAt: null, parentId: null } as never);
    await db.tasks.put({
      ...base('mr1'), title: 'Генеральная уборка', notes: '', projectId: 'p1', goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: now, checklist: [],
      recurrence: { type: 'manual' }, tags: [], sortOrder: 1000,
    } as never);
  });
  await page.goto('/tasks');
  const sec = page.locator('section[data-drop-key="p1"]');
  await expect(sec.getByRole('button', { name: 'Запустить снова' })).toBeVisible();
  const bad = await scanRoots(page, 'спящая задача', async () => [sec]);
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Папки «Заметок» — значок на подложке цвета папки 14% (облик Abacus, макет 04,
// 20.11.2026). Обход SCREENS видит пустые «Заметки»: ни папок, ни закреплённых,
// ни списка. Весь набор цветов: в тёмной значок цветом папки, худший —
// «камень», 3.21 при пороге иконки 3; в светлой он серый, как счётчик
// проекта (PROTOCOL §1.8), — цветом проваливал 3 у 22 цветов из 27.
test('заметки: папки всех цветов палитры, закреплённые и список — AA в обеих темах', async ({ page }) => {
  await openApp(page, '/notes');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { SWATCHES } = await import('/src/lib/colors.ts');
    const { FOLDER_ICONS } = await import('/src/features/notes/folderIcon.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.noteFolders.bulkPut(SWATCHES.map(({ value: color }, i) => ({
      ...base(`cf${i}`), name: `Папка ${i}`, emoji: FOLDER_ICONS[i % FOLDER_ICONS.length].emoji, color,
      parentId: null, sortOrder: i,
    })) as never[]);
    const note = (id: string, title: string, content: string, pinned: boolean) =>
      ({ ...base(id), title, content, tags: [], pinned, folderId: null });
    await db.notes.bulkPut([
      note('cn1', 'Покупки', '<p>Покупки</p><ul class="cl"><li data-done="1">Овсянка</li><li>Авокадо</li></ul>', true),
      note('cn2', 'Подарки', '<p>Подарки</p><p>Маме — абонемент в бассейн</p>', true),
      note('cn3', 'Сочи', '<p>Сочи</p><ul class="cl"><li data-done="1">Паспорт</li><li>Билеты</li></ul>', false),
      note('cn4', '', '<p>Голосовая заметка</p>', false),
    ] as never[]);
  });
  await page.goto('/notes');
  await expect(page.getByText('Без названия')).toBeVisible();
  const bad = await scanThemes(page, 'заметки');
  // Папки — в шторке слева (решение Влада 07.12.2026): все цвета там, «Все
  // заметки» подсвечены; затем — подсветка открытой папки.
  const drawer = page.locator('[class*="animate-drawer-in"]');
  await page.evaluate(() => document.documentElement.classList.remove('light'));
  await openFoldersDrawer(page);
  await expect(page.getByText('Папка 47', { exact: true })).toBeAttached();
  bad.push(...(await scanThemes(page, 'шторка папок', drawer)));
  // Синий, чёрный, каменный — самые тёмные в наборе.
  for (const i of [5, 9, 47]) {
    await page.evaluate(() => document.documentElement.classList.remove('light'));
    await drawer.locator(`[data-folder-id="cf${i}"]`).click();
    await openFoldersDrawer(page);
    bad.push(...(await scanThemes(page, `шторка: открытая папка ${i}`, drawer)));
  }
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Проект любого цвета из набора: цифра у имени в тёмной теме — цветом проекта
// (в светлой серая), точка — им же в обеих. С чёрным цифра пропадала: 1.12.
test('задачи: у проекта любого цвета видны и цифра, и точка', async ({ page }) => {
  await openApp(page, '/tasks');
  const names = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { SWATCHES } = await import('/src/lib/colors.ts');
    const now = new Date().toISOString();
    await db.projects.bulkPut(SWATCHES.map(({ value: color, name }, i) => ({
      id: `cp${i}`, createdAt: now, updatedAt: now, deletedAt: null, name, color, emoji: '📁', parentId: null, sortOrder: i, archivedAt: null,
    })) as never[]);
    return SWATCHES.map((s) => s.name);
  });
  await page.goto('/tasks');
  await expect(page.getByText('Каменный', { exact: true })).toBeAttached();
  const bad = await scanThemes(page, 'проекты');
  const dot = (name: string) => page.locator('section', { has: page.getByText(name, { exact: true }) }).locator('.user-tone').first();
  // Классические (первые 12) залиты чистым цветом, 3:1 у них держит кромка.
  bad.push(...(await weakMarks(page, names.map((n, i) => [`точка «${n}»`, dot(n), i < 12 ? 'boxShadow' : 'backgroundColor'] as [string, Locator, MarkProp]))));
  // После замера стоит светлая тема: жёлтый в ней жёлтый, а не горчичный.
  await expect(dot('Жёлтый')).toHaveCSS('background-color', 'rgb(255, 230, 0)');
  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Выбранный день барабана стоит на золотой подложке — поверхность светлее (в
// тёмной теме) той, к которой подобран тон меток: чёрный давал там 2.66.
test('барабан тренировок: точка любого классического цвета видна и на выбранном дне', async ({ page }) => {
  await openApp(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const now = new Date().toISOString();
    await db.workouts.put({
      id: 'cw', createdAt: now, updatedAt: now, deletedAt: null, date: todayKey(), type: 'run', minutes: 30,
      distanceKm: null, effort: null, note: '', source: 'manual',
    } as never);
  });
  await page.goto('/more/health');
  // Подложка — соседний слой под лентой, а weakMarks берёт фон у предков.
  await page.addStyleTag({ content: '[data-testid=workout-week] [aria-pressed=true] { background: var(--lh-accent-dim) }' });
  const dot = page.getByTestId('workout-week').locator('[aria-pressed=true] .user-tone');
  const bad: string[] = [];
  for (const color of ['#000000', '#a42bf2', '#ff8000']) {
    await page.evaluate(async (workoutColor) => {
      const { db } = await import('/src/db/db.ts');
      await db.settings.update('app', { workoutColor });
    }, color);
    await expect.poll(() => dot.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe(
      { '#000000': 'rgb(0, 0, 0)', '#a42bf2': 'rgb(164, 43, 242)', '#ff8000': 'rgb(255, 128, 0)' }[color],
    );
    bad.push(...(await weakMarks(page, [[`точка ${color}`, dot, 'boxShadow']])));
  }
  expect(bad).toEqual([]);
});

// Кнопки, перекрашенные через className, проигрывали классу варианта Button:
// классы склеиваются строкой, оба в одном слое, и побеждает тот, что ниже в
// собранном CSS. «Исключить» (primary) выходила белым по золоту — 2.29:1,
// «Очистить день» (ghost) — золотом вместо красного, что контраст не ловит:
// золото на шторке AA проходит. Поэтому, кроме замера, — сверка с токеном.
// Обе шторки открываются только действием, обход SCREENS их не видит.
// Заодно — красный на своей подложке: выбранный уровень, день кровотечения
// в календаре, «Удалить группу». Светлый --app-danger подбирался без неё, и
// все три шли на 4.27–4.29.
test('шторки «Исключить» и «Очистить день»: красные и не ниже AA в обеих темах', async ({ page }) => {
  const sheet = page.locator('[class*="animate-sheet-up"]');
  /** Цвет элемента — ровно токен. Пробный элемент нужен, чтобы оба значения
   *  сериализовал один движок: в токене 'oklch(0.70 …)', в стиле 'oklch(0.7 …)'. */
  const isToken = (loc: Locator, prop: 'color' | 'backgroundColor', token: string) =>
    loc.evaluate((el, [p, tk]) => {
      const probe = document.createElement('i');
      probe.style[p] = `var(${tk})`;
      document.body.append(probe);
      const want = getComputedStyle(probe)[p];
      probe.remove();
      return getComputedStyle(el)[p] === want;
    }, [prop, token] as const);
  const bad: string[] = [];
  const both = async (where: string, check: () => Promise<void>, root = sheet) => {
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate((t) => document.documentElement.classList.toggle('light', t === 'light'), theme);
      await page.waitForTimeout(400);
      await check();
      for (const f of await scan(page, root)) bad.push(`${where} (${theme}) — «${f.что}» ${f.контраст}:1 (нужно ${f.нужно})`);
    }
  };

  await openApp(page, '/more/family');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey, generateBoxKeyPair, exportBoxPublic, exportBoxPrivate } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    const ts = new Date().toISOString();
    const mine = await generateBoxKeyPair();
    // ownerSecret — иначе кнопки исключения нет вовсе (её видит только создатель).
    // undeliveredKeys и ключи конвертов — для карточки повтора раздачи ключа.
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши',
      selfMemberId: 'me', lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: ts,
      keyEpoch: 0, keyRing: { '0': key }, ownerSecret: 's', undeliveredKeys: ['Отец'],
      boxPriv: await exportBoxPrivate(mine.privateKey), boxPub: await exportBoxPublic(mine.publicKey),
    } as never);
    await db.familyMembers.bulkPut([
      { id: 'me', familyId: 'f1', seq: 1, displayName: 'Влад', color: '#5b7cfa', joinedAt: ts, leftAt: null, removedAt: null },
      { id: 'p1', familyId: 'f1', seq: 2, displayName: 'Отец', color: '#10b981', joinedAt: ts, leftAt: null, removedAt: null,
        boxPub: await exportBoxPublic((await generateBoxKeyPair()).publicKey) },
    ] as never[]);
  });
  await page.goto('/more/family?g=f1');
  await openFamilyCard(page);
  // Карточка повтора раздачи ключа: вторичный и красный текст на жёлтой
  // подложке. Сеть в тестах оборвана — повтор не дойдёт, и покажется красный.
  await page.getByRole('button', { name: 'Отправить ключ ещё раз' }).click();
  const again = page.getByText('Снова не дошло. Проверьте интернет и попробуйте ещё раз.');
  await expect(again).toBeVisible();
  await both('карточка «Новый ключ дошёл не до всех»', async () => {}, again.locator('..'));
  // «Удалить группу» — красный текст строкой в карточке группы.
  const dropGroup = page.getByRole('button', { name: 'Удалить группу' });
  await both('участники: «Удалить группу»', async () => {}, dropGroup);
  await page.getByRole('button', { name: 'Исключить Отец' }).click();
  const remove = sheet.getByRole('button', { name: 'Исключить', exact: true });
  await expect(remove).toBeEnabled();
  await both('исключение', async () => {
    expect.soft(await isToken(remove, 'backgroundColor', '--app-danger-fill'), 'фон «Исключить» не красный').toBe(true);
  });
  await sheet.getByRole('button', { name: 'Отмена' }).click();
  await expect(sheet).toHaveCount(0);

  await page.goto('/more/cycle');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const repo = await import('/src/lib/cycle/cycleRepo.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const ts = new Date().toISOString();
    await repo.ensureCycleSetup();
    // С кровотечением: выбранный чип уровня — красный текст на своей подложке
    // /15. Светлый --app-danger подбирался по трём поверхностям без неё, и чип
    // шёл на 4.27.
    await db.cycleDays.put({
      date: todayKey(), note: 'Голова', bleeding: 'medium', isBleedingDay: 1, symptomKeys: [],
      createdAt: ts, updatedAt: ts, source: 'user',
    } as never);
    await repo.rebuildCycles();
  });
  await page.getByRole('button', { name: 'Отметить сегодня', exact: true }).click();
  const clear = sheet.getByRole('button', { name: 'Очистить день' });
  await expect(clear).toBeVisible();
  await expect(sheet.getByRole('button', { name: /Умеренно/ })).toHaveAttribute('aria-pressed', 'true');
  await both('журнал дня', async () => {
    expect.soft(await isToken(clear, 'color', '--app-danger'), '«Очистить день» не красная').toBe(true);
  });
  await sheet.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  bad.push(...(await scanThemes(page, 'календарь цикла: день кровотечения')));

  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Женские дни: шторка цикла (выбранная причина), отметка «не учитывается» в
// списке, поле своего симптома и ошибка о занятом названии — открываются только
// действием, обход по адресам их не видит.
test('женские дни: шторка цикла и свои симптомы — AA в обеих темах', async ({ page }) => {
  const bad: string[] = [];
  const sheet = page.getByRole('dialog');
  await page.clock.setFixedTime(new Date('2026-07-25T12:00:00'));
  await openApp(page, '/more/cycle');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const repo = await import('/src/lib/cycle/cycleRepo.ts');
    const ts = new Date().toISOString();
    await repo.addCustomSymptom('Звон в ушах');
    await repo.addCustomSymptom('Сладкое');
    await db.cycleDays.bulkPut(['2026-06-12', '2026-07-10'].map((date) => ({
      date, bleeding: 'medium' as const, isBleedingDay: 1 as const, symptomKeys: [], createdAt: ts, updatedAt: ts, source: 'user' as const,
    })));
    await repo.rebuildCycles();
  });
  await page.goto('/more/cycle/year');
  await page.getByTestId('year-cycle').click();
  await sheet.getByRole('button', { name: 'Болезнь', exact: true }).click();
  bad.push(...(await scanThemes(page, 'шторка цикла: причина выбрана')));
  await sheet.getByRole('button', { name: 'Не считать этот цикл', exact: true }).click();
  await expect(page.getByTestId('year-cycle')).toContainText('не учитывается');
  bad.push(...(await scanThemes(page, 'обзор года: цикл не учитывается')));
  await page.getByTestId('year-cycle').click();
  await expect(sheet.getByRole('button', { name: 'Снова считать', exact: true })).toBeVisible();
  bad.push(...(await scanThemes(page, 'шторка цикла: не учитывается')));

  await page.goto('/more/cycle');
  await page.getByRole('button', { name: 'Отметить сегодня', exact: true }).click();
  await sheet.getByRole('button', { name: '+ Свой симптом', exact: true }).click();
  await sheet.getByLabel('Название симптома').fill('Озноб');
  bad.push(...(await scanThemes(page, 'отметка дня: поле своего симптома')));

  await page.goto('/more/cycle/settings');
  await page.getByRole('button', { name: 'Звон в ушах', exact: true }).click();
  await sheet.getByLabel('Название', { exact: true }).fill('Сладкое');
  await expect(sheet.getByText('Такой симптом уже есть')).toBeVisible();
  bad.push(...(await scanThemes(page, 'шторка симптома: название занято')));

  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Карточка обязана отличаться от фона под ней.
//
// Проверки выше меряют текст на поверхности. А поверхность может слиться с
// фоном, и тогда текст читается, но списка как предмета на экране нет: строки
// висят в пустоте. Так и было — 1.09:1 между карточкой и фоном, то есть
// граница существовала только в разметке.
//
// Порог 1.12 — не идеал, а нижняя граница «видно, что это карточка». Ставить
// выше нельзя произвольно: светлее фон под светлым текстом означает меньше
// контраст самого текста, и это уже разговор с владельцем, а не правка.
test('тёмная тема: карточка отличается от фона', async ({ page }) => {
  await openApp(page, '/tasks');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.projects.put({ ...base('c1'), name: 'Дела', color: '#5b7cfa', emoji: '📁', sortOrder: 1000, archivedAt: null } as never);
    await db.tasks.put({
      ...base('ct1'), title: 'Задача', notes: '', projectId: 'c1', goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null,
      completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1000,
    } as never);
  });
  await page.goto('/tasks');
  await expect(page.getByText('Задача', { exact: true }).first()).toBeVisible();

  const ratio = await page.evaluate(() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 1;
    const ctx = cv.getContext('2d', { willReadFrequently: true })!;
    // Через canvas: getComputedStyle отдаёт oklch(...), и наивный разбор читал
    // бы три числа как RGB.
    const lum = (css: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      const ch = (v: number) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    const card = document.querySelector('.card');
    if (!card) throw new Error('карточки на экране нет — проверять нечего');
    const cardBg = getComputedStyle(card).backgroundColor;
    // Подложку ищем ВВЕРХ по предкам до первого непрозрачного фона, а не берём
    // с body: у body намеренно стоит цвет таб-бара (он виден только в зазорах
    // safe-area), а сам экран рисует каркас приложения. Замер по body показывал
    // 1.01:1 и говорил про несуществующую пару цветов.
    let node: HTMLElement | null = card.parentElement;
    let pageBg = 'rgb(0, 0, 0)';
    while (node) {
      const bg = getComputedStyle(node).backgroundColor;
      if (bg && !/rgba?\(0, 0, 0, 0\)|transparent/.test(bg)) {
        pageBg = bg;
        break;
      }
      node = node.parentElement;
    }
    const a = lum(cardBg);
    const b = lum(pageBg);
    const hi = Math.max(a, b);
    const lo = Math.min(a, b);
    return (hi + 0.05) / (lo + 0.05);
  });

  expect(ratio, `карточка сливается с фоном: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(1.12);
});

// Редактор заметки в облике Abacus (макет 05, 20.11.2026): полоса на холсте
// нижнего меню, золотая «Скрыть клавиатуру», плашка «Сохранено» на surface-2,
// вложение на surface с плиткой surface-2, подпись даты, меню «⋯» с красным
// «Удалить». Обход SCREENS видит только /notes — редактор живёт по адресу с id.
// Кольцо пункта чек-листа — рамка псевдоэлемента, обычный замер её не видит:
// меряется отдельно, графика — от 3:1 (у #4A4945 макета было 1.98 и 2.70).
test('редактор заметки: полоса, плашка «Сохранено», вложение, меню и кольцо чек-листа — AA в обеих темах', async ({ page }) => {
  await openApp(page, '/notes', { seenHints: ['note-editor-tricks'] });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.noteFolders.put({ id: 'cf1', name: 'Работа', emoji: '💼', color: '#5b7cfa', parentId: null, sortOrder: 1000, createdAt: ts, updatedAt: ts, deletedAt: null } as never);
    await db.notes.put({
      id: 'cn1', createdAt: ts, updatedAt: ts, deletedAt: null, title: 'Конференция', pinned: true, folderId: 'cf1', tags: [],
      content: 'Конференция<div>Главное за день.</div><h2>Что забрать</h2>'
        + '<ul class="cl"><li data-done="1">Разбор когорт</li><li>Один показатель</li></ul>'
        + '<blockquote>Продукт — это привычка</blockquote><ol><li>Написать Игорю</li></ol>',
    } as never);
    await db.noteFiles.put({
      id: 'cnf1', createdAt: ts, updatedAt: ts, deletedAt: null, noteId: 'cn1', fileId: 'cnf', idx: 0, total: 1,
      name: 'retention.pdf', mime: 'application/pdf', size: 4_404_019, data: 'data:application/pdf;base64,JVBERi0=',
    } as never);
  });
  await page.goto('/notes/cn1');
  await expect(page.getByText('· Работа')).toBeVisible();
  // Плашка гаснет сама через 2 с — держим её анимацию, чтобы замер застал
  // плашку видимой в обеих темах.
  await page.locator('.note-editor h2').click();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  const saved = page.getByText('Сохранено', { exact: true });
  await expect(saved).toHaveClass(/opacity-100/);
  await saved.evaluate((el) => el.getAnimations().forEach((a) => a.pause()));
  // Чужая правка при курсоре в тексте — плашка предупреждения (NOTES-4).
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.notes.update('cn1', { content: 'Конференция<div>С телефона</div>', updatedAt: new Date(Date.now() + 60_000).toISOString() });
  });
  await expect(page.getByText(/Заметку изменили на другом устройстве/)).toBeVisible();
  const bad = await scanThemes(page, 'редактор заметки');

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => document.documentElement.classList.toggle('light', t === 'light'), theme);
    await page.waitForTimeout(400);
    const ring = await page.evaluate(() => {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 1;
      const ctx = cv.getContext('2d', { willReadFrequently: true })!;
      const lum = (css: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000';
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        const ch = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
      };
      const li = document.querySelector('.note-editor ul.cl > li:not([data-done])')!;
      const ringColor = getComputedStyle(li, '::before').borderTopColor;
      // Фон под кольцом — первый непрозрачный фон вверх по предкам.
      let bg = 'rgb(0, 0, 0)';
      for (let n: Element | null = li; n; n = n.parentElement) {
        const c = getComputedStyle(n).backgroundColor;
        if (c && !/rgba?\(0, 0, 0, 0\)|transparent/.test(c)) {
          bg = c;
          break;
        }
      }
      const [hi, lo] = [lum(ringColor), lum(bg)].sort((a, b) => b - a);
      return +((hi + 0.05) / (lo + 0.05)).toFixed(2);
    });
    if (ring < 3) bad.push(`кольцо чек-листа (${theme}) — ${ring}:1 (нужно 3)`);
  }

  await page.getByRole('button', { name: 'Ещё', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Удалить', exact: true })).toBeVisible();
  bad.push(...(await scanThemes(page, 'меню «⋯» редактора')));

  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Живая тренировка (канва design/workout-live, вариант Б, 13.12.2026; §21):
// экран подхода с кнопками музыки, «Заметка», «все отмечено», отдых, итог с
// выбранными самочувствием и «Как прошло», форма по шаблону до старта,
// «Перед стартом», «Вся программа», строка над таб-баром и «Идёт тренировка»
// на «Сегодня». Слой есть только при засеянной тренировке — обход SCREENS его
// не видит.
test('живая тренировка: подход, отдых, итог, «Перед стартом», программа и строка — AA в обеих темах', async ({ page }) => {
  test.setTimeout(60_000); // дюжина экранов по две темы
  await openApp(page, '/more/health', { workoutMusic: true });
  const screen = page.getByTestId('live-workout');
  const main = page.getByTestId('live-main-button');
  const sheet = page.locator('body > div.fixed.inset-0.z-50').last();
  const bad: string[] = [];

  // Прошлая запись — с ней на экране и в шторке веса строка «В прошлый раз».
  await seedPast(page, ['Подтягивания с поясом'], true);
  await seedLiveWorkout(page);
  await page.goto('/more/health');
  await expect(main).toHaveText('Подход 2 из 4 — готово');
  await expect(screen.getByRole('link', { name: 'Следующий трек' })).toBeVisible();
  await expect(screen.getByRole('button', { name: /^В прошлый раз/ })).toBeVisible();
  bad.push(...(await scanThemes(page, 'подход', screen)));

  await screen.getByRole('button', { name: 'Вес и повторы' }).click();
  await expect(sheet.getByText(/^В прошлый раз/)).toBeVisible();
  bad.push(...(await scanThemes(page, 'вес и повторы', sheet)));
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  await expect(sheet).toHaveCount(0);

  // В засеянной тренировке одна заметка — «Уже записано · 1» тоже в кадре.
  await screen.getByRole('button', { name: 'Заметка' }).click();
  await expect(sheet).toContainText('Уже записано · 1');
  bad.push(...(await scanThemes(page, 'заметка', sheet)));
  await sheet.getByRole('button', { name: /Пояс натирает/ }).click();
  await expect(sheet.getByRole('button', { name: 'Удалить' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'правка заметки', sheet)));
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  await expect(sheet).toHaveCount(0);

  await screen.getByRole('button', { name: 'Вся программа' }).click();
  await expect(sheet.getByRole('button', { name: 'Снять отметку: Дорожка, подход 1' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'вся программа', sheet)));

  await seedLiveWorkout(page, { restMs: 100_000 });
  await page.goto('/more/health');
  await expect(main).toHaveText('Пропустить отдых');
  bad.push(...(await scanThemes(page, 'отдых', screen)));

  await seedLiveWorkout(page, { done: TRAINING_A_SETS });
  await page.goto('/more/health');
  await expect(main).toHaveText('Закончить тренировку');
  bad.push(...(await scanThemes(page, 'все подходы отмечены', screen)));

  await seedLiveWorkout(page, { view: 'mini' });
  await page.goto('/');
  const todayLive = page.getByTestId('sport-today-live');
  await expect(todayLive).toContainText('Идёт тренировка');
  bad.push(...(await scanThemes(page, '«Идёт тренировка» на «Сегодня»', todayLive)));

  await seedLiveWorkout(page, { view: 'mini', restMs: 100_000 });
  await page.goto('/more/health');
  const mini = page.getByTestId('live-mini');
  await expect(mini).toContainText('Отдых');
  bad.push(...(await scanThemes(page, 'строка над таб-баром', mini)));

  await seedLiveWorkout(page, { view: 'finish', plan: true });
  // Забыли закончить: предупреждение под видами — тоже в кадре.
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('life-hub-workout-live')!);
    localStorage.setItem('life-hub-workout-live', JSON.stringify({ ...s, startedAt: s.startedAt - 6 * 3_600_000 }));
  });
  await page.goto('/more/health');
  const finish = page.getByTestId('live-finish');
  await expect(finish.getByText('Похоже, тренировку забыли закончить. Проверьте минуты.')).toBeVisible();
  await expect(page.getByTestId('live-made').getByText('по плану')).toBeVisible();
  await finish.getByRole('button', { name: '3 — Рабочий режим' }).click();
  await finish.getByRole('button', { name: 'Тяжело', exact: true }).click();
  await expect(finish.getByRole('button', { name: 'Тяжело', exact: true })).toHaveAttribute('aria-pressed', 'true');
  bad.push(...(await scanThemes(page, 'итог', screen)));

  await page.evaluate(() => localStorage.removeItem('life-hub-workout-live'));
  await page.evaluate(async (items) => {
    const { addTemplate } = await import('/src/features/health/templateRepo.ts');
    await addTemplate({ name: 'Тренировка А', items } as never);
  }, TRAINING_A_ITEMS);
  await page.goto('/more/health');
  await page.getByRole('button', { name: 'По шаблону: Тренировка А' }).click();
  await expect(sheet.getByText('или записать прошедшую')).toBeVisible();
  bad.push(...(await scanThemes(page, 'форма по шаблону до старта', sheet)));
  await page.getByRole('button', { name: 'Начать тренировку' }).click();
  const start = page.getByTestId('live-start-sheet');
  await start.getByRole('button', { name: '4 — Хорошо' }).click();
  await start.getByRole('button', { name: /^0,75\sл$/ }).click();
  await expect(start.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  bad.push(...(await scanThemes(page, 'перед стартом', sheet)));

  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});

// Метки без текста — рамка галочки, точка проекта, полоса, столбик, пустая
// отметка, ручка переключателя: графика, от 3:1 (WCAG 1.4.11). scan() выше их
// не видит: он меряет текст и иконки. Как это ломалось (канва
// design/visible-details, 23.12.2026): белая галочка на белой карточке — 1.00,
// пустые точки «Помогает» — 1.12, столбики прошлых дней — 1.12.
type MarkProp = 'backgroundColor' | 'borderTopColor' | 'boxShadow' | 'stroke';
async function weakMarks(page: Page, marks: Array<[string, Locator, MarkProp]>): Promise<string[]> {
  const bad: string[] = [];
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => document.documentElement.classList.toggle('light', t === 'light'), theme);
    // Цвета меняются с переходом — мерить посреди него значит мерить смесь тем.
    await page.waitForTimeout(400);
    for (const [name, loc, prop] of marks) {
      const r = await loc.first().evaluate((el, prop) => {
        const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!;
        const px = (css: string) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = css;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
          return [r, g, b, a / 255];
        };
        const over = (fg: number[], bg: number[]) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3]));
        const lum = (c: number[]) => {
          const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const stack: number[][] = [];
        for (let n = el.parentElement; n; n = n.parentElement) {
          const c = px(getComputedStyle(n).backgroundColor);
          if (c[3] > 0) stack.push(c);
          if (c[3] === 1) break;
        }
        const bg = stack.reduceRight((under, c) => over(c, under), [0, 0, 0]);
        // У тени цвет — первым: «rgb(…) 0px 0px 0px 1px inset»; Tailwind
        // дописывает пустые слои, прозрачные пропускаем.
        const css = getComputedStyle(el)[prop];
        const colors = prop === 'boxShadow' ? (css.match(/[a-z]+\([^)]*\)/g) ?? []) : [css];
        const fg = colors.map(px).find((c) => c[3] > 0) ?? [0, 0, 0, 0];
        for (let n: Element | null = el; n; n = n.parentElement) fg[3] *= Number(getComputedStyle(n).opacity);
        const [x, y] = [lum(over(fg, bg)), lum(bg)].sort((p, q) => q - p);
        return +((x + 0.05) / (y + 0.05)).toFixed(2);
      }, prop);
      if (r < 3) bad.push(`${name} (${theme}) — ${r}:1`);
    }
  }
  return bad;
}

test('метки и пустые отметки видны: графика от 3:1 в обеих темах', async ({ page }) => {
  test.setTimeout(60_000); // десяток экранов по две темы
  await openApp(page);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey, addDaysKey } = await import('/src/lib/dates.ts');
    const now = new Date().toISOString();
    const base = (id: string) => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
    await db.settings.update('app', { gender: 'female' });
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await db.projects.put({ ...base('mp'), name: 'Белый проект', color: '#ffffff', emoji: '📁', sortOrder: 1, archivedAt: null } as never);
    const task = (id: string, title: string, extra: object) => ({
      ...base(id), title, notes: '', projectId: 'mp', goalId: null, priority: 0, dueDate: null, dueTime: null, duration: null,
      remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1, ...extra,
    });
    await db.tasks.bulkPut([
      task('mt1', 'Задача с фото', { priority: 1, dueDate: todayKey(), photos: [png, png] }),
      task('mt2', 'Сделано вчера', { completedAt: new Date(Date.now() - 864e5).toISOString(), photos: [png] }),
    ] as never[]);
    await db.goals.put({
      ...base('mg'), title: 'Белая цель', description: '', targetDate: null, status: 'active', progressMode: 'manual', progressManual: 40,
      targetValue: null, currentValue: null, unitLabel: '', color: '#ffffff', sortOrder: 0,
    } as never);
    await db.habits.put({
      ...base('mh'), name: 'Белая привычка', emoji: '💧', color: '#ffffff', schedule: { type: 'daily' }, target: null, unit: '',
      goalId: null, archivedAt: null, sortOrder: 0,
    } as never);
    await db.habits.put({
      ...base('mz'), name: 'Замороженная', emoji: '💧', color: '#ffffff', schedule: { type: 'daily' }, target: null, unit: '',
      goalId: null, archivedAt: null, sortOrder: 1, frozenRanges: [{ from: todayKey(), origin: 'manual' }],
    } as never);
    await db.energyLogs.put({ ...base('mel'), date: addDaysKey(todayKey(), -9), level: 4 } as never);
    await db.energyItems.put({
      ...base('me'), title: 'Прогулка', description: '', category: 'Тело', effectiveness: 2, effort: 'low', sortOrder: 0,
    } as never);
    await db.learningItems.put({
      ...base('ml'), title: 'Книга', author: '', kind: 'book', status: 'inProgress', goalId: null, progressUnit: 'pages', progressTarget: 300,
      progressCurrent: 120, notes: '', startedAt: now, finishedAt: null, dueDate: addDaysKey(todayKey(), 30),
    } as never);
    const cycle = await import('/src/lib/cycle/cycleRepo.ts');
    await cycle.ensureCycleSetup();
    await cycle.updateCycleSettings({ fertilityDisplay: 'probability_map' });
    await db.cycleDays.bulkPut([0, 1, 2, 3].map((k) => ({
      date: addDaysKey(todayKey(), -7 - 28 * k), bleeding: 'medium', isBleedingDay: 1, symptomKeys: [],
      createdAt: now, updatedAt: now, source: 'user',
    })) as never[]);
    await cycle.rebuildCycles();
  });
  const bad: string[] = [];
  const check = async (path: string, marks: Array<[string, Locator, MarkProp]>) => {
    await page.evaluate(() => document.documentElement.classList.remove('light'));
    await page.goto(path);
    await expect(marks[0][1].first()).toBeVisible();
    bad.push(...(await weakMarks(page, marks)));
  };
  const at = (css: string) => page.locator(css);

  await check('/tasks', [
    ['галочка задачи', page.getByRole('button', { name: 'Выполнить' }), 'borderTopColor'],
    ['точка проекта', at('span[aria-hidden].size-2\\.5.rounded-full'), 'boxShadow'],
    ['полоса низкого приоритета', at('[data-task-id="mt1"] span[aria-hidden].w-1'), 'backgroundColor'],
  ]);
  // Отметка о фото — золотой капсулой, а не серым среди серого; у сделанной
  // задачи она остаётся в строке меты.
  const photo = page.getByRole('button', { name: 'Открыть фото' });
  await expect(photo).toHaveClass(/bg-lh-accent-dim/);
  await page.getByRole('button', { name: /^Выполненные/ }).click();
  await expect(photo.nth(1)).toBeVisible();
  await expect(photo.nth(1)).not.toHaveClass(/bg-lh-accent-dim/);
  bad.push(...(await scanThemes(page, 'задачи с фото и «Выполненные»')));
  bad.push(...(await weakMarks(page, [['отмеченная галочка', page.getByRole('button', { name: 'Снять отметку' }), 'borderTopColor']])));
  await page.getByText('Задача с фото').click();
  const grip = at('.w-9.h-1');
  await expect(grip).toBeVisible();
  bad.push(...(await weakMarks(page, [['ручка шторки', grip, 'backgroundColor'], ['точка проекта в шапке', at('h2 span[aria-hidden].size-2'), 'boxShadow']])));

  await check('/calendar', [['точка задач на выбранном дне', at('button[aria-label*="выбрано"] span.size-1\\.5'), 'backgroundColor']]);
  await check('/goals', [['кольцо цели', at('svg circle:nth-child(2)'), 'stroke']]);
  await check('/goals/mg', [['точка цели', at('span.size-2.rounded-full'), 'boxShadow']]);
  await check('/more/habits', [['галочка привычки', page.getByRole('button', { name: 'Выполнить' }), 'borderTopColor']]);
  await expect(page.getByText(/Заморожена с/)).toBeVisible();
  bad.push(...(await scanThemes(page, 'замороженная привычка')));
  await check('/more/energy', [
    ['столбик прошлой недели', at('button[aria-label$="Хорошо"] span.rounded-sm'), 'backgroundColor'],
    ['день без отметки', at('button[aria-label$="нет отметки"] span.rounded-sm'), 'backgroundColor'],
    ['пустая точка «Помогает»', at('span.size-1\\.5.rounded-full:last-child'), 'boxShadow'],
  ]);
  await check('/more/learning/ml', [['день без занятий', at('.h-20 .rounded-md'), 'backgroundColor']]);
  await check('/stats', [
    ['столбик прошлого дня', at('.h-28 .rounded-\\[4px\\]'), 'backgroundColor'],
    ['«Не выполнено» в полосе', at('.h-full.ring-inset'), 'boxShadow'],
  ]);
  await check('/more/focus', [
    ['круг впереди', page.getByTestId('cycle-dots').locator('span:last-child'), 'boxShadow'],
    ['выключенный переключатель', at('[role=switch][aria-checked=false] > span'), 'boxShadow'],
    ['ручка выключенного', at('[role=switch][aria-checked=false] > span > span'), 'backgroundColor'],
  ]);
  await check('/more/settings', [['ручка включённого', at('[role=switch][aria-checked=true] > span > span'), 'backgroundColor']]);
  await check('/more/settings/sections', [['ручка включённого раздела', at('button[aria-label^="Выключить раздел"] > span'), 'backgroundColor']]);
  await page.getByRole('button', { name: /^Выключить раздел/ }).last().click();
  await expect(at('button[aria-label^="Включить раздел"]').first()).toBeVisible();
  bad.push(...(await weakMarks(page, [['выключенный раздел', at('button[aria-label^="Включить раздел"]'), 'boxShadow']])));
  // Ступени фертильных дней различает форма: бледным не должен быть и пунктир.
  await check('/more/cycle', [
    ['черта «вероятнее всего»', at('[data-fertile=likely]'), 'borderTopColor'],
    ['пунктир «возможно»', at('[data-fertile=possible]'), 'borderTopColor'],
    ['менструация на полосе', at('[data-phase=period]'), 'backgroundColor'],
    ['пунктир на полосе', at('[data-phase=possible] > b'), 'borderTopColor'],
  ]);
  await check('/more/cycle/settings', [['пустая галочка', at('[role=switch][aria-checked=false] > span[aria-hidden]'), 'borderTopColor']]);

  expect(bad, `слабых меток: ${bad.length}`).toEqual([]);
});

// История замеров (telo-9): график с целью, список и формы открываются только с
// карточек — обход SCREENS видит вкладку «Тренировки» и пустые «Замеры».
test('замеры: карточки, график с целью, правка и свой показатель — AA в обеих темах', async ({ page }) => {
  await openApp(page, '/more/health');
  await seedMeasures(page);
  await page.getByRole('button', { name: 'Замеры' }).click();
  await expect(page.getByTestId('own-measures')).toContainText('Талия');
  const sheet = page.locator('body > div.fixed.inset-0.z-50').last();
  const bad: string[] = [];
  bad.push(...(await scanThemes(page, 'вкладка')));

  await page.getByTestId('measure-weight').getByRole('button', { name: 'Вес', exact: true }).click();
  await expect(page.getByTestId('measure-goal-line')).toHaveCount(1);
  bad.push(...(await scanThemes(page, 'история', sheet)));
  // Линия замеров и пунктир цели — метки: 3:1 к шторке.
  const chart = page.getByTestId('measure-chart');
  bad.push(...(await weakMarks(page, [
    ['линия замеров', chart.locator('g'), 'stroke'],
    ['пунктир цели', page.getByTestId('measure-goal-line'), 'stroke'],
  ])));
  await page.getByTestId('measure-point').click();
  await expect(sheet.getByRole('button', { name: 'Удалить замер за этот день' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'правка дня', sheet)));
  await sheet.getByRole('button', { name: 'Закрыть' }).click();
  await page.getByRole('button', { name: /^Цель/ }).click();
  await expect(sheet.getByRole('button', { name: 'Убрать цель' })).toBeVisible();
  bad.push(...(await scanThemes(page, 'цель', sheet)));

  expect(bad, `пар ниже порога: ${bad.length}`).toEqual([]);
});
