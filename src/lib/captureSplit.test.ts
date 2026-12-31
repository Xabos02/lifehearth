import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureMany, captureOne, captureRows, follow, looksLikeList, type Mark } from './captureSplit';

// Вторник, 12 января 2027. Только Date: таймеры fake-indexeddb не трогаем.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2027, 0, 12, 9, 0));
});
afterEach(() => vi.useRealTimers());

const LETTER = `Собрание жильцов дома
Добрый день!

Собираемся в пятницу в 19:00 в холле первого этажа.
В повестке:
1. Ремонт крыши
2. Новые почтовые ящики
Спасибо, правление`;

const LIST = `- Молоко, хлеб и сыр
- Лампочки в коридор
- Забрать посылку завтра до 18:00
- Позвонить в сервис в пятницу в 10
- Полить цветы каждый вторник`;

describe('одно дело из текста', () => {
  it('письмо: название — первая строка, остальное в заметках как было, срок найден ниже', () => {
    const one = captureOne(LETTER);
    expect(one.title).toBe('Собрание жильцов дома');
    expect(one.notes).toBe(LETTER.split('\n').slice(1).join('\n'));
    expect(one).toMatchObject({ dueDate: '2027-01-15', dueTime: '19:00', recurrence: null });
  });

  it('срок первой строки важнее сроков ниже', () => {
    const one = captureOne('Завтра позвонить в сервис\nони работают в пятницу до 18:00');
    expect(one).toMatchObject({ title: 'Позвонить в сервис', notes: 'они работают в пятницу до 18:00' });
    expect(one).toMatchObject({ dueDate: '2027-01-13', dueTime: null });
  });

  it('сроков ниже несколько — первый; точка в конце фразы ему не мешает; повтор и период целы', () => {
    expect(captureOne('Привет\nВстречаемся завтра.\nА в субботу на дачу.').dueDate).toBe('2027-01-13');
    expect(captureOne('Собрание\nСобираемся в пятницу в 19:00.')).toMatchObject({ dueDate: '2027-01-15', dueTime: '19:00' });
    expect(captureOne('Цветы\nПоливать каждый вторник').recurrence).toMatchObject({ type: 'weekly', weekdays: [2] });
    expect(captureOne('Выставка\nРаботает с 20 по 25 января').startDate).toBe('2027-01-20');
  });

  it('отступы в заметках целы, пустые строки сверху — нет', () => {
    expect(captureOne('Дом\n\n  - кран\n  - лампа\n').notes).toBe('  - кран\n  - лампа');
  });

  it('одна строка разбирается как быстрый ввод: важность и метки на месте, заметок нет', () => {
    const one = captureOne('- завтра в 10 позвонить в сервис !! #дом');
    expect(one).toMatchObject({ title: 'позвонить в сервис', notes: '', priority: 2, tags: ['дом'] });
  });

  it('переносы Windows и пустые строки сверху названия не портят', () => {
    expect(captureOne('\r\n\r\nЗаявка\r\nАнтенна\t2 шт')).toMatchObject({ title: 'Заявка', notes: 'Антенна\t2 шт' });
  });

  it('из одних черточек дело тоже получается: текст не пропадает', () => {
    expect(captureOne('---').title).toBe('---');
    expect(captureOne('\n---').title).toBe('---');
  });

  it('знак в конце сроку не мешает и в первой строке, важность отдельным словом цела', () => {
    expect(captureOne('Собрание завтра.\nОтчёт сдать в пятницу.')).toMatchObject({ title: 'Собрание', dueDate: '2027-01-13' });
    expect(captureOne('Завтра:\n- врач в 10')).toMatchObject({ title: 'Завтра', dueDate: '2027-01-13' });
    expect(captureOne('завтра врач !!')).toMatchObject({ title: 'врач', dueDate: '2027-01-13', priority: 2 });
    expect(captureOne('Купить молоко!').title).toBe('Купить молоко!');
  });
});

describe('список строк', () => {
  it('у каждой строки своё название без значка и свой срок', () => {
    expect(captureMany(LIST).map((x) => [x.title, x.dueDate, x.dueTime])).toEqual([
      ['Молоко, хлеб и сыр', null, null],
      ['Лампочки в коридор', null, null],
      ['Забрать посылку', '2027-01-13', '18:00'],
      ['Позвонить в сервис', '2027-01-15', '10:00'],
      ['Полить цветы', '2027-01-19', null],
    ]);
  });

  it.each([
    ['• Молоко'], ['•Молоко'], ['•\tМолоко'], ['* Молоко'], ['— Молоко'], ['☐ Молоко'], ['✓ Молоко'], ['▪️ Молоко'],
    ['[ ] Молоко'], ['- [ ] Молоко'], ['- [x] Молоко'], ['1. Молоко'], ['1.Молоко'], ['12) Молоко'], ['1️⃣ Молоко'], ['  - Молоко'],
    // «Заметки» iPhone, WhatsApp (невидимый U+2060), знак с текстовым начертанием U+FE0E.
    ['⁃\tМолоко'], ['‣ Молоко'], ['•\u2060  \u2060Молоко'], ['⬜ Молоко'], ['▪\uFE0E Молоко'], ['а) Молоко'],
    ['1.\u2060 \u2060Молоко'], ['-Молоко'],
  ])('значок срезан: %s', (row) => {
    expect(captureMany(row).map((x) => x.title)).toEqual(['Молоко']);
  });

  it.each([['10.01 приём у врача'], ['5 яблок'], ['-5 градусов'], ['2.5 кг муки'], ['1984. Оруэлл']])('не значок: %s', (row) => {
    // Название берёт parseQuickTask: он мог вырезать дату, но не число как номер строки.
    expect(captureRows(row)).toEqual([row]);
    expect(captureMany(row)[0].title.startsWith(row.slice(0, 2)) || captureMany(row)[0].dueDate !== null).toBe(true);
  });

  it('пустые строки и черта-разделитель делами не становятся', () => {
    expect(captureRows('молоко\n\n---\nхлеб\r\n***\n')).toEqual(['молоко', 'хлеб']);
    expect(captureRows('- [ ] молоко\n- [ ]\n\u200B\n…\n☑️')).toEqual(['- [ ] молоко']);
  });

  it('заголовок списка — не дело: «Купить:» и строка без значка над пронумерованными', () => {
    const heads = (s: string) => captureMany(s).filter((x) => x.heading).map((x) => x.title);
    expect(heads('Купить:\nмолоко\nхлеб')).toEqual(['Купить:']);
    expect(heads('Покупки\n- молоко\n- хлеб')).toEqual(['Покупки']);
    expect(heads(LIST)).toEqual([]);
    expect(heads('молоко\nхлеб\nсыр')).toEqual([]);
    expect(heads('Завтра\nпозвонить в банк\nзабрать посылку')).toEqual(['Завтра']);
  });

  it('срок из заголовка достаётся строкам, у которых своего дня нет', () => {
    const due = (s: string) => captureMany(s).slice(1).map((x) => [x.title, x.dueDate, x.dueTime]);
    expect(due('Купить завтра:\n- молоко\n- хлеб послезавтра')).toEqual([
      ['молоко', '2027-01-13', null],
      ['хлеб', '2027-01-14', null],
    ]);
    expect(due('Дела на завтра\nзабрать костюм\nврач в 10')).toEqual([
      ['забрать костюм', '2027-01-13', null],
      ['врач', '2027-01-13', '10:00'],
    ]);
    expect(due('Завтра:\n- врач в 10\n- сегодня в 11 почта')).toEqual([
      ['врач', '2027-01-13', '10:00'],
      ['почта', '2027-01-12', '11:00'],
    ]);
    expect(due('Среда, 20 января\nврач в 10\nбанк')).toEqual([
      ['врач', '2027-01-20', '10:00'],
      ['банк', '2027-01-20', null],
    ]);
    // Час есть и в заголовке, и в строке — у строки свой.
    expect(due('Сбор завтра в 9:00:\n- доклад в 10:30\n- итоги')).toEqual([
      ['доклад', '2027-01-13', '10:30'],
      ['итоги', '2027-01-13', '09:00'],
    ]);
    expect(captureMany('Пятница:\n- йога каждый понедельник в 19\n- зал')[1].recurrence).toMatchObject({ weekdays: [1] });
  });

  it.each([
    ['Вторник, 12 января', '2027-01-12'],
    ['Сегодня, вторник', '2027-01-12'],
    ['12.01, вт:', '2027-01-12'],
    ['Ср, 20 января', '2027-01-20'],
    ['Завтра, 13 января', '2027-01-13'],
  ])('день недели и число вместе — верно число: %s', (day, dueDate) => {
    expect(captureMany(`${day}\nзал\nотчёт`).map((x) => [x.heading, x.dueDate])).toEqual([
      [true, dueDate],
      [false, dueDate],
      [false, dueDate],
    ]);
  });

  it('дело со сроком над пунктами — не заголовок: пункты — подробности к нему', () => {
    const text = 'Врач завтра в 10\n- взять полис\n- взять анализы';
    expect(looksLikeList(text)).toBe(false);
    expect(captureOne(text)).toMatchObject({ title: 'Врач', dueDate: '2027-01-13', notes: '- взять полис\n- взять анализы' });
    expect(captureMany(text).map((x) => [x.heading, x.dueDate])).toEqual([[false, '2027-01-13'], [false, null], [false, null]]);
  });

  it('день перед двоеточием или тире — срок строки', () => {
    const plan = 'План на неделю:\nПн: зал в 19\nСр: врач в 10\nПятница — кино\nКупить: хлеб';
    expect(captureMany(plan).slice(1).map((x) => [x.title.toLowerCase(), x.dueDate, x.dueTime])).toEqual([
      ['зал', '2027-01-18', '19:00'],
      ['врач', '2027-01-13', '10:00'],
      ['кино', '2027-01-15', null],
      ['купить: хлеб', null, null],
    ]);
  });

  it('пункт с двоеточием среди пунктов — дело', () => {
    expect(captureMany('- врач\n- Оплатить счёт:\n- банк').map((x) => x.heading)).toEqual([false, false, false]);
  });

  it('план на несколько дней: у каждого дня свой заголовок', () => {
    const plan = captureMany('Сегодня:\nзал\nЗавтра:\nбассейн\nврач в 9\nПокупки:\nхлеб');
    expect(plan.filter((x) => !x.heading).map((x) => [x.title, x.dueDate, x.dueTime])).toEqual([
      ['зал', '2027-01-12', null],
      ['бассейн', '2027-01-13', null],
      ['врач', '2027-01-13', '09:00'],
      ['хлеб', null, null],
    ]);
    expect(looksLikeList('Сегодня:\nзал\nЗавтра:\nбассейн')).toBe(true);
  });
});

describe('правки переезжают за своей строкой', () => {
  const mark = (row: string): Mark => ({ row, said: '', on: false });
  const [milk, bread] = [mark('- молоко'), mark('- хлеб')];
  const go = (was: string, now: string, ...marks: (Mark | null)[]) => follow(was, now, marks);

  it('соседние строки ни при чём: вставили, удалили, исправили', () => {
    expect(go('- молоко\n- хлеб', '- сыр\n- молоко\n- хлеб', milk, bread)).toEqual([null, milk, bread]);
    expect(go('- молоко\n- хлеб', '- хлеб', milk, bread)).toEqual([bread]);
    expect(go('- малоко\n- хлеб', '- молоко\n- хлеб', milk, bread)).toEqual([milk, bread]);
    expect(go('- молоко\n- хлеб', '- хлеб\n- молоко', milk, null)).toEqual([null, milk]);
  });
  it('одинаковые строки не путаются', () => {
    expect(go('врач\nврач', 'вач\nврач', null, mark('врач'))).toEqual([null, mark('врач')]);
    expect(go('врач\nврач', 'врач', null, mark('врач'))).toHaveLength(1);
  });
  it('строку стёрли и на той же букве начали другую — правка не про неё', () => {
    let marks: (Mark | null)[] | null = [null, mark('Позвонить в сервис')];
    let was = 'хлеб\nПозвонить в сервис';
    const type = (now: string) => {
      marks = follow(was, now, marks!);
      was = now;
    };
    for (let n = 17; n > 0; n--) type(`хлеб\n${'Позвонить в сервис'.slice(0, n)}`);
    for (let n = 2; n <= 18; n++) type(`хлеб\n${'Проверить счётчики'.slice(0, n)}`);
    expect(marks).toEqual([null, null]);
  });
  it('дописали с двух сторон — правка та же', () => {
    const first = go('хлеб\nсыр', 'белый хлеб\nсыр', mark('хлеб'), null)!;
    expect(go('белый хлеб\nсыр', 'белый хлеб и булку\nсыр', ...first)).toEqual([mark('белый хлеб и булку'), null]);
  });
  it('общий только значок — это другая строка', () => {
    expect(go('- [ ] хлеб\n- [ ] соль', '- [ ] врач\n- [ ] банк', mark('- [ ] хлеб'), null)).toBeNull();
  });
  it('другой текст — правок нет', () => {
    expect(go('Позвонить в сервис', 'Купить подарок', mark('Позвонить в сервис'))).toBeNull();
    expect(go('молоко\nхлеб', '')).toBeNull();
  });
  it('слова срока — отдельно от названия и меток, где бы они ни стояли', () => {
    const said = (s: string) => captureMany(s)[0].said;
    expect(said('Завтра в 10 позвонить в сервис')).toBe('Завтра в 10');
    expect(said('позвонить в сервис про кран завтра в 10 #дом !!')).toBe('завтра в 10');
    expect(said('завтра позвонить в сервис в 10')).toBe('завтра в 10');
    expect(said('завтра позвонить в сервис про кран в 10')).toBe('завтра в 10');
    expect(said('позвонить в сервис #дом')).toBe('');
    // Знаки у слов срок не меняют.
    expect(said('завтра позвонить в сервис.')).toBe('завтра');
    expect(said('позвонить в сервис, завтра в 10.')).toBe('завтра в 10');
  });
});

describe('похоже ли на список', () => {
  it.each([
    [LIST],
    ['молоко\nхлеб\nсыр'],
    ['Купить:\nмолоко\nхлеб'],
    ['Покупки\n1. молоко\n2. хлеб'],
    ['Завтра\nпозвонить в банк\nзабрать посылку'],
    ['Завтра:\n- врач в 10'],
    ['молоко\nяйца 10 шт.\nсметана 0,5 л.'],
    ['1. Очень длинный пункт, в котором подробно расписано, что именно и в каком порядке сделать.\n2. Второй пункт.'],
  ])('да: %s', (text) => expect(looksLikeList(text)).toBe(true));

  it.each([
    ['Позвонить в сервис'],
    [LETTER],
    ['Статья о балконах\nhttps://example.com/balkon'],
    ['Мастер\n+7 900 000-00-00'],
    ['Привет! Как дела?\nЗавтра встречаемся.'],
    // Строка только из срока — это одна встреча, а не три дела.
    ['Встреча в кафе\nпятница 19:00\nстолик у окна'],
    ['Купить:\nмолоко'],
    [''],
  ])('нет: %s', (text) => expect(looksLikeList(text)).toBe(false));
});
