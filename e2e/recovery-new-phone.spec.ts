import { expect } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { answerConfirm, openApp, test, WORKER_MATCH } from './fixtures';
import { makeServer } from './syncServer';

// Переезд на новый телефон — весь путь целиком, от включения обмена до
// вернувшихся записей на чистом устройстве.
//
// Это ровно тот случай, из-за которого писался этот тест: у владельца был
// сохранённый ключ и данные на сервере, а пути между ними он из приложения не
// вывел — порядок действий пришлось диктовать голосом. Проверенного круга
// «включил → сохранил ключ → чистое устройство → вставил ключ → мои записи на
// экране» не было ни одного: юниты доходили до записи конфига в базу и на этом
// останавливались.

/** Устройство: свой профиль браузера, свой IndexedDB, общий подставной сервер. */
async function device(ctx: BrowserContext, server: ReturnType<typeof makeServer>): Promise<Page> {
  await ctx.route(WORKER_MATCH, server.handle);
  const page = await ctx.newPage();
  await openApp(page, '/more/settings');
  return page;
}

/** Ключ восстановления так, как его отдаёт приложение. */
async function keyOf(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const { getBackupCode } = await import('/src/lib/sync.ts');
    return (await getBackupCode()) ?? '';
  });
}

async function tasksOf(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    return (await db.tasks.filter((t) => !t.deletedAt).toArray()).map((t) => t.title).sort();
  });
}

test.describe('переезд на новый телефон', () => {
  test('включил, сохранил ключ, вставил на чистом устройстве — записи вернулись', async ({
    browser,
  }) => {
    const server = makeServer();

    // --- Старый телефон ---
    const ctxA = await browser.newContext();
    const a = await device(ctxA, server);

    await a.getByRole('button', { name: 'Включить синхронизацию' }).click();

    // Первое, что человек видит после включения, — ключ. Раньше здесь
    // открывался «Код для другого устройства», и владелец одного телефона
    // закрывал его не читая.
    await expect(a.getByText('Ключ восстановления', { exact: true })).toBeVisible();

    // Сохранение файла в headless не проверить, но проверяется главное:
    // пока сохранённое не вставлено обратно, ключ не считается сохранённым.
    const key = await keyOf(a);
    expect(key.length).toBeGreaterThan(40);

    await a.getByPlaceholder('Вставьте содержимое файла').fill('не тот текст, который просили');
    await a.getByRole('button', { name: 'Проверить' }).click();
    await expect(a.getByText('Это не тот ключ.', { exact: false })).toBeVisible();

    await a.getByPlaceholder('Вставьте содержимое файла').fill(key);
    await a.getByRole('button', { name: 'Проверить' }).click();
    // Строка в шите, а не тост с тем же текстом: тост приходит мгновением позже
    // (после записи в базу), и getByText, успевший увидеть оба, падал на
    // строгом режиме — так встал деплой 24.09 (36052775595).
    await expect(a.getByRole('paragraph').filter({ hasText: 'Ключ сохранён и проверен' })).toBeVisible();

    // Заводим запись и отправляем её на сервер.
    await a.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const { runSync } = await import('/src/lib/sync.ts');
      const ts = new Date().toISOString();
      await db.tasks.put({
        id: 'task-recovery',
        title: 'Записано на старом телефоне',
        done: false,
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
      } as never);
      await runSync();
    });
    expect(server.rows.size).toBeGreaterThan(0);

    // --- Новый телефон: чистый профиль, старого доступа нет ---
    const ctxB = await browser.newContext();
    const b = await device(ctxB, server);

    // Кнопка подключения по ключу — на первом же экране, названная по
    // ситуации человека, а не по устройствам.
    await b.getByRole('button', { name: 'У меня уже есть данные — подключить по ключу' }).click();
    await b.getByText('Вставить ключ').click();
    await b.getByPlaceholder('Вставьте ключ восстановления или код с другого устройства').fill(key);
    await b.getByRole('button', { name: 'Подключить', exact: true }).click();

    await expect
      .poll(async () => (await tasksOf(b)).length, { timeout: 15_000 })
      .toBeGreaterThan(0);
    expect(await tasksOf(b)).toContain('Записано на старом телефоне');

    await ctxA.close();
    await ctxB.close();
  });

  test('ключ верный, а данных под ним нет — приложение говорит прямо', async ({ browser }) => {
    // Сервер сменили или базу сбросили. Раньше незнакомый аккаунт
    // регистрировался молча: человек видел «Устройство подключено» и пустое
    // приложение — успех и полная потеря выглядели одинаково.
    const live = makeServer();
    const ctxA = await browser.newContext();
    const a = await device(ctxA, live);
    await a.getByRole('button', { name: 'Включить синхронизацию' }).click();
    await expect(a.getByText('Ключ восстановления', { exact: true })).toBeVisible();
    const key = await keyOf(a);

    const empty = makeServer({ accountExists: false });
    const ctxB = await browser.newContext();
    const b = await device(ctxB, empty);
    await b.getByRole('button', { name: 'У меня уже есть данные — подключить по ключу' }).click();
    await b.getByText('Вставить ключ').click();
    await b.getByPlaceholder('Вставьте ключ восстановления или код с другого устройства').fill(key);
    await b.getByRole('button', { name: 'Подключить', exact: true }).click();

    await expect(b.getByText('Аккаунта с этим ключом на сервере нет', { exact: false })).toBeVisible();
    // И устройство не считает себя подключённым.
    expect(await b.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return Boolean(await db.sync.get('config'));
    })).toBe(false);

    await ctxA.close();
    await ctxB.close();
  });

  // Человек восстанавливается и не понимает, что ключ просто обрезан: экран
  // показывал «Unterminated string in JSON…» и «Failed to execute 'atob'…».
  test('обрезанный или чужой ключ — понятные слова, а не ошибка браузера', async ({ page }) => {
    await page.route(WORKER_MATCH, makeServer().handle);
    await openApp(page, '/more/settings');
    const key = await page.evaluate(async () => {
      const { encodePairing } = await import('/src/lib/crypto.ts');
      return encodePairing({ v: 1, accountId: 'acc-1', authToken: 'tok-1', key: 'A'.repeat(43) });
    });
    await page.getByRole('button', { name: 'У меня уже есть данные — подключить по ключу' }).click();
    await page.getByText('Вставить ключ').click();
    for (const bad of [key.slice(0, 90), 'мой ключ', `${key}=`.replace('e', '*')]) {
      await page.getByPlaceholder('Вставьте ключ восстановления или код с другого устройства').fill(bad);
      await page.getByRole('button', { name: 'Подключить', exact: true }).click();
      await expect(page.getByText('Это не ключ LifeHearth или он вставлен не целиком', { exact: false })).toBeVisible();
      await expect(page.getByText(/JSON|atob/)).toHaveCount(0);
    }
  });

  test('код встречи без сети — причина по-русски, а не фраза браузера', async ({ page }) => {
    await page.route(WORKER_MATCH, (route) => route.abort());
    await openApp(page, '/more/settings');
    // Как говорит Safari: в тестах движок Chromium, у него фраза своя.
    const meet = await page.evaluate(async () => {
      const real = window.fetch;
      window.fetch = (...a) => real(...a).catch(() => Promise.reject(new TypeError('Load failed')));
      const { encodeMeet, exportBoxPublic, generateBoxKeyPair } = await import('/src/lib/crypto.ts');
      return encodeMeet({ v: 3, pairId: 'p-1', pub: await exportBoxPublic((await generateBoxKeyPair()).publicKey) });
    });
    await page.getByRole('button', { name: 'У меня уже есть данные — подключить по ключу' }).click();
    await page.getByText('Вставить ключ').click();
    await page.getByPlaceholder('Вставьте ключ восстановления или код с другого устройства').fill(meet);
    await page.getByRole('button', { name: 'Подключить', exact: true }).click();
    await expect(page.getByText('нет связи с сервером')).toBeVisible();
    await expect(page.getByText('Load failed')).toHaveCount(0);
  });

  // Любой сбой назывался «Проверьте связь» — и человек искал причину не там.
  test('восстановление из облака называет настоящую причину', async ({ page }) => {
    const server = makeServer();
    let ciphertext = '';
    await page.route(WORKER_MATCH, (route) =>
      route.request().url().endsWith('/backup/get')
        ? route.fulfill({ json: { chunks: [{ chunk: 0, ciphertext }], updatedAt: new Date().toISOString() } })
        : server.handle(route),
    );
    await openApp(page, '/more/settings/backup');
    const sealed = await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const { encryptJSON, generateKey } = await import('/src/lib/crypto.ts');
      const { exportBackup } = await import('/src/db/backup.ts');
      const key = await generateKey();
      await db.sync.put({
        id: 'config', accountId: 'acc', authToken: 'tok', key, enabled: true,
        lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
      });
      const file = await exportBackup();
      return {
        newer: await encryptJSON(key, JSON.stringify({ ...file, schemaVersion: 9999 })),
        alien: await encryptJSON(await generateKey(), JSON.stringify(file)),
        good: await encryptJSON(key, JSON.stringify(file)),
      };
    });
    const restore = page.getByRole('button', { name: 'Восстановить из облака' });
    ciphertext = sealed.newer;
    await restore.click();
    await expect(page.getByText('Резервная копия создана более новой версией приложения')).toBeVisible();
    ciphertext = sealed.alien;
    await restore.click();
    await expect(page.getByText('Копия в облаке зашифрована другим ключом', { exact: false })).toBeVisible();
    // Запись не прошла: места на телефоне нет.
    ciphertext = sealed.good;
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      db.settings.hook('creating', () => {
        throw new DOMException('нет места', 'QuotaExceededError');
      });
    });
    await restore.click();
    await page.getByRole('button', { name: 'Восстановить', exact: true }).last().click();
    await expect(page.getByText('Не удалось восстановить данные: на телефоне не хватает места', { exact: false })).toBeVisible();
  });

  test('«Отключить → Включить» заводит новый ключ — и он снова не сохранён', async ({ page }) => {
    // Отметка «ключ сохранён» не знала, от какого аккаунта ключ: сохранён был
    // прежний, а новый приложение показывало уже проверенным.
    await page.route(WORKER_MATCH, makeServer().handle);
    await openApp(page, '/more/settings');
    await page.getByRole('button', { name: 'Включить синхронизацию' }).click();
    // Ключ — так, как его видно на экране: группами по восемь знаков. Сначала
    // дождаться: первое мгновение там «готовим…».
    const onScreen = page.getByRole('dialog').locator('p.font-mono');
    await expect(onScreen).toHaveText(/^\S{8} \S{8} /);
    const shown = await onScreen.innerText();
    // Набранному руками клавиатура iPhone не мешает.
    await expect(page.getByPlaceholder('Вставьте содержимое файла')).toHaveAttribute('autocapitalize', 'none');
    await page.getByPlaceholder('Вставьте содержимое файла').fill(shown);
    await page.getByRole('button', { name: 'Проверить' }).click();
    await expect(page.getByRole('paragraph').filter({ hasText: 'Ключ сохранён и проверен' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Ключ восстановления · сохранён' })).toBeVisible();

    await page.getByRole('button', { name: 'Отключить синхронизацию' }).click();
    await answerConfirm(page, true);
    await page.getByRole('button', { name: 'Включить синхронизацию' }).click();
    // Экран ключа просит проверить, а не говорит «сохранён и проверен».
    await expect(page.getByPlaceholder('Вставьте содержимое файла')).toBeVisible();
    await expect(page.getByRole('paragraph').filter({ hasText: 'Ключ сохранён и проверен' })).toHaveCount(0);
  });

  test('ключ другого аккаунта — вопрос и при включённом обмене, и после «Отключить»; «Отмена» оставляет всё как было', async ({ page }) => {
    // Приложение подключалось молча: записи двух людей смешивались, а прежний
    // ключ с телефона исчезал.
    await page.route(WORKER_MATCH, makeServer().handle);
    await openApp(page, '/more/settings');
    const foreign = await page.evaluate(async () => {
      const { encodePairing } = await import('/src/lib/crypto.ts');
      return encodePairing({ v: 1, accountId: 'acc-foreign', authToken: 'tok-2', key: 'A'.repeat(43) });
    });
    await page.getByRole('button', { name: 'Включить синхронизацию' }).click();
    await expect(page.getByPlaceholder('Вставьте содержимое файла')).toBeVisible();
    await page.keyboard.press('Escape');
    await answerConfirm(page, true);
    const own = await keyOf(page);

    const connect = async () => {
      await page.getByRole('button', { name: 'У меня уже есть данные — подключить по ключу' }).click();
      await page.getByText('Вставить ключ').click();
      const field = page.getByPlaceholder('Вставьте ключ восстановления или код с другого устройства');
      await expect(field).toHaveAttribute('autocapitalize', 'none');
      await field.fill(foreign);
      await page.getByRole('button', { name: 'Подключить', exact: true }).click();
    };
    await connect();
    const asked = await answerConfirm(page, false);
    expect(asked).toContain('Перейти и объединить записи?');
    expect(asked, 'нынешний ключ не сохранён — об этом сказано').toContain('НЕ сохранён');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await keyOf(page)).toBe(own);

    // «Отключить» и подключить тот же ключ начисто не выходит: записи на
    // телефоне остались. Вопрос тот же, но не про ключ — его здесь уже нет.
    await page.getByRole('button', { name: 'Отключить синхронизацию' }).click();
    await answerConfirm(page, true);
    await connect();
    const again = await answerConfirm(page, false);
    expect(again).toContain('Перейти и объединить записи?');
    expect(again).toContain('разделить их будет нельзя');
    expect(again).not.toMatch(/ключ/i);
    expect(await keyOf(page)).toBe('');

    await connect();
    await answerConfirm(page, true);
    await expect(page.getByText('Устройство подключено')).toBeVisible();
    expect(await keyOf(page)).toBe(foreign);
  });

  test('подключиться по ключу можно и второй раз подряд', async ({ page }) => {
    // После удачного подключения окно так и считало себя занятым: до
    // перезагрузки страницы кнопка навсегда оставалась «Подключаю…».
    await page.route(WORKER_MATCH, makeServer().handle);
    await openApp(page, '/more/settings');
    const key = await page.evaluate(async () => {
      const { encodePairing } = await import('/src/lib/crypto.ts');
      return encodePairing({ v: 1, accountId: 'acc-1', authToken: 'tok-1', key: 'A'.repeat(43) });
    });
    for (let i = 0; i < 2; i++) {
      await page.getByRole('button', { name: 'У меня уже есть данные — подключить по ключу' }).click();
      await page.getByText('Вставить ключ').click();
      await page.getByPlaceholder('Вставьте ключ восстановления или код с другого устройства').fill(key);
      await page.getByRole('button', { name: 'Подключить', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });

  test('подключение состоялось, а первый обмен сорвался — окно не говорит, что не вышло', async ({ page }) => {
    // Ключ к этой минуте уже сменился. Окно оставалось с «Нет связи с
    // сервером», и человек уходил, уверенный, что остался в своём аккаунте.
    const server = makeServer();
    let online = true;
    await page.route(WORKER_MATCH, (route) =>
      !online && new URL(route.request().url()).pathname.startsWith('/sync/') ? route.abort() : server.handle(route),
    );
    await openApp(page, '/more/settings');
    const foreign = await page.evaluate(async () => {
      const { encodePairing } = await import('/src/lib/crypto.ts');
      const { createSyncAccount } = await import('/src/lib/sync.ts');
      await createSyncAccount();
      return encodePairing({ v: 1, accountId: 'acc-foreign', authToken: 'tok-2', key: 'A'.repeat(43) });
    });
    online = false;
    await page.getByRole('button', { name: 'У меня уже есть данные — подключить по ключу' }).click();
    await page.getByText('Вставить ключ').click();
    await page.getByPlaceholder('Вставьте ключ восстановления или код с другого устройства').fill(foreign);
    await page.getByRole('button', { name: 'Подключить', exact: true }).click();
    await answerConfirm(page, true);

    await expect(page.getByText('Устройство подключено')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await keyOf(page)).toBe(foreign);
    // О самом сбое сказано там, где и о любом другом.
    await expect(page.getByText(/Последняя попытка не удалась .*нет связи с сервером/)).toBeVisible();
  });

  test('стоит «сохранён» — ключ можно перепроверить, и чужой отметку снимает', async ({ page }) => {
    // Кто сделал «Отключить → Включить» до обновления, тот видит «сохранён» о
    // прежнем ключе, — а поле проверки под отметкой пряталось.
    await page.route(WORKER_MATCH, makeServer().handle);
    await openApp(page, '/more/settings');
    const { old, own } = await page.evaluate(async () => {
      const { createSyncAccount, getBackupCode } = await import('/src/lib/sync.ts');
      const { db } = await import('/src/db/db.ts');
      await createSyncAccount();
      const old = (await getBackupCode())!;
      await createSyncAccount();
      await db.settings.update('app', { recoveryKeySavedAt: new Date().toISOString() });
      return { old, own: (await getBackupCode())! };
    });
    const sheet = page.getByRole('dialog');
    const field = page.getByPlaceholder('Вставьте содержимое файла');
    const verified = page.getByRole('paragraph').filter({ hasText: 'Ключ сохранён и проверен' });
    const check = async (key: string) => {
      await expect(sheet.locator('p.font-mono')).toHaveText(/^\S{8} \S{8} /);
      // Открытый второй раз экран мгновение держит прошлую вставку и только
      // потом чистит поле: вписанное раньше стёрлось бы.
      await expect(field).toHaveValue('');
      await field.fill(key);
      await page.getByRole('button', { name: 'Проверить' }).click();
    };

    await page.getByRole('button', { name: 'Ключ восстановления · сохранён' }).click();
    await expect(verified).toBeVisible();
    await check(own);
    await expect(field).toHaveValue('');
    await expect(verified).toBeVisible();

    await check(old);
    await expect(page.getByText('Это не тот ключ.', { exact: false })).toBeVisible();
    await expect(verified).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(await answerConfirm(page, true)).toContain('Всё равно закрыть?');

    // Нашёлся верный — отметка возвращается.
    await page.getByRole('button', { name: 'Сохранить ключ восстановления' }).click();
    await check(own);
    await expect(verified).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Ключ восстановления · сохранён' })).toBeVisible();
    await expect(sheet).toHaveCount(0);
  });

  for (const [language, open, save, says] of [
    ['ru', 'Сохранить ключ восстановления', 'Сохранить в файл', 'Не удалось поделиться файлом. Попробуйте ещё раз'],
    ['en', 'Save the recovery key', 'Save to file', "Couldn't share the file. Try again"],
  ]) {
    test(`«Поделиться» файлом ключа сорвалось — приложение не обещает, что файл сохранён (${language})`, async ({ page }) => {
      await page.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'canShare', { value: () => true, configurable: true });
        Object.defineProperty(Navigator.prototype, 'share', {
          value: async () => {
            throw new DOMException('нет', 'NotAllowedError');
          },
          configurable: true,
        });
      });
      await page.route(WORKER_MATCH, makeServer().handle);
      await openApp(page, '/more/settings', { language });
      await page.evaluate(async () => (await import('/src/lib/sync.ts')).createSyncAccount());
      await page.getByRole('button', { name: open }).click();
      await expect(page.getByRole('dialog').locator('p.font-mono')).toHaveText(/^\S{8} \S{8} /);
      await page.getByRole('button', { name: save }).click();
      await expect(page.getByText(says, { exact: true })).toBeVisible();
    });
  }

  test('пока ключ не сохранён, настройки об этом говорят', async ({ browser }) => {
    const server = makeServer();
    const ctx = await browser.newContext();
    const page = await device(ctx, server);

    await page.getByRole('button', { name: 'Включить синхронизацию' }).click();
    await expect(page.getByText('Ключ восстановления', { exact: true })).toBeVisible();

    // Уходим, не сохранив: приложение обязано переспросить, а потом честно
    // показать состояние «вернуть нечем» вместо зелёного «всё включено».
    await page.keyboard.press('Escape');
    expect(await answerConfirm(page, true)).toContain('Всё равно закрыть?');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await expect(page.getByText('Ключ восстановления не сохранён', { exact: false })).toBeVisible();
    await ctx.close();
  });
});
