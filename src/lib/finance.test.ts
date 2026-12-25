import { afterEach, describe, expect, it } from 'vitest';
import type { ExpenseItem } from '../db/types';
import { financeSummary, formatRub, wrapRub } from './finance';
import { setLang } from './i18n';
import { goalSaved } from './savings';

function item(p: Partial<ExpenseItem>): ExpenseItem {
  return {
    id: 'e', createdAt: '', updatedAt: '', deletedAt: null,
    title: '', amount: 1000, kind: 'expense', category: '', recurrence: 'monthly',
    dayOfMonth: null, notes: '', active: true, sortOrder: 0,
    ...p,
  };
}

describe('разбивка трат по категориям', () => {
  it('разовая трата не даёт строку «Прочее — 0 ₽»', () => {
    // Разовая в месячную нагрузку не входит — её вклад в месяц 0 ₽. Строку в
    // разбивке она при этом получала, и без категории карточка показывала
    // пустое «Прочее — 0 ₽» с нулевой полосой.
    const s = financeSummary([
      item({ id: 'a', category: 'Жильё', amount: 45000 }),
      item({ id: 'b', category: '', recurrence: 'oneoff', amount: 3000 }),
      item({ id: 'c', category: 'Еда', recurrence: 'oneoff', amount: 700 }),
    ]);
    expect(s.byCategory).toEqual([{ category: 'Жильё', amount: 45000 }]);
    expect(s.expense).toBe(45000);
  });
});

describe('сумма на экране', () => {
  afterEach(() => setLang('ru'));
  const rub = (n: number) => formatRub(n).replace(/[\u00A0\u202F]/g, ' ');

  it('копейки видны, когда они есть; целая сумма — без «,00»', () => {
    expect(rub(5000.5)).toBe('5 000,50 ₽');
    expect(rub(0.07)).toBe('0,07 ₽');
    expect(rub(-1200.25)).toBe('-1 200,25 ₽');
    expect(rub(5000)).toBe('5 000 ₽');
    setLang('en');
    expect(rub(5000.5)).toBe('5,000.50 ₽');
  });

  it('в узкой колонке переносится по разрядам, ₽ не отрывается от копеек', () => {
    expect(wrapRub(1200350.5)).toBe('1 200 350,50\u00A0₽');
    setLang('en');
    expect(wrapRub(1200350.5)).toBe('1,\u200B200,\u200B350.50\u00A0₽');
  });

  it('хвост двоичной дроби — не копейки', () => {
    expect(rub(0.1 + 0.2)).toBe('0,30 ₽');
    expect(rub(1000.3 - 500.1 - 0.2)).toBe('500 ₽');
  });

  it('недельная и годовая в пересчёте на месяц — до рубля, как и раньше', () => {
    // 1000 ₽ в неделю — это 4333,33… в месяц: копеек в такой сумме никто не
    // вводил, их дало деление.
    expect(rub((1000 * 52) / 12)).toBe('4 333 ₽');
    expect(rub(10000 / 12)).toBe('833 ₽');
  });

  it('почти ноль — «0 ₽», а не «-0 ₽»', () => {
    expect(rub(4333 - (1000 * 52) / 12)).toBe('0 ₽');
    expect(rub(-0)).toBe('0 ₽');
  });
});

describe('категория по-английски', () => {
  afterEach(() => setLang('ru'));

  it('предложенная чипом, набранная словом и пустая — одна строка на подпись', () => {
    setLang('en');
    const s = financeSummary([
      item({ id: 'a', category: 'Жильё', amount: 100 }),
      item({ id: 'b', category: 'Housing', amount: 50 }),
      item({ id: 'c', category: '', amount: 20 }),
      item({ id: 'd', category: 'Прочее', amount: 10 }),
    ]);
    expect(s.byCategory).toEqual([
      { category: 'Housing', amount: 150 },
      { category: 'Other', amount: 30 },
    ]);
  });
});

describe('накоплено', () => {
  it('остаток копилки — ровно до копейки: его можно снять целиком', () => {
    const d = (amount: number) => ({ goalId: 'g', amount }) as never;
    expect(goalSaved('g', [d(1000.3), d(-500.1)])).toBe(500.2);
  });
});
