// Импорт истории цикла из другого приложения.
//
// ЧЕСТНО О ГРАНИЦАХ: точных схем выгрузки Flo и Clue у меня нет — я их не
// видел и подгонять разбор под выдуманные имена колонок не стал бы, потому
// что такой импорт не заработал бы ни с одним настоящим файлом. Поэтому здесь
// не «парсер Flo» и не «парсер Clue», а разбор, терпимый к формату: колонки
// определяются по смыслу из набора синонимов на двух языках, а всё, что не
// распозналось, показывается человеку до записи.
//
// Практически это покрывает больше, чем два жёстких парсера: CSV с датой и
// отметкой выделений выгружают все трекеры, и любой из них зайдёт сюда.
//
// Если появится настоящий файл — синонимы дополняются одной строкой, а
// структура не меняется.

import type { BleedingLevel, LocalDate } from '../../db/cycleTypes';
import { isDateKey, todayKey } from '../dates';

/** Колонка с датой. Порядок важен: сначала точные имена, потом общие. */
const DATE_KEYS = [
  'date', 'дата', 'day', 'день', 'period start', 'cycle day', 'дата начала',
  'дата записи', 'datum', 'fecha',
];

/** Колонка с выделениями. */
const FLOW_KEYS = [
  'flow', 'period', 'bleeding', 'menstrual flow', 'menstruation',
  'выделения', 'менструация', 'кровотечение', 'обильность', 'месячные',
];

/** «Period length», «Period day», «Длина менструации» с числом — не обильность. */
const NOT_FLOW_KEYS = /length|day|duration|number|длин|день|дней|номер/;

/** Колонки выделений нет — ищем по ячейкам. Прямо о выделениях: «Menstrual
 *  flow: light», строка «Выделения; средние». */
const ABOUT_FLOW = /flow|period|bleed|menstru|spotting|выделени|менструа|кровотеч|месячн|мазн|мажущ/;
/** Так говорят только о выделениях — если рядом не сказано, что о другом. */
const CERTAIN_LEVEL = /heavy|обильн|скудн|spotting|мазн|мажущ/;
const LEVEL_HEADER = /intensity|level|интенсивн|уровень/;
/** «Сильная», «normal», «light» бывают и про это. */
const OTHER = /mood|pain|ache|cramp|sleep|energy|stress|sex|pill|настроени|бол(ь([^ш]|$)|и)|спазм|(^|[^а-яё])сон|энерги|стресс|секс|таблет|аппетит/;
/** Название чужого показателя целиком: «Настроение», «Головная боль». */
const OTHER_LABEL = /(mood|pain|ache|cramps?|sleep|energy|stress|настроение|боль|спазмы|сон|энергия|стресс|аппетит)$/;

/** «Выделений не было» — только когда об этом вся запись: «No clots, heavy» и
 *  «Нет сгустков, обильные» тоже начинаются с отрицания, но это менструация. */
const NO_FLOW =
  /^(no|false)$|^no[\s_-]*(menstrual )?(flow|period|bleeding|spotting)$|none$|^нет( выделений| менструации| месячных)?$|^не было|^без выделений$/;
/** «Не обильные», «необильные», «не очень сильные». Буквы перед «не» быть не
 *  должно: иначе отрицание находилось внутри «крайНЕ ОБИЛЬНые». */
const NOT_HEAVY = /(^|[^а-яё])не\s?(очень |слишком |особо )?(обильн|сильн)/;
/** Выделения есть, уровня нет: «Flow», «Menstrual flow», «Unspecified». */
const FLOW_ONLY = /(^|[^a-z])flow$|unspecified$/;

/** Значение → уровень. Ключи в нижнем регистре, сравнение по вхождению:
 *  приложения пишут и «Light», и «light flow», и «Слабые выделения». «low» —
 *  отдельным словом (parseFlow): по вхождению оно находилось в самом «flow». */
const LEVEL_WORDS: [string, BleedingLevel][] = [
  ['spot', 'spotting'], ['мазн', 'spotting'], ['мажущ', 'spotting'],
  ['light', 'light'], ['слаб', 'light'], ['скуд', 'light'],
  ['medium', 'medium'], ['moderate', 'medium'], ['normal', 'medium'],
  ['умерен', 'medium'], ['средн', 'medium'], ['обычн', 'medium'],
  ['heavy', 'heavy'], ['обильн', 'heavy'], ['сильн', 'heavy'], ['high', 'heavy'],
];

export interface ImportedDay {
  date: LocalDate;
  bleeding: BleedingLevel;
}

export interface ImportReport {
  days: ImportedDay[];
  /** Строк в файле всего (без заголовка). */
  rows: number;
  /** Строк, где не удалось прочитать дату. */
  skippedNoDate: number;
  /** Строк с датой, но без распознанной отметки выделений. */
  skippedNoFlow: number;
  /** Строк с отметкой на день, который ещё не наступил. */
  skippedFuture: number;
  /** Какие колонки использованы — показываем человеку, чтобы он мог
   *  убедиться, что разобрано именно то, что он думает. */
  dateColumn: string | null;
  flowColumn: string | null;
  from: LocalDate | null;
  to: LocalDate | null;
}

/** Разбор строки CSV с учётом кавычек: в выгрузках попадаются поля с запятыми
 *  внутри («Light, spotting»), и наивный split по запятой их разрывает. */
export function parseCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Разделитель: запятая, точка с запятой или таб. Выбираем тот, что даёт
 *  больше всего колонок в заголовке — угадывание по одному символу ошибается
 *  на европейских выгрузках, где разделитель «;», а внутри полей запятые. */
function detectSeparator(header: string): string {
  return [',', ';', '\t']
    .map((s) => ({ s, n: parseCsvLine(header, s).length }))
    .sort((a, b) => b.n - a.n)[0].s;
}

/** Дата в 'YYYY-MM-DD' из распространённых форматов.
 *
 *  Формат вида 01/02/2026 неоднозначен: это и 1 февраля, и 2 января. Разбираем
 *  как ДЕНЬ/МЕСЯЦ (европейский порядок) — но только когда день > 12 где-то
 *  ещё в файле это подтвердил бы; здесь мы этого не знаем, поэтому такие даты
 *  считаем нераспознанными и говорим об этом честно, вместо того чтобы
 *  сдвинуть человеку половину истории на месяцы.
 *
 *  День сверяется с календарём: «30 февраля» роняло предпросмотр, а в
 *  Chromium обрывало перенос на середине и пересчёт циклов — насовсем. */
export function parseDate(raw: string): LocalDate | null {
  const key = readDate(raw.trim());
  return key && isDateKey(key) ? key : null;
}

function readDate(s: string): LocalDate | null {
  // ISO — единственный однозначный формат.
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  // ДД.ММ.ГГГГ — точка как разделитель однозначно европейская.
  const dot = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s);
  if (dot) {
    const [, d, m, y] = dot;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  // ГГГГ/ММ/ДД — тоже однозначно, год впереди.
  const ymd = /^(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(s);
  if (ymd) {
    const [, y, m, d] = ymd;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return null;
}

/** Уровень выделений из произвольной записи. wordsOnly — ячейка не из колонки
 *  выделений: число там — день цикла или настроение, а «да» — про таблетку. */
export function parseFlow(raw: string, wordsOnly = false): BleedingLevel | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (NO_FLOW.test(s)) return 'none';
  if (NOT_HEAVY.test(s)) return 'light';
  for (const [word, level] of LEVEL_WORDS) if (s.includes(word)) return level;
  if (/(^|[^a-z])low([^a-z]|$)/.test(s)) return 'light';
  if (FLOW_ONLY.test(s)) return 'medium';
  if (wordsOnly) return null;
  // Числовые шкалы: 0 — нет, дальше по возрастанию. Встречаются в выгрузках,
  // где обильность записана цифрой 0..3 или 1..4. Другие числа — не обильность.
  const scale: BleedingLevel[] = ['none', 'light', 'medium', 'heavy', 'heavy'];
  if (/^\d([.,]0)?$/.test(s)) return scale[Number(s[0])] ?? null;
  // Отметка «да» без уровня — считаем обычной менструацией: пропустить её
  // значило бы потерять сам факт дня, а это главное, что импортируют.
  if (['yes', 'true', 'да', 'x', '✓'].includes(s)) return 'medium';
  return null;
}

/** Уровень из строки файла без колонки выделений. «Сильная» и «средняя» сами
 *  по себе годятся, только когда о выделениях вся строка или колонка. */
function guessFlow(cells: string[], skip: boolean[], levelColumn: boolean[]): BleedingLevel | null {
  const lower = cells.map((c, i) => (skip[i] ? '' : c.toLowerCase()));
  const about = lower.some((c) => ABOUT_FLOW.test(c));
  const other = lower.some((c) => OTHER_LABEL.test(c.trim()));
  const parts = lower.flatMap((cell, i) =>
    cell.split(/[,;|]/).map((part) => part.trim()).filter(
      (part) =>
        !OTHER.test(part) &&
        (ABOUT_FLOW.test(part) ||
          CERTAIN_LEVEL.test(part) ||
          ((about || (levelColumn[i] && !other)) && /^((very|очень) )?[a-zа-яё]+$/.test(part))),
    ),
  );
  // «Menstrual flow; light» — уровень важнее названия. «Нет» тут не ответ: оно
  // может быть про таблетку или секс, а записалось бы «Не было».
  return (
    [...parts.filter((p) => !FLOW_ONLY.test(p)), ...parts.filter((p) => FLOW_ONLY.test(p))]
      .map((p) => parseFlow(p, true))
      .find((v) => v !== null && v !== 'none') ?? null
  );
}

function findColumn(header: string[], keys: string[], skip?: (h: string, i: number) => boolean): number {
  const lower = header.map((h) => h.trim().toLowerCase()).map((h, i) => (skip?.(h, i) ? '' : h));
  for (const key of keys) {
    const exact = lower.indexOf(key);
    if (exact >= 0) return exact;
  }
  for (const key of keys) {
    const partial = lower.findIndex((h) => h.includes(key));
    if (partial >= 0) return partial;
  }
  return -1;
}

/** Разобрать выгрузку. Ничего не пишет — только отчёт, который показывается
 *  человеку ДО импорта: он должен видеть, что именно распозналось. */
export function parseCycleCsv(text: string, today: LocalDate = todayKey()): ImportReport {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const empty: ImportReport = {
    days: [], rows: 0, skippedNoDate: 0, skippedNoFlow: 0, skippedFuture: 0,
    dateColumn: null, flowColumn: null, from: null, to: null,
  };
  if (lines.length < 2) return empty;

  const sep = detectSeparator(lines[0]);
  const header = parseCsvLine(lines[0], sep);
  const dateIdx = findColumn(header, DATE_KEYS);
  if (dateIdx < 0) return { ...empty, rows: lines.length - 1 };

  const rows = lines.slice(1).map((line) => parseCsvLine(line, sep));
  const some = (i: number, re: RegExp) => rows.some((cells) => re.test((cells[i] ?? '').toLowerCase()));
  // «Выделения за день» — про обильность, «Period day» с «yes» — тоже.
  const flowIdx = findColumn(
    header,
    FLOW_KEYS,
    (h, i) => NOT_FLOW_KEYS.test(h.replace(/за день|per day/, '')) && some(i, /^\d/),
  );
  const skip = header.map((h, i) => i === dateIdx || OTHER.test(h.toLowerCase()));
  const levelColumn = header.map(
    (h, i) => LEVEL_HEADER.test(h.toLowerCase()) || rows.some((cells) => {
      const c = (cells[i] ?? '').toLowerCase();
      return CERTAIN_LEVEL.test(c) && !OTHER.test(c);
    }),
  );

  const byDate = new Map<LocalDate, BleedingLevel>();
  let skippedNoDate = 0;
  let skippedNoFlow = 0;
  let skippedFuture = 0;
  for (const cells of rows) {
    const date = parseDate(cells[dateIdx] ?? '');
    if (!date) {
      skippedNoDate++;
      continue;
    }
    const flow = flowIdx >= 0 ? parseFlow(cells[flowIdx] ?? '') : guessFlow(cells, skip, levelColumn);
    if (!flow) {
      skippedNoFlow++;
      continue;
    }
    // Как в календаре раздела: отметка вперёд закрывает текущий цикл и заводит
    // новый со стартом в будущем, а снять её до этого дня нечем.
    if (date > today) {
      skippedFuture++;
      continue;
    }
    // Повторы по дате: последняя запись побеждает — выгрузки иногда содержат
    // несколько строк на день (утро/вечер).
    byDate.set(date, flow);
  }
  const days = [...byDate.entries()]
    .map(([date, bleeding]) => ({ date, bleeding }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    days,
    rows: lines.length - 1,
    skippedNoDate,
    skippedNoFlow,
    skippedFuture,
    dateColumn: header[dateIdx] ?? null,
    flowColumn: flowIdx >= 0 ? (header[flowIdx] ?? null) : null,
    from: days[0]?.date ?? null,
    to: days[days.length - 1]?.date ?? null,
  };
}
