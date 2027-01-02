import { describe, expect, it } from 'vitest';
import { taskText } from './taskText';

const item = (text: string, done = false) => ({ id: text, text, done });

describe('taskText — что попадает в буфер по иконке строки', () => {
  it('название, заметки с переносами и чек-лист; отмеченное отличается', () => {
    expect(
      taskText({
        title: 'Починить вход',
        notes: 'Шаг один\n\nШаг два\n  с отступом',
        checklist: [item('Найти причину', true), item('Написать тест')],
      }),
    ).toBe('Починить вход\n\nШаг один\n\nШаг два\n  с отступом\n\n- [x] Найти причину\n- [ ] Написать тест');
  });

  it('пустые части не оставляют пустых строк', () => {
    expect(taskText({ title: 'Хлеб', notes: '', checklist: [] })).toBe('Хлеб');
    expect(taskText({ title: 'Хлеб', notes: ' \n ', checklist: [item(' ')] })).toBe('Хлеб');
    expect(taskText({ title: 'Хлеб', notes: '', checklist: [item('Батон')] })).toBe('Хлеб\n\n- [ ] Батон');
    expect(taskText({ title: 'Хлеб', notes: 'Свежий\n', checklist: [] })).toBe('Хлеб\n\nСвежий');
  });

  it('ссылка на свою заметку в копию не попадает', () => {
    const notes = 'Свежий\n\nИз заметки «Покупки» https://app.example/notes/0f9d8c7b-1111-4222-8333-444455556666';
    expect(taskText({ title: 'Хлеб', notes, checklist: [] })).toBe('Хлеб\n\nСвежий');
  });

  it('длинный текст не обрезается', () => {
    const notes = Array.from({ length: 2000 }, (_, i) => `Строка ${i}`).join('\n');
    expect(taskText({ title: 'Т', notes, checklist: [] })).toBe(`Т\n\n${notes}`);
  });
});
