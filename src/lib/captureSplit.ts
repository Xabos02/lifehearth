import { t } from './i18n';
import { parseQuickTask, type ParsedTask } from './nlDate';

// Разбор текста «Захвата»: одно дело (первая строка — название, остальное — в
// заметки) или по делу на строку. Срок каждой строки — тот же разбор, что у
// быстрого ввода (nlDate.ts).

/** Срок дела — то, что в «Захвате» можно поправить до сохранения. */
export type Due = Pick<ParsedTask, 'dueDate' | 'startDate' | 'dueTime' | 'recurrence'>;

export interface CaptureItem extends ParsedTask {
  /** Строка, из которой вышло дело. */
  row: string;
  /** Слова срока, вырезанные из названия. Другие слова — в тексте написали
   *  другой день, и поправленный раньше срок уже не про него. Не сама дата:
   *  «завтра» и «через 30 минут» сдвигаются, пока экран открыт. */
  said: string;
  notes: string;
  /** Заголовок списка («Купить:») — сам по себе не дело. */
  heading: boolean;
}

/** Что человек поправил у дела до сохранения. */
export interface Mark {
  /** Строка и слова срока, какими они были при правке. */
  row: string;
  said: string;
  due?: Partial<Due>;
  /** Галочка; нет — её не касались. */
  on?: boolean;
}

// Значок или номер в начале строки. Перед цифрой дефису и номеру нужен пробел:
// «-5 градусов», «2.5 кг», «10.01 приём» — не пункты. «-Молоко» и «1.Молоко» —
// пункты: так набирают с телефона. Подряд бывает два: «- [ ] Молоко». WhatsApp
// ставит после значка невидимый U+2060, U+FE0E и U+FE0F — вид значка.
const MARK =
  /^(?:(?:[-–—⁃‣*+]|\[[ xXхХ]?\]|\p{L}\))[\s\u2060]+|[-–—⁃](?=\p{L})|[•·▪◦●○■□⬜☐☑☒✓✔✅][\uFE0E\uFE0F]?[\s\u2060]*|\d\uFE0F?\u20E3\s*|\d{1,3}[.)](?:[\s\u2060]+|(?=\p{L})))+/u;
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

/** Знаки в конце мешают разбору: «Собираемся завтра.», «Завтра:». «!!» отдельным
 *  словом — важность, её не трогаем. */
const bare = (row: string) => row.replace(MARK, '').replace(/([^\s.!…:])[.!…:]+$/, '$1');

const parse = (row: string): ParsedTask & { said: string } => {
  const text = row.replace(MARK, '') || row;
  const clean = parseQuickTask(bare(row));
  const p = clean.dueDate ? clean : parseQuickTask(text);
  if (!p.dueDate) return { ...p, said: '' };
  // Срок — слова, которых по порядку нет в названии. Вся строка — срок
  // («Завтра»): тогда он остаётся и названием.
  const title = p.title === bare(row) ? [] : p.title.toLowerCase().split(/\s+/);
  let k = 0;
  const said = text.split(/\s+/).filter((w) => !(title[k] === w.toLowerCase() && ++k) && !/^[#!]/.test(w));
  return { ...p, said: said.join(' ') };
};

/** Срок строки, в которой кроме него ничего нет: «Завтра:», «пятница 19:00». */
function onlyDue(row: string): ParsedTask | null {
  const p = parseQuickTask(row);
  if (!p.dueDate) return null;
  if (p.title === row) return p;
  // «Среда, 20 января»: разбор взял одно из двух, верно то, что дальше.
  const rest = onlyDue(p.title);
  return rest && (rest.dueDate! > p.dueDate ? rest : p);
}

/** Заголовки: первая строка — «Купить:», «Завтра» или без значка над пунктами;
 *  ниже — строки с двоеточием, а в плане по дням и следующие дни. */
function headings(rows: string[]): boolean[] {
  const first =
    rows.length > 2 &&
    (rows[0].endsWith(':') ||
      onlyDue(bare(rows[0])) !== null ||
      (!MARK.test(rows[0]) && rows.slice(1).every((r) => MARK.test(r))));
  return rows.map((row, i) =>
    i === 0 ? first : i < rows.length - 1 && (row.endsWith(':') || (first && onlyDue(bare(row)) !== null)),
  );
}

/** Похоже ли на список: все строки со значками или все короткие. Срок отдельной
 *  строкой среди коротких — это одна встреча, а не несколько дел. */
export function looksLikeList(text: string): boolean {
  const rows = captureRows(text);
  const heads = headings(rows);
  const body = rows.filter((_, i) => !heads[i]);
  return (
    body.length > 1 &&
    (body.every((r) => MARK.test(r)) || (body.every(PLAIN) && !body.some((r) => onlyDue(bare(r)) !== null)))
  );
}

/** Весь текст — одно дело. Срок — из первой строки, иначе первый найденный ниже. */
export function captureOne(text: string): CaptureItem {
  const all = lines(text.trim());
  const at = Math.max(0, all.findIndex((l) => !BLANK.test(l)));
  const first = parse(all[at].trim());
  let from = first;
  for (const row of all.slice(at + 1)) {
    if (from.dueDate) break;
    from = parse(row.trim());
  }
  const { dueDate, startDate, dueTime, recurrence, said } = from;
  return {
    ...first,
    ...{ dueDate, startDate, dueTime, recurrence, said },
    row: all[at].trim(),
    // Отступ первой строки цел: у вложенного списка он значит уровень.
    notes: all.slice(at + 1).join('\n').replace(/^\s*\n|\s+$/g, ''),
    heading: false,
  };
}

/** По делу на строку. День из заголовка («Завтра:») достаётся строкам под ним,
 *  у которых своего нет: сам заголовок — не дело, и день пропал бы молча. */
export function captureMany(text: string): CaptureItem[] {
  const rows = captureRows(text);
  const heads = headings(rows);
  let head: ParsedTask | null = null;
  return rows.map((row, i) => {
    const own = parse(row);
    const item = { ...own, row, notes: '', heading: heads[i] };
    if (heads[i]) head = onlyDue(bare(row)) ?? own;
    if (heads[i] || !head?.dueDate) return item;
    const { dueDate, startDate, dueTime, recurrence } = head;
    if (!own.dueDate) return { ...item, dueDate, startDate, dueTime, recurrence };
    // Назван только час: допишем день — и он встанет на место, название не изменится.
    const hourOnly = own.dueTime && !own.recurrence && parse(`${bare(row)} ${t('Завтра')}`).title === own.title;
    return hourOnly ? { ...item, dueDate, startDate, recurrence } : item;
  });
}

/** Сколько у двух рядов общего в начале и в конце. */
function ends<T>(a: ArrayLike<T>, b: ArrayLike<T>): [number, number] {
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len && a[i] === b[i]) i++;
  let j = 0;
  while (j < len - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return [i, j];
}

/** Та же строка, в которой что-то исправили: цела хотя бы половина прежней. */
function akin(was: string, now: string): boolean {
  const [a, b] = [was.replace(MARK, ''), now.replace(MARK, '')];
  const [i, j] = ends<string>(a, b);
  return i + j >= a.length / 2;
}

/** Текст изменили — правки человека переходят к тем же строкам: нетронутые
 *  остаются на месте, у изменённых ищем похожую. Стёрли больше половины строки —
 *  это уже другое дело. null — от прежнего текста ничего не осталось. */
export function follow(was: string, now: string, marks: (Mark | null)[]): (Mark | null)[] | null {
  const a = captureRows(was);
  const b = captureRows(now);
  const [i, j] = ends(a, b);
  const all = a.map((row, k) => ({ row, mark: marks[k] ?? null }));
  const left = all.slice(i, a.length - j);
  const next = new Set(b.slice(i, b.length - j));
  let same = i + j > 0;
  const middle = b.slice(i, b.length - j).map((row) => {
    let at = left.findIndex((x) => x.row === row);
    if (at < 0) at = left.findIndex((x) => !next.has(x.row) && akin(x.row, row));
    if (at < 0) return null;
    same = true;
    const [{ mark }] = left.splice(at, 1);
    return mark && akin(mark.row, row) ? mark : null;
  });
  if (!same) return null;
  const kept = all.map((x) => x.mark);
  return [...kept.slice(0, i), ...middle, ...kept.slice(a.length - j)];
}
