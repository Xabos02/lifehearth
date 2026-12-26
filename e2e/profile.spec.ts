import { test, expect, openApp } from './fixtures';

// Профиль: карточка о себе, а не анкета.
//
// История трёх дефектов, которые здесь закрыты:
// 1. Дата рождения показывалась нативным полем в формате СИСТЕМЫ, а не языка
//    приложения — «03/14/1990» вместо «14 марта 1990». Владелец приложения
//    посмотрел на это и спросил, что за дата.
// 2. Имя, рост и вес сохранялись по кнопке, а пол на том же экране — сразу.
//    Две разные механики на одном экране, и человек не может знать, какая где.
// 3. Рост и вес лежали числами, из которых ничего не следовало.

test('дата рождения читается словами, а рядом — возраст', async ({ page }) => {
  await openApp(page, '/home/profile');
  await page.getByLabel('Дата рождения').fill('1990-03-14');

  // Нативное поле остаётся (системный календарь удобнее самодельного), но
  // рядом появляется человеческая подпись.
  await expect(page.getByText('14 марта 1990')).toBeVisible();
  // Возраст — то, ради чего дату и вводят.
  await expect(page.getByText(/\d+ (год|года|лет)/)).toBeVisible();
});

test('изменения сохраняются сами, без кнопки', async ({ page }) => {
  await openApp(page, '/home/profile');
  // Кнопки «Сохранить» на экране больше нет вовсе.
  await expect(page.getByRole('button', { name: 'Сохранить', exact: true })).toHaveCount(0);

  await page.getByLabel('Имя').fill('Влад');
  // Отметка появляется в дереве только после записи — по ней и ждём, иначе
  // проверка проскакивает вперёд самой записи.
  await expect(page.getByText('Сохранено')).toBeVisible();

  // И переживают перезагрузку — то есть действительно записались.
  await page.reload();
  await expect(page.getByLabel('Имя')).toHaveValue('Влад');
});

test('рост и вес превращаются в индекс массы тела', async ({ page }) => {
  await openApp(page, '/home/profile');
  await page.getByLabel('Рост, см').fill('178');
  await page.getByLabel('Вес, кг').fill('70');

  const bmi = page.getByText('Индекс массы тела');
  await expect(bmi).toBeVisible();
  await expect(page.getByText('22,1')).toBeVisible();
  await expect(page.getByText('норма')).toBeVisible();

  // Пока данных не хватает — строки нет: пустой показатель хуже отсутствующего.
  await page.getByLabel('Вес, кг').fill('');
  await expect(bmi).toHaveCount(0);
});

test('шапка показывает, кто это, одной строкой', async ({ page }) => {
  await openApp(page, '/home/profile');
  await page.getByLabel('Имя').fill('Влад');
  await page.getByLabel('Дата рождения').fill('1990-03-14');
  await page.getByLabel('Рост, см').fill('178');
  await page.getByLabel('Вес, кг').fill('70');

  // Возраст вместо даты: сколько человеку лет, понятнее, чем когда он родился.
  await expect(page.getByText(/\d+ лет · 178 см · 70 кг/)).toBeVisible();
});

// Уход с экрана раньше паузы автосохранения дописывает последнее нажатие. Эта
// запись брала профиль из ПЕРВОГО кадра экрана, когда база ещё не ответила:
// аватар стирался, а прежний вес считался новым и ложился в дневник замером
// на сегодня — точка, которой не было, и на всех устройствах поверх
// сегодняшнего настоящего веса.
test('быстрый уход из профиля не стирает аватар и не добавляет замер веса', async ({ page }) => {
  const avatar = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
  await openApp(page, '/home', { profile: { name: 'Аня', avatar, heightCm: 170, weightKg: 80 } });
  const earlier = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { addDaysKey, todayKey } = await import('/src/lib/dates.ts');
    const date = addDaysKey(todayKey(), -5);
    const at = new Date().toISOString();
    await db.metricLogs.put({
      id: `health:weight:${date}`, metricId: 'health:weight', date, value: 80,
      createdAt: at, updatedAt: at, deletedAt: null,
    } as never);
    return date;
  });
  // Переход внутри приложения, а не goto: экран монтируется заново, и его
  // первый кадр рисуется до ответа базы — как у человека.
  await page.locator('a[href="/home/profile"]').click();
  await expect(page.getByLabel('Имя')).toHaveValue('Аня');
  // Набор и «Назад» — одним заходом в страницу, а не двумя шагами Playwright:
  // под нагрузкой между ними легко набегали бы 600 мс паузы, и сохранение
  // успевало бы по таймеру — тест прошёл бы мимо ошибки.
  await page.evaluate(async () => {
    const input = [...document.querySelectorAll('input')].find((i) => i.value === 'Аня')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Аня К');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    // Стрелка подписана разделом: «Назад: Главная».
    document.querySelector<HTMLAnchorElement>('a[aria-label^="Назад"]')!.click();
  });

  const read = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const p = (await db.settings.get('app'))?.profile;
      const logs = (await db.metricLogs.toArray()).filter((l) => !l.deletedAt).map((l) => `${l.date}=${l.value}`);
      return { name: p?.name, avatar: Boolean(p?.avatar), weightKg: p?.weightKg, logs };
    });
  // Последнее нажатие дописано — значит запись при уходе уже прошла.
  await expect.poll(async () => (await read()).name).toBe('Аня К');
  // Замер пишется следом за профилем: даём ему время, прежде чем утверждать,
  // что его нет.
  await page.waitForTimeout(500);
  expect(await read()).toEqual({ name: 'Аня К', avatar: true, weightKg: 80, logs: [`${earlier}=80`] });
});

// Скептик починки профиля (15.11.2026): вес теперь приходит в профиль и
// синком. Черновик, начатый до него, держал прежний вес и при сохранении
// возвращал его в профиль и в дневник замером на сегодня — поверх настоящего.
test('вес с другого устройства, пришедший посреди набора имени, не откатывается', async ({ page }) => {
  await openApp(page, '/home', { profile: { name: 'Аня', heightCm: 170, weightKg: 80 } });
  await page.locator('a[href="/home/profile"]').click();
  await expect(page.getByLabel('Имя')).toHaveValue('Аня');
  // Набор и приход веса — одним заходом в страницу: между двумя шагами
  // Playwright под нагрузкой легко набегают 600 мс паузы, черновик успевал бы
  // сохраниться до веса, и тест прошёл бы мимо гонки.
  const today = await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const { syncProfileWeight } = await import('/src/features/health/measures.ts');
    // Начали печатать имя — черновик открыт, вес в нём прежний.
    const input = [...document.querySelectorAll('input')].find((i) => i.value === 'Аня')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Аня К');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // Пока человек печатает, синк приносит сегодняшний вес и доводит его до
    // профиля — тем же путём, что pullPage (sync.ts).
    const date = todayKey();
    const at = new Date().toISOString();
    await db.metricLogs.put({
      id: `health:weight:${date}`, metricId: 'health:weight', date, value: 78.4,
      createdAt: at, updatedAt: at, deletedAt: null,
    } as never);
    await syncProfileWeight();
    return date;
  });
  const read = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const prof = (await db.settings.get('app'))?.profile;
      const logs = (await db.metricLogs.toArray()).filter((l) => !l.deletedAt).map((l) => `${l.date}=${l.value}`);
      return { name: prof?.name, weightKg: prof?.weightKg, logs };
    });
  // Имя сохранилось само — значит запись черновика прошла.
  await expect.poll(async () => (await read()).name).toBe('Аня К');
  await page.waitForTimeout(500);
  expect(await read()).toEqual({ name: 'Аня К', weightKg: 78.4, logs: [`${today}=78.4`] });
});

// Автосохранение убирало черновик целиком, не глядя, что человек печатает
// дальше, — и до ответа базы в поле на миг возвращалось прежнее имя. Буква,
// набранная в этот миг, пропадала, а правка в середине имени продолжалась с
// конца: подмена значения уводит курсор.
test('правка в середине имени после автосохранения продолжается с того же места', async ({ page }) => {
  await openApp(page, '/home', { profile: { name: 'Аня' } });
  await page.locator('a[href="/home/profile"]').click();
  const name = page.getByLabel('Имя');
  await expect(name).toHaveValue('Аня');
  await name.evaluate((el: HTMLInputElement) => {
    el.focus();
    el.setSelectionRange(1, 1);
  });
  await page.keyboard.type('р');
  await expect(page.getByText('Сохранено')).toBeVisible();
  // Ответ базы приходит следом за отметкой — даём ему дойти до поля.
  await page.waitForTimeout(200);
  await page.keyboard.type('и');
  await expect(name).toHaveValue('Ариня');
});

// В базу имя ложится без пробела на конце, и ответ базы убирал его из поля:
// «Аня», пробел, задумался, «Ким» — выходило «АняКим».
test('пробел на конце имени дожидается фамилии, даже если имя уже сохранилось', async ({ page }) => {
  await openApp(page, '/home', { profile: { name: 'Аня' } });
  await page.locator('a[href="/home/profile"]').click();
  const name = page.getByLabel('Имя');
  await expect(name).toHaveValue('Аня');
  // Не клавишей End: на маке она курсор в поле не двигает.
  await name.evaluate((el: HTMLInputElement) => {
    el.focus();
    el.setSelectionRange(3, 3);
  });
  await page.keyboard.type(' ');
  await expect(page.getByText('Сохранено')).toBeVisible();
  await page.waitForTimeout(200);
  await page.keyboard.type('Ким');
  await expect(name).toHaveValue('Аня Ким');
});

// Обратная сторона: записанный черновик обязан погаснуть, иначе экран до
// ухода с него показывал бы своё, а не пришедшее синком.
// Имя с пробелом на конце — отдельный случай: пробел в поле остаётся (тест
// выше), а подсказка клавиатуры ставит его сама.
for (const typed of ['Аня Ким', 'Аня Ким ']) {
  test(`после автосохранения имени «${typed}» вес с другого устройства виден сразу`, async ({ page }) => {
    await openApp(page, '/home', { profile: { name: 'Аня', weightKg: 80 } });
    await page.locator('a[href="/home/profile"]').click();
    await expect(page.getByLabel('Вес, кг')).toHaveValue('80');
    await page.getByLabel('Имя').fill(typed);
    await expect(page.getByText('Сохранено')).toBeVisible();
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const { updateSettings } = await import('/src/hooks/useSettings.ts');
      await updateSettings({ profile: { ...(await db.settings.get('app'))?.profile, weightKg: 78.4 } });
    });
    // Дробь — с запятой, как во всём приложении: и в поле, и в шапке.
    await expect(page.getByLabel('Вес, кг')).toHaveValue('78,4');
    await expect(page.getByText('78,4 кг')).toBeVisible();
    await expect(page.getByLabel('Имя')).toHaveValue(typed);
  });
}

// Миг записи — миллисекунды, пальцем в него не попасть нарочно. Ловим его
// хуком базы: он зовётся ровно тогда, когда автосохранение пишет профиль.
for (const { what, atSave, next, expected } of [
  {
    what: 'буква того же поля',
    atSave: ['[autocomplete="name"]', 'и'],
    next: ['[autocomplete="name"]', 'м'],
    expected: { name: 'Аня Ким', heightCm: 17, weightKg: 7 },
  },
  {
    what: 'правка соседнего поля',
    atSave: ['[inputmode="numeric"]', '8'],
    next: ['[inputmode="decimal"]', '0'],
    expected: { name: 'Аня К', heightCm: 178, weightKg: 70 },
  },
]) {
  test(`набранное в миг автосохранения не пропадает: ${what}`, async ({ page }) => {
    // Поля недопечатаны: «Аня », 17, 7 — следующая клавиша их и продолжает.
    await openApp(page, '/home', { profile: { name: 'Аня ', heightCm: 17, weightKg: 7 } });
    await page.locator('a[href="/home/profile"]').click();
    await expect(page.getByLabel('Рост, см')).toHaveValue('17');
    await page.evaluate(
      async ({ atSave, next }) => {
        const { db } = await import('/src/db/db.ts');
        // Нажатие клавиши: к тому, что в поле СЕЙЧАС, добавляется символ.
        const press = ([selector, char]: string[]) => {
          const input = document.querySelector<HTMLInputElement>(`input${selector}`)!;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, input.value + char);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        await new Promise<void>((done) => {
          const onSave = (mods: object) => {
            if (!Object.keys(mods).some((k) => k.startsWith('profile'))) return;
            db.settings.hook('updating').unsubscribe(onSave);
            press(atSave);
            done();
          };
          db.settings.hook('updating', onSave);
          press(['[autocomplete="name"]', 'К']);
        });
        // Следующая клавиша — раньше новой паузы в 600 мс: человек печатает.
        await new Promise((r) => setTimeout(r, 150));
        press(next);
      },
      { atSave, next },
    );
    const read = () =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        const p = (await db.settings.get('app'))?.profile;
        return { name: p?.name, heightCm: p?.heightCm, weightKg: p?.weightKg };
      });
    await expect.poll(read).toEqual(expected);
    await expect(page.getByLabel('Имя')).toHaveValue(expected.name);
    await expect(page.getByLabel('Рост, см')).toHaveValue(String(expected.heightCm));
  });
}

// Недописанный вес («79,») ждёт своей цифры — и держал с собой весь экран:
// новое имя не сохранялось ни по паузе, ни при уходе.
for (const mark of [',', '.']) {
  test(`недописанный вес «82${mark}» не держит остальные поля, а при уходе пишется и сам`, async ({ page }) => {
    await openApp(page, '/home', { profile: { name: 'Аня', heightCm: 178, weightKg: 79 } });
    await page.locator('a[href="/home/profile"]').click();
    const name = page.getByLabel('Имя');
    const weight = page.getByLabel('Вес, кг');
    await expect(weight).toHaveValue('79');
    const read = () =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        const p = (await db.settings.get('app'))?.profile;
        const logs = (await db.metricLogs.toArray()).filter((l) => !l.deletedAt).map((l) => l.value);
        return [p?.name, p?.heightCm, p?.weightKg, logs];
      });

    await weight.fill(`82${mark}`);
    // Записывать пока нечего — и «Сохранено» экран не обещает. count(), а не
    // toHaveCount: тот дождался бы, пока отметка погаснет сама.
    await page.waitForTimeout(800);
    expect(await page.getByText('Сохранено').count()).toBe(0);
    // Мимо фокуса: набрали имя и сразу перешли в вес — их пауза общая.
    await page.evaluate(() => {
      for (const [selector, value] of [['[autocomplete="name"]', 'Аня Пак'], ['[inputmode="numeric"]', '179']]) {
        const input = document.querySelector<HTMLInputElement>(`input${selector}`)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await expect.poll(read).toEqual(['Аня Пак', 179, 79, []]);
    // Ответ базы не трогает недописанное: следующая цифра — его продолжение.
    await page.waitForTimeout(200);
    await expect(weight).toHaveValue(`82${mark}`);
    await weight.fill(`82${mark}5`);
    await expect.poll(read).toEqual(['Аня Пак', 179, 82.5, [82.5]]);

    // Уход: дописывать больше некому — сохраняется и вес.
    await weight.fill(`83${mark}`);
    await page.getByRole('link', { name: /^Назад/ }).click();
    await expect.poll(read).toEqual(['Аня Пак', 179, 83, [83]]);

    // Одна запятая — не число и не «стёр»: прежний вес остаётся.
    await page.locator('a[href="/home/profile"]').click();
    await expect(weight).toHaveValue('83');
    await weight.fill(mark);
    await name.fill('Аня');
    await page.getByRole('link', { name: /^Назад/ }).click();
    await expect.poll(read).toEqual(['Аня', 179, 83, [83]]);
  });
}

// «79» → «79,» — число то же: человек его не менял, и уход с экрана не вправе
// вернуть его поверх веса, пришедшего с другого устройства.
test('запятая после прежнего веса не затирает вес, пришедший синком', async ({ page }) => {
  await openApp(page, '/home', { profile: { name: 'Аня', weightKg: 79 } });
  await page.locator('a[href="/home/profile"]').click();
  const weight = page.getByLabel('Вес, кг');
  await expect(weight).toHaveValue('79');
  await weight.fill('79,');
  await page.waitForTimeout(800);
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const { todayKey } = await import('/src/lib/dates.ts');
    const { syncProfileWeight } = await import('/src/features/health/measures.ts');
    const date = todayKey();
    const at = new Date().toISOString();
    await db.metricLogs.put({
      id: `health:weight:${date}`, metricId: 'health:weight', date, value: 78.4,
      createdAt: at, updatedAt: at, deletedAt: null,
    } as never);
    await syncProfileWeight();
  });
  await page.getByRole('link', { name: /^Назад/ }).click();
  await expect(weight).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(
    await page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const logs = (await db.metricLogs.toArray()).filter((l) => !l.deletedAt).map((l) => l.value);
      return [(await db.settings.get('app'))?.profile?.weightKg, logs];
    }),
  ).toEqual([78.4, [78.4]]);
});

// Имя пишет таймер, недописанный вес — уход. Совпали — вторая запись ложилась
// на профиль, прочитанный до первой, и возвращала прежнее имя.
test('уход в миг автосохранения имени не возвращает прежнее', async ({ page }) => {
  await openApp(page, '/home', { profile: { name: 'Аня', weightKg: 79 } });
  await page.locator('a[href="/home/profile"]').click();
  await expect(page.getByLabel('Вес, кг')).toHaveValue('79');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const set = (selector: string, value: string) => {
      const input = document.querySelector<HTMLInputElement>(`input${selector}`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('[inputmode="decimal"]', '82,');
    set('[autocomplete="name"]', 'Аня Пак');
    // Миг между чтением профиля и записью растягиваем: после чтения база
    // занята ещё десятками запросов. Уходим, как только чтение началось.
    const get = db.settings.get.bind(db.settings);
    await new Promise<void>((left) => {
      db.settings.get = (async (key: string) => {
        const row = await get(key);
        document.querySelector<HTMLAnchorElement>('a[aria-label^="Назад"]')?.click();
        left();
        for (let i = 0; i < 150; i++) await get(key);
        return row;
      }) as never;
    });
  });
  const read = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      const p = (await db.settings.toArray())[0]?.profile;
      return [p?.name, p?.weightKg];
    });
  await expect.poll(async () => (await read())[1]).toBe(82);
  await page.waitForTimeout(300);
  expect(await read()).toEqual(['Аня Пак', 82]);
});

// Хвосты автосохранения. «78,0» — ещё не конец: запись переписывала поле в
// «78», и следующая цифра давала 785 кг. «8,2,5» читалось как «стёр» и молча
// убирало сохранённый вес.
test('вес: ноль после запятой ждёт цифру, а опечатка не стирает сохранённое', async ({ page }) => {
  await openApp(page, '/home', { profile: { name: 'Аня', weightKg: 80 } });
  await page.locator('a[href="/home/profile"]').click();
  const weight = page.getByLabel('Вес, кг');
  await expect(weight).toHaveValue('80');
  const saved = () =>
    page.evaluate(async () => {
      const { db } = await import('/src/db/db.ts');
      return (await db.settings.get('app'))?.profile?.weightKg;
    });

  await weight.fill('78,0');
  await page.waitForTimeout(900);
  await expect(weight).toHaveValue('78,0');
  await weight.pressSequentially('5');
  // Дневник хранит вес до 0,1 кг, и профиль догоняет его: 78,05 → 78, не 785.
  await expect.poll(saved).toBe(78);
  await page.waitForTimeout(800);
  expect(await saved()).toBe(78);

  // Ушли из поля — ввод закончен: «79,0» это 79.
  await weight.fill('79,0');
  await weight.blur();
  await expect.poll(saved).toBe(79);
  await expect(weight).toHaveValue('79');

  // Две запятые — не число: пока поле в работе, его не трогаем, после —
  // возвращается сохранённое.
  await weight.fill('8,2,5');
  await page.waitForTimeout(900);
  expect(await saved()).toBe(79);
  await expect(weight).toHaveValue('8,2,5');
  await weight.blur();
  await expect(weight).toHaveValue('79');
  await page.waitForTimeout(800);
  expect(await saved()).toBe(79);

  // Пустое поле — по-прежнему «не указан».
  await weight.fill('');
  await expect.poll(saved).toBeNull();
});

// Из фона iPhone выгружает приложение без единого события: ждать паузы или
// ухода с экрана уже некому.
test('свернули приложение — недописанный вес и свежее имя записаны', async ({ page }) => {
  await openApp(page, '/home', { profile: { name: 'Аня', weightKg: 80 } });
  await page.locator('a[href="/home/profile"]').click();
  await expect(page.getByLabel('Вес, кг')).toHaveValue('80');
  // Одним заходом: между шагами Playwright набежали бы 600 мс, и имя записал
  // бы таймер.
  await page.evaluate(() => {
    const set = (selector: string, value: string) => {
      const input = document.querySelector<HTMLInputElement>(`input${selector}`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('[autocomplete="name"]', 'Аня Ким');
    set('[inputmode="decimal"]', '82,');
  });
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        const p = (await db.settings.get('app'))?.profile;
        return [p?.name, p?.weightKg];
      }),
    )
    .toEqual(['Аня Ким', 82]);
});

test('сбой записи профиля виден, а правка дожидается следующей попытки', async ({ page }) => {
  await openApp(page, '/home', { profile: { name: 'Аня', heightCm: 170 } });
  await page.locator('a[href="/home/profile"]').click();
  await expect(page.getByLabel('Имя')).toHaveValue('Аня');
  await page.evaluate(async () => {
    const { db } = await import('/src/db/db.ts');
    const fail = () => {
      db.settings.hook('updating').unsubscribe(fail);
      throw new DOMException('нет места', 'QuotaExceededError');
    };
    db.settings.hook('updating', fail);
  });
  await page.getByLabel('Имя').fill('Аня Ким');
  await expect(page.getByText('Не удалось сохранить профиль. Попробуйте ещё раз')).toBeVisible();
  await expect(page.getByLabel('Имя')).toHaveValue('Аня Ким');
  // Меняли уже рост — вместе с ним уходит и имя.
  await page.getByLabel('Рост, см').fill('171');
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { db } = await import('/src/db/db.ts');
        const p = (await db.settings.get('app'))?.profile;
        return [p?.name, p?.heightCm];
      }),
    )
    .toEqual(['Аня Ким', 171]);
});

test('отметка «Сохранено» не ложится на сноску под ней', async ({ page }) => {
  await openApp(page, '/home/profile');
  await page.getByLabel('Имя').fill('Влад');
  const gap = await page.getByText('Сохранено').evaluate((el) => {
    const note = el.parentElement!.nextElementSibling!;
    return note.getBoundingClientRect().top - el.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(8);
});
