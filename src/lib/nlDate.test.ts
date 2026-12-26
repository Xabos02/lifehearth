import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeParsed, parseQuickTask } from './nlDate';
import { setLang } from './i18n';

// Дата зафиксирована: среда 12 августа 2026, полдень. Все ожидания — точными
// строками, а не пересчётом через те же хелперы (иначе тест зеркалил бы код).
const NOW = new Date(2026, 7, 12, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  setLang('ru');
});

describe('быстрый ввод: русская грамматика', () => {
  it('дата и время из фразы уходят в поля, заголовок очищается', () => {
    const p = parseQuickTask('Позвонить маме завтра в 18:00');
    expect(p).toMatchObject({
      title: 'Позвонить маме',
      dueDate: '2026-08-13',
      dueTime: '18:00',
    });
  });

  it('«сегодня» и «послезавтра»', () => {
    expect(parseQuickTask('отчёт сегодня').dueDate).toBe('2026-08-12');
    expect(parseQuickTask('отчёт послезавтра').dueDate).toBe('2026-08-14');
  });

  it('«через N дней/неделю/месяца»', () => {
    expect(parseQuickTask('врач через 3 дня').dueDate).toBe('2026-08-15');
    expect(parseQuickTask('врач через неделю').dueDate).toBe('2026-08-19');
    expect(parseQuickTask('врач через 2 месяца').dueDate).toBe('2026-10-12');
  });

  it('явная дата: прошедшая в этом году переезжает на следующий', () => {
    expect(parseQuickTask('налог 15 июня').dueDate).toBe('2027-06-15');
    expect(parseQuickTask('налог 15 июня 2027').dueDate).toBe('2027-06-15');
    expect(parseQuickTask('встреча 5 сентября').dueDate).toBe('2026-09-05');
  });

  it('числовая дата с точкой; несуществующая — не дата', () => {
    expect(parseQuickTask('встреча 05.09').dueDate).toBe('2026-09-05');
    const p = parseQuickTask('корм 31.02');
    expect(p.dueDate).toBeNull();
    expect(p.title).toBe('корм 31.02');
  });

  it('«2.50 кг» — десятичное число остаётся в заголовке', () => {
    const p = parseQuickTask('купить 2.50 кг сахара');
    expect(p.dueDate).toBeNull();
    expect(p.title).toBe('купить 2.50 кг сахара');
  });

  it('дни недели: ближайший будущий, тот же день — через неделю', () => {
    expect(parseQuickTask('зал в пятницу').dueDate).toBe('2026-08-14');
    expect(parseQuickTask('зал в среду').dueDate).toBe('2026-08-19');
  });

  it('«в следующий понедельник» — понедельник следующей недели', () => {
    expect(parseQuickTask('созвон в следующий понедельник').dueDate).toBe('2026-08-17');
  });

  it('части дня дают время, без даты означают сегодня', () => {
    expect(parseQuickTask('пробежка вечером')).toMatchObject({
      dueDate: '2026-08-12',
      dueTime: '19:00',
    });
    expect(parseQuickTask('пробежка завтра утром')).toMatchObject({
      dueDate: '2026-08-13',
      dueTime: '09:00',
    });
  });

  it('час словами: «в 9», «в 7 вечера», «в 12 ночи»', () => {
    expect(parseQuickTask('кофе в 9').dueTime).toBe('09:00');
    expect(parseQuickTask('ужин в 7 вечера').dueTime).toBe('19:00');
    expect(parseQuickTask('такси в 12 ночи').dueTime).toBe('00:00');
  });

  it('время без даты означает сегодня', () => {
    expect(parseQuickTask('обед в 14:30')).toMatchObject({
      dueDate: '2026-08-12',
      dueTime: '14:30',
    });
  });

  it('приоритет и теги', () => {
    const p = parseQuickTask('хлеб !! #дом #еда');
    expect(p.priority).toBe(2);
    expect(p.tags).toEqual(['дом', 'еда']);
    expect(p.title).toBe('хлеб');
  });

  it('фраза без токенов остаётся заголовком без даты', () => {
    expect(parseQuickTask('Купить хлеб')).toMatchObject({
      title: 'Купить хлеб',
      dueDate: null,
      dueTime: null,
    });
  });

  it('английская грамматика в русском интерфейсе не работает', () => {
    expect(parseQuickTask('call mom tomorrow').dueDate).toBeNull();
  });

  it('ввод из одних токенов: заголовком остаётся исходная строка', () => {
    expect(parseQuickTask('завтра').title).toBe('завтра');
  });

  // [фраза, название, срок, время]
  type Row = [string, string, string | null, string | null];
  const check = (rows: Row[]) => {
    for (const [raw, title, dueDate, dueTime] of rows) {
      expect({ raw, ...parseQuickTask(raw) }).toMatchObject({ raw, title, dueDate, dueTime });
    }
  };

  it('невозможное время не ставится и остаётся в названии', () => {
    check([
      ['встреча 8:70', 'встреча 8:70', null, null],
      ['созвон в 25:00', 'созвон в 25:00', null, null],
      ['созвон в 24:00', 'созвон в 24:00', null, null],
      ['созвон в 99', 'созвон в 99', null, null],
    ]);
  });

  it('предлог уходит вместе с датой и временем', () => {
    check([
      ['оплатить до 20 декабря', 'оплатить', '2026-12-20', null],
      ['к 5 января сдать отчёт', 'сдать отчёт', '2027-01-05', null],
      ['оплатить до 20.12', 'оплатить', '2026-12-20', null],
      ['сдать отчёт до завтра', 'сдать отчёт', '2026-08-13', null],
      ['записаться на пятницу', 'записаться', '2026-08-14', null],
      ['приехать к 18:30', 'приехать', '2026-08-12', '18:30'],
    ]);
  });

  it('«к пятнице», «до понедельника», «25 числа», «через 2 часа»', () => {
    check([
      ['отчёт к пятнице', 'отчёт', '2026-08-14', null],
      ['сдать книгу до понедельника', 'сдать книгу', '2026-08-17', null],
      ['отчёт к следующей пятнице', 'отчёт', '2026-08-21', null],
      ['аванс 25 числа', 'аванс', '2026-08-25', null],
      ['оплатить до 5 числа', 'оплатить', '2026-09-05', null],
      ['позвонить через 2 часа', 'позвонить', '2026-08-12', '14:00'],
      ['позвонить через час', 'позвонить', '2026-08-12', '13:00'],
      ['снять пирог через 40 минут', 'снять пирог', '2026-08-12', '12:40'],
      ['таблетка через 13 часов', 'таблетка', '2026-08-13', '01:00'],
    ]);
  });

  it('число перед существительным — не час', () => {
    for (const raw of [
      'помыть окна в 3 подъезде',
      'цены на жильё выросли в 3 раза за пять лет',
      'В 5 магазинах проверить цены',
      'покрасить в 2 слоя',
      'зайти в 10 кабинет',
    ]) {
      expect(parseQuickTask(raw)).toMatchObject({ title: raw, dueDate: null, dueTime: null });
    }
  });

  it('час посреди фразы остаётся часом', () => {
    check([
      ['завтра в 10 позвонить маме', 'позвонить маме', '2026-08-13', '10:00'],
      ['позвонить завтра в 10 маме', 'позвонить маме', '2026-08-13', '10:00'],
      ['в 19 тренировка', 'тренировка', '2026-08-12', '19:00'],
      ['в пятницу в 18 ужин с Аней', 'ужин с Аней', '2026-08-14', '18:00'],
      ['обед в 14 в кафе', 'обед в кафе', '2026-08-12', '14:00'],
      ['встреча в 9 с Аней', 'встреча с Аней', '2026-08-12', '09:00'],
      ['врач в 3 часа дня', 'врач', '2026-08-12', '15:00'],
      ['ужин в 8 завтра', 'ужин', '2026-08-13', '08:00'],
      ['ужин вечером в 8', 'ужин', '2026-08-12', '20:00'],
      ['поезд завтра в 7:30 вечера', 'поезд', '2026-08-13', '19:30'],
      ['такси в 11 ночи', 'такси', '2026-08-12', '23:00'],
      ['вырос в 2 раза, отметить в 20', 'вырос в 2 раза, отметить', '2026-08-12', '20:00'],
    ]);
  });

  it('часть дня уточняет час, только когда стоит рядом с ним', () => {
    check([
      ['Поздравить маму с днём рождения завтра в 10:00', 'Поздравить маму с днём рождения', '2026-08-13', '10:00'],
      ['Поздравить маму с днём рождения завтра', 'Поздравить маму с днём рождения', '2026-08-13', null],
      ['поздравить учителя с днем знаний 1 сентября', 'поздравить учителя с днем знаний', '2026-09-01', null],
      ['Завтра в 10:00 врач, вечером кино', 'Врач, вечером кино', '2026-08-13', '10:00'],
      ['Встреча днём в 11:00', 'Встреча', '2026-08-12', '11:00'],
      ['обед днём в 2', 'обед', '2026-08-12', '14:00'],
      ['Завтра утром в 7 пробежка', 'Пробежка', '2026-08-13', '07:00'],
      ['ночью в 2 встреча', 'встреча', '2026-08-12', '02:00'],
      ['завтра в 8 вечером кино', 'кино', '2026-08-13', '20:00'],
      ['кино завтра в 21:00 вечера', 'кино', '2026-08-13', '21:00'],
    ]);
  });

  it('час перед обычным словом — час, а не номер', () => {
    check([
      ['Позвонить в 10 маме', 'Позвонить маме', '2026-08-12', '10:00'],
      ['Выпить в 9 таблетку', 'Выпить таблетку', '2026-08-12', '09:00'],
      ['Забрать в 6 детей', 'Забрать детей', '2026-08-12', '06:00'],
      ['Отвезти в 8 Машу в сад', 'Отвезти Машу в сад', '2026-08-12', '08:00'],
      ['В 10 собрание', 'Собрание', '2026-08-12', '10:00'],
      ['В 15 собеседование', 'Собеседование', '2026-08-12', '15:00'],
      ['В 18 занятие по йоге', 'Занятие по йоге', '2026-08-12', '18:00'],
      ['В 9 УЗИ', 'УЗИ', '2026-08-12', '09:00'],
      ['В 10 приём у врача', 'Приём у врача', '2026-08-12', '10:00'],
      ['В 9 урок английского', 'Урок английского', '2026-08-12', '09:00'],
    ]);
    for (const raw of [
      'забрать справку в 5 окне',
      'перевести Машу в 9 класс',
      'отнести документы в 12 квартиру',
      'лекция в 4 аудитории',
      'разбить ремонт в 3 этапа',
      'Записать сына в 7 школу',
      'посылка в 3 корпусе',
      'сходить в 3 магазина',
    ]) {
      expect({ raw, ...parseQuickTask(raw) }).toMatchObject({ title: raw, dueDate: null, dueTime: null });
    }
  });

  it('«каждого 10 числа» остаётся в названии, срок — ближайший такой день', () => {
    check([
      ['Каждого 10 числа платить ипотеку', 'Каждого 10 числа платить ипотеку', '2026-09-10', null],
      ['платить за свет 20 числа каждого месяца', 'платить за свет 20 числа каждого месяца', '2026-08-20', null],
      ['каждый месяц до 15 числа сдать показания', 'каждый месяц до 15 числа сдать показания', '2026-08-15', null],
      ['каждое 25 число аванс', 'каждое 25 число аванс', '2026-08-25', null],
    ]);
  });

  it('запятая рядом с датой и временем не мешает', () => {
    check([
      ['Завтра в 10:00, врач', 'Врач', '2026-08-13', '10:00'],
      ['Завтра, в 10 врач', 'Врач', '2026-08-13', '10:00'],
      ['Врач, завтра в 10', 'Врач', '2026-08-13', '10:00'],
      ['15 сентября, день рождения Ани', 'день рождения Ани', '2026-09-15', null],
      ['купить хлеб, молоко, в пятницу', 'купить хлеб, молоко', '2026-08-14', null],
      ['собрания в 9, 10 и 11 классах', 'собрания в 9, 10 и 11 классах', null, null],
    ]);
  });

  it('несколько дней недели остаются в названии, срок — ближайший', () => {
    check([
      ['в понедельник и среду тренировка', 'в понедельник и среду тренировка', '2026-08-17', null],
      ['бассейн вт, чт в 18:00', 'бассейн вт, чт', '2026-08-13', '18:00'],
    ]);
  });

  it('«через час после еды» — не срок', () => {
    for (const raw of ['Таблетку через час после еды', 'позвонить врачу через неделю после анализов']) {
      expect(parseQuickTask(raw)).toMatchObject({ title: raw, dueDate: null, dueTime: null });
    }
  });

  it('«31 числа» в коротком месяце — ближайший месяц, где такое число есть', () => {
    vi.setSystemTime(new Date(2026, 8, 12, 12));
    expect(parseQuickTask('отчёт 31 числа')).toMatchObject({ title: 'отчёт', dueDate: '2026-10-31' });
    vi.setSystemTime(new Date(2027, 1, 10, 12));
    expect(parseQuickTask('отчёт до 30 числа')).toMatchObject({ title: 'отчёт', dueDate: '2027-03-30' });
    vi.setSystemTime(new Date(2027, 0, 31, 12));
    expect(parseQuickTask('отчёт 30 числа').dueDate).toBe('2027-03-30');
  });

  it('«каждый понедельник» остаётся в названии, срок — ближайший', () => {
    check([
      ['каждый понедельник полить цветы', 'каждый понедельник полить цветы', '2026-08-17', null],
      ['каждую пятницу в 18:00 бассейн', 'каждую пятницу бассейн', '2026-08-14', '18:00'],
    ]);
  });

  it('заглавная буква переходит от вырезанной даты к названию', () => {
    expect(parseQuickTask('Завтра в 10 позвонить маме').title).toBe('Позвонить маме');
    expect(parseQuickTask('В пятницу забрать посылку').title).toBe('Забрать посылку');
  });

  it('период «с 10 по 25 августа»: месяц правой границы достаётся левой', () => {
    const p = parseQuickTask('отпуск с 10 по 25 августа');
    expect(p).toMatchObject({
      title: 'отпуск',
      startDate: '2026-08-10',
      dueDate: '2026-08-25',
    });
  });

  it('голая пара «с 10 по 25» — ближайшее окно, даже если оно уже идёт', () => {
    // Сегодня 12-е: дедлайн 25-го ещё впереди, старт 10-го уже позади — это
    // текущее окно, а не следующий месяц.
    const p = parseQuickTask('отчёт с 10 по 25');
    expect(p.startDate).toBe('2026-08-10');
    expect(p.dueDate).toBe('2026-08-25');
  });

  it('«с 28 по 3 сентября» — старт в предыдущем месяце', () => {
    const p = parseQuickTask('сдача с 28 по 3 сентября');
    expect(p.startDate).toBe('2026-08-28');
    expect(p.dueDate).toBe('2026-09-03');
  });

  it('«с 28 декабря по 3 января» переживает смену года', () => {
    const p = parseQuickTask('каникулы с 28 декабря по 3 января');
    expect(p.startDate).toBe('2026-12-28');
    expect(p.dueDate).toBe('2027-01-03');
  });

  it('вывернутое окно в одном явном месяце — не период, текст цел', () => {
    const p = parseQuickTask('проект с 25 июня по 10 июня');
    expect(p.startDate).toBeNull();
    expect(p.title).toContain('с 25 июня');
  });

  it('числовой период «с 10.09 по 25.09»', () => {
    const p = parseQuickTask('ремонт с 10.09 по 25.09');
    expect(p.startDate).toBe('2026-09-10');
    expect(p.dueDate).toBe('2026-09-25');
  });
});

describe('быстрый ввод: второй разбор 1.111.0', () => {
  const rows = (list: [string, string, string | null, string | null][]) => {
    for (const [raw, title, dueDate, dueTime] of list) {
      expect(parseQuickTask(raw), raw).toMatchObject({ title, dueDate, dueTime });
    }
  };

  it('часть дня в той же части фразы уточняет час, за запятой — нет', () => {
    rows([
      ['Сегодня вечером встреча в 7', 'Встреча', '2026-08-12', '19:00'],
      ['Завтра вечером кино в 8', 'Кино', '2026-08-13', '20:00'],
      ['Завтра вечером созвон в 7:30', 'Созвон', '2026-08-13', '19:30'],
      ['Ужин в 8 завтра вечером', 'Ужин', '2026-08-13', '20:00'],
      ['Днём забрать посылку в 3', 'Забрать посылку', '2026-08-12', '15:00'],
      ['Ночью самолёт в 11', 'Самолёт', '2026-08-12', '23:00'],
      ['Завтра утром пробежка в 7', 'Пробежка', '2026-08-13', '07:00'],
      ['Сегодня вечером, в 8, кино', 'Кино', '2026-08-12', '20:00'],
      ['Завтра в 10:00 врач, вечером кино', 'Врач, вечером кино', '2026-08-13', '10:00'],
      ['Вечером кино, завтра в 10 врач', 'Вечером кино, врач', '2026-08-13', '10:00'],
      ['Поздравить с днём рождения маму завтра в 5', 'Поздравить с днём рождения маму', '2026-08-13', '05:00'],
    ]);
  });

  it('два дня недели, не соединённые «и» или запятой: срок — тот, что с «в»', () => {
    vi.setSystemTime(new Date(2026, 7, 11, 12)); // вторник
    rows([
      ['В понедельник купить билеты на пятницу', 'Купить билеты на пятницу', '2026-08-17', null],
      ['В понедельник подтвердить запись на среду', 'Подтвердить запись на среду', '2026-08-17', null],
      ['Билеты на пятницу купить в понедельник', 'Билеты на пятницу купить', '2026-08-17', null],
      ['В среду или в пятницу к врачу', 'В среду или в пятницу к врачу', '2026-08-12', null],
      ['пт, вс бассейн', 'пт, вс бассейн', '2026-08-14', null],
    ]);
  });

  it('«каждый вторник и четверг» — ближайший из дней', () => {
    rows([['Каждый вторник и четверг бассейн', 'Каждый вторник и четверг бассейн', '2026-08-13', null]]);
  });

  it('слово из программирования рядом с днём недели не роняет разбор', () => {
    rows([['поправить constructor в пятницу', 'поправить constructor', '2026-08-14', null]]);
  });

  it('счёт и номер после «в N» — не час', () => {
    for (const raw of [
      'сдать отчёт в 3 квартале', 'уложиться в 10 минут', 'уложиться в 5 дней', 'собрать команду в 5 человек',
      'скинуться в 5 тысяч', 'распечатать в 2 экземплярах', 'распечатать в 2 экземпляра', 'разлить в 3 банки',
      'сходить в 5 отдел', 'билеты в 7 ряд', 'спросить в 3 разных магазинах', 'сложить в 5 больших коробок',
    ]) {
      expect(parseQuickTask(raw), raw).toMatchObject({ title: raw, dueTime: null });
    }
  });

  it('дробь и версия с запятой — не дата, «15.09, врач» — дата', () => {
    for (const raw of ['iOS 18.2, проверить обновление', 'оплатить счёт 12.5, комментарий про НДС', 'купить 1.5, 2 и 3 литра']) {
      expect(parseQuickTask(raw), raw).toMatchObject({ title: raw, dueDate: null });
    }
    rows([['15.09, врач', 'врач', '2026-09-15', null]]);
  });
});

describe('быстрый ввод: третий разбор 1.111.0', () => {
  const rows = (list: [string, string, string | null, string | null][]) => {
    for (const [raw, title, dueDate, dueTime] of list) {
      expect(parseQuickTask(raw), raw).toMatchObject({ title, dueDate, dueTime });
    }
  };

  it('сразу после даты и в начале фразы «в N» — час, даже если дело начинается с «квартиры» или «банки»', () => {
    rows([
      ['завтра в 10 новую квартиру смотреть', 'новую квартиру смотреть', '2026-08-13', '10:00'],
      ['завтра в 9 отдел кадров', 'отдел кадров', '2026-08-13', '09:00'],
      ['завтра в 12 банку краски купить', 'банку краски купить', '2026-08-13', '12:00'],
      ['в пятницу в 15 страницу сайта проверить', 'страницу сайта проверить', '2026-08-14', '15:00'],
      ['15.09 в 18 литр молока купить', 'литр молока купить', '2026-09-15', '18:00'],
      ['В 10 своей группе написать', 'Своей группе написать', '2026-08-12', '10:00'],
      ['записаться в 5 детскую поликлинику', 'записаться в 5 детскую поликлинику', null, null],
      ['завтра в 3 подъезде заменить лампочку', 'в 3 подъезде заменить лампочку', '2026-08-13', null],
      ['завтра в 3 разных магазинах спросить', 'в 3 разных магазинах спросить', '2026-08-13', null],
    ]);
  });

  it('часть дня через запятую — к часу, только если перед ней нет дела', () => {
    rows([
      ['Завтра кино вечером, в 10 врач', 'Кино вечером, врач', '2026-08-13', '10:00'],
      ['Завтра кино вечером, в 10:00 врач', 'Кино вечером, врач', '2026-08-13', '10:00'],
      ['Лечь пораньше вечером, 7:30 подъём', 'Лечь пораньше вечером, подъём', '2026-08-12', '07:30'],
      ['Завтра вечером, в 8 ужин', 'Ужин', '2026-08-13', '20:00'],
      ['Сегодня вечером, встреча в 7', 'Встреча', '2026-08-12', '19:00'],
      ['завтра, вечером, в 8, ужин', 'ужин', '2026-08-13', '20:00'],
      ['Ужин в 8 сегодня вечером с родителями', 'Ужин с родителями', '2026-08-12', '20:00'],
      ['вечером кино, завтра вечером встреча в 7', 'вечером кино, встреча', '2026-08-13', '19:00'],
    ]);
  });

  it('перечень дней цел, даже если между днями стояло время или тег', () => {
    rows([
      ['в среду в 19 и в пятницу зал', 'в среду и в пятницу зал', '2026-08-14', '19:00'],
      ['зал в среду в 19:00 и пятницу', 'зал в среду и пятницу', '2026-08-14', '19:00'],
      ['в среду #спорт и в пятницу зал', 'в среду и в пятницу зал', '2026-08-14', null],
      ['в среду  и в пятницу зал', 'в среду и в пятницу зал', '2026-08-14', null],
      ['каждый вторник в 18 и четверг бассейн', 'каждый вторник и четверг бассейн', '2026-08-13', '18:00'],
    ]);
  });

  it('два дня с «в» и делом между ними остаются в названии, срок — ближайший', () => {
    rows([
      ['к врачу в среду или лучше в пятницу', 'к врачу в среду или лучше в пятницу', '2026-08-14', null],
      ['зал в среду и если успею в пятницу', 'зал в среду и если успею в пятницу', '2026-08-14', null],
      ['купить билеты на пятницу в понедельник', 'купить билеты на пятницу', '2026-08-17', null],
      ['перенести встречу на среду, в пятницу занята', 'перенести встречу, в пятницу занята', '2026-08-19', null],
    ]);
  });

  it('«5.9,» — дата, если рядом предлог или время; версия и тысячи — нет', () => {
    rows([
      ['встреча с Олей 5.9, в 18:00', 'встреча с Олей', '2026-09-05', '18:00'],
      ['приём 3.9, 10:30', 'приём', '2026-09-03', '10:30'],
      ['сдать отчёт до 15.9, потом отдых', 'сдать отчёт потом отдых', '2026-09-15', null],
      ['1.9, первый звонок', 'первый звонок', '2026-09-01', null],
      ['обновить до iOS 18.2', 'обновить до iOS 18.2', null, null],
      ['версия 2.5 вышла', 'версия 2.5 вышла', null, null],
      ['оплатить 12.5 тысяч', 'оплатить 12.5 тысяч', null, null],
      ['врач 5.9', 'врач', '2026-09-05', null],
    ]);
  });

  it('английский: «local library» после часа — дело, «3 local shops» — счёт', () => {
    setLang('en');
    rows([
      ['tomorrow at 10 local library', 'local library', '2026-08-13', '10:00'],
      ['tomorrow at 9 page review', 'page review', '2026-08-13', '09:00'],
      ['ask at 3 local shops', 'ask at 3 local shops', null, null],
    ]);
  });
});

describe('быстрый ввод: английская грамматика', () => {
  beforeEach(() => setLang('en'));

  it('обещание из подсказки: «tomorrow at 10 call mom»', () => {
    const p = parseQuickTask('tomorrow at 10 call mom');
    expect(p).toMatchObject({
      title: 'call mom',
      dueDate: '2026-08-13',
      dueTime: '10:00',
    });
  });

  it('today / day after tomorrow / tomorrow', () => {
    expect(parseQuickTask('report today').dueDate).toBe('2026-08-12');
    expect(parseQuickTask('report day after tomorrow').dueDate).toBe('2026-08-14');
    expect(parseQuickTask('report the day after tomorrow').dueDate).toBe('2026-08-14');
    expect(parseQuickTask('report tomorrow').dueDate).toBe('2026-08-13');
  });

  it('in N days / in a week / in 2 months', () => {
    expect(parseQuickTask('dentist in 3 days').dueDate).toBe('2026-08-15');
    expect(parseQuickTask('dentist in a week').dueDate).toBe('2026-08-19');
    expect(parseQuickTask('dentist in 2 months').dueDate).toBe('2026-10-12');
  });

  it('явные даты в обоих порядках, порядковые допустимы', () => {
    expect(parseQuickTask('taxes June 15').dueDate).toBe('2027-06-15');
    expect(parseQuickTask('taxes 15 June').dueDate).toBe('2027-06-15');
    expect(parseQuickTask('taxes 15th June 2027').dueDate).toBe('2027-06-15');
    expect(parseQuickTask('taxes June 15, 2027').dueDate).toBe('2027-06-15');
    expect(parseQuickTask('meet Sep 5').dueDate).toBe('2026-09-05');
  });

  it('числовая дата — слэш, порядок день/месяц', () => {
    expect(parseQuickTask('meet 05/09').dueDate).toBe('2026-09-05');
    expect(parseQuickTask('meet 15/06/2027').dueDate).toBe('2027-06-15');
    const p = parseQuickTask('meet 31/02');
    expect(p.dueDate).toBeNull();
    expect(p.title).toBe('meet 31/02');
  });

  it('«run 1.5 km» — точка это десятичная, не дата', () => {
    const p = parseQuickTask('run 1.5 km');
    expect(p.dueDate).toBeNull();
    expect(p.title).toBe('run 1.5 km');
  });

  it('обыкновенные дроби размеров — не даты; «5/9» — дата', () => {
    const p = parseQuickTask('buy 1/2 inch screws');
    expect(p.dueDate).toBeNull();
    expect(p.title).toBe('buy 1/2 inch screws');
    expect(parseQuickTask('cut 3/4 inch pipe').dueDate).toBeNull();
    expect(parseQuickTask('meet 5/9').dueDate).toBe('2026-09-05');
  });

  it('запятая после даты и перед годом не мешает разбору', () => {
    const p = parseQuickTask('meet June 15, prep docs');
    expect(p.dueDate).toBe('2027-06-15');
    expect(p.title).toBe('meet prep docs');
    expect(parseQuickTask('taxes 15 June, 2027').dueDate).toBe('2027-06-15');
  });

  it('осознанный компромисс: «may 3» разбирается как 3 мая', () => {
    expect(parseQuickTask('review may 3 drafts').dueDate).toBe('2027-05-03');
  });

  it('дни недели: ближайший, тот же день — через неделю, сокращения с предлогом', () => {
    expect(parseQuickTask('gym on friday').dueDate).toBe('2026-08-14');
    expect(parseQuickTask('gym wednesday').dueDate).toBe('2026-08-19');
    expect(parseQuickTask('gym on fri').dueDate).toBe('2026-08-14');
    expect(parseQuickTask('gym this saturday').dueDate).toBe('2026-08-15');
  });

  it('голые сокращения дней — обычные английские слова, не даты', () => {
    const p = parseQuickTask('buy sun cream');
    expect(p.dueDate).toBeNull();
    expect(p.title).toBe('buy sun cream');
    expect(parseQuickTask('fix sat nav').title).toBe('fix sat nav');
    expect(parseQuickTask('wed the garden').dueDate).toBeNull();
  });

  it('next monday — понедельник следующей недели', () => {
    expect(parseQuickTask('sync next monday').dueDate).toBe('2026-08-17');
    expect(parseQuickTask('sync on next mon').dueDate).toBe('2026-08-17');
  });

  it('время: am/pm, двоеточие, noon и midnight', () => {
    expect(parseQuickTask('dinner at 6pm').dueTime).toBe('18:00');
    expect(parseQuickTask('dinner 6:30pm').dueTime).toBe('18:30');
    expect(parseQuickTask('taxi at 12am').dueTime).toBe('00:00');
    expect(parseQuickTask('lunch at noon').dueTime).toBe('12:00');
    expect(parseQuickTask('backup at midnight').dueTime).toBe('00:00');
    expect(parseQuickTask('call at 18:30').dueTime).toBe('18:30');
    expect(parseQuickTask('call at 9').dueTime).toBe('09:00');
  });

  it('«at 8 in the evening» — вечер, фраза вырезана целиком', () => {
    expect(parseQuickTask('dinner at 8 in the evening')).toMatchObject({
      dueTime: '20:00',
      title: 'dinner',
    });
    expect(parseQuickTask('walk at 7 this morning')).toMatchObject({
      dueTime: '07:00',
      title: 'walk',
    });
  });

  it('невалидное время не вырезается и не ставится — остаётся в заголовке', () => {
    const p = parseQuickTask('pay rent at 13pm');
    expect(p.dueTime).toBeNull();
    expect(p.title).toBe('pay rent at 13pm');
    expect(parseQuickTask('meet 99:30').title).toBe('meet 99:30');
    expect(parseQuickTask('meet 18:99').title).toBe('meet 18:99');
  });

  it('голые noon/midnight — существительные, время только с «at»', () => {
    const p = parseQuickTask('buy midnight snack');
    expect(p.dueTime).toBeNull();
    expect(p.title).toBe('buy midnight snack');
    expect(parseQuickTask('prep noon meeting').dueTime).toBeNull();
  });

  it('части дня — только предложные формы; «morning run» цел', () => {
    expect(parseQuickTask('walk in the morning')).toMatchObject({
      dueDate: '2026-08-12',
      dueTime: '09:00',
    });
    expect(parseQuickTask('walk tomorrow in the evening')).toMatchObject({
      dueDate: '2026-08-13',
      dueTime: '19:00',
    });
    expect(parseQuickTask('pills at night').dueTime).toBe('22:00');
    const p = parseQuickTask('morning run');
    expect(p.title).toBe('morning run');
    expect(p.dueDate).toBeNull();
  });

  it('tonight — сегодня вечером, явное время сильнее', () => {
    expect(parseQuickTask('movie tonight')).toMatchObject({
      dueDate: '2026-08-12',
      dueTime: '19:00',
    });
    expect(parseQuickTask('movie tonight at 11pm')).toMatchObject({
      dueDate: '2026-08-12',
      dueTime: '23:00',
    });
  });

  it('tonight поднимает неоднозначный час в вечер, явные am/pm — нет', () => {
    expect(parseQuickTask('movie tonight at 9').dueTime).toBe('21:00');
    expect(parseQuickTask('movie tonight at 9:30').dueTime).toBe('21:30');
    expect(parseQuickTask('call tonight at 9am').dueTime).toBe('09:00');
    expect(parseQuickTask('news tonight at 21:00').dueTime).toBe('21:00');
  });

  it('предлог уходит вместе с датой, «by the 25th», «in 2 hours»', () => {
    const rows: [string, string, string, string | null][] = [
      ['pay by June 20', 'pay', '2027-06-20', null],
      ['Submit report by friday', 'Submit report', '2026-08-14', null],
      ['meet on 05/09', 'meet', '2026-09-05', null],
      ['menu for tomorrow', 'menu', '2026-08-13', null],
      ['be home by 6pm', 'be home', '2026-08-12', '18:00'],
      ['pay by the 25th', 'pay', '2026-08-25', null],
      ['call in 2 hours', 'call', '2026-08-12', '14:00'],
      ['call in an hour', 'call', '2026-08-12', '13:00'],
      ['Tomorrow at 10 call mom', 'Call mom', '2026-08-13', '10:00'],
      ['tomorrow at 10 sales call', 'sales call', '2026-08-13', '10:00'],
      ['every monday water plants', 'every monday water plants', '2026-08-17', null],
    ];
    for (const [raw, title, dueDate, dueTime] of rows) {
      expect({ raw, ...parseQuickTask(raw) }).toMatchObject({ raw, title, dueDate, dueTime });
    }
  });

  it('имя после часа, «10th of June», «5 km in 30 minutes»', () => {
    const rows: [string, string, string | null, string | null][] = [
      ['Meet at 7 James', 'Meet James', '2026-08-12', '07:00'],
      ['Pick up at 5 kids', 'Pick up kids', '2026-08-12', '05:00'],
      ['Pay by the 10th of June', 'Pay', '2027-06-10', null],
      ['Pay rent by the 10th of every month', 'Pay rent by the 10th of every month', '2026-09-10', null],
      ['buy the 5th of the series', 'buy the 5th of the series', null, null],
      ['Run 5 km in 30 minutes', 'Run 5 km in 30 minutes', null, null],
      ['Read 20 pages in 2 hours', 'Read 20 pages in 2 hours', null, null],
      ['pill in an hour after lunch', 'pill in an hour after lunch', null, null],
      ['call in 2 weeks after surgery', 'call in 2 weeks after surgery', null, null],
    ];
    for (const [raw, title, dueDate, dueTime] of rows) {
      expect({ raw, ...parseQuickTask(raw) }).toMatchObject({ raw, title, dueDate, dueTime });
    }
  });

  it('запятая рядом с датой и временем не мешает', () => {
    const rows: [string, string, string, string | null][] = [
      ['Tomorrow at 10:30, dentist', 'Dentist', '2026-08-13', '10:30'],
      ['Tomorrow, at 6pm dinner', 'Dinner', '2026-08-13', '18:00'],
      ['gym on friday, at 7', 'gym', '2026-08-14', '07:00'],
    ];
    for (const [raw, title, dueDate, dueTime] of rows) {
      expect({ raw, ...parseQuickTask(raw) }).toMatchObject({ raw, title, dueDate, dueTime });
    }
  });

  it('«look at 3 laptops», «sell at 20 dollars» — не час', () => {
    for (const raw of ['look at 3 laptops', 'sell at 20 dollars', 'look at 3 different stores', 'cap at 10 people']) {
      expect(parseQuickTask(raw), raw).toMatchObject({ title: raw, dueTime: null });
    }
  });

  it('«at 3 locations» — не час', () => {
    for (const raw of ['check prices at 3 locations', 'look at 5 flats', 'party on the 2nd floor']) {
      expect(parseQuickTask(raw)).toMatchObject({ title: raw, dueDate: null, dueTime: null });
    }
  });

  it('ввод из одних токенов: заголовком остаётся исходная строка', () => {
    expect(parseQuickTask('tomorrow').title).toBe('tomorrow');
  });

  it('приоритет и теги работают и в EN', () => {
    const p = parseQuickTask('milk !!! #home');
    expect(p.priority).toBe(3);
    expect(p.tags).toEqual(['home']);
    expect(p.title).toBe('milk');
  });

  it('русская грамматика в английском интерфейсе не работает', () => {
    expect(parseQuickTask('позвонить маме завтра').dueDate).toBeNull();
  });

  it('период «from 10 to 25 august» и «from june 10 to june 15»', () => {
    const p = parseQuickTask('vacation from 10 to 25 august');
    expect(p).toMatchObject({
      title: 'vacation',
      startDate: '2026-08-10',
      dueDate: '2026-08-25',
    });
    // Июнь прошёл — окно целиком уезжает на следующий год, как одиночная дата.
    const q = parseQuickTask('trip from june 10 to june 15');
    expect(q.startDate).toBe('2027-06-10');
    expect(q.dueDate).toBe('2027-06-15');
  });

  it('«from 28 to 3 september» — старт в предыдущем месяце', () => {
    const p = parseQuickTask('report from 28 to 3 september');
    expect(p.startDate).toBe('2026-08-28');
    expect(p.dueDate).toBe('2026-09-03');
  });

  it('«from 9 to 5» без месяца — рабочие часы, а не окно дат', () => {
    const p = parseQuickTask('shift from 9 to 5');
    expect(p.startDate).toBeNull();
    expect(p.dueDate).toBeNull();
    expect(p.title).toBe('shift from 9 to 5');
  });

  it('«from dec 28 to jan 3» переживает смену года', () => {
    const p = parseQuickTask('holidays from dec 28 to jan 3');
    expect(p.startDate).toBe('2026-12-28');
    expect(p.dueDate).toBe('2027-01-03');
  });
});

describe('подсказка разбора (describeParsed)', () => {
  it('русская: дата, время, приоритет, теги через точку', () => {
    const hint = describeParsed(parseQuickTask('маме завтра в 10:00 ! #дом'));
    expect(hint).toBe('завтра · в 10:00 · !низкий · #дом');
  });

  it('английская: то же на языке интерфейса', () => {
    setLang('en');
    const hint = describeParsed(parseQuickTask('mom tomorrow at 10 ! #home'));
    expect(hint).toBe('tomorrow · at 10:00 · !low · #home');
  });

  it('английский месяц — с заглавной', () => {
    setLang('en');
    expect(describeParsed(parseQuickTask('buy milk dec 31'))).toBe('December 31');
    expect(describeParsed(parseQuickTask('trip from sep 28 to oct 3'))).toMatch(/^September/);
  });

  it('нечего показать — null', () => {
    expect(describeParsed(parseQuickTask('просто текст'))).toBeNull();
  });

  it('период показывается диапазоном', () => {
    const hint = describeParsed(parseQuickTask('отпуск с 10 по 25 сентября'));
    expect(hint).toBe('10–25\u00A0сентября');
  });
});
