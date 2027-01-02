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
    expect(deedsFrom('Вот список:\n- **Позвонить маме**\n* Врач в пятницу в 9:00.\n3. Хлеб;\n- \n\nГотово!')).toEqual(['Позвонить маме', 'Врач в пятницу в 9:00', 'Хлеб']);
  });

  it('внутри списка не пропадает ничего, день перед ним — заголовок', () => {
    const long = `Забрать ${'очень '.repeat(60)}большую посылку`;
    expect(deedsFrom(`**Завтра:**\r\n- Врач в 9:00\r\n- ${long}\nКупить хлеб\n- Отвезти коробки\n  на дачу\nГотово!`)).toEqual(['Завтра:', 'Врач в 9:00', long, 'Купить хлеб', 'Отвезти коробки на дачу']);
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
