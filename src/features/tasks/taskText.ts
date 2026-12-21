import type { Task } from '../../db/types';

/** Текст задачи для буфера обмена: название, заметки и чек-лист целиком.
 *
 *  Галочки — разметкой Markdown («- [x]»), а не «☑»: владелец отдаёт текст
 *  ассистенту, тот читает её как список дел, и в мессенджере она понятна.
 *  Срока, проекта, меток и вложений нет: просили именно текст. Пустая часть
 *  выпадает вместе со своим отступом. */
export function taskText({ title, notes, checklist }: Pick<Task, 'title' | 'notes' | 'checklist'>): string {
  const items = checklist
    .filter((i) => i.text.trim())
    .map((i) => `- [${i.done ? 'x' : ' '}] ${i.text.trim()}`)
    .join('\n');
  return [title, notes, items]
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n\n');
}
