import { addDays, endOfMonth, endOfWeek, format, getISODay, isSameMonth, parse, startOfDay, startOfMonth, startOfWeek } from 'date-fns';
import { enUS, ru } from 'date-fns/locale';
import { getLang, t } from './i18n';

/** Локаль дат следует за языком интерфейса. Единственная точка выбора. */
export function dateLocale() {
  return getLang() === 'ru' ? ru : enUS;
}

// Календарные даты в приложении — локальные строки 'YYYY-MM-DD'.
// Это исключает таймзонный баг: отметка в 23:30 МСК остаётся в своём дне.
export const DATE_KEY_FORMAT = 'yyyy-MM-dd';

export function toKey(d: Date): string {
  return format(d, DATE_KEY_FORMAT);
}

export function fromKey(key: string): Date {
  return startOfDay(parse(key, DATE_KEY_FORMAT, new Date()));
}

/** Ключ дня, который есть в календаре: '2026-02-31' и '2026-25-09' — нет.
 *  fromKey делает из такого Invalid Date, а format на нём бросает RangeError. */
export function isDateKey(key: string): boolean {
  // Без date-fns: проверка идёт по каждой тренировке на каждом кадре раздела,
  // а разбор строки библиотекой на выгрузке Strava за годы — это десятки мс.
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return false;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3];
}

export function todayKey(): string {
  return toKey(new Date());
}

/** Без date-fns: «Бросаю» идёт по всем дням с начала, за годы их тысячи на
 *  каждую отрисовку раздела. Строка из одной даты читается как полночь UTC,
 *  поэтому ни пояс, ни перевод часов на сдвиг не влияют. */
export function addDaysKey(key: string, days: number): string {
  const d = new Date(key);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Понедельник недели, в которую входит дата. */
export function weekStartKey(key: string): string {
  return toKey(startOfWeek(fromKey(key), { weekStartsOn: 1 }));
}

/** Сетка месяца для календарей: полные недели с понедельника, ключ дня и
 *  «свой ли месяц». Шаг — addDays, а не +86 400 000 мс: в сутки перевода
 *  часов назад полночь + 24 ч — это 23:00 того же дня, и день попадал в сетку
 *  дважды, сдвигая весь хвост месяца на столбец (Берлин, октябрь). В Москве
 *  перевода нет, поэтому у владельца не воспроизводилось. */
export function monthGridKeys(anchor: string): { key: string; inMonth: boolean }[] {
  const first = startOfMonth(fromKey(anchor));
  const from = startOfWeek(first, { weekStartsOn: 1 });
  const to = endOfWeek(endOfMonth(first), { weekStartsOn: 1 });
  const days: { key: string; inMonth: boolean }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push({ key: toKey(d), inMonth: isSameMonth(d, first) });
  return days;
}

/** День недели по ISO: 1=Пн … 7=Вс (совпадает с индексом WEEKDAY_LABELS + 1). */
export function isoWeekday(key: string): number {
  return getISODay(fromKey(key));
}

/** Порядок «день месяц» зависит от языка: по-русски «18 июня», по-английски
 *  «June 18». Локаль date-fns знает порядок только для своих шаблонов (PPP),
 *  а фиксированный 'd MMMM' её обходил — английский интерфейс показывал
 *  «18 June», при том что ввод («June 15» в быстром добавлении) читал
 *  наоборот. */
export function dayMonthFormat(): string {
  return getLang() === 'ru' ? 'd MMMM' : 'MMMM d';
}

/** Диапазон дат — единственное оформление на всё приложение (PROTOCOL §7.5,
 *  §7.7), общее не повторяется.
 *  - один месяц: «10–25 августа» / «August 10–25» — короткое тире без
 *    пробелов, между концами только числа;
 *  - граница месяца: «26 августа — 7 сентября» / «August 26–September 7».
 *    В русском интервал словами отбивается пробелами (Лопатин §118 прим. 2,
 *    Лебедев §97 п. 14; прямой пример — шаблон «Диапазон дат» ru-Википедии),
 *    знак — длинное тире, как во фразе. В английском американские гайды
 *    (Chicago 6.83, Microsoft) держат en dash закрытым и здесь.
 *    Сжать начало до числа нельзя: «26–7 сентября» читается как опечатка
 *    (так было на «Сегодня» у окна прогноза цикла);
 *  - граница года: «28 декабря — 3 января» — без года, как и одиночные даты:
 *    диапазон короче года читается вперёд однозначно. Год и длиннее — годы у
 *    обоих концов, иначе «10 августа — 25 августа» врёт.
 *  Перенос строки — только после тире: внутри дат и перед тире пробелы
 *  неразрывные, иначе строка рвётся как «26 / августа — 7 сентября» или
 *  «26 августа / — 7 сентября».
 *  `year` — год всегда (отчёт для врача): «10–25 августа 2026» / «August
 *  10–25, 2026». `short` — для узкой строки: два названия месяца сокращаются
 *  («28 сент. — 4 окт.»), одно остаётся полным.
 *  `between` — после «между»/«between»: тире там ошибка (Chicago, 17-е изд.,
 *  6.78 — «between X and Y», не «between X–Y»), концы связывает «и»/«and»:
 *  «25 и 30 августа», «25 августа и 6 сентября». Перенос — перед союзом, не
 *  после, как у тире: союз привязывается к следующему слову (Лебедев §62),
 *  однобуквенное «и» в конце строки не висит.
 *  Intl.DateTimeFormat#formatRange не берём: вывод зависит от версии ICU в
 *  браузере (CLDR 49 меняет русское тире), а английский он отбивает тонкими
 *  пробелами вопреки гайдам. */
export function formatDayRange(
  fromKeyStr: string,
  toKeyStr: string,
  opts: { year?: boolean; short?: boolean; between?: boolean } = {},
): string {
  const ru = getLang() === 'ru';
  const fmt = (month: string, year: boolean) =>
    ru ? `d ${month}${year ? ' yyyy' : ''}` : `${month} d${year ? ', yyyy' : ''}`;
  const end = (key: string, pattern: string) => formatRu(key, pattern).replace(/ /g, '\u00A0');
  const year = !!opts.year;
  const and = opts.between ? ` ${t('и')}\u00A0` : undefined;
  if (fromKeyStr === toKeyStr) return end(toKeyStr, fmt('MMMM', year));
  if (fromKeyStr.slice(0, 7) === toKeyStr.slice(0, 7)) {
    return ru
      ? `${end(fromKeyStr, 'd')}${and ?? '–'}${end(toKeyStr, fmt('MMMM', year))}`
      : `${end(fromKeyStr, 'MMMM d')}${and ?? '–'}${end(toKeyStr, year ? 'd, yyyy' : 'd')}`;
  }
  const month = opts.short ? 'MMM' : 'MMMM';
  const yearOrLonger = toKeyStr >= `${Number(fromKeyStr.slice(0, 4)) + 1}${fromKeyStr.slice(4)}`;
  const bothYears = fromKeyStr.slice(0, 4) !== toKeyStr.slice(0, 4) && (year || yearOrLonger);
  const dash = and ?? (ru ? '\u00A0— ' : '–');
  return `${end(fromKeyStr, fmt(month, bothYears))}${dash}${end(toKeyStr, fmt(month, year || bothYears))}`;
}

/** Диапазон, где конец — слово: «10 августа — Завтра», «3 марта 2026 —
 *  продолжается». Перенос — только после тире, как у formatDayRange. */
export function formatRangeToWord(fromKeyStr: string, word: string, fmt?: string): string {
  return `${formatRu(fromKeyStr, fmt).replace(/ /g, '\u00A0')}\u00A0— ${word}`;
}

/** «11 июня» / «June 11»; с явным fmt — как задано. */
export function formatRu(key: string, fmt?: string): string {
  return format(fromKey(key), fmt ?? dayMonthFormat(), { locale: dateLocale() });
}

/** «11 июня 2026» / «June 11, 2026». */
export function formatFullDate(key: string): string {
  return formatRu(key, getLang() === 'ru' ? 'd MMMM yyyy' : 'MMMM d, yyyy');
}

/** Заголовок «Сегодня»: «Четверг, 12 июня» / «Thursday, June 12». */
export function formatHeaderDate(d: Date = new Date()): string {
  const s = format(d, getLang() === 'ru' ? 'EEEE, d MMMM' : 'EEEE, MMMM d', { locale: dateLocale() });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const WEEKDAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']; // index = isoDay - 1

/** Человекочитаемая дата срока: Сегодня / Завтра / Вчера / «18 июня». */
export function formatDueDate(key: string): string {
  const today = todayKey();
  if (key === today) return t('Сегодня');
  if (key === addDaysKey(today, 1)) return t('Завтра');
  if (key === addDaysKey(today, -1)) return t('Вчера');
  return formatRu(key);
}

/** То же в середине фразы: «Повторится завтра», «Отложено · завтра в 09:00».
 *  Слово — со строчной; дата остаётся как есть (по-английски она с месяца). */
export function dayInPhrase(key: string): string {
  const d = formatDueDate(key);
  return d === formatRu(key) ? d : d.toLowerCase();
}
