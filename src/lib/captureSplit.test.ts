import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang } from './i18n';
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

describe('срок по частям: ни день, ни час не теряются', () => {
  it.each([
    ['Тренировка вт, чт в 19:00', '2027-01-14'],
    ['Зал в пн, ср, пт', '2027-01-13'],
    ['Врач в понедельник или во вторник', '2027-01-18'],
    ['- Вывоз мусора каждый второй понедельник', '2027-01-18'],
  ])('дни остались в названии — это дело, а не заголовок: %s', (row, dueDate) => {
    const text = `${row}\n${row.startsWith('-') ? '- ' : ''}Купить молоко`;
    expect(captureMany(text).map((x) => [x.heading, x.dueDate])).toEqual([[false, dueDate], [false, null]]);
    // И под заголовком с днём срок у него свой.
    expect(captureMany(`Среда:\nврач в 10\n${text}`).slice(1).map((x) => [x.heading, x.dueDate])).toEqual([
      [false, '2027-01-13'],
      [false, dueDate],
      [false, '2027-01-13'],
    ]);
  });

  it('час отдельной строкой дополняет день над собой, а не отменяет его', () => {
    const last = (s: string) => {
      const { title, dueDate, dueTime } = captureMany(s).at(-1)!;
      return [title, dueDate, dueTime];
    };
    expect(last('15 января\n10:00\nврач')).toEqual(['врач', '2027-01-15', '10:00']);
    expect(last('Завтра\nв 10:00\nврач')).toEqual(['врач', '2027-01-13', '10:00']);
    expect(last('10:00\n15 января\nврач')).toEqual(['врач', '2027-01-15', '10:00']);
    expect(last('20 января\nсреда\n10:00\nврач')).toEqual(['врач', '2027-01-20', '10:00']);
    expect(last('Завтра:\nУтром:\nзал\nВечером:\nкино')).toEqual(['кино', '2027-01-13', '19:00']);
    expect(last('Сегодня:\n10:00\nзал\nЗавтра:\nбанк')).toEqual(['банк', '2027-01-13', null]);
    // «Купить:» сразу под днём — тоже на этот день, а после дел — уже само по себе.
    expect(last('Завтра:\nКупить:\nмолоко')).toEqual(['молоко', '2027-01-13', null]);
    expect(last('Завтра:\nзал\nКупить:\nмолоко')).toEqual(['молоко', null, null]);
  });

  it.each([
    ['Запись к врачу\n15 января\n10:00\nул. Ленина 5', '2027-01-15', '10:00'],
    ['Концерт\n19:00\n23 января', '2027-01-23', '19:00'],
    ['Концерт\nпятница\n22 января\nначало в 19:00', '2027-01-22', '19:00'],
    ['Стоматология «Улыбка»\nЖдём вас 15.01.2027\nв 10:30\nадрес на сайте', '2027-01-15', '10:30'],
    ['Вы записаны на приём\nДата: 15 января\nВремя: 10:00\nАдрес: Ленина 5', '2027-01-15', '10:00'],
    ['Приём у врача\n- Дата приёма: 15 января\n- Время: 10:00', '2027-01-15', '10:00'],
    ['Дата: 15 января\nВремя: 10:00\nСтоматология\nАдрес: Ленина 5', '2027-01-15', '10:00'],
    ['Йога\n- каждый вторник\n- 19:00', '2027-01-19', '19:00'],
  ])('одна встреча, день и час на разных строках: %s', (text, dueDate, dueTime) => {
    expect(looksLikeList(text)).toBe(false);
    expect(captureOne(text)).toMatchObject({ dueDate, dueTime, notes: text.slice(text.indexOf('\n') + 1) });
  });

  it('час другого дела или периоду чужой не достаётся', () => {
    expect(captureOne('Собрание завтра\nв пятницу в 10 придёт мастер')).toMatchObject({ dueDate: '2027-01-13', dueTime: null });
    expect(captureOne('Конференция 15 января\n10:00\nОткрытие\n13:00\nОбед').dueTime).toBe('10:00');
    expect(captureOne('Отпуск с 20 по 25 января\nпоезд\n6:00')).toMatchObject({ startDate: '2027-01-20', dueTime: null });
    expect(captureOne('Начало отпуска 15 января\nбилеты\n10:00')).toMatchObject({ title: 'Начало отпуска', dueTime: null });
    expect(captureOne('Позвонить маме в 19:00\nПолить цветы\nЗавтра\nсдать отчёт')).toMatchObject({ dueDate: '2027-01-12', dueTime: '19:00' });
    expect(captureOne('Сдать отчёт завтра\nВечером\nкино\nужин')).toMatchObject({ dueDate: '2027-01-13', dueTime: null });
    expect(captureOne('Забрать заказ до 15 января\nВремя работы: с 9:00 до 21:00')).toMatchObject({ dueDate: '2027-01-15', dueTime: null });
  });

  it('из нескольких чисел — первое, а число рядом с именем дня уточняет его', () => {
    expect(captureOne('Курс английского\n15 января\n22 января\n29 января').dueDate).toBe('2027-01-15');
    expect(captureOne('Бронь отеля\nДата заезда: 15 января\nДата выезда: 22 января').dueDate).toBe('2027-01-15');
    expect(captureOne('Тренировка в пятницу\nСоревнования\n22 января').dueDate).toBe('2027-01-15');
    expect(captureOne('Спектакль\nсуббота, 19:00\n23 января')).toMatchObject({ dueDate: '2027-01-23', dueTime: '19:00' });
    expect(captureOne('Ждём вас в среду в 19:00\n20 января\nкафе')).toMatchObject({ dueDate: '2027-01-20', dueTime: '19:00' });
    expect(captureMany('22 января\n15 января\nдача').at(-1)!.dueDate).toBe('2027-01-15');
  });

  it('строка из одних дней недели — срок, а не дело', () => {
    const last = (s: string) => captureMany(s).map((x) => [x.heading, x.dueDate, x.dueTime]).at(-1);
    expect(last('Понедельник\nзал\nСреда, пятница\nбассейн')).toEqual([false, '2027-01-13', null]);
    expect(captureMany('Пн, ср, пт\nзал в 19').map((x) => [x.heading, x.dueDate, x.dueTime])).toEqual([
      [true, '2027-01-13', null],
      [false, '2027-01-13', '19:00'],
    ]);
    expect(last('16 января (суббота)\nзал')).toEqual([false, '2027-01-16', null]);
    expect(last('Завтра, к 10\nкупить хлеб\nпозвонить')).toEqual([false, '2027-01-13', '10:00']);
    for (const days of ['пн, ср, пт', 'в среду и пятницу', 'Ср или чт']) {
      expect(looksLikeList(`Английский\n${days}`)).toBe(false);
      expect(captureOne(`Английский\n${days}\n19:00`)).toMatchObject({ dueDate: '2027-01-13', dueTime: '19:00' });
    }
  });

  it('час словом («вечером») берёт день заголовка, а период — сам заголовок', () => {
    const due = (s: string) => captureMany(s).map((x) => [x.heading, x.startDate, x.dueDate, x.dueTime]);
    expect(due('Завтра:\nпозвонить маме вечером')[1]).toEqual([false, null, '2027-01-13', '19:00']);
    expect(due('Завтра:\nзал на выходных, к 10')[1]).toEqual([false, null, '2027-01-13', '10:00']);
    expect(due('В субботу:\n- уборка утром')[1]).toEqual([false, null, '2027-01-16', '09:00']);
    expect(captureOne('Ужин с Олей вечером\n16 января')).toMatchObject({ dueDate: '2027-01-16', dueTime: '19:00' });
    expect(due('С 20 по 25 января\nполить цветы')).toEqual([
      [true, '2027-01-20', '2027-01-25', null],
      [false, '2027-01-20', '2027-01-25', null],
    ]);
    expect(looksLikeList('Отпуск\nс 20 по 25 января')).toBe(false);
    expect(captureOne('Отпуск\nс 20 по 25 января').said).toBe('с 20 по 25 января');
  });

  it('подписанные день и час ниже — об одном: порознь к чужому сроку не пристают', () => {
    expect(captureOne('Позвонить в клинику в 18:00\nВы записаны на приём\nДата: 25 января\nВремя: 10:00')).toMatchObject({
      dueDate: '2027-01-12',
      dueTime: '18:00',
    });
    expect(captureOne('Оплатить билеты до 14 января\nКонцерт\nДата: 22 января\nВремя: 19:00')).toMatchObject({
      dueDate: '2027-01-14',
      dueTime: null,
    });
    expect(captureOne('Приём\nДата выдачи направления 10.01.2027\nДата: 20.01.2027\nВремя: 9:30')).toMatchObject({ dueDate: '2027-01-20', dueTime: '09:30' });
    expect(captureOne('Позвонить маме в 19:00\nЗавтра в 9:00\nврач')).toMatchObject({ dueDate: '2027-01-12', dueTime: '19:00' });
    expect(captureOne('Приём в 10:00\nул. Ленина 5\nДата: 25 января')).toMatchObject({ dueDate: '2027-01-25', dueTime: '10:00' });
    expect(captureOne('Приём\nДата: 20 января\nврач Иванов\nВремя: 10:00')).toMatchObject({ dueDate: '2027-01-20', dueTime: '10:00' });
    // Час назвали не в самом деле, а строкой ниже: день всё равно тот, что подписан.
    expect(captureOne('Соревнования\nСбор в 8:30\n23 января, 10:00')).toMatchObject({ dueDate: '2027-01-23', dueTime: '08:30' });
    // Подписанный день вернее того, что назван мимоходом между ним и названием.
    for (const row of ['Сбор в 8:30', 'Регистратура работает до 20:00', 'Ответ ждём сегодня', 'Подтвердите до завтра', 'Ждём вас утром'])
      expect(captureOne(`Приём у врача\n${row}\nДата: 23 января\nВремя: 10:00`)).toMatchObject({ dueDate: '2027-01-23', dueTime: '10:00' });
    expect(captureOne('Приём\nОтвет ждём сегодня\nВремя: 10:00\nДата: 23 января')).toMatchObject({ dueDate: '2027-01-23', dueTime: '10:00' });
    for (const text of ['Сдать отчёт\nСрок: 15 января', 'Сдать отчёт\nДедлайн: до 15 января\nОтветственный: Иван']) {
      expect(looksLikeList(text)).toBe(false);
      expect(captureOne(text)).toMatchObject({ title: 'Сдать отчёт', dueDate: '2027-01-15' });
    }
    expect(captureMany('Срок сдачи отчёта 15 января\nКупить торт').map((x) => x.heading)).toEqual([false, false]);
    // День тот же, что в названии, — и час его.
    for (const text of ['Приём у врача 20 января\nДата: 20 января\nВремя: 10:00', 'Приём 20 января\nклиника\nДата: 20 января\nв 10:00'])
      expect(captureOne(text)).toMatchObject({ dueDate: '2027-01-20', dueTime: '10:00' });
  });

  it('значок календаря или часов перед сроком ему не мешает, а в названии остаётся', () => {
    for (const text of ['Маникюр\n📅 15 января\n🕐 12:00\n📍 Ленина 5', 'Маникюр\n🗓️ Дата: 15 января\n⏰ Время: 12:00\nЛенина 5']) {
      expect(looksLikeList(text)).toBe(false);
      expect(captureOne(text)).toMatchObject({ title: 'Маникюр', dueDate: '2027-01-15', dueTime: '12:00' });
    }
    expect(captureMany('⏰ Подъём завтра в 7\n🎂 15 января').map((x) => [x.title, x.heading])).toEqual([['⏰ Подъём', false], ['🎂', false]]);
    expect(captureMany('🏊 вт, чт\nкупить хлеб').map((x) => x.heading)).toEqual([false, false]);
  });

  it('по-английски: «Date tomorrow» — свидание, а не подпись; «7pm» — час, а не число', () => {
    setLang('en');
    try {
      expect(captureMany('Date tomorrow 19:00\nBuy flowers').map((x) => [x.heading, x.dueDate])).toEqual([[false, '2027-01-13'], [false, null]]);
      for (const text of ['Party\nDate: January 23\nTime: 19:00', 'Party\nJanuary 23\nStart 19:00', 'Party\nJanuary 23\nin the evening'])
        expect(captureOne(text)).toMatchObject({ dueDate: '2027-01-23', dueTime: '19:00' });
      expect(captureMany('Tomorrow\nfinish this report at 6pm\ngym this evening').slice(1).map((x) => x.dueDate)).toEqual(['2027-01-13', '2027-01-12']);
      expect(captureMany('Tonight\nbuy bread')[1].dueDate).toBe('2027-01-12');
      expect(captureMany('Tomorrow:\ngym\nin 3 days, at noon\ncall mom')[3]).toMatchObject({ dueDate: '2027-01-15', dueTime: '12:00' });
      for (const text of ['Party\nSaturday 7pm\nJanuary 23', 'Party\nJanuary 23\nSaturday, 7:00 pm'])
        expect(captureOne(text)).toMatchObject({ dueDate: '2027-01-23', dueTime: '19:00' });
    } finally {
      setLang('ru');
    }
  });

  it('час отдельной строкой не отменяет поправленный день, а другой день — отменяет', () => {
    const said = (s: string) => captureOne(s).said;
    expect(said('Врач завтра\nв 10:00')).toBe(said('Врач завтра'));
    expect(said('Приём\n15 января\n10:00')).toBe(said('Приём\n15 января'));
    expect(said('Приём в 10:00\n15 января')).not.toBe(said('Приём в 10:00\n16 января'));
    expect(said('Приём в пятницу\n15 января')).not.toBe(said('Приём в пятницу\n22 января'));
  });

  it('часы от и до в заголовке: день не теряется, час — первый', () => {
    const last = (s: string) => {
      const { dueDate, dueTime } = captureMany(s).at(-1)!;
      return [dueDate, dueTime];
    };
    expect(last('Завтра с 10:00 до 12:00\nпридёт мастер')).toEqual(['2027-01-13', '10:00']);
    expect(last('20 января с 18:00 до 21:00\nДень рождения\nКупить торт')).toEqual(['2027-01-20', '18:00']);
    expect(last('Среда, пятница с 10:00 до 12:00\nмастер')).toEqual(['2027-01-13', '10:00']);
    expect(last('Завтра 10:00, в пятницу 12:00\nпоказ квартиры')).toEqual(['2027-01-15', '12:00']);
    expect(last('Завтра\nс 10:00 до 12:00\nмастер')).toEqual(['2027-01-13', '10:00']);
  });

  it.each(['Дата рождения мамы: 20 января', 'Время тренировки: 19:00', 'Начало отпуска: 20 января'])(
    'дело, похожее на подпись, — дело: %s',
    (row) => {
      expect(captureMany(`${row}\nКупить подарок`).map((x) => [x.heading, x.dueDate !== null])).toEqual([[false, true], [false, false]]);
      expect(looksLikeList(`- Купить торт\n- ${row}\n- Позвонить гостям`)).toBe(true);
    },
  );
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
  it('исправили две опечатки подряд — правка та же', () => {
    const typo = mark('Позвониить в сервис про краан');
    const once = go('Позвониить в сервис про краан\nхлеб', 'Позвонить в сервис про краан\nхлеб', typo, null)!;
    expect(once[0]).toEqual(typo);
    expect(go('Позвонить в сервис про краан\nхлеб', 'Позвонить в сервис про кран\nхлеб', ...once)).toEqual([typo, null]);
  });
  it('снятую строку стёрли, начав со следующей, — соседка не страдает', () => {
    const off = (row: string): Mark => ({ row, said: '', on: false });
    const wipe = (gone: string, stays: string, marks: (Mark | null)[]) => {
      let was = `Зал\n${gone}\n${stays}\nСыр`;
      let now: (Mark | null)[] | null = marks;
      for (let k = gone.length; k >= 0; k--) {
        const next = `Зал\n${gone.slice(0, k)}${stays}\nСыр`;
        now = follow(was, next, now!);
        was = next;
      }
      return now;
    };
    const due: Mark = { row: 'Врач завтра', said: 'завтра', due: { dueDate: '2027-01-28' } };
    expect(wipe('Банк', 'Врач завтра', [null, off('Банк'), null, null])).toEqual([null, null, null]);
    expect(wipe('Банк', 'Врач', [null, off('Банк'), null, null])).toEqual([null, null, null]);
    expect(wipe('Банк открыть вклад', 'Врач', [null, off('Банк открыть вклад'), null, null])).toEqual([null, null, null]);
    expect(wipe('Банк', 'Врач завтра', [null, null, due, null])!.map((m) => m?.due)).toEqual([undefined, due.due, undefined]);
  });

  it('на место строки встал другой текст — правка не про него', () => {
    const one = (was: string, now: string) => go(`молоко\n${was}\nхлеб`, `молоко\n${now}\nхлеб`, null, mark(was), null)![1];
    expect(one('Купить молоко', 'Мы решили собрать всех на даче: приезжайте, мясо и овощи купим сами, молоко есть')).toBeNull();
    expect(one('Проверить отчёт', 'Сдать отчёт за декабрь')).toBeNull();
    expect(one('Забрать костюм из химчистки', 'Отвезти костюм в химчистку')).toBeNull();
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
    // Дни, которые остались в названии, — тоже срок: их поменяют, и поправленный не про них.
    expect(said('Занятия вт, чт в 19:00')).toBe('вт чт в 19:00');
    expect(said('Занятия вт, чт')).toBe('вт чт');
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
    ['молоко\nхлеб\nоплатить счёт !!'],
    ['Тренировка вт, чт в 19:00\nКупить молоко\nПозвонить маме'],
    ['15 января\n10:00\nЗапись к врачу'],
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
