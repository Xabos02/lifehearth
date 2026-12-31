import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureMany, captureOne, captureRows, looksLikeList } from './captureSplit';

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

  it('одна строка разбирается как быстрый ввод: важность и метки на месте, заметок нет', () => {
    const one = captureOne('- завтра в 10 позвонить в сервис !! #дом');
    expect(one).toMatchObject({ title: 'позвонить в сервис', notes: '', priority: 2, tags: ['дом'] });
  });

  it('переносы Windows и пустые строки сверху названия не портят', () => {
    expect(captureOne('\r\n\r\nЗаявка\r\nАнтенна\t2 шт')).toMatchObject({ title: 'Заявка', notes: 'Антенна\t2 шт' });
  });

  it('из одних черточек дело тоже получается: текст не пропадает', () => {
    expect(captureOne('---').title).toBe('---');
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
  });

  it('одинаковые строки различимы, ключ не зависит от соседей', () => {
    const [a, b, c] = captureMany('молоко\nмолоко\nхлеб').map((x) => x.key);
    expect(new Set([a, b, c]).size).toBe(3);
    expect(captureMany('сыр\nмолоко\nхлеб').map((x) => x.key).slice(1)).toEqual([a, c]);
  });

  it('заголовок списка — не дело: «Купить:» и строка без значка над пронумерованными', () => {
    const heads = (s: string) => captureMany(s).filter((x) => x.heading).map((x) => x.title);
    expect(heads('Купить:\nмолоко\nхлеб')).toEqual(['Купить:']);
    expect(heads('Покупки\n- молоко\n- хлеб')).toEqual(['Покупки']);
    expect(heads(LIST)).toEqual([]);
    expect(heads('молоко\nхлеб\nсыр')).toEqual([]);
  });
});

describe('похоже ли на список', () => {
  it.each([
    [LIST],
    ['молоко\nхлеб\nсыр'],
    ['Купить:\nмолоко\nхлеб'],
    ['Покупки\n1. молоко\n2. хлеб'],
    ['1. Очень длинный пункт, в котором подробно расписано, что именно и в каком порядке сделать.\n2. Второй пункт.'],
  ])('да: %s', (text) => expect(looksLikeList(text)).toBe(true));

  it.each([
    ['Позвонить в сервис'],
    [LETTER],
    ['Статья о балконах\nhttps://example.com/balkon'],
    ['Мастер\n+7 900 000-00-00'],
    ['Привет! Как дела?\nЗавтра встречаемся.'],
    [''],
  ])('нет: %s', (text) => expect(looksLikeList(text)).toBe(false));
});
