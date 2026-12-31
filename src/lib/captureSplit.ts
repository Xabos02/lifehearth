import { parseQuickTask, type ParsedTask } from './nlDate';

// Разбор текста «Захвата»: одно дело (первая строка — название, остальное — в
// заметки) или по делу на строку. Срок каждой строки — тот же разбор, что у
// быстрого ввода (nlDate.ts).

/** Срок дела — то, что в «Захвате» можно поправить до сохранения. */
export type Due = Pick<ParsedTask, 'dueDate' | 'startDate' | 'dueTime' | 'recurrence'>;

export interface CaptureItem extends ParsedTask {
  /** К чему привязаны правки человека: к тексту строки, а не к её номеру —
   *  строку вставили выше, и правка осталась бы у чужой. */
  key: string;
  /** Слова срока, вырезанные из названия. Другие слова — в тексте написали
   *  другой день, и поправленный раньше срок уже не про него. Не сама дата:
   *  «завтра» и «через 30 минут» сдвигаются, пока экран открыт. */
  said: string;
  notes: string;
  /** Заголовок списка («Купить:») — сам по себе не дело. */
  heading: boolean;
}

// Значок или номер в начале строки. Дефису, звёздочке и номеру нужен пробел:
// «-5 градусов», «2.5 кг», «10.01 приём» — не пункты. «1.Молоко» без пробела —
// пункт: так набирают с телефона. Подряд бывает два: «- [ ] Молоко». WhatsApp
// ставит после значка невидимый U+2060, U+FE0E и U+FE0F — вид значка.
const MARK =
  /^(?:(?:[-–—⁃‣*+]|\[[ xXхХ]?\]|\p{L}\))\s+|[•·▪◦●○■□⬜☐☑☒✓✔✅][\uFE0E\uFE0F]?[\s\u2060]*|\d\uFE0F?\u20E3\s*|\d{1,3}[.)](?:\s+|(?=\p{L})))+/u;
/** Черта между частями текста, пустой пункт, невидимые знаки: делать нечего. */
const BLANK = /^(?:[\s\-–—⁃‣*+=_.…•·▪◦●○■□⬜☐☑☒✓✔✅[\]\u2060]|\u200B|\u200C|\u200D|\uFE0E|\uFE0F)*$/;
/** Короткая строка без точки в конце, ссылки и телефона — пункт, а не фраза.
 *  «10 шт.» и «0,5 л.» — сокращения, а не конец фразы. */
const PLAIN = (row: string) =>
  row.length <= 60 && !/[.!?:]$|https?:|\+?\d[\d ()-]{8,}/.test(row.replace(/(\d\s?\p{L}{1,4})\.$/u, '$1'));

const lines = (text: string) => text.split(/\r\n?|[\n\u2028\u2029]/);

/** Строки, из которых могут выйти дела. */
export const captureRows = (text: string): string[] =>
  lines(text).map((l) => l.trim()).filter((l) => !BLANK.test(l));

const parse = (row: string): ParsedTask & { said: string } => {
  const text = row.replace(MARK, '') || row;
  const p = parseQuickTask(text);
  if (!p.dueDate) return { ...p, said: '' };
  // Срок — то, что между началом и концом, общими у строки и названия. Вся
  // строка — срок («Завтра»): тогда он остаётся и названием.
  const words = text.split(/\s+/);
  const title = p.title === text ? [] : p.title.split(/\s+/);
  const [from, tail] = ends(words, title, (a, b) => a.toLowerCase() === b.toLowerCase());
  const said = words.slice(from, words.length - tail).filter((w) => !/^[#!]/.test(w));
  return { ...p, said: said.join(' ') };
};

/** Сколько у двух рядов общего в начале и в конце. */
function ends<T>(a: ArrayLike<T>, b: ArrayLike<T>, same = (x: T, y: T) => x === y): [number, number] {
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len && same(a[i], b[i])) i++;
  let j = 0;
  while (j < len - i && same(a[a.length - 1 - j], b[b.length - 1 - j])) j++;
  return [i, j];
}

/** Строка только из срока: «Завтра:», «пятница 19:00». */
const onlyDue = (row: string): boolean => {
  const p = parseQuickTask(row.replace(/:$/, ''));
  return p.dueDate !== null && p.title === row.replace(/:$/, '');
};

/** Первая строка — заголовок: «Купить:», «Завтра» или строка без значка над пунктами. */
const headed = (rows: string[]): boolean =>
  rows.length > 2 &&
  (rows[0].endsWith(':') || onlyDue(rows[0]) || (!MARK.test(rows[0]) && rows.slice(1).every((r) => MARK.test(r))));

/** Похоже ли на список: все строки со значками или все короткие. Срок отдельной
 *  строкой среди коротких — это одна встреча, а не несколько дел. */
export function looksLikeList(text: string): boolean {
  const rows = captureRows(text);
  const body = headed(rows) ? rows.slice(1) : rows;
  return body.length > 1 && (body.every((r) => MARK.test(r)) || (body.every(PLAIN) && !body.some(onlyDue)));
}

/** Весь текст — одно дело. Срок — из первой строки, иначе первый найденный ниже. */
export function captureOne(text: string): CaptureItem {
  const all = lines(text);
  const at = Math.max(0, all.findIndex((l) => !BLANK.test(l)));
  const first = parse(all[at].trim());
  const below = first.dueDate ? [] : all.slice(at + 1).map((l) => l.trim());
  let from = first;
  for (const row of below) {
    const p = parse(row.replace(/[.!…]+$/, '')); // «Собираемся завтра.»
    if (!p.dueDate) continue;
    from = p;
    break;
  }
  const { dueDate, startDate, dueTime, recurrence, said } = from;
  return {
    ...first,
    ...{ dueDate, startDate, dueTime, recurrence, said },
    key: '=',
    // Отступ первой строки цел: у вложенного списка он значит уровень.
    notes: all.slice(at + 1).join('\n').replace(/^\s*\n|\s+$/g, ''),
    heading: false,
  };
}

/** Ключи строк: сама строка и который раз она встретилась. */
function rowKeys(text: string): string[] {
  const seen = new Map<string, number>();
  return captureRows(text).map((row) => {
    const n = (seen.get(row) ?? 0) + 1;
    seen.set(row, n);
    return `${n} ${row}`;
  });
}
const rowOf = (key: string) => key.slice(key.indexOf(' ') + 1);

/** По делу на строку. Срок из заголовка («Завтра:») достаётся строкам, у
 *  которых своего дня нет: сам заголовок — не дело, и день пропал бы молча. */
export function captureMany(text: string): CaptureItem[] {
  const keys = rowKeys(text);
  const rows = keys.map(rowOf);
  const head = headed(rows) ? parse(rows[0].replace(/:$/, '')).said : '';
  return keys.map((key, i) => {
    const own = parse(rows[i]);
    // День заголовка дописан к строке: «врач в 10» под «Завтра:» — завтра в 10.
    // Остался в названии — у строки уже есть свой.
    const both = head && i > 0 ? parse(`${rows[i]} ${head}`) : own;
    return { ...(both.title === own.title ? both : own), key, notes: '', heading: i === 0 && headed(rows) };
  });
}

/** Та же строка, в которой что-то исправили: цела хотя бы половина прежней. */
function akin(was: string, now: string): boolean {
  const [i, j] = ends<string>(was, now);
  return i + j >= was.length / 2;
}

/** Текст изменили — куда переехали правки человека: прежний ключ → новый у
 *  исправленных строк. null — от прежнего текста ничего не осталось. */
export function follow(was: string, now: string): Record<string, string> | null {
  const before = rowKeys(was);
  const after = rowKeys(now);
  const [old, fresh] = [new Set(before), new Set(after)];
  const added = after.filter((k) => !old.has(k));
  const moved: Record<string, string> = {};
  for (const key of before) {
    if (fresh.has(key)) continue;
    const at = added.findIndex((k) => akin(rowOf(key), rowOf(k)));
    if (at >= 0) moved[key] = added.splice(at, 1)[0];
  }
  return Object.keys(moved).length > 0 || before.some((k) => fresh.has(k)) ? moved : null;
}
