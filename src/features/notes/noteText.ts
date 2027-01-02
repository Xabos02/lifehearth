// Заметка простым текстом: для «Поделиться» и для дела из строки.
//
// Наружу идёт то, что видно на экране: строки, пункты с номерами и отметками,
// зачёркнутое, адреса ссылок. innerText здесь не годится: номера, точки и галочки
// рисует CSS, и в нём их нет. Папка, закрепление и номера записей сюда не попадают.

import { dropOwnLinks } from '../../lib/share';
import { CHECKLIST_CLASS, DONE_ATTR } from './checklist';

interface Line {
  /** «- », «2. », «- [x] » — с отступом вложенного списка. */
  mark: string;
  text: string;
  /** Узлы, из которых вышла строка: по ним находим строку с курсором. */
  nodes: Node[];
}

/** Край зачёркнутого, пока строка собирается: набранные человеком «~~» — его текст. */
const CUT = '\uE000';
const BLOCKS = new Set(['DIV', 'P', 'H1', 'H2', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'IMG']);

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
  if (!href || dropOwnLinks(href) !== href || plainUrl(a.textContent ?? '') === plainUrl(href)) return '';
  // Половина слова жирная — со страницы приходят две ссылки подряд на одно и то же.
  if (a.nextSibling instanceof HTMLAnchorElement && a.nextSibling.getAttribute('href') === href) return '';
  return ` (${href.replace(/^(?:mailto|tel):/i, '')})`;
}

/** Строки заметки; part — только выделенное: отметки и номера те же, что на экране. */
function noteLines(root: Node, part?: Range): Line[] {
  const out: Line[] = [];
  const numbers = new Map<Element, number>();
  let cur: Line = { mark: '', text: '', nodes: [] };
  let taken = 0; // сколько кусков текста и фото вошло: край выделения сам ссылку не берёт
  const end = () => {
    // Складываемые пробелы — как на экране; неразрывные держат отступ, их не трогаем.
    const text = dropOwnLinks(cur.text)
      .replace(/[ \t\n\r\f]+/g, ' ')
      .replace(/^ | $/g, '')
      .replace(new RegExp(`${CUT}( ?)${CUT}`, 'g'), '$1')
      .replaceAll(CUT, '~~')
      .replace(/\u00A0/g, ' ')
      .trimEnd();
    if (text || !cur.mark) out.push({ ...cur, text }); // пустой пункт — не строка
    cur = { mark: text ? '' : cur.mark, text: '', nodes: [] };
  };
  const markOf = (li: Element): string => {
    const list = li.parentElement;
    let depth = -1;
    for (let up: Element | null | undefined = list; up; up = up.parentElement?.closest('ul, ol')) depth += 1;
    const indent = '  '.repeat(Math.max(0, depth));
    if (list?.classList.contains(CHECKLIST_CLASS)) return `${indent}- [${li.getAttribute(DONE_ATTR) === '1' ? 'x' : ' '}] `;
    if (!(list instanceof HTMLOListElement)) return `${indent}- `;
    const n = numbers.get(list) ?? list.start;
    numbers.set(list, n + 1);
    return `${indent}${n}. `;
  };
  const walk = (node: Node) => {
    if (node instanceof Text) {
      if (part && !part.intersectsNode(node)) return;
      const from = node === part?.startContainer ? part.startOffset : 0;
      const to = node === part?.endContainer ? part.endOffset : undefined;
      const text = node.data.slice(from, to);
      if (/[^ \t\n\r\f]/.test(text)) {
        cur.nodes.push(node);
        taken += 1;
      }
      if (cur.nodes.length) cur.text += node.parentElement?.closest('s, strike') ? text.replace(/\S(?:[^]*\S)?/, `${CUT}$&${CUT}`) : text;
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.tagName === 'BR') {
      if (part && !part.intersectsNode(node)) return;
      cur.nodes.push(node);
      end();
      return;
    }
    if (node.tagName === 'IMG' && (!part || part.intersectsNode(node))) taken += 1;
    const block = BLOCKS.has(node.tagName);
    const before = taken;
    if (block && cur.nodes.length) end();
    if (node.tagName === 'LI') cur.mark = markOf(node);
    node.childNodes.forEach(walk);
    if (node.tagName === 'A' && taken > before) {
      const url = hiddenUrl(node);
      // Ссылка кончилась переносом или состоит из фото: её строка уже закрыта.
      const alone = url && !cur.nodes.length;
      cur.text += url;
      if (alone) {
        cur.nodes.push(node);
        end();
      }
    }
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
  if (!at || !root.contains(at.commonAncestorContainer)) return title;
  const selected = at.collapsed ? '' : join(noteLines(root, at));
  if (selected) return selected;
  const { startContainer: box, startOffset: i } = at;
  const node = box instanceof Element ? (box.childNodes[i] ?? box.lastChild ?? box) : box;
  const line =
    lines.find((l) => l.nodes.some((n) => node.contains(n))) ??
    // Пробел между словами сам строки не держит — берём ту, что перед ним.
    (node instanceof Text ? lines.findLast((l) => l.nodes[0].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) : undefined);
  return line?.text || title;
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
    photos: [...root.querySelectorAll('img')]
      // Точка 1×1 — заглушка со страницы вместо снимка: на экране её не видно.
      .filter((img) => !(img.complete && img.naturalWidth === 1))
      .map((img) => ({ id: img.dataset.photo, src: img.getAttribute('src') ?? '' })),
    picked: pickedText(root, lines, at),
  };
}
