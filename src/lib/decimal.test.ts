import { afterEach, describe, expect, it } from 'vitest';
import { parseDecimal, parseHours, parseHoursMinutes, splitHours } from './decimal';
import { setLang } from './i18n';

afterEach(() => setLang('ru'));

describe('число из текстового поля', () => {
  it('запятая и точка — дробь, пробелы не мешают, пустое — не число', () => {
    expect(parseDecimal('299,90')).toBe(299.9);
    expect(parseDecimal('42.2')).toBe(42.2);
    expect(parseDecimal('55 000')).toBe(55000);
    expect(parseDecimal('1,500')).toBe(1.5);
    expect(parseDecimal(' ')).toBeNaN();
  });

  it('запятая делит тысячи: в английском — «1,500», в любом языке — «1,500.50» и «1,000,000»', () => {
    expect(parseDecimal('1,500.50')).toBe(1500.5);
    expect(parseDecimal('1,000,000')).toBe(1000000);
    setLang('en');
    expect(parseDecimal('1,500')).toBe(1500);
    expect(parseDecimal('29,990')).toBe(29990);
    expect(parseDecimal('299,90')).toBe(299.9);
    expect(parseDecimal('0,500')).toBe(0.5);
  });

  it('единица рядом с числом не мешает, два числа в одно не слипаются', () => {
    const ok: [string, number][] = [
      ['340 стр', 340], ['340 стр.', 340], ['299,90 ₽', 299.9], ['299,90 руб.', 299.9], ['1 500 руб.', 1500], ['1,5 ч.', 1.5], ['$5', 5], ['5.', 5], ['.5', 0.5],
    ];
    for (const [raw, n] of ok) expect(parseDecimal(raw), raw).toBe(n);
    // Раньше лишние знаки выбрасывались на вводе: «1:30» становилось 130.
    for (const raw of ['1:30', '2-3', '10–12', '340 из 500', '2ч 30м', 'стр', '1.2.3']) expect(parseDecimal(raw), raw).toBeNaN();
  });

  it('минус, «тысячи» словом и «1e5» — не прочитано: иначе запишется не то число', () => {
    for (const raw of ['-5', '- 340 стр', '−5', '– 340', '50 тыс', '50 тыс. руб.', '10к', '10 к шагов', '10k', '50 т.р.', '1,5 млн', '2 миллиона', '1e5', '1e999', '.']) {
      expect(parseDecimal(raw), raw).toBeNaN();
    }
    // Похожие единицы числу не мешают.
    const ok: [string, number][] = [['5 кг', 5], ['10 км', 10], ['5 миль', 5], ['250 мл', 250], ['5 трен.', 5], ['3 книги', 3], ['5 miles', 5]];
    for (const [raw, n] of ok) expect(parseDecimal(raw), raw).toBe(n);
  });

  it('часы — ещё и временем: «1:30» — полтора', () => {
    expect(parseHours('1:30')).toBe(1.5);
    expect(parseHours('1,5')).toBe(1.5);
    expect(parseHours('2 ч')).toBe(2);
    for (const raw of ['1:', '1:3', '1:75', '1:30:10', '']) expect(parseHours(raw), raw).toBeNaN();
  });
});

// На цифровой клавиатуре iPhone двоеточия нет, и «7:30» одним полем не
// набрать: сон вводится двумя полями, часами и минутами (telo-9).
describe('часы и минуты двумя полями', () => {
  it('7 ч 30 мин = 7,5; пустое поле рядом с заполненным — ноль', () => {
    expect(parseHoursMinutes('7', '30')).toBe(7.5);
    expect(parseHoursMinutes('7', '')).toBe(7);
    expect(parseHoursMinutes('', '45')).toBe(0.75);
    expect(parseHoursMinutes('07', '05')).toBeCloseTo(7 + 5 / 60, 10);
  });

  it('пусто, 60 минут и не цифры — не число', () => {
    for (const [h, m] of [['', ''], ['7', '60'], ['7', '75'], ['7', '3:'], ['123', ''], ['7:', ''], [':30', ''], ['7:75', ''], ['7:30', '15'], ['7,5', '30']]) {
      expect(parseHoursMinutes(h, m), `${h} ч ${m} мин`).toBeNaN();
    }
  });

  it('на компьютере пишут и одним полем: две цифры после знака — минуты, одна — дробь', () => {
    for (const h of ['7:30', '7.30', '7,30', '7,5', '7.5']) expect(parseHoursMinutes(h, ''), h).toBe(7.5);
  });

  it('любая минута переживает запись с двумя знаками после запятой', () => {
    for (let m = 0; m < 60; m++) {
      const stored = Number(parseHoursMinutes('7', String(m)).toFixed(2));
      expect(splitHours(stored), `7 ч ${m} мин`).toEqual([7, m]);
    }
  });

  it('округляется вся длительность: 6,995 ч — 7 ч 0 мин, а не 6 ч 60 мин', () => {
    expect(splitHours(6.995)).toEqual([7, 0]);
  });
});
