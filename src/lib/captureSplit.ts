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
  notes: string;
  /** Заголовок списка («Купить:») — сам по себе не дело. */
  heading: boolean;
}

// Значок или номер в начале строки. Дефису, звёздочке и номеру нужен пробел:
// «-5 градусов», «2.5 кг», «10.01 приём» — не пункты. «1.Молоко» без пробела —
// пункт: так набирают с телефона. Подряд бывает два: «- [ ] Молоко».
const MARK =
  /^(?:(?:[-–—*+]|\[[ xXхХ]?\])\s+|[•·▪◦●○■□☐☑☒✓✔✅]\uFE0F?\s*|\d\uFE0F?\u20E3\s*|\d{1,3}[.)](?:\s+|(?=\p{L})))+/u;
/** Черта между частями текста и пустой пункт: букв нет, делать нечего. */
const BLANK = /^[\s\-–—*+=_.•·▪◦●○■□☐☑☒✓✔]*$/;
/** Короткая строка без точки в конце, ссылки и телефона — пункт, а не фраза. */
const PLAIN = (row: string) => row.length <= 60 && !/[.!?:]$|https?:|\+?\d[\d ()-]{8,}/.test(row);

const lines = (text: string) => text.split(/\r\n?|[\n\u2028\u2029]/);

/** Строки, из которых могут выйти дела. */
export const captureRows = (text: string): string[] =>
  lines(text).map((l) => l.trim()).filter((l) => !BLANK.test(l));

const parse = (row: string): ParsedTask => parseQuickTask(row.replace(MARK, '') || row);

/** Первая строка — заголовок: «Купить:» или строка без значка над пунктами. */
const headed = (rows: string[]): boolean =>
  rows.length > 2 && (rows[0].endsWith(':') || (!MARK.test(rows[0]) && rows.slice(1).every((r) => MARK.test(r))));

/** Похоже ли на список: все строки со значками или все короткие. */
export function looksLikeList(text: string): boolean {
  const rows = captureRows(text);
  const body = headed(rows) ? rows.slice(1) : rows;
  return body.length > 1 && (body.every((r) => MARK.test(r)) || body.every(PLAIN));
}

/** Весь текст — одно дело. Срок — из первой строки, иначе первый найденный ниже. */
export function captureOne(text: string): CaptureItem {
  const all = lines(text);
  const at = Math.max(0, all.findIndex((l) => !BLANK.test(l)));
  const first = parse(all[at].trim());
  const below = first.dueDate ? [] : all.slice(at + 1).map((l) => l.trim());
  let from = first;
  for (const row of below) {
    const p = parse(row);
    if (!p.dueDate) continue;
    from = p;
    break;
  }
  const { dueDate, startDate, dueTime, recurrence } = from;
  const due: Due = { dueDate, startDate, dueTime, recurrence };
  return {
    ...first,
    ...due,
    // Ключ — распознанный срок: поправленный держится, пока в тексте не
    // напишут другой. Иначе «завтра», дописанное после правки, вырезалось бы из
    // названия и никуда не попадало.
    key: `=${JSON.stringify(due)}`,
    notes: all.slice(at + 1).join('\n').trim(),
    heading: false,
  };
}

/** По делу на строку. */
export function captureMany(text: string): CaptureItem[] {
  const rows = captureRows(text);
  const seen = new Map<string, number>();
  return rows.map((row, i) => {
    const n = (seen.get(row) ?? 0) + 1;
    seen.set(row, n);
    return { ...parse(row), key: `${n} ${row}`, notes: '', heading: i === 0 && headed(rows) };
  });
}
