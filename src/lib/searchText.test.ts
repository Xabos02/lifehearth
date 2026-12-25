import { describe, expect, it } from 'vitest';
import { searchQuery, searchText, snippet } from './searchText';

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

describe('snippet', () => {
  const long = `${'слово '.repeat(40)}свёкла ${'слово '.repeat(40)}`.trim();

  it('показывает место совпадения, а не начало', () => {
    const out = snippet(long, searchQuery('свекла'), 20);
    expect(out).toContain('свёкла');
    expect(out.startsWith('…')).toBe(true);
    expect(out.endsWith('…')).toBe(true);
  });

  it('совпадения нет или текст короткий — текст как есть', () => {
    expect(snippet(long, searchQuery('морковь'))).toBe(long);
    expect(snippet('Свёкла', searchQuery('свекла'))).toBe('Свёкла');
  });
});
