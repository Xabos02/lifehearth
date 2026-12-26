import { afterEach, describe, expect, it } from 'vitest';
import { parseDecimal, parseHours } from './decimal';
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
