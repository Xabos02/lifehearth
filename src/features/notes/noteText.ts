// Заметка простым текстом: для «Поделиться» и для дела из строки.
//
// Наружу идёт то, что видно на экране: строки, пункты с номерами и отметками,
// адреса ссылок. innerText здесь не годится: номера, точки и галочки рисует CSS, и в
// нём их нет. Папка, закрепление и номера записей сюда не попадают.

import { CHECKLIST_CLASS, DONE_ATTR } from './checklist';

interface Line {
  /** «- », «2. », «- [x] » — с отступом вложенного списка. */
  mark: string;
  text: string;
  /** Узлы, из которых вышла строка: по ним находим строку с курсором. */
  nodes: Node[];
}

const BLOCKS = new Set(['DIV', 'P', 'H1', 'H2', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'IMG']);
const LISTS = 'ul, ol';

/** Адрес записи самого приложения: другому человеку он ничего не откроет. */
const own = (url: string): boolean =>
  url.includes(new URL(import.meta.env.BASE_URL, location.origin).href) && /[/#?=][0-9a-f]{8}-[0-9a-f-]{27}/i.test(url);

/** Адрес как его пишут: без протокола, пробелов и дефисов телефона, кириллица буквами. */
function plainUrl(url: string): string {
  const bare = url.trim().replace(/^(?:https?:\/\/|mailto:|tel:)/i, '').replace(/\/$/, '').replace(/[\s()-]/g, '');
  try {
    return decodeURI(bare).toLowerCase();
  } catch {
    return bare.toLowerCase();
  }
}

/** Адрес, которого не видно в самой ссылке, — в скобках после неё. */
function hiddenUrl(a: Element): string {
  const href = a.getAttribute('href');
  if (!href || own(href) || plainUrl(a.textContent ?? '') === plainUrl(href)) return '';
  return ` (${href.replace(/^(?:mailto|tel):/i, '')})`;
}

function markOf(li: Element): string {
  const list = li.parentElement;
  let depth = -1;
  for (let up: Element | null | undefined = list; up; up = up.parentElement?.closest(LISTS)) depth += 1;
  const indent = '  '.repeat(Math.max(0, depth));
  if (list?.classList.contains(CHECKLIST_CLASS)) return `${indent}- [${li.getAttribute(DONE_ATTR) === '1' ? 'x' : ' '}] `;
  if (!(list instanceof HTMLOListElement)) return `${indent}- `;
  return `${indent}${list.start + [...list.children].filter((x) => x.tagName === 'LI').indexOf(li)}. `;
}

function noteLines(root: Node): Line[] {
  const out: Line[] = [];
  let cur: Line = { mark: '', text: '', nodes: [] };
  const end = () => {
    // Складываемые пробелы — как на экране; неразрывные держат отступ, их не трогаем.
    const text = cur.text
      .replace(/[ \t\n\r\f]+/g, ' ')
      .replace(/^ | $/g, '')
      .replace(/\S+/g, (word) => (own(word) ? '' : word))
      .replace(/\u00A0/g, ' ')
      .trimEnd();
    if (text || !cur.mark) out.push({ ...cur, text }); // пустой пункт — не строка
    cur = { mark: '', text: '', nodes: [] };
  };
  const walk = (node: Node) => {
    if (node instanceof Text) {
      if (/[^ \t\n\r\f]/.test(node.data)) cur.nodes.push(node);
      if (cur.nodes.length) cur.text += node.data;
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.tagName === 'BR') {
      cur.nodes.push(node);
      end();
      return;
    }
    const block = BLOCKS.has(node.tagName);
    if (block && cur.nodes.length) end();
    if (node.tagName === 'LI') cur.mark = markOf(node);
    node.childNodes.forEach(walk);
    if (node.tagName === 'A') cur.text += hiddenUrl(node);
    if (block && cur.nodes.length) end();
    if (node.tagName === 'LI') cur.mark = '';
  };
  root.childNodes.forEach(walk);
  if (cur.nodes.length) end();
  return out;
}

const join = (lines: Line[]): string =>
  lines
    .map((l) => l.mark + l.text)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\s+$/g, '');

/** Что станет делом: выделенное, иначе строка с курсором, иначе заголовок. */
function pickedText(root: HTMLElement, lines: Line[], at: Range | null): string {
  const title = lines.find((l) => l.text)?.text ?? '';
  const common = at?.commonAncestorContainer;
  if (!at || !common || !root.contains(common)) return title;
  if (!at.collapsed) {
    let part: Node = at.cloneContents();
    // Пункты без своего списка потеряли бы номера и галочки.
    if (common instanceof Element && common.matches(LISTS)) {
      const list = common.cloneNode();
      list.appendChild(part);
      part = document.createDocumentFragment();
      part.appendChild(list);
    }
    const text = join(noteLines(part));
    if (text) return text;
  }
  const { startContainer: box, startOffset: i } = at;
  // Корень вместо строки — заметку за это время перерисовали, и прежнего места в ней нет.
  if (box === root) return title;
  const node = box instanceof Element ? (box.childNodes[i] ?? box.lastChild ?? box) : box;
  return lines.find((l) => l.nodes.some((n) => node.contains(n)))?.text || title;
}

export interface NoteOut {
  title: string;
  text: string;
  /** Фото по порядку: снимок из текста, а id — у тяжёлой заметки, где в тексте лишь превью. */
  photos: { id?: string; src: string }[];
  picked: string;
}

/** Снимок заметки в миг, когда открыли меню: дальше до нажатия ничего не ждём. */
export function readOut(root: HTMLElement, at: Range | null): NoteOut {
  const lines = noteLines(root);
  return {
    title: lines.find((l) => l.text)?.text ?? '',
    text: join(lines),
    photos: [...root.querySelectorAll('img')].map((img) => ({ id: img.dataset.photo, src: img.getAttribute('src') ?? '' })),
    picked: pickedText(root, lines, at),
  };
}
