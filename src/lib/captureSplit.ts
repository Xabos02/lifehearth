import { t } from './i18n';
import { parseQuickTask, type ParsedTask } from './nlDate';
import { isoWeekday, todayKey } from './dates';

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
 *  «10 шт.» и «0,5 л.» — сокращения, а «!!» отдельным словом — важность. */
const PLAIN = (row: string) =>
  row.length <= 60 &&
  !/[.!?:]$|https?:|\+?\d[\d ()-]{8,}/.test(row.replace(/\s!{1,3}$/, '').replace(/(\d\s?\p{L}{1,4})\.$/u, '$1'));
/** Подпись перед сроком: «Дата: 15 января», «Время приёма: 10:00», «Начало в 19:00». */
const LABEL =
  /^(?:(?:дата|время|date|time)(?:\s\p{L}+){1,2}\s?:|(?:дата|время|когда|начало|срок|date|time|when|starts?)\s?[:—–-]?)\s(?=\S)/iu;

const lines = (text: string) => text.split(/\r\n?|[\n\u2028\u2029]/);

/** Строки, из которых могут выйти дела. */
export const captureRows = (text: string): string[] =>
  lines(text).map((l) => l.trim()).filter((l) => !BLANK.test(l));

/** Знаки, которые мешают разбору срока: в конце строки («Собираемся завтра.»,
 *  «Завтра:») и двоеточие после дня («Пн: зал в 19»). «!!» отдельным словом —
 *  важность, её не трогаем. */
const bare = (row: string) =>
  row
    .replace(MARK, '')
    .replace(/([^\s.!…:,;])[.!…:,;]+$/, '$1')
    .replace(/^([^:]{2,20}):(?=\s)/, (all, day: string) => (onlyDue(day) ? day : all));

/** Слова строки без меток, важности и знаков по краям. */
const words = (s: string) =>
  s
    .split(/\s+/)
    .filter((w) => !/^[#!]/.test(w))
    .map((w) => w.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, ''))
    .filter(Boolean);

interface Row extends ParsedTask {
  said: string;
  /** Назван только час: «сегодня» у него — от разбора, а не из текста. */
  hourOnly: boolean;
}

/** Что останется от строки без срока и подписи к нему; '' — в ней только срок. Само
 *  название этого не скажет: оно равно строке и когда вырезано всё («Завтра»), и
 *  когда вырезать не вышло («Зал вт, чт»). Поэтому дописываем слово и ищем его. */
const rest = (row: string) => parseQuickTask(`${row.replace(LABEL, '')} щщ`).title.slice(0, -2).trim().toLowerCase();

const parse = (row: string): Row => {
  const text = row.replace(MARK, '') || row;
  const line = bare(row);
  const clean = parseQuickTask(line);
  const p = clean.dueDate ? clean : parseQuickTask(text);
  if (!p.dueDate) return { ...p, said: '', hourOnly: false };
  // Срок — слова, которых по порядку нет в названии. Вся строка — срок
  // («Завтра»): тогда он остаётся и названием.
  const all = p.title === line && !rest(line);
  const title = all ? [] : words(p.title.toLowerCase());
  let k = 0;
  const said = words(text).filter((w) => !(title[k] === w.toLowerCase() && ++k));
  return {
    ...p,
    // «Дата: 15 января» — не «Дата:». «Среда — врач»: день вырезан, тире осталось.
    title: `${p.title} щщ`.replace(LABEL, '') === 'щщ' ? line : p.title.replace(/^[-–—]\s+(?=\S)/, ''),
    said: said.join(' '),
    // Допишем день — и он встанет на место, остальное не изменится.
    hourOnly:
      p.dueTime !== null && p.dueDate === todayKey() && !p.recurrence && rest(line) === rest(`${line} ${t('Завтра')}`),
  };
};

/** Срок строки, в которой кроме него ничего нет: «Завтра», «пятница 19:00»,
 *  «Дела на завтра», «Время: 10:00». */
function onlyDue(row: string): ParsedTask | null {
  const line = row.replace(LABEL, '');
  const p = parseQuickTask(line);
  if (!p.dueDate) return null;
  if (/^(?:дела|задачи|план|расписание|список(?: дел)?|tasks|plan|schedule|to-?do(?: list)?|things to do)$/i.test(p.title)) return p;
  if (p.title === line) return rest(line) ? null : p;
  // «Вторник, 12 января»: разбор взял одно из двух, а верно число — день недели
  // сам по себе значит ближайший следующий.
  const other = onlyDue(p.title);
  return other && (/\d/.test(p.title) ? other : p);
}

const dueOf = ({ dueDate, startDate, dueTime, recurrence }: Due): Due => ({ dueDate, startDate, dueTime, recurrence });

/** Срок по частям: «15 января», а «10:00» — соседней строкой. Чего нет в a — из b. */
function join<T extends Row>(a: T, b: Row): T {
  if (!b.dueDate) return a;
  if (!a.dueDate) return { ...a, ...dueOf(b), hourOnly: b.hourOnly };
  if (a.hourOnly && !b.hourOnly) return { ...a, ...dueOf(b), dueTime: a.dueTime, hourOnly: false };
  // «20 января», под ним «среда» — один день, и верно число: оно либо сегодня,
  // либо дальше ближайшей среды.
  const same = !a.hourOnly && !b.hourOnly && isoWeekday(a.dueDate) === isoWeekday(b.dueDate) && !a.startDate && !b.startDate;
  const day = same && [a.dueDate, b.dueDate].sort()[a.dueDate === todayKey() || b.dueDate === todayKey() ? 0 : 1];
  // Час периоду («с 20 по 25») не подходит: он не про последний день.
  return { ...a, dueDate: day || a.dueDate, dueTime: a.dueTime ?? ((same || b.hourOnly) && !a.startDate ? b.dueTime : null) };
}

/** Над пунктами — дело со сроком («Врач завтра в 10»), а пункты — подробности к
 *  нему: не заголовок, иначе само дело молча не создалось бы. */
const deedAbove = (rows: string[]): boolean =>
  !rows[0].endsWith(':') && !MARK.test(rows[0]) && parse(rows[0]).dueDate !== null && onlyDue(bare(rows[0])) === null;

/** Заголовки: первая строка — «Купить:», «Завтра» или без значка над пунктами;
 *  ниже — строки с двоеточием, а в плане по дням и следующие дни. Пункт с
 *  двоеточием среди пунктов — дело: «- Оплатить счёт:». */
export function headings(rows: string[]): boolean[] {
  const colon = (i: number) => rows[i].endsWith(':') && !(MARK.test(rows[i]) && MARK.test(rows[i + 1]));
  const first =
    rows.length > 1 &&
    (colon(0) ||
      onlyDue(bare(rows[0])) !== null ||
      (rows.length > 2 && !MARK.test(rows[0]) && rows.slice(1).every((r) => MARK.test(r)) && !deedAbove(rows)));
  return rows.map((row, i) =>
    i === 0 ? first : i < rows.length - 1 && (colon(i) || (first && onlyDue(bare(row)) !== null)),
  );
}

/** Похоже ли на список: все строки со значками или все короткие. Срок отдельной
 *  строкой под названием или с подписью («Время: 10:00») — это одна встреча, а не
 *  несколько дел. */
export function looksLikeList(text: string): boolean {
  const rows = captureRows(text);
  if (rows.length > 1 && MARK.test(rows[1]) && deedAbove(rows)) return false;
  const heads = headings(rows);
  const body = rows.filter((_, i) => !heads[i]);
  // Под днём («Завтра:») и одна строка — дело: названия «Завтра» никто не ждёт.
  const day = heads[0] && onlyDue(bare(rows[0])) !== null;
  if (body.length <= (day ? 0 : 1)) return false;
  if (body.length > 1 && rows.some((r) => LABEL.test(bare(r)) && onlyDue(bare(r)))) return false;
  const dated = () => body.some((r) => onlyDue(bare(r)) !== null);
  return body.every((r) => MARK.test(r)) ? day || MARK.test(rows[0]) || !dated() : body.every(PLAIN) && !dated();
}

/** Весь текст — одно дело. Срок — из первой строки, иначе первый найденный ниже;
 *  недостающий день или час — из строк, где кроме срока ничего нет. */
export function captureOne(text: string): CaptureItem {
  const all = lines(text.trim());
  const at = Math.max(0, all.findIndex((l) => !BLANK.test(l)));
  const first = parse(all[at].trim());
  let from = first;
  for (const row of all.slice(at + 1)) {
    if (from.dueDate) break;
    from = parse(row.trim());
  }
  for (const row of all.slice(at + 1)) {
    if (!from.dueDate || (from.dueTime && !from.hourOnly)) break;
    if (row.length > 60 || BLANK.test(row) || !onlyDue(bare(row.trim()))) continue;
    const part = parse(row.trim());
    const both = join(from, part);
    if (both.dueDate === from.dueDate && both.dueTime === from.dueTime && both.hourOnly === from.hourOnly) continue;
    from = { ...both, said: `${from.said} ${part.said}` };
  }
  return {
    ...first,
    ...dueOf(from),
    said: from.said,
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
  let head: Row | null = null;
  return rows.map((row, i) => {
    const own = parse(row);
    const item = { ...own, row, notes: '', heading: heads[i] };
    if (heads[i]) {
      const next: Row = { ...own, ...dueOf(onlyDue(bare(row)) ?? own) };
      // Соседние заголовки — об одном («15 января», «10:00»), а час без дня — о дне выше.
      head = head && (heads[i - 1] || next.hourOnly) ? join(next, head) : next;
      return { ...item, ...dueOf(head) };
    }
    return head && (!own.dueDate || own.hourOnly) ? join(item, head) : item;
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

/** Та же строка, в которой что-то исправили: цела хотя бы половина прежней — по
 *  краям или, если правок несколько, по парам соседних букв. */
function akin(was: string, now: string): boolean {
  const [a, b] = [was.replace(MARK, ''), now.replace(MARK, '')];
  const [i, j] = ends<string>(a, b);
  if (i + j >= a.length / 2) return true;
  const pairs = Array.from({ length: a.length - 1 }, (_, k) => a.slice(k, k + 2));
  return pairs.length > 0 && pairs.filter((x) => b.includes(x)).length >= pairs.length / 2;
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
    if (!mark || !akin(mark.row, row)) return null;
    // Дописали — помним её длиннее: иначе «с почты» в конце после «Срочно» в
    // начале уже не узнать.
    return row.length > mark.row.length ? { ...mark, row } : mark;
  });
  if (!same) return null;
  const kept = all.map((x) => x.mark);
  return [...kept.slice(0, i), ...middle, ...kept.slice(a.length - j)];
}
