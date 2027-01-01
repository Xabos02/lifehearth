import { test, expect, openApp, WORKER_MATCH } from './fixtures';
import { makeServer } from './syncServer';

// Напоминания о защите данных — просьбы, а не содержимое: зовут, только когда
// есть о чём, и отпускают, когда обещали.

test('«Главная» зовёт сделать копию, только когда есть что сохранять — одним правилом везде', async ({ page }) => {
  // Прогон 13–17.09: на только что созданном профиле «Главная» тревожилась
  // через секунду после знакомства — точка на вкладке, «Пора сделать
  // резервную копию» у «Настроек» и оранжевая «Резервную копию ещё не
  // делали» в «Состоянии данных», хотя копировать было нечего. Правило одно на
  // все три места (isBackupDue): копии нет или она старше недели — и есть что
  // сохранять: запись в таблицах копии или заполненный профиль.
  //
  // Строка «Состояния данных» появляется только вместе с ответом своего
  // запроса, поэтому её спокойствие на пустом профиле проверяется сразу. Точку
  // на вкладке считает отдельный запрос — её проверяем переходом «зовёт →
  // отпустила», а не «нет сразу после открытия»: такая проверка прошла бы
  // раньше, чем запрос ответил.
  await openApp(page, '/home');
  const bar = page.getByRole('navigation');
  const tabDue = bar.getByRole('link', { name: 'Ещё, нужна резервная копия', exact: true });
  const tabCalm = bar.getByRole('link', { name: 'Ещё', exact: true });
  const settingsDue = page.getByText('Пора сделать резервную копию', { exact: true });
  const status = page.getByText('Резервную копию ещё не делали', { exact: true });
  const warning = /(^|\s)text-warning(\s|$)/;

  const expectDue = async () => {
    await expect(tabDue).toBeVisible();
    await expect(settingsDue).toBeVisible();
    await expect(status).toHaveClass(warning);
  };
  const expectCalm = async () => {
    await expect(tabCalm).toBeVisible();
    await expect(settingsDue).toHaveCount(0);
    await expect(status).toBeVisible();
    await expect(status).not.toHaveClass(warning);
  };

  // Пустой профиль: строка на месте — это факт, — но не оранжевая.
  await expect(status).toBeVisible();
  await expect(status).not.toHaveClass(warning);

  // Появилась запись — зовут все три; база снова пуста — отпускают все три.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    await db.notes.put({ id: 'n1', title: 'Первая заметка', content: '', createdAt: ts, updatedAt: ts, deletedAt: null } as never);
  });
  await expectDue();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.notes.clear();
  });
  await expectCalm();

  // Заполненный профиль — тоже данные: записей нет, а сохранять уже есть что.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.settings.update('app', { profile: { name: 'Влад' } });
  });
  await expectDue();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.settings.update('app', { profile: {} });
  });
  await expectCalm();
});

test('«Главная» говорит, когда обмен прошёл, с каких пор не проходит, почему и сколько ждёт отправки', async ({ page }) => {
  // Зелёное «Данные синхронизируются» горело, пока обмен просто включён, — хоть
  // бы он неделю падал или не прошёл ни разу.
  const server = makeServer();
  let online = false;
  await page.route(WORKER_MATCH, (route) => (online ? server.handle(route) : route.abort()));
  await openApp(page, '/home');
  const sync = () =>
    page.evaluate(async () => {
      const { runSync } = await import('/src/lib/sync.ts');
      await runSync().catch(() => {});
    });
  const row = page.getByTestId('data-status');
  const green = row.locator('.text-success');

  // Ни разу не прошёл.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    await db.sync.put({
      id: 'config', accountId: 'acc', authToken: 'tok', key: await generateKey(), enabled: true,
      lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
    } as never);
  });
  await sync();
  await expect(row).toContainText('Ещё не синхронизировано: нет связи с сервером');
  await expect(green).toHaveCount(0);

  // Прошёл.
  online = true;
  await sync();
  await expect(row).toContainText(/Синхронизировано в\s\d\d:\d\d/);
  await expect(green).toHaveCount(1);

  // Связь пропала, появились две задачи и снимок к одной из них. Снимок —
  // часть задачи, отдельной записью человек его не считает.
  online = false;
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    for (const id of ['t1', 't2'])
      await db.tasks.put({ id, title: id, createdAt: ts, updatedAt: ts, deletedAt: null } as never);
    await db.taskPhotos.put({ id: 'p1', taskId: 't1', data: 'x', updatedAt: ts, deletedAt: null } as never);
  });
  await sync();
  await expect(row).toContainText(/Не синхронизируется с\s\d\d:\d\d: нет связи с сервером · Ждёт отправки:\s2(?!\d)/);
  await expect(green).toHaveCount(0);

  // Не проходит шестой день — называем день, а не время.
  const since = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { addDaysKey, formatRu, fromKey, todayKey } = await import('/src/lib/dates.ts');
    const day = addDaysKey(todayKey(), -6);
    await db.sync.update('config', { lastSyncedAt: fromKey(day).toISOString() });
    return formatRu(day);
  });
  await expect(row).toContainText(`Не синхронизируется с ${since}: нет связи с сервером`);

  // Связь вернулась — всё ушло, строка снова спокойная.
  online = true;
  await sync();
  await expect(row).toContainText(/Синхронизировано в\s\d\d:\d\d/);
  await expect(row).not.toContainText('Ждёт отправки');
});

test('нажатие на «Ждёт отправки» — список неотправленного с названиями и «Отправить сейчас»', async ({ page }) => {
  // Число было, а что именно не ушло — нигде: ни названий, ни кнопки рядом.
  const server = makeServer();
  let online = true;
  await page.route(WORKER_MATCH, (route) => (online ? server.handle(route) : route.abort()));
  await openApp(page, '/home');
  const sync = () =>
    page.evaluate(async () => {
      const { runSync } = await import('/src/lib/sync.ts');
      await runSync().catch(() => {});
    });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    await db.sync.put({
      id: 'config', accountId: 'acc', authToken: 'tok', key, enabled: true,
      lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
    } as never);
    await db.family.put({
      id: 'f1', familyId: 'f1', familyToken: 't', familyKey: key, familyName: 'Наши', selfMemberId: 'me',
      lastSeq: 0, lastReadSeq: 0, enabled: true, joinedAt: new Date().toISOString(), keyEpoch: 0, keyRing: { '0': key },
    } as never);
  });
  await sync();
  const row = page.getByTestId('data-status');
  const green = row.locator('.text-success');
  const list = page.getByRole('dialog', { name: 'Не отправлено' });

  // Всё ушло — строка ведёт в настройки, как раньше.
  await expect(green).toHaveCount(1);
  await expect(row).toHaveAttribute('href', '/more/settings');

  online = false;
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const ts = new Date().toISOString();
    const base = { createdAt: ts, updatedAt: ts, deletedAt: null };
    const task = {
      ...base, notes: '', projectId: null, goalId: null, priority: 0, dueDate: null, dueTime: null, duration: null,
      remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 1,
    };
    await db.tasks.put({ ...task, id: 't1', title: 'Купить хлеб' } as never);
    await db.tasks.put({ ...task, id: 't2', title: 'Старое дело', deletedAt: ts } as never);
    await db.notes.put({ ...base, id: 'n1', title: 'Рецепт пирога', content: '<div>Рецепт пирога</div>', tags: [] } as never);
    await db.habits.put({ ...base, id: 'h1', name: 'Зарядка', updatedAt: '2026-12-01T10:00:00.000Z' } as never);
    await db.habitLogs.put({ ...base, id: 'l1', habitId: 'h1', date: '2026-12-27' } as never);
    const msg = { familyId: 'f1', senderMemberId: 'me', createdAt: ts, deletedAt: null };
    await db.familyMessages.bulkPut([
      { ...msg, clientMsgId: 'm1', seq: null, text: 'Буду к семи', status: 'pending' },
      { ...msg, clientMsgId: 'm2', seq: 7, text: 'Уже дошло', status: 'acked' },
      // Реакция — не сообщение, отдельной строкой человек её не считает.
      { ...msg, clientMsgId: 'm3', seq: null, text: '', reaction: { targetId: 'm2', emoji: '+' }, status: 'pending' },
    ] as never);
  });
  await sync();
  await expect(row).toContainText(/Ждёт отправки:\s5(?!\d)/);
  await row.click();
  await expect(list).toContainText(/Не синхронизируется с\s\d\d:\d\d: нет связи с сервером/);
  for (const [title, where] of [
    ['Купить хлеб', 'Задачи'],
    ['Старое дело', /Задачи · удалено/],
    ['Рецепт пирога', 'Заметки'],
    ['Зарядка', 'Привычки'],
    ['Буду к семи', 'Семья'],
  ] as const)
    await expect(list.getByRole('listitem').filter({ hasText: title })).toContainText(where);
  await expect(list.getByRole('listitem')).toHaveCount(5);

  // Связи всё ещё нет: сказали об этом, список на месте.
  await list.getByRole('button', { name: 'Отправить сейчас' }).click();
  await expect(page.getByText('Не удалось синхронизировать. Проверьте связь и попробуйте ещё раз')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(5);

  // Запись открывается: заметка — своей страницей, задача — своей формой.
  await list.getByRole('link', { name: /Рецепт пирога/ }).click();
  await expect(page.locator('.note-editor')).toContainText('Рецепт пирога');
  await page.goBack();
  await row.click();
  await list.getByRole('button', { name: /Купить хлеб/ }).click();
  await expect(list).toHaveCount(0);
  await expect(page.getByRole('dialog').getByText('Купить хлеб')).toBeVisible();
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();

  // Связь вернулась — ушло, список закрылся, на экране ничего лишнего.
  online = true;
  await row.click();
  await list.getByRole('button', { name: 'Отправить сейчас' }).click();
  await expect(page.getByText(/Синхронизировано · получено \d+, отправлено [1-9]/)).toBeVisible();
  await expect(list).toHaveCount(0);
  await expect(green).toHaveCount(1);
  await expect(row).not.toContainText('Ждёт отправки');
  expect([...server.rows.values()].map((r) => r.id)).toEqual(expect.arrayContaining(['t1', 't2', 'n1', 'l1']));

  // Обмен идёт, а сообщение не уходит больше минуты — не «всё хорошо».
  const age = (over: object) =>
    page.evaluate(async (over) => {
      const { db } = await import('/src/db/db.ts');
      await db.familyMessages.update('m1', over);
    }, over);
  await age({ createdAt: new Date(Date.now() - 5 * 60_000).toISOString() });
  await expect(row).toContainText(/Синхронизировано в\s\d\d:\d\d · Ждёт отправки:\s1(?!\d)/);
  await expect(green).toHaveCount(0);
  await age({ status: 'acked', seq: 8 });
  await expect(green).toHaveCount(1);
  await expect(row).toHaveAttribute('href', '/more/settings');
});

test('запись, которую сервер не принимает: «Главная» не зелёная и через несколько обменов', async ({ page }) => {
  // Предупреждение гасло со следующим обменом — за минуту, — и «Синхронизировано»
  // горело зелёным, хотя запись была только на этом телефоне.
  const server = makeServer();
  await page.route(WORKER_MATCH, server.handle);
  await openApp(page, '/home');
  const put = (photos: string[]) =>
    page.evaluate(async (photos) => {
      const { db } = await import('/src/db/db.ts');
      const { runSync } = await import('/src/lib/sync.ts');
      const ts = new Date().toISOString();
      await db.tasks.put({
        id: 'heavy', title: 'Товар', photos: photos.map((x) => x.repeat(2_500_000)), createdAt: ts, updatedAt: ts, deletedAt: null, notes: '',
        projectId: null, goalId: null, priority: 0, dueDate: null, dueTime: null, duration: null, remindBefore: null, completedAt: null,
        checklist: [], recurrence: null, tags: [], sortOrder: 1,
      } as never);
      await new Promise((r) => setTimeout(r, 5));
      await runSync();
      await runSync();
    }, photos);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    await db.sync.put({
      id: 'config', accountId: 'acc', authToken: 'tok', key: await generateKey(), enabled: true,
      lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
    } as never);
  });
  const row = page.getByTestId('data-status');
  const green = row.locator('.text-success');

  await put(['x']);
  await expect(row).toContainText(/Синхронизировано в\s\d\d:\d\d · Не уезжает записей:\s1(?!\d)/);
  await expect(green).toHaveCount(0);

  // Какая именно — по нажатию, и сама она открывается. Отправлять тут нечего.
  await row.click();
  const list = page.getByRole('dialog', { name: 'Не отправлено' });
  await expect(list).toContainText('Не уезжает записей: 1 — слишком тяжёлые');
  await expect(list).toContainText('В задаче слишком много фото: переложите часть в заметку');
  await expect(list.getByRole('button', { name: 'Отправить сейчас' })).toHaveCount(0);
  await list.getByRole('button', { name: /Товар/ }).click();
  await expect(page.getByRole('dialog').getByText('Товар')).toBeVisible();
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();

  // Поправили без связи: примет ли сервер новую версию, ещё неизвестно — ждёт
  // отправки, а не числится сразу в обоих списках.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const at = new Date().toISOString();
    await db.tasks.update('heavy', { updatedAt: at });
    await db.settings.update('app', { syncFailedAt: at, syncFailedReason: 'нет связи с сервером' });
  });
  await expect(row).toContainText(/Ждёт отправки:\s1(?!\d)/);
  await expect(row).not.toContainText('Не уезжает');

  // Снимок убрали — ушла, и всё спокойно.
  await put([]);
  await expect(green).toHaveCount(1);
  await expect(row).not.toContainText('Не уезжает');
  expect([...server.rows.values()].map((r) => r.id)).toContain('heavy');
});

test('застряла заметка — совет про заметку, а не «перенесите снимки в заметку»', async ({ page }) => {
  // Экран обмена советовал положить снимки в заметку, когда застряла она сама, и
  // не говорил, какая.
  const server = makeServer();
  await page.route(WORKER_MATCH, server.handle);
  await openApp(page, '/more/settings');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const { runSync } = await import('/src/lib/sync.ts');
    await db.sync.put({
      id: 'config', accountId: 'acc', authToken: 'tok', key: await generateKey(), enabled: true,
      lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
    } as never);
    const ts = new Date().toISOString();
    await db.notes.put({ id: 'n1', title: 'Дача', content: `<div>Дача</div><!--${'x'.repeat(2_500_000)}-->`, tags: [], createdAt: ts, updatedAt: ts, deletedAt: null } as never);
    await new Promise((r) => setTimeout(r, 5));
    await runSync();
  });
  const main = page.getByRole('main');
  await expect(main).toContainText('Не уезжает записей: 1 — слишком тяжёлые');
  await expect(main).toContainText('В заметке слишком много фото: перенесите часть в другую заметку');
  await expect(main).not.toContainText('переложите часть в заметку');
  await main.getByRole('link', { name: /Дача/ }).click();
  await expect(page.locator('.note-editor')).toContainText('Дача');
});

test('копия в облаке — тоже копия: «Главная» и настройки не зовут делать её заново', async ({ page }) => {
  // Облачная копия снята вчера, а «Главная» горела оранжевым «Резервную копию
  // ещё не делали»: считалась только копия файлом.
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  await openApp(page, '/home', { profile: { name: 'Влад' }, lastCloudBackupAt: yesterday });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    await db.sync.put({
      id: 'config', accountId: 'acc', authToken: 'tok', key: await generateKey(), enabled: true,
      lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
    } as never);
  });
  const day = await page.evaluate(async (iso) => {
    const { formatRu, toKey } = await import('/src/lib/dates.ts');
    return formatRu(toKey(new Date(iso)));
  }, yesterday);

  await expect(page.getByText(`Копия: ${day}`, { exact: true })).toBeVisible();
  await expect(page.getByText('Пора сделать резервную копию')).toHaveCount(0);
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Ещё', exact: true })).toBeVisible();
  await page.goto('/more/settings');
  await expect(page.getByText(day, { exact: true })).toBeVisible();
  await expect(page.getByText('нет копии', { exact: true })).toHaveCount(0);

  // Обмен отключён — ключа на телефоне нет, копию отсюда не открыть: снова зовём.
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.sync.clear();
  });
  await expect(page.getByText('нет копии', { exact: true })).toBeVisible();
  await page.goto('/home');
  await expect(page.getByText('Резервную копию ещё не делали', { exact: true })).toHaveClass(/(^|\s)text-warning(\s|$)/);
});

test('остановившаяся автокопия видна на «Главной» и ведёт на экран копий', async ({ page }) => {
  // Об этом говорил только экран «Резервные копии»: пока человек туда не зашёл,
  // автокопия могла не делаться месяцами. Файлом при этом копию сняли вчера —
  // напоминание о копии молчит.
  const server = makeServer();
  await page.route(WORKER_MATCH, server.handle);
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await openApp(page, '/home', {
    autoBackup: 'cloud', autoBackupEvery: 'daily', lastBackupAt: ago(1), lastCloudBackupAt: ago(12), cloudBackupFailedAt: ago(0),
  });
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const { runSync } = await import('/src/lib/sync.ts');
    await db.sync.put({
      id: 'config', accountId: 'acc', authToken: 'tok', key: await generateKey(), enabled: true,
      lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
    } as never);
    await runSync();
  });
  const row = page.getByTestId('data-status');
  const stopped = row.getByText('Автокопия не делается', { exact: false });
  await expect(stopped).toHaveClass(/(^|\s)text-warning(\s|$)/);
  await expect(row).toHaveAttribute('href', '/more/settings/backup');
  await row.click();
  await expect(page.getByRole('heading', { name: 'Резервные копии' })).toBeVisible();

  // Копия снялась — ничего лишнего.
  await page.goBack();
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.settings.update('app', { lastCloudBackupAt: new Date().toISOString(), cloudBackupFailedAt: null, cloudBackupBlocked: null });
  });
  await expect(row).toContainText('Копия: ');
  await expect(stopped).toHaveCount(0);
  await expect(row).toHaveAttribute('href', '/more/settings');
});

test('«Поделиться» отменили — даты копии нет; сохранили — есть, и в самом файле тоже', async ({ page }) => {
  // Дата ставилась до окна «Поделиться»: отменил — а приложение неделю
  // считало, что копия сделана сегодня.
  await page.addInitScript(() => {
    const w = window as unknown as { shareSays: string; shared: string };
    w.shareSays = 'AbortError';
    Object.defineProperty(Navigator.prototype, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(Navigator.prototype, 'share', {
      configurable: true,
      value: async ({ files }: { files: File[] }) => {
        if (w.shareSays) throw new DOMException('нет', w.shareSays);
        w.shared = await files[0].text();
      },
    });
  });
  await openApp(page, '/more/settings/backup');
  const lastBackupAt = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.settings.get('app'))?.lastBackupAt ?? null;
    });
  const shareSays = (name: string) =>
    page.evaluate((name) => void ((window as unknown as { shareSays: string }).shareSays = name), name);
  const save = page.getByRole('button', { name: 'Сохранить в файл' });

  await save.click();
  // Отмена молчит, поэтому ждём не слов, а следующего нажатия: оно пройдёт,
  // только когда первое закончено.
  await expect
    .poll(async () => {
      await shareSays('NotAllowedError');
      await save.click();
      // Без «Он сохранён — найдите в «Файлах»»: файла там нет.
      return page.getByText('Не удалось поделиться файлом резервной копии. Попробуйте ещё раз', { exact: true }).count();
    })
    .toBeGreaterThan(0);
  expect(await lastBackupAt()).toBeNull();

  await shareSays('');
  await save.click();
  await expect(page.getByText('Резервная копия сохранена', { exact: true })).toBeVisible();
  const at = await lastBackupAt();
  expect(at).not.toBeNull();
  // Восстановление из этой копии не скажет «копии нет».
  const inFile = await page.evaluate(
    () => JSON.parse((window as unknown as { shared: string }).shared) as { data: { settings: { lastBackupAt: string }[] } },
  );
  expect(inFile.data.settings[0].lastBackupAt).toBe(at);
});

test('«Скрыть» у строки защиты данных держится до следующего запуска, а не до смены вкладки', async ({ page }) => {
  // Прогон 13–17.09 и §12 протокола: «Скрыть» — до следующего запуска. Строка
  // «Данные только на этом устройстве» (теперь «Нет синхронизации и облачной
  // копии», 25.09) возвращалась уже после перехода на
  // другую вкладку и обратно.
  await openApp(page, '/');
  const line = page.getByText('Нет синхронизации и облачной копии', { exact: true });
  await expect(line).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Скрыть', exact: true }).click();
  await expect(line).toHaveCount(0);

  const bar = page.getByRole('navigation');
  await bar.getByRole('link', { name: 'Задачи', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Задачи', exact: true })).toBeVisible();
  await bar.getByRole('link', { name: 'Сегодня', exact: true }).click();
  // «Сегодня» дочитала базу (пустой день нарисован) — строка к этому моменту
  // уже вернулась бы.
  await expect(page.getByText('На сегодня задач нет', { exact: true })).toBeVisible();
  await expect(line).toHaveCount(0);

  // Новый запуск — строка снова на месте: навсегда её не прячем.
  await page.reload();
  await expect(line).toBeVisible();
});
