import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureMany, looksLikeList } from '../captureSplit';
import { addDaysKey, todayKey } from '../dates';
import { AiError } from './aiClient';
import { captureParse, deedsFrom } from './captureParse';

const reply = (content: string) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ content, model: 'm', usage: {} }), { headers: { 'Content-Type': 'application/json' } })));
const ask = (signal = new AbortController().signal) => captureParse('позвонить маме потом врач', signal);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('«Разобрать точнее»', () => {
  it('из ответа берём только строки списка', () => {
    expect(deedsFrom('Вот список:\n- **Позвонить маме**\n* Врач в пятницу в 9:00.\n3. Хлеб;\n- \n\nГотово!', '')).toEqual(['Позвонить маме', 'Врач в пятницу в 9:00', 'Хлеб']);
    expect(deedsFrom('- Купить брус 50*50*3000', '')).toEqual(['Купить брус 50*50*3000']);
  });

  it('внутри списка не пропадает ничего, день перед ним — заголовок', () => {
    const long = `Забрать ${'очень '.repeat(60)}большую посылку`;
    expect(deedsFrom(`**Завтра:**\r\n- Врач в 9:00\r\n- ${long}\nКупить хлеб\n- Отвезти коробки\n  на дачу\nГотово!`, '')).toEqual(['Завтра:', 'Врач в 9:00', long, 'Купить хлеб', 'Отвезти коробки на дачу']);
  });

  it('дело без значка с краю списка не пропадает, а пояснения — не дела', () => {
    const all = ['Торт', 'Свечи', 'Гости в субботу в 15:00'];
    for (const tail of ['', '\n\nГотово!', '\nЕсли нужно что-то ещё, скажите.', '\n\nНужно что-то ещё?', '\n✅ Готово']) {
      expect(deedsFrom(`- Торт\n- Свечи\nГости в субботу в 15:00${tail}`, '')).toEqual(all);
      expect(deedsFrom(`- Торт\n- Свечи\n\nГости в субботу в 15:00${tail}`, '')).toEqual(all);
      expect(deedsFrom(`Вот список дел:\nТорт\n- Свечи\n- Гости в субботу в 15:00${tail}`, '')).toEqual(all);
    }
    expect(deedsFrom('**Список дел**\n-Позвонить маме\n1.Торт\n☐ Свечи\nКупить корм !!!', '')).toEqual(['Позвонить маме', 'Торт', 'Свечи', 'Купить корм !!!']);
    expect(deedsFrom('- Торт\n\n*Суббота*\nГости в 15:00', '')).toEqual(['Торт', 'Суббота:', 'Гости в 15:00']);
    expect(deedsFrom('Я разобрал ваш текст.\n\n✅ Готово!', '')).toEqual([]);
  });

  it.each([
    ['Вот ваши дела на завтра:', 1],
    ['Дела на завтра:', 1],
    ['Вот что нужно сделать завтра:', 1],
    ['Вот список дел на сегодня:', null], // «сегодня» — от модели
    ['Вот дела на завтра и пятницу:', null],
    ['Вот дела на завтра и послезавтра:', null],
    ['Вот дела на пятницу:', null], // пятница есть у самого дела, у остальных её нет
  ])('день из вступления достаётся делам под ним: %s', async (intro, days) => {
    reply(`${intro}\n- Купить хлеб\n- Сдать отчёт в пятницу`);
    const [bread] = captureMany(await captureParse('завтра купить хлеб и сдать отчёт в пятницу', new AbortController().signal)).filter((x) => !x.heading);
    expect([bread.title, bread.dueDate]).toEqual(['Купить хлеб', days && addDaysKey(todayKey(), days)]);
  });

  it('«на сегодня» во вступлении — день, если его назвал человек', () => {
    expect(deedsFrom('Вот ваши дела на сегодня:\n- Торт\n- Свечи', 'сегодня торт и свечи')).toEqual(['Дела на сегодня:', 'Торт', 'Свечи']);
  });

  it('заголовок в середине — заголовок, а не дело, и день под ним свой', async () => {
    reply('Завтра:\n- Врач в 9:00\n\nБез срока:\n- Позвонить маме\n\n### 20 января\n- Сдать отчёт');
    expect(captureMany(await ask()).filter((x) => !x.heading).map((x) => [x.title, x.dueDate?.slice(5)])).toEqual([['Врач', addDaysKey(todayKey(), 1).slice(5)], ['Позвонить маме', undefined], ['Сдать отчёт', '01-20']]);
  });

  it('ответ становится обычным списком «Захвата», сроки считает телефон', async () => {
    reply('- Позвонить маме\n- Врач 15 января 2027 в 9:00 !!!\n- Корм коту #дом');
    const text = await ask();
    expect(looksLikeList(text)).toBe(true);
    expect(captureMany(text).map(({ title, dueDate, dueTime, priority, tags }) => [title, dueDate, dueTime, priority, tags])).toEqual([
      ['Позвонить маме', null, null, 0, []],
      ['Врач', '2027-01-15', '09:00', 3, []],
      ['Корм коту', null, null, 0, ['дом']],
    ]);
  });

  it('одно дело — без значка', async () => {
    reply('- Позвонить маме');
    expect(await ask()).toBe('Позвонить маме');
  });

  it('ответ без списка — ошибка, а не пустое поле', async () => {
    reply('Не понимаю, что разбирать.');
    await expect(ask()).rejects.toBeInstanceOf(AiError);
  });

  it.each(['length', 'content_filter'])('оборванный ответ не берём, последних дел в нём нет: %s', async (why) => {
    const sse = `data: {"choices":[{"delta":{"content":"- Позвонить"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"${why}"}]}\n\ndata: [DONE]\n\n`;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } })));
    await expect(ask()).rejects.toBeInstanceOf(AiError);
  });

  it('модель молчит 30 секунд — «перегружена», ушли с экрана — отмена', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, { signal }: RequestInit) => new Promise((_, no) => signal!.addEventListener('abort', () => no(new DOMException('', 'AbortError'))))));
    const late = expect(ask()).rejects.toMatchObject({ code: 'busy' });
    await vi.advanceTimersByTimeAsync(30_000);
    await late;
    const ctrl = new AbortController();
    const left = expect(ask(ctrl.signal)).rejects.toMatchObject({ code: 'aborted' });
    await vi.advanceTimersByTimeAsync(10);
    ctrl.abort();
    await left;
  });
});
