import { describe, expect, it } from 'vitest';
import { findMatches, matchLevel, matchRanges, searchDoc, searchQuery, searchText, snippet } from './searchText';

describe('поиск: что считается одним и тем же', () => {
  const found = (text: string, query: string) => searchText(text).includes(searchQuery(query));

  it('«ё» и «е» — одна буква, регистр не важен', () => {
    expect(found('Свёкла и ёлка', 'свекла')).toBe(true);
    expect(found('Свекла', 'СВЁКЛА')).toBe(true);
    expect(found('Свёкла', 'морковь')).toBe(false);
  });

  it('неразрывный пробел и лишние пробелы запроса — обычный пробел', () => {
    expect(found('Джаммеры\u00A0800', 'джаммеры 800')).toBe(true);
    expect(found('Джаммеры 800', '  джаммеры   800 ')).toBe(true);
  });

  it('длину строки не меняет: по месту совпадения режут исходный текст', () => {
    const text = 'Ёлка\u00A0и\nсвёкла';
    expect(searchText(text)).toHaveLength(text.length);
  });
});

describe('поиск прощает порядок слов, окончание и одну опечатку', () => {
  const level = (text: string, query: string) => matchLevel(searchDoc(text), searchQuery(query));
  const exact = (text: string, query: string) => findMatches([text], searchDoc, searchQuery(query)).exact.length > 0;
  const similar = (text: string, query: string) => findMatches([text], searchDoc, searchQuery(query)).similar.length > 0;

  it('слова в любом порядке — точное совпадение, целая фраза выше', () => {
    expect(exact('Оплатить интернет', 'интернет оплатить')).toBe(true);
    expect(exact('Интернет в офисе оплатить до пятницы', 'оплатить, интернет')).toBe(true);
    expect(level('Оплатить интернет', 'оплатить интернет')).toBeGreaterThan(
      level('Интернет на даче оплатить', 'оплатить интернет'),
    );
  });

  it('должно найтись каждое слово', () => {
    expect(level('Оплатить интернет', 'интернет дача')).toBe(0);
    expect(level('Оплатить интернет', 'цветок')).toBe(0);
  });

  it('кусок слова находится, как и раньше', () => {
    expect(exact('Автоколёса', 'колеса')).toBe(true);
    expect(exact('Оплатить интернет', 'нтерн')).toBe(true);
    expect(exact('Скидка 20% на C++', 'c++')).toBe(true);
    expect(level('Счёт в банке', 'c++')).toBe(0);
  });

  it('одна-две буквы среди слов ищутся с начала слова, а не внутри', () => {
    expect(exact('Оплатить интернет', 'интернет о')).toBe(true);
    expect(level('Интернет', 'интернет н')).toBe(0);
    expect(exact('Садовая, дом 5', 'дом 5')).toBe(true);
    expect(level('Садовая, дом 15', 'дом 5')).toBe(0);
  });

  it.each([
    ['цветок', 'Цветы'],
    ['цветок', 'Букет цветов'],
    ['цветы', 'Цветок маме'],
    ['цветов', 'Полить цветы'],
    ['зимняя резина', 'Зимние покрышки, резину проверить'],
    ['оплата', 'Оплатить свет'],
    ['записаться', 'Запись к врачу'],
    ['врача', 'Позвонить врачу'],
    ['подарки', 'Подарок сестре'],
    ['сумок', 'Сумка'],
    ['огурцы', 'Огурец'],
    ['окна', 'Мойка окон'],
    ['письма', 'Пять писем'],
    ['деньги', 'Снять денег'],
    ['чай', 'Пачка чая'],
    ['книгами', 'Книга'],
  ])('другое окончание: «%s» находит «%s» среди похожих', (query, text) => {
    expect(similar(text, query)).toBe(true);
  });

  it.each([
    ['интренет', 'Оплатить интернет'], // две соседние местами
    ['интренет', 'Оплата интернета'], // опечатка и окончание
    ['интренета', 'Оплатить интернет'],
    ['интерет', 'Оплатить интернет'], // пропущена
    ['интеррнет', 'Оплатить интернет'], // лишняя
    ['имтернет', 'Оплатить интернет'], // чужая
    ['бнтернет', 'Оплатить интернет'], // первая буква
  ])('одна опечатка: «%s» находит «%s» среди похожих', (query, text) => {
    expect(similar(text, query)).toBe(true);
  });

  it('две опечатки, короткие слова и числа с опечаткой не находят', () => {
    expect(level('Оплатить интернет', 'имтренет')).toBe(0);
    expect(level('Кот', 'код')).toBe(0);
    expect(level('Сыр', 'сор')).toBe(0);
    expect(level('Заказ 48151', 'заказ 48152')).toBe(0);
  });

  it('не принимает за одно слово те, что просто похоже начинаются', () => {
    expect(level('Маршрутка', 'марка')).toBe(0);
    expect(level('Молочный коктейль', 'молоко')).toBe(0);
    expect(level('Картошка', 'карта')).toBe(0);
    expect(level('Работник', 'работа')).toBe(0);
    expect(level('Столик', 'столб')).toBe(0);
    expect(level('Зайти по делам', 'пой')).toBe(0);
  });

  it('порядок: фраза, слова вразбивку, другое окончание, опечатка; при равных — прежний', () => {
    const texts = ['Оплотить интернет', 'Оплата интернета', 'Интернет оплатить', 'Оплатить интернет', 'Оплатить интернеты', 'Хлеб'];
    expect(findMatches(texts, searchDoc, 'оплатить интернет')).toEqual({
      exact: ['Оплатить интернет', 'Оплатить интернеты', 'Интернет оплатить'],
      similar: ['Оплата интернета', 'Оплотить интернет'],
    });
    expect(findMatches(texts, searchDoc, '')).toEqual({ exact: texts, similar: [] });
  });
});

describe('подсветка', () => {
  const marked = (text: string, query: string) =>
    matchRanges(text, searchQuery(query)).map(([from, to]) => text.slice(from, to));

  it('целая фраза — одним куском, слова вразбивку — каждое', () => {
    expect(marked('Оплатить интернет', 'оплатить интернет')).toEqual(['Оплатить интернет']);
    expect(marked('Оплатить интернет', 'интернет оплатить')).toEqual(['Оплатить', 'интернет']);
  });

  it('похожее слово — целиком', () => {
    expect(marked('Полить цветы', 'цветок')).toEqual(['цветы']);
    expect(marked('Оплата интернета', 'интренет')).toEqual(['интернета']);
  });

  it('две буквы запроса видны и внутри слова — как и находятся', () => {
    expect(marked('Автоколёса', 'ко')).toEqual(['ко']);
  });

  it('куски не накладываются', () => {
    expect(marked('Интернет', 'интер тернет')).toEqual(['Интернет']);
  });
});

describe('snippet', () => {
  const long = `${'слово '.repeat(40)}свёкла ${'слово '.repeat(40)}`.trim();

  it('показывает место совпадения, а не начало', () => {
    const out = snippet(long, searchQuery('свекла'), 20);
    expect(out).toContain('свёкла');
    expect(out.startsWith('…')).toBe(true);
    expect(out.endsWith('…')).toBe(true);
  });

  it('слова вразбивку и похожее слово тоже показывает', () => {
    expect(snippet(long, searchQuery('свекла слово'), 20)).toContain('свёкла');
    expect(snippet(long, searchQuery('свеклой'), 20)).toContain('свёкла');
  });

  it('совпадения нет или текст короткий — текст как есть', () => {
    expect(snippet(long, searchQuery('морковь'))).toBe(long);
    expect(snippet('Свёкла', searchQuery('свекла'))).toBe('Свёкла');
  });
});
