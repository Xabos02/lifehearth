import { t } from './i18n';

// Дело помнит, из какой заметки вышло, — строкой в своих заметках, а не полем:
//   Из заметки «Ремонт» https://…/notes/<id>
// Прежняя версия видит обычный текст и не теряет его при правке, копия и обмен
// ничего нового не узнают, а повтор уносит ссылку вместе с заметками дела. Здесь
// строку из текста убирают: человеку её показывает ряд в форме дела.

export interface NoteLink {
  id: string;
  /** Как заметка называлась, когда из неё сделали дело. */
  title: string;
  /** Строка целиком — в том виде, в каком лежит в деле. */
  text: string;
}

/** Адрес сайта и язык могли смениться — узнаём по виду строки и номеру записи. */
const LINK = /(?:Из заметки|From note) «([^\n]*)» https?:\/\/\S*\/notes\/([0-9a-f]{8}-[0-9a-f-]{27})/g;

export function noteLink(id: string, title: string): NoteLink {
  const short = [...title].slice(0, 80).join('');
  const url = new URL(`${import.meta.env.BASE_URL}notes/${id}`, location.origin).href;
  return { id, title: short, text: `${t('Из заметки')} «${short}» ${url}` };
}

/** Заметки дела без ссылки и сама ссылка. Строк несколько (вставили из другого
 *  дела) — своя последняя, остальные остаются текстом. */
export function splitNoteLink(notes: string): { text: string; link: NoteLink | null } {
  const m = [...notes.matchAll(LINK)].at(-1);
  if (!m) return { text: notes, link: null };
  const before = notes.slice(0, m.index).trimEnd();
  const after = notes.slice(m.index + m[0].length).trimStart();
  return {
    text: [before, after].filter(Boolean).join('\n\n'),
    link: { id: m[2], title: m[1], text: m[0] },
  };
}

/** Заметки дела со ссылкой в конце — в таком виде они ложатся в базу. */
export function withNoteLink(text: string, link: NoteLink | null): string {
  if (!link) return text;
  const was = splitNoteLink(text);
  // Отступ первой строки цел: у вложенного списка он значит уровень.
  return [(was.link?.id === link.id ? was.text : text).trimEnd(), link.text].filter(Boolean).join('\n\n');
}
