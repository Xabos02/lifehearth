import { expect } from '@playwright/test';
import type { Page, WebSocketRoute } from '@playwright/test';
import { openApp, test, openFamilyCard } from './fixtures';

// Звонок из семейного экрана.
//
// Раньше трубка жила только внутри вкладки «Участники»: чтобы позвонить из
// переписки, надо было уйти со списка сообщений, найти человека и вернуться.
// Теперь она в шапке — то есть доступна и из чата, и из задач.

/** Завести группу с заданными собеседниками (кроме себя). */
async function seedFamily(page: Page, names: string[]) {
  await page.evaluate(async (names) => {
    const { db } = await import('/src/db/db.ts');
    const { generateKey } = await import('/src/lib/crypto.ts');
    const key = await generateKey();
    await db.family.put({
      id: 'f1',
      familyId: 'f1',
      familyToken: 't',
      familyKey: key,
      familyName: 'Наши',
      selfMemberId: 'me',
      lastSeq: 0,
      lastReadSeq: 0,
      enabled: true,
      joinedAt: new Date().toISOString(),
      keyEpoch: 0,
      keyRing: { '0': key },
    });
    const mk = (id: string, name: string) => ({
      id,
      familyId: 'f1',
      seq: 1,
      displayName: name,
      color: '#5b7cfa',
      joinedAt: new Date().toISOString(),
      leftAt: null,
      removedAt: null,
    });
    await db.familyMembers.clear();
    await db.familyMembers.bulkPut([
      mk('me', 'Влад'),
      ...names.map((n, i) => mk(`m${i}`, n)),
    ]);
  }, names);
  await page.goto('/more/family?g=f1');
  await expect(page.getByRole('heading', { name: 'Наши' })).toBeVisible();
}

test('в группе из двоих звонок идёт одним тапом, без выбора', async ({ page }) => {
  // Спрашивать «кому?» там, где собеседник ровно один, — лишний экран на
  // ровном месте. Признак прямого звонка — имя прямо в подписи кнопки.
  await openApp(page, '/more/family');
  await seedFamily(page, ['Отец']);
  await expect(page.getByRole('button', { name: 'Позвонить: Отец' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Кому позвонить' })).toHaveCount(0);
});

test('в группе побольше открывается выбор со всеми участниками', async ({ page }) => {
  await openApp(page, '/more/family');
  await seedFamily(page, ['Отец', 'Брат', 'Партнёрша']);
  await page.getByRole('button', { name: 'Позвонить', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Кому позвонить' })).toBeVisible();
  for (const name of ['Отец', 'Брат', 'Партнёрша']) {
    await expect(page.getByRole('button', { name: new RegExp(name) })).toBeVisible();
  }
  // Себя в списке нет — позвонить самому себе нельзя.
  await expect(page.getByRole('button', { name: /Влад/ })).toHaveCount(0);
});

test('звонок доступен ИЗ ЧАТА, а не только со списка участников', async ({ page }) => {
  // Ради этого всё и затевалось: кнопка живёт в шапке, выше вкладок, и не
  // исчезает при переходе на переписку.
  await openApp(page, '/more/family');
  await seedFamily(page, ['Отец', 'Брат']);
  // seedFamily открывает ?g=f1 — это и есть чат.
  await expect(page.getByPlaceholder('Сообщение…')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Позвонить', exact: true })).toBeVisible();
});

test('звонить некому — кнопки нет вовсе', async ({ page }) => {
  // Показать трубку, чтобы потом сказать «в группе никого», хуже, чем не
  // показывать её.
  await openApp(page, '/more/family');
  await seedFamily(page, []);
  await expect(page.getByRole('button', { name: /Позвонить/ })).toHaveCount(0);
});

// Без связи с сервером (фикстура обрывает все запросы к нему — ровно то, что
// видит телефон без сети). Найдено сквозным прогоном 13–17.09.
test.describe('без связи с сервером', () => {
  test('звонок сразу говорит «Нет связи с сервером», а не полминуты «Вызов…»', async ({ page }) => {
    // Микрофон разрешён: иначе звонок кончался бы на «Нет доступа к
    // микрофону» и прятал бы то, ради чего тест, — полминуты «Вызов…» и
    // «Не ответили», хотя приглашение не ушло никому.
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => new MediaStream();
    });
    await openApp(page, '/more/family');
    await seedFamily(page, ['Отец']);
    await page.getByRole('button', { name: 'Позвонить: Отец' }).click();
    const reason = page.getByText('Нет связи с сервером', { exact: true });
    await expect(reason).toBeVisible();
    // И в переписке нет «пропущенного звонка»: у Отца ничего не звонило.
    await expect(reason).toBeHidden();
    await expect(page.getByText('Пропущенный аудиозвонок', { exact: false })).toHaveCount(0);
  });

  test('своя зелёная точка — это связь устройства: пропала связь — пропала точка', async ({ page }) => {
    // Точка у себя горела всегда, в том числе без сети, — рядом с «не в сети»
    // в шапке. Здесь сервер сначала есть (подставной), потом пропадает.
    let up = true;
    let server: WebSocketRoute | undefined;
    await page.route(/\/family\/ticket/, (r) => (up ? r.fulfill({ json: { ticket: 't' } }) : r.abort('failed')));
    await page.routeWebSocket(/\/family\/ws/, (ws) => {
      server = ws;
      ws.onMessage((m) => {
        if (JSON.parse(String(m)).type === 'hello') ws.send(JSON.stringify({ type: 'ready', online: ['me'] }));
      });
    });
    await openApp(page, '/more/family');
    await seedFamily(page, ['Отец']);
    await openFamilyCard(page);
    const dot = page.getByRole('button', { name: /Влад · вы/ }).getByTestId('presence-dot');
    await expect(dot).toBeVisible();

    up = false;
    await server!.close();
    await expect(dot).toHaveCount(0);
  });
});

test.describe('разбор неудавшегося звонка', () => {
  test('пока неудач не было — экран честно говорит, что показывать нечего', async ({ page }) => {
    await openApp(page, '/more/family');
    await seedFamily(page, ['Отец']);
    await openFamilyCard(page);
    await page.getByRole('button', { name: 'Почему звонок не вышел' }).click();
    await expect(page.getByText('Неудачных звонков пока не было.')).toBeVisible();
  });

  test('после обрыва видно причину: ретранслятор, маршруты и вердикт словами', async ({ page }) => {
    await openApp(page, '/more/family');
    await seedFamily(page, ['Отец']);
    // Диагностика — снимок фактов последнего звонка; кладём его так же, как
    // это делает менеджер звонков при обрыве.
    await page.evaluate(() => {
      localStorage.setItem(
        'life-hub-call-diag',
        JSON.stringify({
          at: Date.now(),
          turn: 'http-error',
          turnDetail: 'HTTP 401',
          local: { host: 2, srflx: 1 },
          remote: { host: 1 },
          reason: 'Соединение потеряно',
        }),
      );
    });
    await openFamilyCard(page);
    await page.getByRole('button', { name: 'Почему звонок не вышел' }).click();

    await expect(page.getByText('Соединение потеряно')).toBeVisible();
    await expect(page.getByText(/сервер отказал/)).toBeVisible();
    // Без relay-маршрутов вердикт обязан назвать причину человеческим языком.
    await expect(page.getByText(/не получило ретранслятор/)).toBeVisible();
  });

  test('соединения не было: дата, проверки маршрутов, канал и вердикт «не дошло», а не «обрыв в разговоре»', async ({ page }) => {
    await openApp(page, '/more/family');
    await seedFamily(page, ['Отец']);
    await page.evaluate(() => {
      localStorage.setItem(
        'life-hub-call-diag',
        JSON.stringify({
          at: new Date(2026, 10, 19, 21, 7).getTime(),
          turn: 'ok',
          local: { host: 2, relay: 2 },
          remote: { host: 1, relay: 1 },
          relayVia: ['tls', 'udp'],
          connected: false,
          checks: { sent: 14, recv: 0 },
          dtls: 'new',
          reason: 'Соединение не состоялось',
        }),
      );
    });
    await openFamilyCard(page);
    await page.getByRole('button', { name: 'Почему звонок не вышел' }).click();

    await expect(page.getByText('19 ноября, 21:07')).toBeVisible();
    await expect(page.getByText('есть ретранслятор · tls, udp')).toBeVisible();
    await expect(page.getByText('отправлено 14 · ответов 0')).toBeVisible();
    await expect(page.getByText('не начинался')).toBeVisible();
    await expect(page.getByText(/проверки до собеседника остались без ответа/)).toBeVisible();
    await expect(page.getByText(/обрыв случился уже во время разговора/)).toHaveCount(0);
  });
});

// Свёрнутое приложение на iOS заморожено: входящий в нём не зазвонит, а сокет
// ещё до 40 с выглядит для сервера живым — и звонок, пришедший в это время,
// проходил в тишине. Теперь приложение говорит «я в фоне», и сервер сразу
// звонит серией пушей. Посреди разговора — нет: повтор приглашения при
// переподключении стал бы пушем «Входящий звонок».
test.describe('свёрнутое приложение говорит серверу «я в фоне»', () => {
  async function serverAndVisibility(page: Page) {
    const frames: string[] = [];
    let ready = false;
    await page.route(/\/family\/ticket/, (r) => r.fulfill({ json: { ticket: 't' } }));
    await page.routeWebSocket(/\/family\/ws/, (ws) => {
      ws.onMessage((m) => {
        const f = JSON.parse(String(m));
        if (f.type === 'hello') {
          ws.send(JSON.stringify({ type: 'ready', online: ['me'] }));
          ready = true;
        }
        if (f.type === 'away' || f.type === 'back') frames.push(f.type);
      });
    });
    // Свернуть вкладку в headless нельзя — подменяем то, что читает приложение.
    await page.addInitScript(() => {
      let hidden = false;
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      (window as unknown as { setHidden: (v: boolean) => void }).setHidden = (v) => {
        hidden = v;
        document.dispatchEvent(new Event('visibilitychange'));
      };
    });
    const setHidden = (v: boolean) => page.evaluate((v) => (window as unknown as { setHidden: (v: boolean) => void }).setHidden(v), v);
    return { frames, isReady: () => ready, setHidden };
  }

  test('свернули — «в фоне», вернулись — «на виду»', async ({ page }) => {
    const s = await serverAndVisibility(page);
    await openApp(page, '/more/family');
    await seedFamily(page, ['Отец']);
    await expect.poll(s.isReady).toBe(true);
    await s.setHidden(true);
    await expect.poll(() => s.frames).toEqual(['away']);
    await s.setHidden(false);
    await expect.poll(() => s.frames).toEqual(['away', 'back']);
  });

  test('микрофон запрещён: звонок говорит, что делать, и не пишет «пропущенный»', async ({ page }) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('denied', 'NotAllowedError');
      };
    });
    const s = await serverAndVisibility(page);
    await openApp(page, '/more/family');
    await seedFamily(page, ['Отец']);
    await expect.poll(s.isReady).toBe(true);
    await page.getByRole('button', { name: 'Позвонить: Отец' }).click();
    const reason = page.getByText(/^Нет доступа к микрофону\. Разрешите/);
    await expect(reason).toBeVisible();
    await expect(reason).toBeHidden();
    await expect(page.getByText('Пропущенный аудиозвонок', { exact: false })).toHaveCount(0);
  });

  test('свернули во время вызова — «в фоне» не шлём; вызов кончился в фоне — шлём', async ({ page }) => {
    // Микрофон с настоящей дорожкой: без неё приглашение не собрать, и вызов
    // кончился бы раньше, чем его успели свернуть.
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const ac = new AudioContext();
        const dest = ac.createMediaStreamDestination();
        ac.createOscillator().connect(dest);
        return dest.stream;
      };
    });
    const s = await serverAndVisibility(page);
    await openApp(page, '/more/family');
    await seedFamily(page, ['Отец']);
    await expect.poll(s.isReady).toBe(true);
    await page.getByRole('button', { name: 'Позвонить: Отец' }).click();
    await expect(page.getByText('Вызов…')).toBeVisible();
    await s.setHidden(true);
    await page.waitForTimeout(500);
    expect(s.frames, 'разговор идёт — сервер не должен звонить сюда пушами').toEqual([]);
    // Отбой, пока свёрнуто: разговора больше нет — теперь можно.
    await page.evaluate(async () => {
      const { callManager } = await import('/src/lib/family/familyCall.ts');
      callManager.hangup();
    });
    await expect.poll(() => s.frames).toEqual(['away']);
  });
});

// Связь пропала посреди разговора. Таймер при этом продолжал идти — на экране,
// на замке «к уху» и на свёрнутой плашке, — и человек говорил в пустоту, не
// зная об этом. Признак reconnecting был, его просто никто не показывал:
// прежний тест проверял признак, а не экран.
test('связь пропала посреди разговора — вместо времени «Восстанавливаю связь…», вернулась — снова время', async ({ page }) => {
  await openApp(page, '/');
  const set = (p: object) =>
    page.evaluate(async (p) => {
      const { callManager } = await import('/src/lib/family/familyCall.ts');
      (callManager as unknown as { set(p: object): void }).set(p);
    }, p);
  const lost = page.getByText('Восстанавливаю связь…', { exact: true });
  const time = page.getByText(/\d+:\d{2}$/);
  await set({ status: 'active', familyId: 'f1', peerId: 'mom', peerName: 'Мама', startedAt: Date.now() - 65_000, speakerOn: true });
  await expect(time).toHaveText(/^1:\d{2}$/);
  await expect(time).toHaveClass(/text-success/);

  // Экран звонка: вместе со временем гаснут зелёный цвет и точка.
  await set({ reconnecting: true });
  await expect(lost).toBeVisible();
  await expect(time).toHaveCount(0);
  await expect(lost).not.toHaveClass(/text-success/);
  await expect(lost.locator('span')).toHaveCount(0);
  await set({ reconnecting: false });
  await expect(lost).toHaveCount(0);
  await expect(time).toHaveText(/^1:\d{2}$/); // счёт разговора не начался заново

  // Свёрнутая плашка.
  await page.getByRole('button', { name: 'Свернуть звонок' }).click();
  await expect(time).toBeVisible();
  await set({ reconnecting: true });
  await expect(lost).toBeVisible();
  await expect(time).toHaveCount(0);
  // Слова длиннее времени: на узком экране место уступает имя, а не край плашки.
  await page.setViewportSize({ width: 320, height: 640 });
  await set({ peerName: 'Константин Константинович' });
  const bar = (await page.getByRole('button', { name: /Развернуть звонок/ }).boundingBox())!;
  const words = (await lost.boundingBox())!;
  expect(bar.x).toBeGreaterThanOrEqual(12);
  expect(words.x + words.width).toBeLessThanOrEqual(bar.x + bar.width);
  expect(bar.x + bar.width).toBeLessThanOrEqual(308);
  await page.getByRole('button', { name: /Развернуть звонок/ }).click();
  await set({ reconnecting: false });

  // Замок «к уху».
  await set({ speakerOn: false });
  const guard = page.getByText('Экран заблокирован, чтобы не нажать щекой').locator('..');
  await expect(guard).toContainText(/На связи · 1:\d{2}/);
  await set({ reconnecting: true });
  await expect(guard).toContainText('Восстанавливаю связь…');
  await expect(guard).not.toContainText(/На связи|\d:\d{2}/);
});
