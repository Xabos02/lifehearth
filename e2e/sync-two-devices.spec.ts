import { expect } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { answerConfirm, openApp, test, WORKER_MATCH } from './fixtures';
import { makeServer, randomRawKey } from './syncServer';

// Обмен данными между ДВУМЯ устройствами — от правки на одном до появления её
// на другом.
//
// Внутренности обмена разобраны юнитами подробно: курсоры, конкурентные
// запуски, ядовитые записи, конфликты уникальных индексов, объём пачек. Целого
// круга при этом не проверял никто: правка → отправка → приём → экран. А
// ломается он именно целиком и молча — фоновый цикл запускается сам и ошибку
// глотает, так что «данные не появляются» приходит от человека, а не от тестов.
//
// Сервер здесь подставной, в памяти теста: настоящий трогать нельзя (там живые
// данные), а проверяется всё равно не он, а клиент — что отправил, что принял,
// что показал. Протокол повторён по воркеру: курсор — порядок прихода на
// сервер (seq), last-write-wins по updatedAt.

/** Поднять «устройство»: свой профиль браузера, свой IndexedDB, общий сервер. */
async function device(
  ctx: BrowserContext,
  server: ReturnType<typeof makeServer>,
  rawKey: string,
): Promise<Page> {
  // Ловим ТОЛЬКО адрес воркера. Шаблон по '/sync/' цеплял и модули самого
  // приложения — и вместо них уходил 404, отчего оно не поднималось вовсе.
  await ctx.route(WORKER_MATCH, server.handle);
  const page = await ctx.newPage();
  await openApp(page, '/tasks');
  await page.evaluate(async (rawKey) => {
    const [{ db }, { importKeyRaw }] = await Promise.all([
      import('/src/db/db.ts'),
      import('/src/lib/crypto.ts'),
    ]);
    await db.sync.put({
      id: 'config',
      accountId: 'acc-test',
      authToken: 'tok-test',
      key: await importKeyRaw(rawKey),
      enabled: true,
      lastPullAt: '',
      lastPushAt: '',
      lastSyncedAt: '',
      knownTables: [],
    });
  }, rawKey);
  return page;
}

/** Один круг обмена. Возвращает счётчики — по ним видно, что реально уехало. */
async function sync(page: Page) {
  return page.evaluate(async () => {
    const { runSync } = await import('/src/lib/sync.ts');
    return runSync();
  });
}

async function tasksOf(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const rows = await db.tasks.filter((t) => !t.deletedAt).toArray();
    return rows.map((t) => t.title).sort();
  });
}

test.describe('обмен между двумя устройствами', () => {
  test('задача, заведённая на одном, появляется на другом', async ({ browser }) => {
    const server = makeServer();
    const rawKey = randomRawKey();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const mac = await device(ctxA, server, rawKey);
    const phone = await device(ctxB, server, rawKey);

    // На «маке» заводим задачу штатным путём — через репозиторий, как это
    // делает интерфейс: он проставляет sync-штампы, без которых запись не
    // попадёт в окно отправки.
    await mac.evaluate(async () => {
      const [{ db }, { create }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      await create(db.tasks, {
        title: 'Замерить крышку унитаза',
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
      });
    });

    const sent = await sync(mac);
    expect(sent?.pushed, 'мак ничего не отправил').toBeGreaterThan(0);

    const got = await sync(phone);
    expect(got?.pulled, 'телефон ничего не получил').toBeGreaterThan(0);

    expect(await tasksOf(phone)).toContain('Замерить крышку унитаза');
    // И видно на экране, а не только в базе: до перезагрузки, без неё.
    await expect(phone.getByText('Замерить крышку унитаза')).toBeVisible();

    await ctxA.close();
    await ctxB.close();
  });

  test('задача, отправленная позже более свежей чужой, всё равно доезжает', async ({ browser }) => {
    // Дефект, из-за которого ночные задачи с телефона не появлялись на маке.
    // Телефон завёл задачу без сети (или свёрнутым) — метка времени старая.
    // Тем временем другое устройство завело свою, и мак её получил: его
    // курсор ушёл вперёд. Потом телефон отправил ту, ночную. По старому
    // курсору «всё новее последней полученной метки» она для мака была
    // старее — и не приходила никогда.
    //
    // Устройств три: своих записей устройство обратно не получает, поэтому
    // курсор мака двигает чужая запись — с планшета. (В прежнем протоколе
    // хватало двух: мак перечитывал и свои, и курсор уезжал на них.)
    const server = makeServer();
    const rawKey = randomRawKey();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const ctxC = await browser.newContext();
    const mac = await device(ctxA, server, rawKey);
    const phone = await device(ctxB, server, rawKey);
    const tablet = await device(ctxC, server, rawKey);

    const makeTask = (page: Page, title: string) =>
      page.evaluate(async (title) => {
        const [{ db }, { create }] = await Promise.all([
          import('/src/db/db.ts'),
          import('/src/db/repo.ts'),
        ]);
        await create(db.tasks, {
          title,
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
        });
      }, title);

    // 1. Телефон заводит задачу — и НЕ обменивается (нет сети). Пишем в
    //    базу напрямую, со штампами как у репозитория, но без его отложенной
    //    отправки: иначе через 0,8 с телефон отправил бы её сам, и на
    //    медленной машине она пришла бы на «сервер» раньше планшетной —
    //    сценарий рассыпался бы ещё до проверки.
    await phone.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const now = new Date().toISOString();
      await db.tasks.put({
        id: crypto.randomUUID(),
        title: 'Ночная задача с телефона',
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
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
    });
    // 2. Планшет заводит свою позже и обменивается; мак её получает —
    //    курсор мака уходит вперёд, за ночную.
    await new Promise((r) => setTimeout(r, 20));
    await makeTask(tablet, 'Утренняя задача с планшета');
    await sync(tablet);
    await sync(mac);
    expect(await tasksOf(mac)).toEqual(['Утренняя задача с планшета']);
    // 3. Телефон вышел в сеть: отправил ночную (метка СТАРЕЕ утренней).
    const phoneRound = await sync(phone);
    expect(phoneRound?.pushed, 'телефон не отправил ночную').toBeGreaterThan(0);
    // 4. Мак обменивается снова — и ОБЯЗАН получить ночную.
    const macRound = await sync(mac);
    expect(macRound?.pulled, 'мак не получил ночную задачу').toBeGreaterThan(0);
    expect(await tasksOf(mac)).toEqual(['Ночная задача с телефона', 'Утренняя задача с планшета']);
    await expect(mac.getByText('Ночная задача с телефона')).toBeVisible();

    await ctxA.close();
    await ctxB.close();
    await ctxC.close();
  });

  test('«Перечитать всё заново» возвращает и собственные записи устройства', async ({ browser }) => {
    // Сервер не отдаёт устройству его же записи (они у него есть). Но после
    // восстановления старой копии или аварийного «перечитать всё» их как раз
    // нет — и без смены имени устройства они не вернулись бы никогда.
    const server = makeServer();
    const rawKey = randomRawKey();
    const ctxA = await browser.newContext();
    const mac = await device(ctxA, server, rawKey);

    const id = await mac.evaluate(async () => {
      const [{ db }, { create }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      const row = await create(db.tasks, {
        title: 'Своя задача', notes: '', projectId: null, goalId: null, priority: 0,
        dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null,
        checklist: [], recurrence: null, tags: [], sortOrder: 1000,
      });
      return row.id as string;
    });
    await sync(mac);
    expect(server.rows.size).toBe(1);

    // «Восстановили старую копию»: локально задачи нет, на сервере есть — с
    // именем этого же устройства.
    await mac.evaluate(async (id) => {
      const { db } = await import('/src/db/db.ts');
      await db.tasks.delete(id);
    }, id);
    await sync(mac);
    expect(await tasksOf(mac)).toEqual([]);

    await mac.evaluate(async () => {
      const { requestFullResync } = await import('/src/lib/sync.ts');
      await requestFullResync();
    });
    const r = await sync(mac);
    expect(r?.pulled, 'собственная запись не вернулась').toBeGreaterThan(0);
    expect(await tasksOf(mac)).toEqual(['Своя задача']);

    await ctxA.close();
  });

  test('правка на одном перебивает старую версию на другом', async ({ browser }) => {
    const server = makeServer();
    const rawKey = randomRawKey();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const mac = await device(ctxA, server, rawKey);
    const phone = await device(ctxB, server, rawKey);

    const makeTask = async (page: Page, title: string) =>
      page.evaluate(async (title) => {
        const [{ db }, { create }] = await Promise.all([
          import('/src/db/db.ts'),
          import('/src/db/repo.ts'),
        ]);
        const row = await create(db.tasks, {
          title,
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
        });
        return row.id as string;
      }, title);

    const id = await makeTask(mac, 'Купить мышку');
    await sync(mac);
    await sync(phone);
    expect(await tasksOf(phone)).toContain('Купить мышку');

    // Переименовали на телефоне — мак обязан узнать.
    await phone.evaluate(async (id) => {
      const [{ db }, { update }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      await update(db.tasks, id, { title: 'Купить хорошую мышку' });
    }, id);
    await sync(phone);
    await sync(mac);

    expect(await tasksOf(mac)).toEqual(['Купить хорошую мышку']);

    await ctxA.close();
    await ctxB.close();
  });

  test('правка догоняет ОТКРЫТУЮ заметку, а не ждёт перезапуска', async ({ browser }) => {
    // Содержимое грузится в редактор один раз: живая привязка перетирала бы
    // текст под руками при автосохранении. Обратная сторона — приехавшая
    // правка не показывалась, пока экран открыт. Владелец описал это так:
    // «добавленное фото в заметки появляется на маке только после перезагрузки
    // приложения».
    const server = makeServer();
    const rawKey = randomRawKey();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const phone = await device(ctxA, server, rawKey);
    const mac = await device(ctxB, server, rawKey);

    const id = await phone.evaluate(async () => {
      const [{ db }, { create }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      const n = await create(db.notes, {
        title: 'Покупки',
        content: '<div>Покупки</div>',
        tags: [],
        pinned: false,
        folderId: null,
      });
      return n.id as string;
    });
    await sync(phone);
    await sync(mac);

    // На маке заметка ОТКРЫТА и человек в неё не печатает.
    await mac.goto(`/notes/${id}`);
    await expect(mac.locator('.note-editor')).toContainText('Покупки');

    // На телефоне дописали и вставили фото.
    await phone.evaluate(async (id) => {
      const [{ db }, { update }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      await update(db.notes, id, {
        content:
          '<div>Покупки</div><div>Молоко</div><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==">',
      });
    }, id);
    await sync(phone);
    await sync(mac);

    // Без перезагрузки страницы: и текст, и фото на экране.
    await expect(mac.locator('.note-editor')).toContainText('Молоко');
    await expect(mac.locator('.note-editor img')).toHaveCount(1);

    await ctxA.close();
    await ctxB.close();
  });

  test('пока человек печатает, чужая правка текст не перебивает', async ({ browser }) => {
    // Обратная сторона подхвата: набранное под руками перетирать нельзя ни при
    // каких условиях. Вместо этого — предупреждение.
    const server = makeServer();
    const rawKey = randomRawKey();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const phone = await device(ctxA, server, rawKey);
    const mac = await device(ctxB, server, rawKey);

    const id = await phone.evaluate(async () => {
      const [{ db }, { create }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      const n = await create(db.notes, {
        title: 'Идеи', content: '<div>Идеи</div>', tags: [], pinned: false, folderId: null,
      });
      return n.id as string;
    });
    await sync(phone);
    await sync(mac);

    await mac.goto(`/notes/${id}`);
    await mac.locator('.note-editor').click();
    await mac.keyboard.type(' — моя строка');

    await phone.evaluate(async (id) => {
      const [{ db }, { update }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      await update(db.notes, id, { content: '<div>Идеи</div><div>чужая строка</div>' });
    }, id);
    await sync(phone);
    await sync(mac);

    await expect(mac.locator('.note-editor')).toContainText('моя строка');
    await expect(mac.getByText(/изменили на другом устройстве/)).toBeVisible();

    await ctxA.close();
    await ctxB.close();
  });

  // Теста «курсор приёма из будущего» больше нет — и самой поломки тоже.
  // Курсор приёма был меткой времени с часов устройства-автора, и одно
  // устройство с убежавшими часами глушило приём у всех остальных. Теперь
  // курсор — порядковый номер, который ставит сервер в момент прихода
  // (migrations/0007); часам устройств до него не дотянуться. Что запись,
  // пришедшая позже более свежей, всё равно доезжает, проверяет тест выше.

  test('курсор отправки из будущего не запирает правки на устройстве', async ({ browser }) => {
    // Зеркальная поломка: часы отъехали НАЗАД, и всё написанное после этого
    // получает штамп «старее» курсора — то есть не попадает в окно отправки
    // никогда. Человек пишет на маке, а на телефоне пусто.
    const server = makeServer();
    const rawKey = randomRawKey();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const mac = await device(ctxA, server, rawKey);
    const phone = await device(ctxB, server, rawKey);

    await mac.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const c = await db.sync.get('config');
      const future = new Date(Date.now() + 365 * 24 * 3600_000).toISOString();
      await db.sync.put({ ...c, lastPushAt: future });
    });
    await mac.evaluate(async () => {
      const [{ db }, { create }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      await create(db.tasks, {
        title: 'Купить тетрадь', notes: '', projectId: null, goalId: null, priority: 0,
        dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null,
        checklist: [], recurrence: null, tags: [], sortOrder: 1000,
      });
    });

    await sync(mac);
    await sync(phone);
    expect(await tasksOf(phone), 'правка заперта курсором отправки').toContain('Купить тетрадь');

    await ctxA.close();
    await ctxB.close();
  });

  test('отказ сервера превращается в понятную причину, а не в молчание', async ({ browser }) => {
    // Фоновый обмен запускается сам и ошибку никому не показывал: приложение
    // могло неделями ничего не возить, а на экране стояла старая дата. Дата
    // без причины тоже мало что даёт — «не удалось» одинаково выглядит и когда
    // нет сети, и когда сервер отвязал устройство, а чинится это по-разному.
    const rawKey = randomRawKey();
    const ctx = await browser.newContext();
    await ctx.route(WORKER_MATCH, (route) =>
      route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"unauthorized"}' }),
    );
    const page = await ctx.newPage();
    await openApp(page, '/tasks');
    await page.evaluate(async (rawKey) => {
      const [{ db }, { importKeyRaw }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/lib/crypto.ts'),
      ]);
      await db.sync.put({
        id: 'config', accountId: 'acc-test', authToken: 'tok-test',
        key: await importKeyRaw(rawKey), enabled: true,
        lastPullAt: '', lastPushAt: '', lastSyncedAt: '', knownTables: [],
      });
    }, rawKey);

    await page.evaluate(async () => {
      const { runSync } = await import('/src/lib/sync.ts');
      await runSync().catch(() => {});
    });

    const reason = await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const s = await db.settings.get('app');
      return { at: s?.syncFailedAt ?? null, why: s?.syncFailedReason ?? null };
    });
    expect(reason.at, 'неудача не отмечена').not.toBeNull();
    expect(reason.why, 'причина не записана').toContain('подключите его заново');

    // И она видна человеку, а не только в базе.
    await page.goto('/more/settings');
    await expect(page.getByText(/Последняя попытка не удалась/)).toContainText(
      'подключите его заново',
    );

    await ctx.close();
  });

  test('удаление уезжает пометкой, а не молчанием', async ({ browser }) => {
    // Отсутствие записи по сети не передать: сервер возит пометку об удалении.
    // Сломай это — и удалённая на одном устройстве задача воскресала бы на
    // другом при следующем круге.
    const server = makeServer();
    const rawKey = randomRawKey();
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const mac = await device(ctxA, server, rawKey);
    const phone = await device(ctxB, server, rawKey);

    const id = await mac.evaluate(async () => {
      const [{ db }, { create }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      const row = await create(db.tasks, {
        title: 'Снять деньги',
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
      });
      return row.id as string;
    });
    await sync(mac);
    await sync(phone);
    expect(await tasksOf(phone)).toContain('Снять деньги');

    await mac.evaluate(async (id) => {
      const [{ db }, { remove }] = await Promise.all([
        import('/src/db/db.ts'),
        import('/src/db/repo.ts'),
      ]);
      await remove(db.tasks, id);
    }, id);
    await sync(mac);
    await sync(phone);

    expect(await tasksOf(phone)).not.toContain('Снять деньги');

    await ctxA.close();
    await ctxB.close();
  });
});

test('вес за один день с двух устройств — одна запись под непрозрачным id, у обоих — последний', async ({ browser }) => {
  // Задача 35: на сервер уходит не 'health:weight:2026-09-25', а HMAC ключом
  // аккаунта. Он обязан совпасть на обоих устройствах — иначе замер за день
  // с телефона и с мака разошёлся бы на две записи.
  const server = makeServer();
  const rawKey = randomRawKey();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const mac = await device(ctxA, server, rawKey);
  const phone = await device(ctxB, server, rawKey);
  const logWeight = (page: Page, kg: number) =>
    page.evaluate(async (kg) => {
      const { logMeasure } = await import('/src/features/health/measures.ts');
      await logMeasure('weight', '2026-09-25', kg);
    }, kg);
  const weightOf = (page: Page) =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.metricLogs.get('health:weight:2026-09-25'))?.value;
    });

  await logWeight(mac, 81);
  await sync(mac);
  await logWeight(phone, 82); // позже — и должна победить
  await sync(phone);
  await sync(mac);

  const onServer = [...server.rows.values()];
  const logs = onServer.filter((r) => r.table === 'metricLogs2');
  expect(logs, 'замер за день — одна запись на сервере').toHaveLength(1);
  // Все семь видов замеров заводятся разом: строка, созданная в миг первого
  // замера своего вида, выдала бы по времени, какой это анализ.
  expect(onServer.filter((r) => r.table === 'metrics2')).toHaveLength(7);
  for (const r of onServer) {
    expect(r.table, 'открытые таблицы на сервере').not.toMatch(/^(metrics|metricLogs)$/);
    expect(r.id).not.toMatch(/health|2026-09-25/);
  }
  expect(await weightOf(mac)).toBe(82);
  expect(await weightOf(phone)).toBe(82);

  await ctxA.close();
  await ctxB.close();
});

test('удалённое навсегда исчезает и на втором устройстве — и не возвращается, если перечитать всё', async ({ browser }) => {
  // Раньше «Удалить навсегда» стирало строку только здесь: на втором устройстве
  // и на сервере она оставалась в корзине, а «Перечитать всё заново» возвращало
  // её и сюда.
  const server = makeServer();
  const rawKey = randomRawKey();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const mac = await device(ctxA, server, rawKey);
  const phone = await device(ctxB, server, rawKey);

  await mac.evaluate(async () => {
    const [{ db }, { create, remove }] = await Promise.all([import('/src/db/db.ts'), import('/src/db/repo.ts')]);
    for (const title of ['Пароли', 'Список покупок']) {
      const n = await create(db.notes, { title, content: `<div>${title}</div>`, tags: [], pinned: false, folderId: null });
      await create(db.noteFiles, { noteId: n.id, fileId: title, idx: 0, total: 1, name: 'скан.pdf', mime: 'application/pdf', size: 3, data: 'data:,abc' });
      await remove(db.notes, n.id);
    }
  });
  await sync(mac);
  await sync(phone);

  const row = (page: Page, title: string) => page.locator('[data-testid^="trash-"]').filter({ hasText: title });
  await mac.goto('/more/trash');
  await phone.goto('/more/trash');
  await expect(row(phone, 'Пароли')).toBeVisible();
  await row(mac, 'Пароли').getByRole('button', { name: 'Удалить навсегда', exact: true }).click();
  await answerConfirm(mac, true);
  await expect(row(mac, 'Пароли')).toHaveCount(0);

  await sync(mac);
  await sync(phone);
  const files = (page: Page) =>
    page.evaluate(async () => (await (await import('/src/db/db.ts')).db.noteFiles.toArray()).map((f) => f.fileId));
  for (const again of [false, true]) {
    for (const page of [mac, phone]) {
      if (again) await page.evaluate(async () => (await import('/src/lib/sync.ts')).requestFullResync());
      if (again) await sync(page);
      await expect(row(page, 'Список покупок')).toBeVisible();
      await expect(page.locator('[data-testid^="trash-"]')).toHaveCount(1);
      expect(await files(page)).toEqual(['Список покупок']);
    }
  }

  await ctxA.close();
  await ctxB.close();
});

test('задачу удалили навсегда, пока её форма открыта на другом устройстве, — сохранённое не пропадает', async ({ browser }) => {
  // Форма пишет в ту же строку и об удалении не знает. Спрячься такая запись
  // вместе с удалённым навсегда — человек сохранил бы её в никуда.
  const server = makeServer();
  const rawKey = randomRawKey();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const mac = await device(ctxA, server, rawKey);
  const phone = await device(ctxB, server, rawKey);
  const id = await mac.evaluate(async () => {
    const [{ db }, { create }] = await Promise.all([import('/src/db/db.ts'), import('/src/db/repo.ts')]);
    const row = await create(db.tasks, {
      title: 'Смета', notes: 'плитка', projectId: null, goalId: null, priority: 0,
      dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null,
      checklist: [], recurrence: null, tags: [], sortOrder: 1000,
    });
    return row.id as string;
  });
  await sync(mac);
  await sync(phone);
  await phone.getByText('Смета', { exact: true }).click();
  const title = phone.locator('textarea[placeholder="Название"]');
  await expect(title).toBeVisible();

  await mac.evaluate(async (id) => {
    const [{ db }, { remove, purge }] = await Promise.all([import('/src/db/db.ts'), import('/src/db/repo.ts')]);
    await remove(db.tasks, id);
    await purge([{ table: 'tasks', id, deletedAt: (await db.tasks.get(id))!.deletedAt! }]);
  }, id);
  await sync(mac);
  await sync(phone);
  await title.fill('Смета на кухню');
  await phone.getByRole('button', { name: 'Сохранить' }).click();
  await expect(title).toHaveCount(0);
  await sync(phone);
  await sync(mac);

  for (const page of [phone, mac]) {
    await page.goto('/more/trash');
    await expect(page.getByTestId(`trash-${id}`)).toContainText('Смета на кухню');
  }
  await ctxA.close();
  await ctxB.close();
});

/** Снимки, которые весят как настоящие с камеры: после сжатия приложением —
 *  сотни килобайт каждый, и десятка на одну запись сервера не хватает. */
async function cameraShots(page: Page, n: number) {
  const urls = await page.evaluate((n) => {
    const noise = document.createElement('canvas');
    noise.width = 340;
    noise.height = 255;
    const big = document.createElement('canvas');
    big.width = 1360;
    big.height = 1020;
    return Array.from({ length: n }, (_, i) => {
      const g = noise.getContext('2d')!;
      const px = g.createImageData(noise.width, noise.height);
      for (let k = 0; k < px.data.length; k++) px.data[k] = k % 4 === 3 ? 255 : Math.random() * 200 + (k % 4 === i % 3 ? 55 : 0);
      g.putImageData(px, 0, 0);
      big.getContext('2d')!.drawImage(noise, 0, 0, big.width, big.height);
      return big.toDataURL('image/jpeg', 0.9);
    });
  }, n);
  return urls.map((u, i) => ({ name: `IMG_${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(u.split(',')[1], 'base64') }));
}

const CLIP = 'input[type="file"]:not([accept])';
/** Вставить снимки через скрепку, по одному, как с телефона. */
async function insertPhotos(page: Page, shots: Awaited<ReturnType<typeof cameraShots>>) {
  const imgs = page.locator('.note-editor img');
  for (const shot of shots) {
    const was = await imgs.count();
    await page.locator('.note-editor').press('ControlOrMeta+End');
    await page.locator(CLIP).setInputFiles(shot);
    await expect(imgs).toHaveCount(was + 1);
  }
}

/** Заметка глазами человека: что за снимок на месте каждого фото (отпечаток
 *  того, что показано, и ширина) и текст.
 *
 *  С повтором: снимки переезжают в куски сразу после открытия и сохранения, и
 *  картинка, которую подменили во время чтения, отвечает ошибкой — на медленной
 *  машине так и бывает. А expect.poll ошибку внутри себя не повторяет. */
const seen = async (page: Page) => {
  let now = { photos: [] as string[], text: [] as string[] };
  await expect(async () => void (now = await look(page))).toPass({ timeout: 20_000 });
  return now;
};
const look = (page: Page) =>
  page.locator('.note-editor').evaluate(async (el) => {
    const photos: string[] = [];
    for (const img of el.querySelectorAll('img')) {
      await img.decode();
      const sum = await crypto.subtle.digest('SHA-256', await (await fetch(img.currentSrc)).arrayBuffer());
      photos.push(`${img.naturalWidth}:${[...new Uint8Array(sum)].slice(0, 8).join('.')}`);
    }
    return { photos, text: (el as HTMLElement).innerText.split('\n').filter((l) => l.trim()) };
  });
const saved = (page: Page) => expect(page.getByText('Сохранено', { exact: true })).toHaveClass(/opacity-100/);
/** Всё своё уехало. Одного sync мало: пока идёт обмен, начатый самим приложением,
 *  он сразу возвращает null, и второе устройство спросило бы сервер раньше времени. */
const sent = (page: Page) =>
  expect
    .poll(
      () =>
        page.evaluate(async () => {
          const { runSync, syncRunning, unsentRecords } = await import('/src/lib/sync.ts');
          await runSync();
          return !syncRunning() && (await unsentRecords()).length === 0;
        }),
      { timeout: 20_000 },
    )
    .toBe(true);

test('заметка с десятью фото и строкой после них одинакова на двух устройствах', async ({ browser }) => {
  // С пятым-шестым фото заметка переставала помещаться в запись сервера: на
  // втором устройстве оставалась прежней — без фото и без дописанного потом.
  const server = makeServer();
  const rawKey = randomRawKey();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const phone = await device(ctxA, server, rawKey);
  const mac = await device(ctxB, server, rawKey);
  await phone.goto('/notes/new');
  await phone.locator('.note-editor').click();
  await phone.keyboard.type('Ремонт на даче');
  await phone.keyboard.press('Enter');
  await insertPhotos(phone, await cameraShots(phone, 10));
  await phone.locator('.note-editor').press('ControlOrMeta+End');
  await phone.keyboard.type('Крышу смотреть весной');
  await saved(phone);
  const made = await seen(phone);
  expect(made.photos).toHaveLength(10);
  expect(new Set(made.photos).size, 'все снимки разные').toBe(10);
  expect(made.photos.every((p) => p.startsWith('1024:')), 'на экране полные снимки, а не превью').toBe(true);

  const id = phone.url().split('/').pop()!;
  await sent(phone);
  await sync(mac);
  await mac.goto(`/notes/${id}`);
  await expect.poll(() => seen(mac)).toEqual(made);
  expect(made.text).toEqual(['Ремонт на даче', 'Крышу смотреть весной']);
  await expect(mac.getByText(/^Фото \d+\.jpg$/), 'фото из текста карточками не повторяем').toHaveCount(0);

  // Следующая правка несёт только текст: снимки в редакторе уже подменены, иначе
  // каждое автосохранение переводило и отправляло бы их заново.
  await sync(phone);
  await phone.locator('.note-editor').press('ControlOrMeta+End');
  await phone.keyboard.type(' и летом');
  await expect(phone.getByText('Сохранено', { exact: true })).toHaveClass(/opacity-0/);
  await saved(phone);
  expect((await sync(phone))?.pushed).toBe(1);
  await sync(mac);
  await expect.poll(async () => (await seen(mac)).text.at(-1)).toBe('Крышу смотреть весной и летом');
  expect((await seen(mac)).photos).toEqual(made.photos);

  await ctxA.close();
  await ctxB.close();
});

/** Тяжёлая заметка с фото, как она лежала до перехода на куски: снимки прямо в
 *  тексте. Записана в базу, а не набрана в редакторе. */
async function oldHeavyNote(page: Page, n: number) {
  const shots = (await cameraShots(page, n)).map((f) => f.buffer.toString('base64'));
  return page.evaluate(async (shots) => {
    const [{ db }, { create }, { compressImage }] = await Promise.all([
      import('/src/db/db.ts'),
      import('/src/db/repo.ts'),
      import('/src/lib/image.ts'),
    ]);
    let content = 'Старая дача';
    for (const [i, b64] of shots.entries()) {
      const blob = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'a.jpg', { type: 'image/jpeg' });
      content += `<div>фото ${i}</div><img src="${await compressImage(blob)}" alt="">`;
    }
    return (await create(db.notes, { title: 'Старая дача', content, tags: [], pinned: false, folderId: null })).id;
  }, shots);
}
/** Что лежит в базе: ссылки в тексте и живые фото-куски. */
const stored = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const [{ db }, { photoLinks }] = await Promise.all([import('/src/db/db.ts'), import('/src/lib/notePhotos.ts')]);
    const content = (await db.notes.get(id))!.content;
    const files = await db.noteFiles.where('noteId').equals(id).toArray();
    return {
      bytes: content.length,
      links: photoLinks(content).size,
      live: new Set(files.filter((f) => !f.deletedAt).map((f) => f.fileId)).size,
    };
  }, id);
const cards = (page: Page) => page.getByText(/^Фото \d+\.jpg$/);
/** Выделить фото так, как это делает долгое нажатие. */
const pick = (page: Page, i: number) =>
  page.locator('.note-editor').evaluate((el, i) => {
    const r = document.createRange();
    r.selectNode(el.querySelectorAll('img')[i]);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  }, i);
/** Открыть старую заметку с восемью фото и дождаться их переезда. */
async function openMoved(page: Page) {
  const id = await oldHeavyNote(page, 8);
  await page.goto(`/notes/${id}`);
  await expect.poll(() => stored(page, id)).toMatchObject({ links: 8, live: 8 });
  return { id, made: await seen(page) };
}

test('старую тяжёлую заметку просто открыли — фото те же, и она наконец уходит на второе устройство', async ({ browser }) => {
  const server = makeServer();
  const rawKey = randomRawKey();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const phone = await device(ctxA, server, rawKey);
  const mac = await device(ctxB, server, rawKey);
  const id = await oldHeavyNote(phone, 8);
  await sync(phone);
  await sync(mac);
  expect(await mac.evaluate(async (id) => (await import('/src/db/db.ts')).db.notes.get(id), id)).toBeUndefined();

  await phone.goto(`/notes/${id}`);
  await expect.poll(() => stored(phone, id)).toMatchObject({ links: 8, live: 8 });
  const made = await seen(phone);
  expect(made.photos).toHaveLength(8);
  expect(made.photos.every((p) => p.startsWith('1024:'))).toBe(true);
  await sync(phone);
  await sync(mac);
  await mac.goto(`/notes/${id}`);
  await expect.poll(() => seen(mac)).toEqual(made);

  await ctxA.close();
  await ctxB.close();
});

test('фото убрали — карточкой под заметкой оно не встаёт; отмена возвращает его целым', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await device(ctx, makeServer(), randomRawKey());
  const { id, made } = await openMoved(page);
  await page.locator('.note-editor').press('ControlOrMeta+End');
  await pick(page, 2);
  await page.keyboard.press('Delete');
  await expect.poll(() => stored(page, id)).toMatchObject({ links: 7, live: 7 });
  await expect(cards(page)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Z');
  await expect.poll(() => stored(page, id)).toMatchObject({ links: 8, live: 8 });
  expect(await seen(page)).toEqual(made);
  await ctx.close();
});

test('на прежней версии фото вырезали и вставили — после правки здесь оно остаётся карточкой, а не пропадает', async ({ browser }) => {
  // Прежняя версия ссылку при вставке теряет: в тексте остаётся превью. Полный
  // снимок обязан дожить — первая же буква здесь не считает его убранным.
  const ctx = await browser.newContext();
  const page = await device(ctx, makeServer(), randomRawKey());
  const { id } = await openMoved(page);
  await expect(cards(page)).toHaveCount(0);

  // Правка с того устройства приходит в открытую заметку.
  await page.evaluate(async (id) => {
    const { db } = await import('/src/db/db.ts');
    const note = (await db.notes.get(id))!;
    await db.notes.update(id, {
      content: note.content.replace(/ data-photo="p-[0-9a-f]{40}"/, ''),
      updatedAt: new Date(Date.now() + 1000).toISOString(),
    });
  }, id);
  await expect(cards(page)).toHaveCount(1);
  await page.waitForTimeout(1100); // правка здесь — позже той
  await page.locator('.note-editor').press('ControlOrMeta+End');
  await page.keyboard.type('Дописано здесь');
  await expect
    .poll(() => page.evaluate(async (id) => (await (await import('/src/db/db.ts')).db.notes.get(id))!.content.includes('Дописано здесь'), id))
    .toBe(true);
  await page.waitForTimeout(500);
  expect(await stored(page, id)).toMatchObject({ links: 7, live: 8 });
  await expect(cards(page)).toHaveCount(1);
  await ctx.close();
});

test('фото тяжёлой заметки вырезали и вставили — оно на месте и полное', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await device(ctx, makeServer(), randomRawKey());
  const { id, made } = await openMoved(page);
  await page.locator('.note-editor').press('ControlOrMeta+End');
  await pick(page, 2);
  await page.keyboard.press('ControlOrMeta+X');
  await expect.poll(() => stored(page, id)).toMatchObject({ links: 7, live: 7 });
  await page.keyboard.press('ControlOrMeta+V');
  await expect.poll(() => stored(page, id)).toMatchObject({ links: 8, live: 8 });
  await expect.poll(async () => (await seen(page)).photos).toEqual(made.photos);
  await expect(cards(page)).toHaveCount(0);
  await ctx.close();
});

test('фото скопировали из тяжёлой заметки в другую — там оно полное и своё, а не превью', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await device(ctx, makeServer(), randomRawKey());
  const [first] = (await openMoved(page)).made.photos;
  await page.locator('.note-editor').press('ControlOrMeta+End');
  await pick(page, 0);
  await page.keyboard.press('ControlOrMeta+C');
  await page.goto('/notes/new');
  await page.locator('.note-editor').click();
  await page.keyboard.type('Другая');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+V');
  await expect(page.locator('.note-editor img')).toHaveCount(1);
  await saved(page);
  await expect(page).toHaveURL(/\/notes\/(?!new)/);
  await page.reload();
  await expect.poll(async () => (await seen(page)).photos).toEqual([first]);
  expect(await stored(page, page.url().split('/').pop()!)).toMatchObject({ links: 0, live: 0 });
  await ctx.close();
});

test('застрявшая заметка с фото уезжает и сама: её не открывали, просто запустили приложение', async ({ browser }) => {
  const server = makeServer();
  const rawKey = randomRawKey();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const phone = await device(ctxA, server, rawKey);
  const mac = await device(ctxB, server, rawKey);
  const id = await oldHeavyNote(phone, 8);
  expect((await sync(phone))?.oversized).toBe(1);
  await phone.goto('/tasks');
  await expect.poll(() => stored(phone, id)).toMatchObject({ links: 8, live: 8 });
  await sync(phone);
  await sync(mac);
  await mac.goto(`/notes/${id}`);
  await expect.poll(async () => (await seen(mac)).photos.filter((p) => p.startsWith('1024:')).length).toBe(8);
  await ctxA.close();
  await ctxB.close();
});
