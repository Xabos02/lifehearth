import { afterEach, describe, expect, it } from 'vitest';
import { decimalChars, parseDecimal } from './decimal';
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

  it('буквы и знак рубля в поле не попадают', () => {
    expect(decimalChars('340 стр')).toBe('340 ');
    expect(decimalChars('299,90 ₽')).toBe('299,90 ');
  });
});
