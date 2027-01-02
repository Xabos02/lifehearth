import { getLang, t } from './i18n';
import { parseQuickTask, WEEKDAYS, WEEKDAYS_BY, WEEKDAYS_EN, type ParsedTask } from './nlDate';
import { addDaysKey, isoWeekday, todayKey } from './dates';
import { LETTER, speechSplit, type Piece } from './speechSplit';

// Разбор текста «Захвата»: одно дело (первая строка — название, остальное — в
// заметки) или по делу на строку; наговорённая строка делится на дела сама
// (speechSplit.ts). Срок каждой строки — тот же разбор, что у быстрого ввода
// (nlDate.ts).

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
export const MARK =
  /^(?:(?:[-–—⁃‣*+]|\[[ xXхХ]?\]|\p{L}\))[\s\u2060]+|[-–—⁃](?=\p{L})|[•·▪◦●○■□⬜☐☑☒✓✔✅][\uFE0E\uFE0F]?[\s\u2060]*|\d\uFE0F?\u20E3\s*|\d{1,3}[.)](?:[\s\u2060]+|(?=\p{L})))+/u;
/** Черта между частями текста, пустой пункт, невидимые знаки: делать нечего. */
const BLANK = /^(?:[\s\-–—⁃‣*+=_.…•·▪◦●○■□⬜☐☑☒✓✔✅[\]\u2060]|\u200B|\u200C|\u200D|\uFE0E|\uFE0F)*$/;
/** Короткая строка без точки в конце, ссылки и телефона — пункт, а не фраза.
 *  «10 шт.» и «0,5 л.» — сокращения, а «!!» отдельным словом — важность. */
const PLAIN = (row: string) =>
  row.length <= 60 &&
  !/[.!?:]$|https?:|\+?\d[\d ()-]{8,}/.test(row.replace(/\s!{1,3}$/, '').replace(/(\d\s?\p{L}{1,4})\.$/u, '$1'));
/** Подпись перед сроком: «Дата: 15 января», «Время приёма: 10:00», «Начало в 19:00».
 *  Слова — только эти: «Дата рождения мамы: 20 января» — дело, а не подпись.
 *  «Date» и «Start» — ещё и дела («Date tomorrow»), им нужен знак или час. */
const LABEL =
  /^(?:(?:дата|время)\s(?:и\sвремя|при[её]ма|визита|посещения|записи|встречи|собрания|начала|проведения|мероприятия|события|доставки|заезда|вылета|отправления)\s?:|(?:date\sand|start)\s(?:time|date)\s?:|(?:дата|время|когда|начало|when|starts)\s?[:—–-]?|(?:срок|дедлайн|date|time|start|deadline)\s?[:—–-]|(?:time|start)(?=\s\d))\s(?=\S)/i;
const WEEKDAY = new RegExp(`^(?:${[WEEKDAYS, WEEKDAYS_BY, WEEKDAYS_EN].flatMap(Object.keys).join('|')})$`, 'i');

/** Значок перед сроком: «📅 15 января», «🕐 12:00». */
const CLOCK = /^[\u{1F4C5}\u{1F4C6}\u{1F5D3}\u{1F550}-\u{1F567}\u{23F0}-\u{23F2}\u{231A}]\uFE0F?\s*(?=\S)/u;

const lines = (text: string) => text.split(/\r\n?|[\n\u2028\u2029]/);

/** Непустые строки текста. */
export const captureLines = (text: string): string[] =>
  lines(text).map((l) => l.trim()).filter((l) => !BLANK.test(l));

// За одно нажатие одну и ту же строку делят шесть раз — помним последние.
const known = new Map<string, Piece[] | null>();
function spokenDeeds(row: string): Piece[] | null {
  const key = `${getLang()} ${todayKey()} ${row}`;
  if (!known.has(key)) {
    const pieces = MARK.test(row) || row.endsWith(':') ? null : speechSplit(row);
    if (known.size > 50) known.clear();
    known.set(key, pieces?.some((p) => onlyDue(bare(p.row))) ? null : pieces); // срок без дела — делили не там
  }
  return known.get(key)!;
}

/** Строки будущих дел; spoken — кусок наговорённой строки line. Строка со значком — уже
 *  пункт, с двоеточием — заголовок. Каждая делится сама по себе: допишут текст
 *  ниже — дела выше те же. */
const split = (text: string): (Piece & { spoken: boolean; line: string })[] =>
  captureLines(text).flatMap((line) => {
    const pieces = spokenDeeds(line);
    return (pieces ?? [{ row: line, lead: '' }]).map((p) => ({ ...p, spoken: pieces !== null, line }));
  });

/** Строки, из которых могут выйти дела. */
export const captureRows = (text: string): string[] => split(text).map((x) => x.row);

/** Знаки, которые мешают разбору срока: в конце строки («Собираемся завтра.»,
 *  «Завтра:») и двоеточие после дня («Пн: зал в 19»). «!!» отдельным словом —
 *  важность, её не трогаем. */
const bare = (row: string) =>
  row
    .replace(MARK, '')
    .replace(/([^\s.!…:,;])[.!…:,;]+$/, '$1')
    .replace(CLOCK, (icon, _, all: string) => (onlyDue(all.slice(icon.length)) ? '' : icon))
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
 *  когда вырезать не вышло («Зал вт, чт»). Поэтому дописываем слово и ищем его.
 *  Дни недели — тоже срок: из «вт, чт» разбор берёт один, а оба оставляет. */
const left = (row: string, probe: string) =>
  parseQuickTask(row.replace(LABEL, '') + probe)
    .title.slice(0, -2)
    .toLowerCase()
    .split(/[\s\p{P}]+/u)
    .filter((w) => w && !WEEKDAY.test(w) && !/^(?:и|или|во?|по|and|or|on)$/.test(w))
    .join(' ');
/** «Врач, к 10» разбор понимает перед запятой, а «вечером» — без неё. */
const PROBES = [' щщ', ', щщ'];
const isDue = (row: string) => PROBES.some((p) => !left(row, p));

const parse = (row: string): Row => {
  const text = row.replace(MARK, '') || row;
  const line = bare(row);
  const clean = parseQuickTask(line);
  const p = clean.dueDate ? clean : parseQuickTask(text);
  if (!p.dueDate) return { ...p, said: '', hourOnly: false };
  // Срок — слова, которых по порядку нет в названии. Вся строка — срок
  // («Завтра»): тогда он остаётся и названием.
  const all = p.title === line && isDue(line);
  const title = all ? [] : words(p.title.toLowerCase());
  let k = 0;
  // И дни, которые разбор оставил в названии («Зал вт, чт»): поменяют их — срок другой.
  const said = words(text).filter((w) => !(title[k] === w.toLowerCase() && ++k) || WEEKDAY.test(w));
  return {
    ...p,
    // «Дата: 15 января» — не «Дата:». «Среда — врач»: день вырезан, тире осталось.
    title: `${p.title} щщ`.replace(LABEL, '') === 'щщ' ? line : p.title.replace(/^[-–—]\s+(?=\S)/, ''),
    said: said.join(' '),
    hourOnly: onlyHour(line, p),
  };
};

/** Назван только час: допишем день — и он встанет на место, остальное не изменится. */
const onlyHour = (line: string, p: ParsedTask): boolean =>
  p.dueTime !== null &&
  p.dueDate === todayKey() &&
  !p.recurrence &&
  !/\b(?:tonight|this\s(?:morning|afternoon|evening))\b/i.test(line) &&
  PROBES.some((probe) => left(line, probe) === left(`${line} ${t('Завтра')}`, probe));

/** Срок строки, в которой кроме него ничего нет: «Завтра», «пятница 19:00»,
 *  «Дела на завтра», «Время: 10:00». */
export function onlyDue(row: string): ParsedTask | null {
  const line = row.replace(LABEL, '');
  const p = parseQuickTask(line);
  if (!p.dueDate) return null;
  if (/^(?:дела|задачи|план|расписание|список(?: дел)?|tasks|plan|schedule|to-?do(?: list)?|things to do)$/i.test(p.title)) return p;
  if (p.title === line) return isDue(line) ? p : null;
  // «Вторник, 12 января»: разбор взял одно из двух, а верно число — день недели
  // сам по себе значит ближайший следующий.
  // А «до 12:00» от «Завтра с 10:00 до 12:00» — не день и не час начала.
  const more = p.title.replace(/[()]/g, '');
  const other = onlyDue(more);
  if (!other || !/\d/.test(more) || onlyHour(more, other)) return other && p;
  const until = /(?:^|\s)(?:до|to|till|until)\s\d/i.test(more);
  return { ...other, dueTime: (until ? p.dueTime : other.dueTime) ?? p.dueTime ?? other.dueTime };
}

const dueOf = ({ dueDate, startDate, dueTime, recurrence }: Due): Due => ({ dueDate, startDate, dueTime, recurrence });

/** День назван только именем: «пятница», «в среду в 19». */
const byName = ({ said }: Row): boolean =>
  said.split(' ').some((w) => WEEKDAY.test(w)) && !/\d/.test(said.replace(/\d{1,2}(?::\d\d)?\s?[ap]m|\d{1,2}:\d\d|(?:^|\s)(?:в|at)\s\d{1,2}(?=\s|$)/gi, ''));

/** Срок по частям: «15 января», а «10:00» — соседней строкой. Чего нет в a — из b. */
function join<T extends Row>(a: T, b: Row): T {
  if (!b.dueDate) return a;
  if (!a.dueDate) return { ...a, ...dueOf(b), hourOnly: b.hourOnly };
  if (a.hourOnly && !b.hourOnly) return { ...a, ...dueOf(b), dueTime: a.dueTime, hourOnly: false };
  // «Пятница» и «22 января» — один день, и верно число: пятница сама по себе — ближайшая.
  const same =
    !b.hourOnly &&
    !a.startDate &&
    !b.startDate &&
    (a.dueDate === b.dueDate || (byName(a) !== byName(b) && isoWeekday(a.dueDate) === isoWeekday(b.dueDate)));
  return {
    ...a,
    dueDate: same && byName(a) ? b.dueDate : a.dueDate,
    // Час периоду («с 20 по 25») не подходит: он не про последний день.
    dueTime: a.dueTime ?? ((same || b.hourOnly) && !a.startDate ? b.dueTime : null),
  };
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
  const all = split(text);
  const rows = all.map((x) => x.row);
  if (rows.length > 1 && MARK.test(rows[1]) && deedAbove(rows)) return false;
  const heads = headings(rows);
  const body = rows.filter((_, i) => !heads[i]);
  // Под днём («Завтра:») и одна строка — дело: названия «Завтра» никто не ждёт.
  const day = heads[0] && onlyDue(bare(rows[0])) !== null;
  if (body.length <= (day ? 0 : 1)) return false;
  if (body.length > 1 && rows.some((r) => LABEL.test(bare(r)) && onlyDue(bare(r)))) return false;
  const dated = () => body.some((r) => onlyDue(bare(r)) !== null);
  if (body.every((r) => MARK.test(r))) return day || MARK.test(rows[0]) || !dated();
  // Наговорённое — дела любой длины, но не в чужом письме и не заметки под названием:
  // «Рецепт борща / Сварить бульон. Обжарить лук.».
  const letter = LETTER.test(text);
  const spoken = (line: string) => !letter && (all[0].spoken || day || !/[.!?](?:\s|$)/.test(line));
  return all.every((x, i) => heads[i] || (x.spoken ? spoken(x.line) || PLAIN(x.line) : PLAIN(x.row))) && !dated();
}

/** Весь текст — одно дело. Срок — из первой строки, иначе первый найденный ниже;
 *  недостающий день или час — из строк сразу под ним и подписанных («Время: 10:00»). */
export function captureOne(text: string): CaptureItem {
  const all = lines(text.trim());
  const at = Math.max(0, all.findIndex((l) => !BLANK.test(l)));
  const first = parse(all[at].trim());
  let from = first;
  let k = at + 1;
  // «Дата: 23 января» вернее срока, что назван выше мимоходом («Ответ ждём сегодня»).
  const tags = all.map((l, i) => i > at && LABEL.test(bare(l.trim())) && onlyDue(bare(l.trim())) && parse(l.trim()));
  if (!first.dueDate && tags.some((p) => p && !p.hourOnly)) k = tags.findIndex(Boolean);
  for (; !from.dueDate && k < all.length; k++) from = parse(all[k].trim());
  const alone = onlyDue(bare(all[k - 1].trim())) !== null;
  // Час в самом деле («Позвонить в 18:00»), а ниже — день с другим часом: это о другом.
  // Слова b идут в счёт, только когда она назвала день: дописали час — поправленный день цел.
  const add = (a: Row, b: Row): Row =>
    first.hourOnly && a.hourOnly && b.dueTime && b.dueTime !== a.dueTime
      ? a
      : { ...join(a, b), said: !b.hourOnly && (a.hourOnly || byName(a)) ? `${a.said} ${b.said}` : a.said };
  let near = true; // пока строки со сроком идут подряд
  // Подписанные ниже — вместе об одном: чужой «Дата: 25 января» — и «Время: 10:00» чужое.
  let below: Row | null = null;
  let tied = false; // строка сразу под подписанной
  for (const row of all.slice(k).map((l) => l.trim()).filter(Boolean)) {
    const label = LABEL.test(bare(row));
    const part: Row | null = row.length <= 60 && (near || label || tied) && onlyDue(bare(row)) ? parse(row) : null;
    // «Вечером» под «15 января» — его час, а под «Сдать отчёт завтра» — уже про другое.
    near &&= part !== null && (alone || (!label && (!part.hourOnly || /\d/.test(row))));
    tied = !near && part !== null && (label || tied);
    if (near) from = add(from, part!);
    else if (tied) below = below ? add(below, part!) : part;
  }
  if (below) from = add(from, below);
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

/** Вслух дела называют по порядку: «в девять планёрка, в шесть забрать сына» — в 18,
 *  «в семь вечера кино, в десять домой» — в 22, а «ночью проверить, утром написать» —
 *  уже завтра, если день не назван (free). До early утра дел не начинают. */
function inOrder(it: Row, prev: Pick<Due, 'dueDate' | 'dueTime'> & { title?: string }, free: boolean, early: string) {
  if (!it.dueTime || !prev.dueTime || it.dueDate !== prev.dueDate || it.dueTime >= prev.dueTime) return;
  if (/(?:^|\s)(?:до|перед|before)\s|^(?:встать|проснуться)(?:\s|$)/i.test(it.title)) return;
  // «Самолёт в 10, выехать в 7» — до него, а «врач в 10, в 7 быть дома» — уже вечер.
  const soon = parseInt(prev.dueTime) - parseInt(it.dueTime) < 3 || /самол|рейс|поезд|вылет|электрич/i.test(prev.title ?? '');
  if (soon && /^(?:быть|выехать|выйти)(?:\s|$)/i.test(it.title)) return;
  if (/утр|morning/i.test(it.said)) {
    if (free) it.dueDate = addDaysKey(it.dueDate!, 1);
    return;
  }
  const late = `${Number(it.dueTime.slice(0, 2)) + 12}${it.dueTime.slice(2)}`;
  if ((it.dueTime < early || (it.dueTime < '12' && late > prev.dueTime && prev.dueTime >= '18')) && !/ноч|\d:|am$/i.test(it.said)) it.dueTime = late;
}

/** По делу на строку. День из заголовка («Завтра:») достаётся строкам под ним,
 *  у которых своего нет: сам заголовок — не дело, и день пропал бы молча. */
export function captureMany(text: string): CaptureItem[] {
  const all = split(text);
  const rows = all.map((x) => x.row);
  const heads = headings(rows);
  let head: Row | null = null;
  const now = { dueDate: todayKey(), dueTime: new Date().toTimeString().slice(0, 5) };
  let last: Row | null = null;
  return all.map(({ row, lead, spoken }, i) => {
    const said = parse(row);
    const own = lead && (!said.dueDate || said.hourOnly) ? join(said, parse(lead)) : said;
    // «В половине девятого отвести сына», сказанное в девять, — утро, а «в шесть» — уже вечер.
    if (spoken) inOrder(own, last ?? now, last !== null && said.hourOnly, last || !said.hourOnly ? '09' : '08');
    if (own.dueTime) last = own;
    const item = { ...own, row, notes: '', heading: heads[i] };
    if (heads[i]) {
      const due = onlyDue(bare(row)) ?? own;
      const next: Row = { ...own, ...dueOf(due), hourOnly: own.hourOnly && due.dueDate === own.dueDate };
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

/** Та же строка, в которой что-то исправили: цела хотя бы половина прежней. */
function akin(was: string, now: string): boolean {
  const [a, b] = [was.replace(MARK, ''), now.replace(MARK, '')];
  const [i, j] = ends<string>(a, b);
  return i + j >= a.length / 2;
}

/** То же, когда исправили в нескольких местах: у строк общие две трети пар
 *  соседних букв. У опечатки пропадают две-три пары, у другого дела — почти все. */
function alike(was: string, now: string): boolean {
  const pairs = (s: string) => Array.from({ length: Math.max(0, s.length - 1) }, (_, k) => s.slice(k, k + 2));
  const [a, b] = [pairs(was.replace(MARK, '')), pairs(now.replace(MARK, ''))];
  const both = new Set(b);
  return a.length > 0 && a.filter((x) => both.has(x)).length >= (Math.max(a.length, b.length) * 2) / 3;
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
    // Две строки слились в одну — она та, от которой в ней больше.
    let most = -1;
    if (at < 0)
      left.forEach((x, k) => {
        const [head, tail] = ends<string>(x.row, row);
        if (head + tail <= most || next.has(x.row) || !(akin(x.row, row) || (x.mark && alike(x.row, row)))) return;
        most = head + tail;
        at = k;
      });
    if (at < 0) return null;
    same = true;
    const [{ row: old, mark }] = left.splice(at, 1);
    if (!mark || !(akin(mark.row, row) || alike(mark.row, row))) return null;
    // Дописали — помним её длиннее: иначе «с почты» в конце после «Срочно» в
    // начале уже не узнать. Не дописали, а слили с соседней — помним свою.
    const longer = row.length > Math.max(mark.row.length, old.length) && !left.some((x) => row.includes(x.row));
    return longer ? { ...mark, row } : mark;
  });
  if (!same) return null;
  const kept = all.map((x) => x.mark);
  return [...kept.slice(0, i), ...middle, ...kept.slice(a.length - j)];
}
