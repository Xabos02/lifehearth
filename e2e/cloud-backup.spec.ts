import { expect, type Page } from '@playwright/test';
import { answerConfirm, openApp, test, WORKER_MATCH } from './fixtures';

// Единственная облачная копия не должна пропасть молча (DATA-1).
//
// Хранение latest-only: запись стирает прежнюю копию. Перед записью приложение
// сверяется с облаком, но сбой сверки читался как «копии нет» — и один ответ
// 503 давал почти пустому телефону записать себя поверх истории цикла и
// переписки, которых больше нигде нет. Здесь — то, что видит человек: и кнопка,
// и автокопия при сбое не пишут, а замена бывает только после «Заменить».

type Meta = { status: number; body: unknown };

/** Облако: что отвечать на сверку и сколько раз в него писали. */
function cloud() {
  const state = {
    meta: { status: 200, body: { updatedAt: null, total: 0, manifest: null } } as Meta,
    puts: 0,
    asked: 0,
  };
  return state;
}

/** Телефон с включённым обменом. manifest — сколько дней цикла лежит в копии;
 *  null — копия есть, но её не прочитать. */
async function phone(page: Page, c: ReturnType<typeof cloud>, extra: Record<string, unknown> = {}) {
  await page.route(WORKER_MATCH, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/backup/meta') {
      c.asked++;
      return route.fulfill({ status: c.meta.status, json: c.meta.body });
    }
    if (path === '/backup/put') {
      c.puts++;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await openApp(page, '/more/settings/backup', extra);
  return page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { encryptJSON, generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    await db.sync.put({
      id: 'config', accountId: 'acc', authToken: 'tok', key, enabled: true,
      lastPullAt: '', lastPushAt: '', lastSyncedAt: '',
    });
    return encryptJSON(key, { cycleDays: 214, familyMessages: 900 });
  });
}

const settingsOf = (page: Page) =>
  page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const s = await db.settings.get('app');
    return { last: s?.lastCloudBackupAt ?? null, failed: Boolean(s?.cloudBackupFailedAt), blocked: Boolean(s?.cloudBackupBlocked) };
  });

const AT = '2026-10-01T09:00:00.000Z';
const save = (page: Page) => page.getByRole('button', { name: 'Сохранить сейчас' }).click();

test('кнопка: облако не ответило — копию не трогаем и говорим об этом прямо', async ({ page }) => {
  const c = cloud();
  await phone(page, c);
  c.meta = { status: 503, body: {} };
  await save(page);
  await expect(page.getByText('Не удалось проверить копию в облаке. Там ничего не изменилось', { exact: false })).toBeVisible();
  expect(c.puts).toBe(0);
  expect((await settingsOf(page)).last).toBeNull();

  // Связь вернулась, копии и правда нет — обычное сохранение.
  c.meta = { status: 200, body: { updatedAt: null, total: 0, manifest: null } };
  await save(page);
  await expect(page.getByText('Копия сохранена в облако')).toBeVisible();
  expect(c.puts).toBe(1);
});

test('кнопка: копия в облаке полнее — «Не сейчас» не пишет, «Заменить» пишет', async ({ page }) => {
  const c = cloud();
  const manifest = await phone(page, c);
  c.meta = { status: 200, body: { updatedAt: AT, total: 1, manifest } };
  await save(page);
  const asked = await answerConfirm(page, false);
  expect(asked).toContain('214 → 0');
  // Новый телефон: «Заменить» здесь стёрла бы единственную копию — вопрос
  // называет и другую дверь.
  expect(asked).toContain('Если это новый телефон, выберите «Не сейчас», потом «Восстановить»');
  expect(c.puts).toBe(0);

  await save(page);
  await answerConfirm(page, true);
  await expect(page.getByText('Копия сохранена в облако')).toBeVisible();
  expect(c.puts).toBe(1);
});

test('кнопка: копию не прочитать — спрашиваем, а не пишем молча и не запираем навсегда', async ({ page }) => {
  const c = cloud();
  // До этого автокопия уже споткнулась: предупреждение на экране есть.
  const warned = page.getByText('Автокопия приостановлена', { exact: false });
  await phone(page, c, { cloudBackupBlocked: AT, cloudBackupFailedAt: AT });
  await expect(warned).toBeVisible();
  c.meta = { status: 200, body: { updatedAt: AT, total: 1, manifest: null } };
  await save(page);
  const asked = await answerConfirm(page, false);
  expect(asked).toContain('В облаке лежит копия от 1 октября 2026, но прочитать её не удалось');
  expect(asked).not.toContain('БОЛЬШЕ');
  expect(c.puts).toBe(0);

  await save(page);
  await answerConfirm(page, true);
  await expect(page.getByText('Копия сохранена в облако')).toBeVisible();
  expect(c.puts).toBe(1);
  // Решил — старых отметок не осталось.
  await expect(warned).toHaveCount(0);
  expect(await settingsOf(page)).toMatchObject({ failed: false, blocked: false });
});

test('автокопия: сбой сверки — не пишет и не считает копию сделанной; связь вернулась — пишет', async ({ page }) => {
  const c = cloud();
  c.meta = { status: 503, body: {} };
  await phone(page, c, { autoBackup: 'cloud', autoBackupEvery: 'daily' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => settingsOf(page)).toEqual({ last: null, failed: true, blocked: false });
  expect(c.puts).toBe(0);

  // Час после неудачи прошёл.
  c.meta = { status: 200, body: { updatedAt: null, total: 0, manifest: null } };
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    await db.settings.update('app', { cloudBackupFailedAt: new Date(Date.now() - 61 * 60_000).toISOString() });
  });
  // Возврат в приложение — на каждом круге: отметка о неудаче видна в базе чуть
  // раньше, чем отпускает замок прошлой попытки, и одиночный focus мог в него попасть.
  await expect
    .poll(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      return (await settingsOf(page)).last;
    })
    .not.toBeNull();
  expect(c.puts).toBe(1);
  expect((await settingsOf(page)).failed).toBe(false);
});

test('автокопия: копию не прочитать — не пишет, а экран говорит, что делать', async ({ page }) => {
  const c = cloud();
  c.meta = { status: 200, body: { updatedAt: AT, total: 1, manifest: null } };
  await phone(page, c, { autoBackup: 'cloud', autoBackupEvery: 'daily' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('или её не удалось прочитать. Нажмите «Сохранить сейчас»', { exact: false })).toBeVisible();
  expect(await settingsOf(page)).toEqual({ last: null, failed: true, blocked: true });
  expect(c.puts).toBe(0);
});
