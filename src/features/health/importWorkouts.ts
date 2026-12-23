import type { Workout, WorkoutType } from '../../db/types';
import { isDateKey, todayKey, toKey } from '../../lib/dates';
import { builtinKind } from './workouts';

// Импорт тренировок из CSV — то, что реально можно «подтянуть из других
// приложений» веб-приложению: Apple Health для него закрыт, Strava с 2026
// пускает к API только по платной подписке. Зато файл выгрузки есть у всех:
// Strava («activities.csv» из bulk export), Garmin Connect, Google Таблицы.
//
// Разбор терпимый: колонки ищутся по имени в нескольких написаниях, дата — в
// нескольких форматах, длительность — секундами, минутами или «ч:мм:сс».
// Строка, у которой не разобрались дата или длительность, пропускается и
// считается в skipped — молча выдумывать значения нельзя.

export interface ParsedWorkout {
  date: string;
  type: WorkoutType;
  /** Название вида, которого нет среди встроенных («Теннис»): type — custom. */
  customLabel?: string;
  minutes: number;
  /** Минуты этой строки, как их читала версия до 23.12.2026, если иначе. */
  wasMinutes?: number;
  distanceKm: number | null;
  note: string;
}

/** Что значит «1:30» в колонке длительности: часы:минуты или минуты:секунды. */
export type Clock = 'hm' | 'ms';

export interface ParseResult {
  rows: ParsedWorkout[];
  skipped: number;
  /** Файл читается двояко — строк нет, пока человек не выбрал Clock. `start` —
   *  колонка названа просто «Время»: в ней может стоять и время начала. */
  ask?: { column: string; sample: string; start: boolean };
}

/** Текст файла: UTF-8, а если байты в него не складываются — Windows-1251.
 *  В ней «CSV» сохраняет русский Excel, и чтение как UTF-8 превращало
 *  заголовки в «�» — колонки не находились, файл «без тренировок». */
export function decodeCsv(buf: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1251').decode(buf);
  }
}

/** Разбить CSV на строки и ячейки: кавычки, запятые внутри кавычек, ; как
 *  разделитель у русского Excel. */
export function splitCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const sep = detectSeparator(text);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
      continue;
    }
    // Кавычки открывают только ячейку: «5" shoes» в своей таблице иначе
    // уводил в кавычки весь хвост файла, и строки пропадали без следа.
    if (c === '"' && cell.trim() === '') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((x) => x.trim() !== '')) out.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) out.push(row);
  return out;
}

function detectSeparator(text: string): string {
  const head = text.split(/\r?\n/, 1)[0] ?? '';
  const commas = (head.match(/,/g) ?? []).length;
  const semis = (head.match(/;/g) ?? []).length;
  return semis > commas ? ';' : ',';
}

const COLUMNS: Record<'date' | 'type' | 'duration' | 'distance' | 'note', string[]> = {
  date: ['activity date', 'date', 'start time', 'дата', 'начало'],
  type: ['activity type', 'type', 'sport', 'вид', 'тип', 'activity name', 'название'],
  // «Time» — последним: рядом с «Duration» это время начала, и 19:30 уходило в
  // запись двадцатью минутами. Одно оно — длительность, как у Garmin.
  duration: ['moving time', 'elapsed time', 'duration', 'minutes', 'длительность', 'продолжительность', 'минуты', 'time', 'время'],
  distance: ['distance', 'дистанция', 'км', 'km'],
  note: ['activity name', 'name', 'title', 'заметка', 'описание', 'description'],
};

/** Колонка длительности до 23.12.2026: «Time» шло раньше «Duration». */
const OLD_DURATION = ['moving time', 'elapsed time', 'time', 'duration', 'minutes', 'длительность', 'минуты', 'время'];

function findColumn(header: string[], names: string[]): number {
  const norm = header.map((h) => h.trim().toLowerCase());
  for (const n of names) {
    const i = norm.indexOf(n);
    if (i >= 0) return i;
  }
  return -1;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  янв: 1, фев: 2, мар: 3, апр: 4, мая: 5, май: 5, июн: 6, июл: 7, авг: 8, сен: 9, окт: 10, ноя: 11, дек: 12,
};

// Отметка времени с поясом: '2026-09-10T22:30:00Z', '…+03:00'.
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** 'YYYY-MM-DD' из строки даты; null — не разобрано. */
export function parseDate(raw: string): string | null {
  const s = raw.trim();
  const key = dateKeyOf(s);
  // Дня, которого нет в календаре (31.02, «9/25/2026» месяцем вперёд), не
  // берём: запись с ним роняла «Спорт» и «Сегодня» — format бросает RangeError.
  if (!key || !isDateKey(key)) return null;
  // С поясом — это момент, а не день: 22:30Z — уже 01:30 следующего дня по
  // Москве. День берём местный, как у записей, отмеченных руками.
  return ZONED.test(s) ? toKey(new Date(s)) : key;
}

function dateKeyOf(s: string): string | null {
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); // ISO, с временем или без
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/); // 10.09.2026, 10/09/2026 (день первым)
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  m = s.match(/^([A-Za-zА-Яа-яё]+)\.? (\d{1,2}), (\d{4})/); // Sep 10, 2026, 6:02:11 PM (Strava)
  if (m) {
    const mon = MONTHS[m[1].toLowerCase().slice(0, 4)] ?? MONTHS[m[1].toLowerCase().slice(0, 3)];
    if (mon) return `${m[3]}-${pad(String(mon))}-${pad(m[2])}`;
  }
  m = s.match(/^(\d{1,2}) ([A-Za-zА-Яа-яё]+)\.? (\d{4})/); // 10 сен 2026
  if (m) {
    const mon = MONTHS[m[2].toLowerCase().slice(0, 3)];
    if (mon) return `${m[3]}-${pad(String(mon))}-${pad(m[1])}`;
  }
  return null;
}

/** Минуты из «5400» (секунды у Strava/Garmin), «1:30:00», «45:00», «45» (минуты),
 *  «45 мин». Число без единиц больше 300 считается секундами: тренировок дольше
 *  пяти часов не бывает, а Strava пишет ровно секунды. seconds — колонка, где
 *  голое число всегда секунды (у Strava): там и 240 — это 4 минуты. clock — как
 *  читать «1:30», решает вся колонка (clockOf); 'old' — как до 23.12.2026. */
export function parseDuration(raw: string, seconds = false, clock: Clock | 'old' = 'ms'): number | null {
  const s = raw.trim().toLowerCase().replace(',', '.');
  if (!s) return null;
  let m = s.match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  // Вписанное в Excel «45:30» выгружается как «45:30:00»: сутками не
  // тренируются, это те же минуты с секундами.
  if (m && +m[1] >= 24 && clock !== 'old') return Math.round(+m[1] + +m[2] / 60);
  if (m) return Math.round(+m[1] * 60 + +m[2] + +m[3] / 60);
  m = s.match(/^(\d{1,3}):(\d{2})$/);
  if (m) return clock === 'hm' ? +m[1] * 60 + +m[2] : Math.round(+m[1] + +m[2] / 60);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(мин|min|m)?$/);
  if (m) {
    const n = +m[1];
    if (m[2]) return Math.round(n);
    return seconds || n > 300 ? Math.round(n / 60) : Math.round(n);
  }
  m = s.match(/^(\d+(?:\.\d+)?)\s*(ч|h|hr|hours?)$/);
  if (m) return Math.round(+m[1] * 60);
  return null;
}

/** «1:30» — это 90 минут или полторы? Одна ячейка не скажет, говорит колонка:
 *  - минуты:секунды — рядом есть «1:05:30» (часы пишут отдельно) или первая
 *    часть больше 12: столько часов не тренируются;
 *  - часы:минуты — «0:45»: тренировок на 45 секунд не записывают;
 *  - темп у строк с километрами: два прочтения расходятся в 60 раз, и быстрее
 *    90 км/ч или медленнее 1,5 км/ч человек не бежит и не едет.
 *  Признаков нет или они спорят — null: спрашиваем, а не угадываем. В колонке
 *  «Время» (start) «19:30» бывает и временем начала, поэтому часы дня с пяти
 *  утра там ничего не доказывают. */
function clockOf(cells: { time: string[]; km: number | null }[], start: boolean): Clock | null {
  const signs = new Set<Clock>();
  for (const { time, km } of cells) {
    const h = +time[0];
    if (h >= 24) return 'ms';
    else if (time.length === 3) signs.add('ms');
    else if (h === 0) signs.add('hm');
    else if (start && h >= 5) continue;
    else {
      // Мин/км, если читать минутами и секундами.
      const pace = km ? (h + +time[1] / 60) / km : null;
      if (pace !== null && pace < 2 / 3) signs.add('hm');
      else if ((pace !== null && pace > 2) || h > 12) signs.add('ms');
    }
  }
  return signs.size === 1 ? [...signs][0] : null;
}

/** Километры из «5.2», «5,2», «5200» (метры у Strava-экспорта в новых
 *  колонках), «5.2 km». Больше 200 — метры. */
export function parseDistance(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(',', '.');
  if (!s) return null;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(км|km|m|м)?$/);
  if (!m) return null;
  const n = +m[1];
  if (m[2] === 'm' || m[2] === 'м') return Math.round(n / 10) / 100;
  return n > 200 ? Math.round(n / 10) / 100 : Math.round(n * 100) / 100;
}

const TYPE_WORDS: [WorkoutType, string[]][] = [
  ['run', ['run', 'бег', 'jog', 'пробежка', 'trail']],
  // hiking/biking — у Garmin: «hike»/«bike» в них подстрокой не входят.
  ['walk', ['walk', 'hike', 'hiking', 'ходьба', 'прогулка', 'поход']],
  ['bike', ['ride', 'bike', 'biking', 'cycl', 'вело']],
  ['swim', ['swim', 'плав']],
  ['boxing', ['box', 'бокс', 'kickbox', 'mma']],
  ['kettlebell', ['kettle', 'гир']],
  ['strength', ['weight', 'strength', 'сил', 'gym', 'crossfit', 'workout', 'тренировка', 'зал']],
  ['stretch', ['yoga', 'stretch', 'растяж', 'йог', 'pilates', 'пилатес']],
];

export function parseType(raw: string): WorkoutType {
  const s = raw.trim().toLowerCase();
  for (const [type, words] of TYPE_WORDS) {
    if (words.some((w) => s.includes(w))) return type;
  }
  return 'other';
}

/** Разобрать текст CSV в список тренировок. Первая строка — заголовок. `clock` —
 *  ответ человека на вопрос из `ask`. */
export function parseWorkoutsCsv(text: string, today: string = todayKey(), clock?: Clock): ParseResult {
  const table = splitCsv(text.replace(/^\uFEFF/, ''));
  if (table.length < 2) return { rows: [], skipped: 0 };
  const header = table[0];
  const ci = {
    date: findColumn(header, COLUMNS.date),
    type: findColumn(header, COLUMNS.type),
    duration: findColumn(header, COLUMNS.duration),
    distance: findColumn(header, COLUMNS.distance),
    note: findColumn(header, COLUMNS.note),
  };
  if (ci.date < 0 || ci.duration < 0) return { rows: [], skipped: table.length - 1 };
  const oldDuration = findColumn(header, OLD_DURATION);
  // Время Strava — всегда секунды: иначе короткая запись в 240 с читалась
  // как 240 минут, по порогу «больше 300 — секунды».
  const inSeconds = ['moving time', 'elapsed time'].includes(header[ci.duration].trim().toLowerCase());
  // Позже сегодня — нет, как и в форме (max=сегодня): неделя засчитывала
  // такую запись заранее, а после правки её было не сохранить.
  const dated = table.slice(1).flatMap((cells) => {
    const date = parseDate(cells[ci.date] ?? '');
    return date && date <= today ? [{ cells, date, km: ci.distance >= 0 ? parseDistance(cells[ci.distance] ?? '') : null }] : [];
  });
  // Начало уже стоит в дате («2026-12-01 07:10:00» у Garmin) — «Time» рядом с
  // ней длительность; полночь туда дописывает Excel, это не начало.
  const start =
    ['time', 'время'].includes(header[ci.duration].trim().toLowerCase()) &&
    !dated.some(({ cells }) => /\d,?[ T](?!0?0:00)\d{1,2}:\d{2}/.test(cells[ci.date]));
  const times = dated.flatMap(({ cells, km }) => {
    const raw = (cells[ci.duration] ?? '').trim();
    return /^\d{1,3}(:\d{2}){1,2}$/.test(raw) ? [{ raw, time: raw.split(':'), km }] : [];
  });
  const short = times.filter((x) => x.time.length === 2);
  // «19:30:00», «07:15:00» — время начала: по пять часов и больше каждый раз
  // не тренируются. Длительности в таком файле нет.
  if (start && times.length > 0 && short.length === 0 && times.every((x) => +x.time[0] >= 5 && +x.time[0] < 24)) return { rows: [], skipped: 0 };
  const read = clock ?? (short.length > 0 ? clockOf(times, start) : 'ms');
  if (!read) {
    // Пример — с минутами: «1:30» понятнее, чем «1:00».
    const { raw } = short.find((x) => x.time[1] !== '00') ?? short[0];
    return { rows: [], skipped: 0, ask: { column: header[ci.duration].trim(), sample: raw, start } };
  }
  // Вида в файле нет, есть название занятия («С Петей на корте») — это заметка.
  const byName = ci.type >= 0 && ['activity name', 'название'].includes(header[ci.type].trim().toLowerCase());
  const rows: ParsedWorkout[] = [];
  for (const { cells, date, km } of dated) {
    const minutes = parseDuration(cells[ci.duration] ?? '', inSeconds, read);
    if (minutes === null || minutes <= 0) continue;
    // Колонки Strava у обеих версий одни и те же — inSeconds годится и здесь.
    const was = parseDuration(cells[oldDuration] ?? '', inSeconds, 'old');
    const kind = ci.type >= 0 ? (cells[ci.type] ?? '').trim() : '';
    const type = parseType(kind);
    const unknown = type === 'other' && /\p{L}/u.test(kind) && !builtinKind(kind);
    rows.push({
      date,
      minutes,
      ...(was && was !== minutes ? { wasMinutes: was } : {}),
      distanceKm: km && km > 0 ? km : null,
      // Незнакомый вид («Теннис») — своим, как в форме (там же предел 40).
      ...(unknown && !byName ? { type: 'custom', customLabel: kind.slice(0, 40).trim() } : { type }),
      note: unknown && byName ? kind : ci.note >= 0 && ci.note !== ci.type ? (cells[ci.note] ?? '').trim() : '',
    });
  }
  return { rows, skipped: table.length - 1 - rows.length };
}

/** Метка ключа у записи из отменённого импорта (тост «Вернуть»). */
export const UNDONE = 'undone|';

type DupKey = Pick<Workout, 'date' | 'type' | 'minutes' | 'distanceKm'> & { customLabel?: string | null };
export const dupKey = (w: DupKey) =>
  `${w.date}|${w.customLabel ? `custom:${w.customLabel.toLowerCase()}` : w.type}|${w.minutes}|${w.distanceKm == null ? '' : Math.round(w.distanceKm)}`;

type Existing = DupKey & Pick<Workout, 'importKey'> & Partial<Pick<Workout, 'id' | 'source' | 'deletedAt'>>;

/** Импортированная запись помнит ключ своей строки файла: поправленные минуты
 *  по текущим полям уже не совпадали, и повтор файла возвращал исходную копию
 *  второй записью. Пачка, отменённая «Вернуть», — не «уже есть»: иначе тот же
 *  файл после отмены больше не импортировался. */
const knownKeys = (existing: Existing[]) =>
  new Set(existing.flatMap((w) => (w.importKey?.startsWith(UNDONE) ? [] : w.importKey ? [w.importKey, dupKey(w)] : [dupKey(w)])));

/** Ключ строки, как его писала версия до 23.12.2026: со своими минутами, а
 *  незнакомый вид — «Другим». */
const oldKey = (r: ParsedWorkout) =>
  dupKey({ ...r, minutes: r.wasMinutes ?? r.minutes, type: r.customLabel ? 'other' : r.type, customLabel: null });

/** Строка файла → запись, в которой её оставила прошлая версия с другими
 *  минутами. Только среди импортированных: у ручной пробежки на 20 минут со
 *  строкой «19:30» общего — одно совпадение. Одна запись — одной строке: две
 *  строки, прочитанные прежде одинаково, записывались один раз. */
function importedBefore<W extends Existing>(rows: ParsedWorkout[], existing: W[]): Map<ParsedWorkout, W> {
  const have = knownKeys(existing);
  const own = new Set(rows.map(dupKey));
  const by = new Map<string, W>();
  for (const w of existing) {
    const key = w.importKey ?? (w.source === 'import' ? dupKey(w) : '');
    // Запись, чья строка файла и сейчас читается так же, — не чужая старая.
    if (!own.has(key)) by.set(key, w);
  }
  const out = new Map<ParsedWorkout, W>();
  for (const r of rows) {
    const w = r.wasMinutes === undefined || have.has(dupKey(r)) ? undefined : by.get(oldKey(r));
    if (w && by.delete(oldKey(r))) out.set(r, w);
  }
  return out;
}

export interface MinuteFix {
  id: string;
  changes: { minutes: number; importKey: string };
  /** Как было — для «Вернуть». */
  was: { minutes: number; importKey?: string };
}

/** Повтор файла чинит минуты, которые прошлая версия прочла неверно. Правленные
 *  с тех пор руками и удалённые — не трогает. */
export function minuteFixes(rows: ParsedWorkout[], existing: (Existing & Pick<Workout, 'id'>)[]): MinuteFix[] {
  return [...importedBefore(rows, existing)].flatMap(([r, w]) =>
    w.minutes === r.wasMinutes && !w.deletedAt
      ? [{ id: w.id, changes: { minutes: r.minutes, importKey: dupKey(r) }, was: { minutes: w.minutes, importKey: w.importKey } }]
      : [],
  );
}

/** Убрать из разобранного то, что уже есть: та же дата, вид, минуты и
 *  дистанция до целого км (две пробежки одного дня по 30 минут — утро 5 км и
 *  вечер 7 км — разные записи). Файл выгрузки обычно содержит всё с начала
 *  времён, а импортируют его не раз. В existing передавать ВСЮ таблицу, с
 *  удалёнными: иначе удалённая рукой запись воскресает при следующем импорте. */
export function withoutDuplicates(rows: ParsedWorkout[], existing: Existing[]): ParsedWorkout[] {
  const seen = knownKeys(existing);
  // До 23.12.2026 незнакомый вид импортировался как «Другое» — та же строка
  // файла под прежним ключом тоже «уже есть».
  const old = new Set(seen);
  const before = importedBefore(rows, existing);
  const out: ParsedWorkout[] = [];
  for (const r of rows) {
    const key = dupKey(r);
    if (seen.has(key) || (r.customLabel && old.has(dupKey({ ...r, type: 'other', customLabel: null })))) continue;
    seen.add(key);
    if (!before.has(r)) out.push(r);
  }
  return out;
}

function pad(s: string): string {
  return s.padStart(2, '0');
}
