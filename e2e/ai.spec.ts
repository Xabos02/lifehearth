import type { Page } from '@playwright/test';
import { openApp, test, expect } from './fixtures';

// Раздел «ИИ». Воркер в изоляции недоступен, поэтому эндпоинт /ai/chat
// мокается на уровне сети — готовым JSON (формат echoReply) или SSE-потоком.

const GEMMA = '@cf/google/gemma-4-26b-a4b-it';

/** Синк-конфиг напрямую в Dexie: с ним ассистент авторизуется аккаунтом
 *  синхронизации, без него — ключом устройства. */
async function seedSyncAccount(page: Page) {
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    await db.sync.put({
      id: 'config',
      accountId: 'acc-e2e',
      authToken: 'tok-e2e',
      key: await generateKey(),
      enabled: true,
      lastPullAt: '',
      lastPushAt: '',
      lastSyncedAt: '',
    });
  });
}

test('раздел «ИИ» есть на «Главной» без всяких настроек', async ({ page }) => {
  await openApp(page, '/home');
  // Новинка — первой в списке «Главной», без «Показать ещё».
  await page.getByRole('link', { name: 'ИИ Чат с языковой моделью' }).click();
  await expect(page.getByPlaceholder('Сообщение…')).toBeVisible();
});

test('первый вход заводит ровно один чат — и после перезагрузки он всё ещё один', async ({ page }) => {
  await openApp(page, '/more/ai');
  await expect(page.getByPlaceholder('Сообщение…')).toBeVisible();
  await expect
    .poll(async () => page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.llmChats.toArray()).filter((c) => !c.deletedAt).length;
    }))
    .toBe(1);

  await page.goto('/more/ai');
  await expect(page.getByPlaceholder('Сообщение…')).toBeVisible();
  // Ждём вторичного захода эффекта: число чатов не должно вырасти.
  await page.waitForTimeout(400);
  const after = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.llmChats.toArray()).filter((c) => !c.deletedAt).length;
  });
  expect(after).toBe(1);
});

test('без синхронизации ассистент отвечает: ключ устройства заводится один раз и помнится', async ({ page }) => {
  const accounts: string[] = [];
  await page.route('**/ai/chat', (route) => {
    accounts.push(route.request().headers()['x-account'] ?? '');
    return route.fulfill({ contentType: 'application/json', json: { content: 'Отвечаю.', model: GEMMA, usage: { in: 1, out: 1 } } });
  });
  await openApp(page, '/more/ai');
  const input = page.getByPlaceholder('Сообщение…');
  await input.fill('привет');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('Отвечаю.')).toBeVisible();

  await page.reload();
  await input.fill('ещё раз');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('Отвечаю.')).toHaveCount(2);

  expect(accounts).toHaveLength(2);
  expect(accounts[0]).toMatch(/^ai-/);
  expect(accounts[1]).toBe(accounts[0]);
});

test('живой провайдер: SSE-стрим печатается, выбранная модель уходит в запрос, обрыв по length виден', async ({ page }) => {
  // Мок SSE-ответа воркера: формат OpenAI chat completions + include_usage.
  const sse = [
    'data: {"choices":[{"delta":{"content":"Стрим "},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{"content":"работает"},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":40,"completion_tokens":9}}',
    'data: [DONE]',
    '',
  ].join('\n\n');
  const models: string[] = [];
  await page.route('**/ai/chat', (route) => {
    models.push((route.request().postDataJSON() as { model: string }).model);
    return route.fulfill({ contentType: 'text/event-stream', body: sse });
  });
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);
  // Модель выбирается в композере и запоминается в чате.
  await page.getByRole('button', { name: 'Модель' }).click();
  await page.getByRole('button', { name: /Qwen 3\.8/ }).click();

  await page.getByPlaceholder('Сообщение…').fill('стримни');
  await page.getByRole('button', { name: 'Отправить' }).click();

  await expect(page.getByText('Стрим работает')).toBeVisible();
  await expect(page.getByText('40→9')).toBeVisible();
  // Ответ упёрся в max_tokens — приписка об обрыве обязана быть видимой.
  await expect(page.getByText('Ответ обрезан лимитом токенов.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Дописать' })).toBeVisible();
  expect(models).toEqual(['@cf/qwen/qwen3.8-27b']);
});

test('уход с экрана посреди ответа его не обрывает: вернулся — ответ на месте', async ({ page }) => {
  // Раньше прогон жил в экране и обрывался вместе с ним: «Запрос отменён.»,
  // напечатанное пропадало. Qwen думает до минуты — человек успевает уйти.
  const sse = [
    'data: {"choices":[{"delta":{"content":"Ответ дождался"},"finish_reason":"stop"}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":3}}',
    'data: [DONE]',
    '',
  ].join('\n\n');
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  await page.route('**/ai/chat', async (route) => {
    await gate;
    await route.fulfill({ contentType: 'text/event-stream', body: sse });
  });
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);
  await page.getByPlaceholder('Сообщение…').fill('долгий вопрос');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('думает…')).toBeVisible();

  await page.getByRole('link', { name: 'Назад: Ещё' }).click();
  await expect(page).toHaveURL(/\/home$/);
  release();
  await page.getByRole('link', { name: /ИИ/ }).first().click();

  await expect(page.getByText('Ответ дождался')).toBeVisible();
  await expect(page.getByText('Запрос отменён.')).toHaveCount(0);
});

test('сквозной тракт: вопрос → эхо-ответ с ценой → история переживает перезагрузку', async ({ page }) => {
  // Мок воркера: тот же формат, что отдаёт echoReply в worker/src/index.js.
  await page.route('**/ai/chat', (route) =>
    route.fulfill({
      contentType: 'application/json',
      json: {
        content: '**Заглушка-эхо.** Ответ для теста.',
        model: GEMMA,
        usage: { in: 12, out: 34 },
      },
    }),
  );
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);

  const input = page.getByPlaceholder('Сообщение…');
  await input.fill('вопрос для эха');
  await page.getByRole('button', { name: 'Отправить' }).click();

  // Ответ отрисован markdown-ом, метаданные — токены и цена заглушки одной
  // строкой (просто «бесплатно» совпало бы ещё и с лейблом модели).
  await expect(page.getByText('Заглушка-эхо.')).toBeVisible();
  await expect(page.getByText('12→34 · бесплатно')).toBeVisible();

  await page.goto('/more/ai');
  await expect(page.getByText('Заглушка-эхо.')).toBeVisible();
  // Заголовок чата взялся из первого вопроса.
  await expect(page.getByRole('heading', { name: 'вопрос для эха' })).toBeVisible();
});

test('доступ к данным: модель вызывает инструмент, отвечает по фактам, след виден чипом', async ({ page }) => {
  // Два запроса цикла tool use. Первый — модель просит list_tasks (дельты
  // вызова нарочно порваны между событиями). Второй — обязан принести роль
  // tool с результатом; отвечаем финальным текстом.
  const callRound = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"list_tasks","arguments":""}}]},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":30,"completion_tokens":5}}',
    'data: [DONE]',
    '',
  ].join('\n\n');
  const finalRound = [
    'data: {"choices":[{"delta":{"content":"Открыта одна задача: полить фикус."},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":80,"completion_tokens":12}}',
    'data: [DONE]',
    '',
  ].join('\n\n');

  const bodies: string[] = [];
  await page.route('**/ai/chat', (route) => {
    bodies.push(route.request().postData() ?? '');
    return route.fulfill({
      contentType: 'text/event-stream',
      body: bodies.length === 1 ? callRound : finalRound,
    });
  });

  await openApp(page, '/more/ai');
  await seedSyncAccount(page);
  // Реальная запись в Dexie — инструмент читает её, а не фикстуру теста.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.tasks.add({
      id: 'e2e-task',
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      title: 'полить фикус',
      notes: '',
      projectId: null,
      goalId: null,
      priority: 0,
      dueDate: null,
      dueTime: null,
      duration: null,
      remindBefore: null,
      completedAt: null,
      checklist: [],
      recurrence: null,
      tags: [],
      sortOrder: 1000,
    } as never);
  });
  // Доступ к данным по умолчанию выключен (решение 25.09) — включает человек.
  await page.getByRole('button', { name: 'Доступ к данным' }).click();

  await page.getByPlaceholder('Сообщение…').fill('что по задачам?');
  await page.getByRole('button', { name: 'Отправить' }).click();

  await expect(page.getByText('Открыта одна задача: полить фикус.')).toBeVisible();
  // Чип следа: имя инструмента по-русски и число найденного.
  await expect(page.getByText('Задачи · 1')).toBeVisible();
  // Стоимость просуммирована по обоим раундам цикла.
  await expect(page.getByText('110→17')).toBeVisible();

  // Первый запрос нёс определения инструментов; второй — результат вызова.
  expect(bodies[0]).toContain('"tools"');
  expect(bodies[0]).toContain('list_tasks');
  const second = JSON.parse(bodies[1]) as { messages: { role: string; content?: string }[] };
  const toolMsg = second.messages.find((m) => m.role === 'tool');
  expect(toolMsg?.content).toContain('полить фикус');
});

test('ответ не двоится: поток гаснет до того, как сообщение придёт из базы', async ({ page }) => {
  // Пока ответ печатался потоком, он жил отдельным блоком. Запись в базу и
  // снятие потока шли друг за другом, и между ними лента показывала ответ
  // ДВАЖДЫ — сохранённым сообщением и всё ещё живым потоком. На быстрой
  // машине это мелькание в один кадр, на медленной — заметное двоение (и
  // случайно красный тест, который ищет текст ответа).
  await page.route('**/ai/chat', (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: [
        'data: {"choices":[{"delta":{"content":"Ответ, который не должен двоиться"},"finish_reason":null}]}',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
        'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}',
        'data: [DONE]',
        '',
      ].join('\n\n'),
    }),
  );

  await openApp(page, '/more/ai');
  await seedSyncAccount(page);

  await page.evaluate(() => {
    const w = window as unknown as { __maxSeen: number };
    w.__maxSeen = 0;
    const count = () => {
      const n = Array.from(document.querySelectorAll('*')).filter(
        (el) =>
          el.children.length === 0 &&
          (el.textContent ?? '').includes('Ответ, который не должен двоиться'),
      ).length;
      if (n > w.__maxSeen) w.__maxSeen = n;
    };
    new MutationObserver(count).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });

  await page.getByPlaceholder('Сообщение…').fill('привет');
  await page.getByRole('button', { name: 'Отправить' }).click();

  const answer = page.getByText('Ответ, который не должен двоиться');
  await expect(answer).toBeVisible();
  await page.waitForTimeout(400);
  await expect(answer).toHaveCount(1);

  // Одной проверки «в конце их не два» мало: двоение живёт доли секунды, и
  // на быстрой машине проверка приходит уже после него. Наблюдатель считает
  // вхождения на КАЖДОЕ изменение разметки и помнит максимум — так в кадр
  // попадает и мелькание.
  expect(await page.evaluate(() => (window as unknown as { __maxSeen: number }).__maxSeen)).toBe(1);
});

test('доступ к данным по умолчанию выключен: запрос уходит без tools, включение запоминается', async ({ page }) => {
  const bodies: string[] = [];
  await page.route('**/ai/chat', (route) => {
    bodies.push(route.request().postData() ?? '');
    return route.fulfill({
      contentType: 'application/json',
      json: { content: 'ответ без данных', model: GEMMA, usage: { in: 1, out: 2 } },
    });
  });
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);

  // Прочитанное уходит через наш воркер провайдеру открытым текстом, поэтому
  // без явного включения модель данных не видит (решение 25.09, задача 33).
  const toggle = page.getByRole('button', { name: 'Доступ к данным' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  await page.getByPlaceholder('Сообщение…').fill('привет');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('ответ без данных')).toBeVisible();
  expect(bodies[0]).not.toContain('"tools"');

  // Включение запоминается в чате: после перезагрузки тумблер остаётся включён.
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/more/ai');
  await expect(page.getByRole('button', { name: 'Доступ к данным' })).toHaveAttribute('aria-pressed', 'true');
});

test('пустой чат: подсказки — только с «Данными», отправляются одним тапом', async ({ page }) => {
  const bodies: string[] = [];
  await page.route('**/ai/chat', (route) => {
    bodies.push(route.request().postData() ?? '');
    return route.fulfill({
      contentType: 'application/json',
      json: { content: 'Разобрал.', model: GEMMA, usage: { in: 1, out: 1 } },
    });
  });
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);

  // Подсказки — вопросы о своих записях: без «Данных» их нет, строка говорит,
  // где включить (иначе тап отправлял платный вопрос, на который нечем ответить).
  await expect(page.getByRole('button', { name: 'Разбери мои расходы за месяц' })).toHaveCount(0);
  await expect(page.getByText('Включите «Данные» под полем ввода', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Доступ к данным' }).click();

  await page.getByRole('button', { name: 'Разбери мои расходы за месяц' }).click();
  await expect(page.getByText('Разобрал.')).toBeVisible();
  // Вопрос ушёл именно текстом подсказки и стал заголовком чата.
  expect(bodies[0]).toContain('Разбери мои расходы за месяц');
  await expect(page.getByRole('heading', { name: 'Разбери мои расходы за месяц' })).toBeVisible();
});

test('настройки чата: переименование и инструкция для модели сохраняются', async ({ page }) => {
  const bodies: string[] = [];
  await page.route('**/ai/chat', (route) => {
    bodies.push(route.request().postData() ?? '');
    return route.fulfill({
      contentType: 'application/json',
      json: { content: 'ок', model: GEMMA, usage: { in: 1, out: 1 } },
    });
  });
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);

  await page.getByRole('button', { name: 'Настройки чата' }).click();
  await page.getByLabel('Название').fill('Финансовый советник');
  await page.getByLabel('Инструкция для модели').fill('отвечай одним предложением');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByRole('heading', { name: 'Финансовый советник' })).toBeVisible();

  // Инструкция реально уезжает в запрос системным промптом.
  await page.getByPlaceholder('Сообщение…').fill('привет');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('ок', { exact: true })).toBeVisible();
  expect(bodies[0]).toContain('отвечай одним предложением');
});

// Экземпляр настроек живёт всё время, пока открыт чат, а автоназвание приходит
// с первым вопросом. Поле держало имя, снятое на входе, — «Новый чат», — и
// «Сохранить» ради инструкции записывало его поверх автоназвания.
test('настройки чата: «Сохранить» ради инструкции не стирает автоназвание', async ({ page }) => {
  await page.route('**/ai/chat', (route) =>
    route.fulfill({ contentType: 'application/json', json: { content: 'ок', model: GEMMA, usage: { in: 1, out: 1 } } }),
  );
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);

  // Заглянул в настройки до первого вопроса, начал имя и закрыл без
  // «Сохранить»: брошенное не должно всплыть и лечь поверх автоназвания.
  await page.getByRole('button', { name: 'Настройки чата' }).click();
  const title = page.getByLabel('Название');
  await expect(title).toHaveValue('Новый чат');
  await title.fill('По');
  await page.getByRole('button', { name: 'Закрыть' }).click();

  await page.getByPlaceholder('Сообщение…').fill('Куда поехать в январе');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('ок', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Настройки чата' }).click();
  await expect(title).toHaveValue('Куда поехать в январе');
  await page.getByLabel('Инструкция для модели').fill('отвечай кратко');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(title).toHaveCount(0);

  const saved = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.llmChats.toArray()).filter((c) => !c.deletedAt).map((c) => [c.title, c.systemPrompt]);
    });
  expect(await saved()).toEqual([['Куда поехать в январе', 'отвечай кратко']]);
  await expect(page.getByRole('heading', { name: 'Куда поехать в январе' })).toBeVisible();
});

test('настройки чата: набранное имя не затирается автоназванием, пришедшим следом', async ({ page }) => {
  await openApp(page, '/more/ai');
  await page.getByRole('button', { name: 'Настройки чата' }).click();
  const title = page.getByLabel('Название');
  await title.fill('Поездка');
  // Первый вопрос ушёл из другой вкладки — имя в базе сменилось под открытой
  // шторкой.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { patchChat } = await import('/src/lib/ai/llmRepo.ts');
    const [chat] = (await db.llmChats.toArray()).filter((c) => !c.deletedAt);
    await patchChat(chat!.id, { title: 'Куда поехать в январе' });
  });
  await expect(page.getByRole('heading', { name: 'Куда поехать в январе' })).toBeVisible();
  await expect(title).toHaveValue('Поездка');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByRole('heading', { name: 'Поездка' })).toBeVisible();
});

// Чат, не выбранный руками, — это «самый свежий». Ответ, дождавшийся в фоне,
// делал свежим другой чат, и открытая шторка молча переходила на него:
// инструкция пропадала, «Сохранить» и «Удалить чат» доставались чужому чату.
test('настройки чата: ответ, пришедший в другой чат, не переводит шторку на него', async ({ page }) => {
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  await page.route('**/ai/chat', async (route) => {
    await gate;
    await route.fulfill({ contentType: 'application/json', json: { content: 'ок', model: GEMMA, usage: { in: 1, out: 1 } } });
  });
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);
  await page.getByPlaceholder('Сообщение…').fill('долгий вопрос');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('думает…')).toBeVisible();
  // Пока модель думает — новый чат, ушёл с экрана и вернулся: выбор забыт,
  // открыт самый свежий, то есть новый.
  await page.getByRole('button', { name: 'Новый чат' }).click();
  await expect(page.getByRole('heading', { name: 'Новый чат' })).toBeVisible();
  await page.getByRole('link', { name: 'Назад: Ещё' }).click();
  await page.getByRole('link', { name: /ИИ/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Новый чат' })).toBeVisible();

  await page.getByRole('button', { name: 'Настройки чата' }).click();
  const prompt = page.getByLabel('Инструкция для модели');
  await prompt.fill('отвечай кратко');

  const chats = () =>
    page.evaluate(async () => {
      const { listChats } = await import('/src/lib/ai/llmRepo.ts');
      return (await listChats()).map((c) => [c.title, c.systemPrompt, c.lastMessageText ?? '']);
    });
  release();
  await expect.poll(chats).toEqual([['долгий вопрос', '', 'ок'], ['Новый чат', '', '']]);
  // Ответ базы доходит до экрана следом — даём ему время подменить шторку.
  await page.waitForTimeout(300);

  await expect(page.getByLabel('Название')).toHaveValue('Новый чат');
  await expect(prompt).toHaveValue('отвечай кратко');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await expect(prompt).toHaveCount(0);
  expect(await chats()).toEqual([['долгий вопрос', '', 'ок'], ['Новый чат', 'отвечай кратко', '']]);

  await page.getByRole('button', { name: 'Настройки чата' }).click();
  await page.getByRole('button', { name: 'Удалить чат' }).click();
  await expect(page.getByText('Удалить чат «Новый чат» со всей перепиской?')).toBeVisible();
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect.poll(chats).toEqual([['долгий вопрос', '', 'ок']]);
});

test('настройки чата: чат удалён в другой вкладке — шторка закрывается, а не открывает соседний', async ({ page }) => {
  await openApp(page, '/more/ai');
  await page.evaluate(async () => {
    const { createChat, patchChat, listChats } = await import('/src/lib/ai/llmRepo.ts');
    await patchChat((await listChats())[0]!.id, { title: 'Соседний' });
    await patchChat((await createChat()).id, { title: 'Открытый' });
  });
  // Самый свежий открывается на входе: показанный чат сам не меняется.
  await page.goto('/more/ai');
  await expect(page.getByRole('heading', { name: 'Открытый' })).toBeVisible();
  await page.getByRole('button', { name: 'Настройки чата' }).click();
  await expect(page.getByLabel('Название')).toHaveValue('Открытый');
  await page.evaluate(async () => {
    const { removeChat, listChats } = await import('/src/lib/ai/llmRepo.ts');
    await removeChat((await listChats()).find((c) => c.title === 'Открытый')!.id);
  });
  await expect(page.getByRole('heading', { name: 'Соседний' })).toBeVisible();
  await expect(page.getByLabel('Название')).toHaveCount(0);
});

test('запись: попросил — задача появилась в «Задачах», под ответом карточка, «Отменить» её убирает', async ({ page }) => {
  // Первый круг — модель просит create_task, второй — финальный текст.
  // Запись настоящая: та же функция, что у формы задачи, поверх Dexie.
  const sse = (events: string[]) => [...events, 'data: [DONE]', ''].join('\n\n');
  const callRound = sse([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_w","function":{"name":"create_task","arguments":"{\\"title\\":\\"Купить протеин\\"}"}}]},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":40,"completion_tokens":8}}',
  ]);
  const finalRound = sse([
    'data: {"choices":[{"delta":{"content":"Создал задачу «Купить протеин»."},"finish_reason":"stop"}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":90,"completion_tokens":9}}',
  ]);
  const bodies: string[] = [];
  await page.route('**/ai/chat', (route) => {
    bodies.push(route.request().postData() ?? '');
    return route.fulfill({ contentType: 'text/event-stream', body: bodies.length === 1 ? callRound : finalRound });
  });

  await openApp(page, '/more/ai');
  await seedSyncAccount(page);
  await page.getByRole('button', { name: 'Доступ к данным' }).click();
  await page.getByPlaceholder('Сообщение…').fill('создай задачу купить протеин');
  await page.getByRole('button', { name: 'Отправить' }).click();

  await expect(page.getByText('Создал задачу «Купить протеин».')).toBeVisible();
  const card = page.locator('[data-ai-actions]');
  await expect(card.getByText('Новая задача')).toBeVisible();
  // Инструменты записи уходят модели в том же списке, что чтение.
  expect(bodies[0]).toContain('create_task');
  expect(JSON.parse(bodies[1]).messages.find((m: { role: string }) => m.role === 'tool').content).toContain('"ok":true');

  // Тап по строке ведёт в раздел записи — задача там.
  await card.getByRole('link', { name: /Купить протеин/ }).click();
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(page.getByRole('button', { name: 'Купить протеин', exact: true })).toBeVisible();

  await page.goBack();
  await page.locator('[data-ai-actions]').getByRole('button', { name: 'Отменить' }).click();
  await expect(page.locator('[data-ai-actions]').getByText('Отменено')).toBeVisible();
  await page.goto('/tasks');
  await expect(page.getByPlaceholder('Что нужно сделать?')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Купить протеин', exact: true })).toHaveCount(0);
});

// Та же подмена, что у шторки настроек (выше), только под набранным вопросом
// и под выбором модели: вопрос уходил в чужой чат, модель менялась соседнему.
test('ответ, пришедший в другой чат, не уводит экран — ни вопрос, ни модель', async ({ page }) => {
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  const asked: string[] = [];
  await page.route('**/ai/chat', async (route) => {
    const { messages } = route.request().postDataJSON() as { messages: { content: string }[] };
    asked.push(messages.map((m) => m.content).join('|'));
    if (asked.length === 1) await gate;
    await route.fulfill({ contentType: 'application/json', json: { content: 'ок', model: GEMMA, usage: { in: 1, out: 1 } } });
  });
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);
  const input = page.getByPlaceholder('Сообщение…');
  await input.fill('долгий вопрос');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('думает…')).toBeVisible();
  // Новый чат, ушёл и вернулся: руками чат не выбран, открыт самый свежий.
  await page.getByRole('button', { name: 'Новый чат' }).click();
  await expect(page.getByRole('heading', { name: 'Новый чат' })).toBeVisible();
  await page.getByRole('link', { name: 'Назад: Ещё' }).click();
  await page.getByRole('link', { name: /ИИ/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Новый чат' })).toBeVisible();

  await input.fill('второй вопрос');
  await page.getByRole('button', { name: 'Модель' }).click();
  const chats = () =>
    page.evaluate(async () => {
      const { listChats } = await import('/src/lib/ai/llmRepo.ts');
      return (await listChats()).map((c) => [c.title, /qwen/.test(c.model), c.lastMessageText ?? '']);
    });
  release();
  await expect.poll(chats).toEqual([['долгий вопрос', false, 'ок'], ['Новый чат', false, '']]);
  await page.waitForTimeout(300);

  await page.getByRole('button', { name: /Qwen 3\.8/ }).click();
  await expect.poll(chats).toEqual([['долгий вопрос', false, 'ок'], ['Новый чат', true, '']]);
  await expect(page.getByRole('heading', { name: 'Новый чат' })).toBeVisible();
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect.poll(() => asked).toEqual(['долгий вопрос', 'второй вопрос']);
});

// «Повторить» снимает ответ и спрашивает заново по ВСЕМУ разговору: под
// старым ответом он пропадал из середины, а новый вставал в конец — не на тот
// вопрос. Как у «Дописать», кнопка только у последнего.
test('«Повторить» — только под последним ответом', async ({ page }) => {
  let n = 0;
  await page.route('**/ai/chat', (route) =>
    route.fulfill({ contentType: 'application/json', json: { content: `Ответ ${++n}`, model: GEMMA, usage: { in: 1, out: 1 } } }),
  );
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);
  const input = page.getByPlaceholder('Сообщение…');
  for (const i of [1, 2]) {
    await input.fill(`Вопрос ${i}`);
    await page.getByRole('button', { name: 'Отправить' }).click();
    await expect(page.getByText(`Ответ ${i}`)).toBeVisible();
  }
  const retry = page.getByRole('button', { name: 'Повторить' });
  await expect(retry).toHaveCount(1);
  await retry.click();
  await expect(page.getByText('Ответ 3')).toBeVisible();
  await expect(page.getByText('Ответ 2')).toHaveCount(0);
  await expect(page.getByText('Ответ 1')).toBeVisible();
});

test('длинный вопрос: после отправки поле снова в одну строку, а ссылка без пробелов не шире пузыря', async ({ page }) => {
  const url = `https://yandex.ru/maps/?${'rtext=55.75,37.61~55.80,37.50&'.repeat(6)}`;
  await page.route('**/ai/chat', (route) =>
    route.fulfill({ contentType: 'application/json', json: { content: `Вот: ${url} и \`${url}\``, model: GEMMA, usage: { in: 1, out: 1 } } }),
  );
  await openApp(page, '/more/ai');
  await seedSyncAccount(page);
  const input = page.getByPlaceholder('Сообщение…');
  const height = () => input.evaluate((el) => el.getBoundingClientRect().height);
  const one = await height();
  await input.fill(`${url}\n\n\n\n${'ха'.repeat(80)}`);
  expect(await height()).toBeGreaterThan(one * 2);
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByText('Вот:')).toBeVisible();
  expect(await height()).toBeCloseTo(one, 0);
  // Прокрутки вбок нет, и ни одна строка не выходит за экран.
  const wide = await page.evaluate(() => {
    const list = document.querySelector('.cc-msg-in')!.parentElement!;
    const range = document.createRange();
    range.selectNodeContents(list);
    const xs = [...range.getClientRects()].flatMap((r) => [r.left, r.right]);
    return { scroll: list.scrollWidth - list.clientWidth, left: Math.min(...xs) >= 0, right: Math.max(...xs) <= innerWidth };
  });
  expect(wide).toEqual({ scroll: 0, left: true, right: true });
});

test('английский: дата в списке чатов и отказ модели — без русских слов', async ({ page }) => {
  await page.route('**/ai/chat', (route) => route.fulfill({ contentType: 'application/json', json: {} }));
  await openApp(page, '/more/ai', { language: 'en' });
  await seedSyncAccount(page);
  await page.getByPlaceholder('Message…').fill('hello');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText(/Provider refused/)).toBeVisible();
  await expect(page.getByText(/Provider refused/)).not.toHaveText(/[а-яё]/i);
  await page.getByRole('button', { name: 'Chat list' }).click();
  const sheet = page.getByRole('dialog', { name: 'Chats' });
  await expect(sheet.getByText('hello')).toBeVisible();
  await expect(sheet).not.toHaveText(/[а-яё]/i);
});
