import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { noteLink, splitNoteLink, withNoteLink } from './noteLink';

beforeAll(() => vi.stubGlobal('location', { origin: 'https://app.example' }));
afterAll(() => vi.unstubAllGlobals());

const ID = '0f9d8c7b-1111-4222-8333-444455556666';

describe('ссылка на заметку в тексте дела', () => {
  it('прежняя версия видит обычный текст, новая — текст без ссылки и саму ссылку', () => {
    const link = noteLink(ID, 'Ремонт «на даче»');
    expect(link.text).toBe(`Из заметки «Ремонт «на даче»» https://app.example/notes/${ID}`);
    const notes = withNoteLink('Взять рулетку', link);
    expect(notes).toBe(`Взять рулетку\n\n${link.text}`);
    expect(splitNoteLink(notes)).toEqual({ text: 'Взять рулетку', link });
  });

  it('без своего текста остаётся одна ссылка; длинное название укорочено', () => {
    const link = noteLink(ID, '🙂'.repeat(200));
    expect(link.title).toBe('🙂'.repeat(80));
    expect(splitNoteLink(withNoteLink('', link))).toEqual({ text: '', link });
  });

  it('дописали вокруг на прежней версии, переехали на другой адрес — ссылка узнаётся, текст цел', () => {
    const notes = `Взять рулетку\n\nFrom note «Ремонт» https://old.example/app/notes/${ID}\nи карандаш`;
    const { text, link } = splitNoteLink(notes);
    expect(text).toBe('Взять рулетку\n\nи карандаш');
    expect(link).toMatchObject({ id: ID, title: 'Ремонт' });
    // Сохранили — ссылка та же и одна.
    expect(withNoteLink(text, link)).toBe(`${text}\n\n${link!.text}`);
    expect(withNoteLink(notes, link)).toBe(`${text}\n\n${link!.text}`);
  });

  it('вторая такая строка — из другого дела — остаётся текстом', () => {
    const own = noteLink(ID, 'Ремонт');
    const other = noteLink(ID.replace('0f', '1f'), 'Дача').text;
    const notes = withNoteLink(`Сверить\n${other}`, own);
    expect(notes).toBe(`Сверить\n${other}\n\n${own.text}`);
    expect(splitNoteLink(notes)).toEqual({ text: `Сверить\n${other}`, link: own });
  });

  it('отступ вложенного списка в первой строке цел', () => {
    expect(withNoteLink('  - кран\n  - лампа\n', noteLink(ID, 'Дом'))).toMatch(/^ {2}- кран\n {2}- лампа\n\nИз/);
  });

  it('обычный текст не трогаем', () => {
    const recipe = 'Из заметки «Рецепт» https://blog.example/notes/borsch';
    for (const notes of ['', 'Из заметки «Ремонт»', 'https://app.example/notes/1', recipe, '  с отступом\n']) {
      expect(splitNoteLink(notes)).toEqual({ text: notes, link: null });
    }
    expect(withNoteLink('текст', null)).toBe('текст');
  });
});
