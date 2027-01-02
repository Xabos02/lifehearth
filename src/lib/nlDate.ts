import { addDays, addMinutes, addMonths, addWeeks, getDaysInMonth, getISODay, startOfDay, startOfWeek } from 'date-fns';
import { formatDueDate, isoWeekday, toKey, todayKey, WEEKDAY_LABELS } from './dates';
import { describeRecurrence } from './recurrence';
import { formatDueRange } from './taskDates';
import { getLang, t } from './i18n';
import { spokenNumbers } from './spokenNumbers';
import type { Priority, Recurrence } from '../db/types';

// Лёгкий разбор естественной даты/времени из текста быстрого ввода задачи.
// «Позвонить маме завтра в 18:00» → title='Позвонить маме', dueDate=<завтра>, dueTime='18:00'.
// Плюс: «через 3 дня», «15 июня», «15.06», «в следующий понедельник», «вечером»,
// приоритет «!»/«!!»/«!!!» и теги «#дом», повтор «каждый понедельник» и «каждого
// 10 числа». Распознаёт только однозначные конструкции; остальное оставляет в тексте.
//
// Грамматика следует за языком интерфейса (getLang), не за языком текста:
// в EN-интерфейсе работает английская («tomorrow at 10», «in 3 days»,
// «June 15», «next monday»), в русском — русская. Смешение не угадываем:
// пользователь видит в подсказке, что распозналось, и язык меняет редко.

export interface ParsedTask {
  title: string;
  dueDate: string | null;
  /** Начало срока-периода («с 10 по 25»); только вместе с dueDate. */
  startDate: string | null;
  dueTime: string | null;
  /** «Каждый понедельник», «каждого 10 числа»; только вместе с dueDate. */
  recurrence: Recurrence | null;
  priority: Priority;
  tags: string[];
}

export const WEEKDAYS: Record<string, number> = {
  понедельник: 1, пн: 1,
  вторник: 2, вт: 2,
  среда: 3, среду: 3, ср: 3,
  четверг: 4, чт: 4,
  пятница: 5, пятницу: 5, пт: 5,
  суббота: 6, субботу: 6, сб: 6,
  воскресенье: 7, вс: 7,
};

// «К пятнице», «до пятницы»: косвенные формы — только после «к»/«до», иначе
// «меню пятницы» потеряло бы слово.
export const WEEKDAYS_BY: Record<string, number> = {
  понедельнику: 1, понедельника: 1,
  вторнику: 2, вторника: 2,
  среде: 3, среды: 3,
  четвергу: 4, четверга: 4,
  пятнице: 5, пятницы: 5,
  субботе: 6, субботы: 6,
  воскресенью: 7, воскресенья: 7,
};

// Предлог перед датой уходит вместе с ней: иначе в названии остаётся
// «оплатить до».
const BEFORE_DATE = '(?:(?:к|до|на|с)\\s)?';

// Месяцы в родительном падеже («15 июня»), индекс 0-11 для new Date().
const MONTHS: Record<string, number> = {
  января: 0, февраля: 1, марта: 2, апреля: 3, мая: 4, июня: 5,
  июля: 6, августа: 7, сентября: 8, октября: 9, ноября: 10, декабря: 11,
};

// Части дня → час по умолчанию (если явное время не указано).
const DAY_PARTS: Record<string, string> = {
  утром: '09:00',
  днём: '14:00',
  днем: '14:00',
  вечером: '19:00',
  ночью: '22:00',
};

/** Ближайшая будущая дата с заданным ISO-днём недели (1=Пн..7=Вс). */
function nextWeekday(target: number): string {
  const today = startOfDay(new Date());
  const cur = getISODay(today);
  let delta = (target - cur + 7) % 7;
  if (delta === 0) delta = 7; // тот же день — берём через неделю
  return toKey(addDays(today, delta));
}

/** День недели на СЛЕДУЮЩЕЙ календарной неделе («в следующий понедельник»). */
function weekdayNextWeek(target: number): string {
  const monday = startOfWeek(startOfDay(new Date()), { weekStartsOn: 1 });
  return toKey(addDays(monday, 7 + (target - 1)));
}

/** Конкретная дата: прошедшая в этом году → следующий год. */
function explicitDate(day: number, monthIdx: number, year: number | null): string | null {
  if (day < 1 || day > 31 || monthIdx < 0 || monthIdx > 11) return null;
  const today = startOfDay(new Date());
  let d = new Date(year ?? today.getFullYear(), monthIdx, day);
  if (d.getDate() !== day) return null; // 31 февраля и т.п.
  if (year == null && d < today) d = new Date(today.getFullYear() + 1, monthIdx, day);
  return toKey(d);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Ближайший будущий день месяца с этим числом (сегодня подходит) — для
 *  правой границы голой пары «с 10 по 25»: месяц не назван, значит ближайшее
 *  окно, чей дедлайн ещё не прошёл. `clamp` — «каждого 31 числа»: в коротком
 *  месяце это последний день, как у повтора (nextOccurrence). */
function nearestFutureDay(day: number, clamp = false): string | null {
  if (day < 1 || day > 31) return null;
  const today = startOfDay(new Date());
  // «31 числа» в сентябре — 31 октября. Двух коротких месяцев подряд не бывает.
  for (let i = 0; i < 3; i++) {
    const month = new Date(today.getFullYear(), today.getMonth() + i, 1);
    const date = clamp ? Math.min(day, getDaysInMonth(month)) : day;
    const d = new Date(month.getFullYear(), month.getMonth(), date);
    if (d.getDate() === date && d >= today) return toKey(d);
  }
  return null;
}

/** Окно срока-периода. Правая граница — полноценная дата (прошедшая без года
 *  уезжает на следующий год, как одиночная) или ближайший будущий день.
 *  Левая подтягивается к правой снизу: тот же месяц и год, а при «переполнении»
 *  — месяц назад (голое число: «с 28 по 3 сентября» начинается в августе) или
 *  год назад (явный месяц: «с 28 декабря по 3 января» переживает смену года).
 *  Непредставимое — 31-е короткого месяца, «с 25 по 10 августа» в одном явном
 *  месяце, вырожденное «с 10 по 10» — не окно: null, текст остаётся цел. */
function windowFrom(
  ld: number,
  lMon: number | null,
  rd: number,
  rMon: number | null,
): { start: string; due: string } | null {
  if (lMon != null && (lMon < 0 || lMon > 11)) return null;
  const due = rMon != null ? explicitDate(rd, rMon, null) : nearestFutureDay(rd);
  if (!due) return null;
  const dy = +due.slice(0, 4);
  const dm = +due.slice(5, 7) - 1;
  let start: Date;
  if (lMon != null) {
    if (lMon === dm && ld > rd) return null; // «с 25 по 10 августа» — опечатка
    start = new Date(lMon > dm ? dy - 1 : dy, lMon, ld);
  } else {
    start = ld <= rd ? new Date(dy, dm, ld) : new Date(dy, dm - 1, ld);
  }
  if (start.getDate() !== ld) return null;
  const startKey = toKey(start);
  return startKey === due ? null : { start: startKey, due };
}

/** «Через 2 часа» / «in 2 hours» — от текущей минуты, через полночь тоже. */
function inMinutes(n: number): { date: string; time: string } {
  const d = addMinutes(new Date(), n);
  return { date: toKey(d), time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}` };
}

/** «Бассейн — [каждый вторник]», «Уборка: [каждую субботу]»: знак, за которым
 *  стоял только повтор, уходит с ним. */
const withoutEdge = (text: string) => text.replace(/^[\s,]*[—–-](?=\s)|(?:\s[—–-]|:)[\s,]*$|\s[—–-](?=\s[—–-]\s)/g, '');

/** Остаток фразы как название. Заглавную, что стояла на вырезанной дате
 *  («Завтра позвонить маме»), получает первая буква остатка. */
function titleFrom(text: string, raw: string): string {
  const title = text.replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');
  if (!title) return raw.trim();
  return /^\s*\p{Lu}/u.test(raw) && !/^\p{Ll}\p{Lu}/u.test(title) ? title[0].toUpperCase() + title.slice(1) : title; // «iPhone»
}

// После «в N» — то, что считают («в 3 раза», «в 2 слоя») или нумеруют («в 3
// подъезде», «в 9 класс»). Всё прочее — час: «в 10 маме», «в 9 таблетку».
// Именительный, с которого начинают дело («в 10 приём», «в 9 урок», «в 18
// зал»), сюда не входит.
const COUNTED =
  /^(?:раза?|лет|год[ауы]?|веке?|месяц(?:а|ев)|недел[иью]|км|процент(?:а|ов)|сло(?:я|[её]в)|этап(?:а|е|ов)|ряд(?:а|у|ов)|подход(?:а|ов)|при[её]м(?:а|ов)|круг(?:а|ов)|смен[ыу]|част[иь]|рук[иу]?|подъезде?|кабинете?|кв\.?|квартир[уе]|этаже?|классе?|корпусе?|комнат[уе]|палат[уе]|аудитори[юи]|школ[уе]|больниц[уе]|поликлиник[уе]|групп[уе]|вагоне?|купе|отдел(?:е|ени[ея])|офисе|магазин(?:а|е|ов)|мест(?:а|е)?|доме|зале|терминале?|секци[юи]|глав[уе]|томе?|пункте?|варианте?|строк[уе]|разделе?|модул[ье]|уроке|номере?|гараже?|блоке?|сери[юи]|сезоне?|участ(?:ок|ке)|здани[ие]|районе?|микрорайоне?|касс[уе]|окн[ое]|квартал(?:а|е|ов)|минуты?|секунды?|дн(?:я|ей)|человека?|тысячи?|миллион(?:а|ов)|рубл(?:я|ей)|экземпляр(?:а|е|ов)|банки|банок|штуки?|литр(?:а|ов)|метр(?:а|ов)|кг|килограмм(?:а|ов)|пач(?:ки|ек)|короб(?:ки|ок)|пакет(?:а|ов)|ящик(?:а|ов)|порций|порции|страниц[ые]?|балл(?:а|ов)|уровн[ея]|цвет(?:а|ов)|город(?:а|е|ов)|язык(?:а|ов)|стран[ые]?|поток(?:а|е|ов)|попыт(?:ки|ок)|заход(?:а|ов)|клиники?|компани[ий]|фирмы?|вуз(?:а|ов)|банк(?:а|ов)|агентства?|организаци[ий]|чемодан(?:а|ов)|зала|зв[её]зды?|счёта|\S*(?:ах|ях))$/;
// Единственное число после «в N» — номер («сходить в 5 отдел»), но сразу после
// даты и в начале фразы это дело: «завтра в 9 отдел кадров».
const NUMBERED = /^(?:отдел|ряд|квартал|поток|литр|минуту|секунду|тысячу|банку|пачку|коробку|порцию|страницу|страну)$/;
// «В 1 миллион», «завтра в 5 детскую поликлинику»: в час ночи не складывают, а
// до восьми утра туда не ходят — это счёт и номер, если часть дня не названа.
const SINGLE = /^(?:миллион|метр|килограмм|экземпляр|пакет|ящик|процент|балл)$/;
const PLACE = /^(?:отдел|отделение|больницу|поликлинику|школу|гимназию)$/;
export const DATE_WORD = `(?:(?:сегодня|завтра|послезавтра|${[WEEKDAYS, WEEKDAYS_BY, MONTHS].flatMap(Object.keys).join('|')}|числа|\\d{1,2}-?го|выходны[ех]|\\d{1,2}\\.\\d{1,2})(?:[\\s.]\\d{4})?|через\\s(?:\\d+\\s)?(?:день|дня|дней|недел[юиь]|месяц\\S*))`;
const HOUR_PLACE = new RegExp(`^\\s*$|\\s${DATE_WORD},?$`, 'i');
const COUNTED_EN =
  /^(?:percent|km|mph|degrees|years?|times|locations?|places|points|stores?|shops?|flats?|houses?|homes|apartments?|rooms?|sites?|offices?|branches|schools?|hotels?|restaurants?|cafes?|banks?|stations?|addresses|tables?|desks?|minutes|hours|days|weeks|months|people|items|pages|dollars?|euros?|pounds?|bucks|cents|kg|miles?|met(?:er|re)s|units?|pieces|levels?|options|models|products|laptops|phones|cars)$/;

const nextWords = (after: string) =>
  after.trim().toLowerCase().split(/\s/).map((w) => w.replace(/[.,;:!?)]+$/, ''));

// «В 5 кабинете» — место; «в 3 пакета», «в 10 тысяч» — счёт: слово согласовано
// с числом. Иначе («в 10 банки сдать», «в 14 квартиру смотреть») это само дело.
const LOCATIVE = /(?:[^и]е|ии|[ая]х|году|ряду)$/;
const FEW = /(?:[аяыи]|к[мг])$/;
const MANY = /(?:[оеё]в|ей|к[мг]|раз|лет|недель|смен|мест|человек|тысяч|банок|пачек|коробок|попыток|штук|порций|страниц|минут|секунд|стран|компаний|фирм|клиник|агентств|организаций|зв[её]зд)$/;
const LABEL = /^(?:№?\d.*|[a-z])$/; // «кабинет 215», «терминал D»: номер уже назван

/** Слово за числом — счёт или номер; «в 3 разных магазинах» — через прилагательное. */
function counts(n: number, part: boolean, before: string, after: string): boolean {
  const [a, b = ''] = nextWords(after);
  const noun = (w: string) => COUNTED.test(w) || NUMBERED.test(w);
  const few = n % 10 > 1 && n % 10 < 5 && (n < 12 || n > 14);
  if (noun(b) && (/[ыи]х$/.test(a) || (few && /[ыи]е$/.test(a)))) return true;
  if (COUNTED.test(a)) {
    if ((LOCATIVE.test(a) && !/^(?:компани|организаци)/.test(a)) || (few ? FEW : MANY).test(a)) return true;
    return !LABEL.test(b) && !((part || n > 5) && b && HOUR_PLACE.test(before));
  }
  if (LABEL.test(b)) return false;
  const one = /[оеу][мйю]$/.test(a) ? b : ''; // «детскую поликлинику»
  if (n === 1 && !part && (SINGLE.test(a) || NUMBERED.test(a))) return true;
  if (n < 8 && !part && (PLACE.test(a) || PLACE.test(one))) return true;
  return !HOUR_PLACE.test(before) && (NUMBERED.test(a) || noun(one));
}

function countsEn(n: number, after: string): boolean {
  const [a, b = ''] = nextWords(after);
  if (/^(?:different|separate|other|nearby|local)$/.test(a)) return /(?:s|people|children|women|men)$/.test(b);
  // «At 10 room 204», «at 10 place an order» — час: считают во множественном.
  if (n !== 1 && !/(?:s|people|percent|km|mph|kg)$/.test(a)) return false;
  return COUNTED_EN.test(a) || (COUNTED_EN.test(`${a}s`) && /^\s*\S+\s(?:an?|per)\s(?:minute|hour|day|night|week|month|year)\b/i.test(after));
}

// До рассвета встают, ложатся и уезжают, остальное в «в 3» — днём: «завтра в 3 врач» — 15:00.
const EARLY =
  /подъ[её]м|вста(?:ть|ва)|просн|лечь|спать|просып|будить|будильн|вылет|рейс|самол[её]т|поезд(?!к)|электричк|автобус|трансфер|такси|аэропорт|вокзал|выез[дж]|выехать|рассвет|рыбалк|охот[аыеу]|за\s(?:гриб|ягод|клубник)|на\sдачу|\s(?:смена|сбор|кормить)\s|\sрано\s|доить|выходи(?:м|ть)|выдвиг|отъезд|едем|отправля[ею]|старт|прил[её]т|пробежк|зарядк|ночн|кормлен/i;
const EARLY_EN = /wake|get up|\bbed\b|sleep|alarm|flight|\bfly|plane|\btrain\b|\bbus\b|taxi|\bcab\b|airport|ferry|depart|sunrise|fishing|\bfeed|\bruns?\b|jog|be up|hike|leave(?!\swork)|heading|\bshift\b|hit the road|marathon|set off|morning|night/i;
// «В 9 30» — минуты, но «в 10 20 страниц» и «в 9 30 сентября» — час и счёт.
const NOT_MINUTES = new RegExp(
  `^\\s(?!(?:урок|звонок|хоккей|музей|юбилей)[\\s,.])(?:${Object.keys(MONTHS).join('|')}|числа|\\p{Ll}+(?:[оеё]в|[нт]ий|ей|[ыи]х|ек|ок|иц)|раза?|лет|штук|книг|минут[ыу]?|человека?|яйца|рубля|(?:руб|гр?|кг|к?м|м?л|шт)\\.?|₽|%)(?=[\\s,.])`, 'u');
// «К 3 подъезду», «к 2 врачам» — не час.
const DATIVE = /^\s\S*(?:[аяиы]м|[уюе]|[оеё]й)(?=[\s,.])/i;

// Неопределённая форма выдаёт дело: «купить», «убраться», «отвезти», «испечь».
export const VERB =
  /\s(?!(?:мать|кровать|печать|сеть|треть|мечеть|путь|нить|суть|муть|пять|шест[ьи]|есть|девять|десять|\S+дцать|зять|память|опять|чуть|хоть|части|запчасти|власти|вести|сласти|страсти)[\s,.])\S*(?:[аеиоуыюя]ть(?:ся)?|(?:се|кла|кра|пря|е)сть|(?:[йз]|[еа]с)ти(?:сь)?|(?:пе|ле|же|мо|ри|ере)чь(?:ся)?)(?=[\s,.])/i;
// Английское дело — глагол в начале части: «buy tickets on thursday», «on friday pack».
export const VERB_EN =
  /^\s(?:(?:on\s|by\s|this\s|next\s)?(?:today|tomorrow|tonight|[a-z]+day),?\s)?(?:please\s|don't\s|(?:need\s)?to\s)?(?:buy|get|grab|order|book|reserve|call|phone|text|email|write|send|submit|finish|prepare|prep|pack|clean|cook|bake|make|do|pay|pick|drop|take|bring|return|collect|study|learn|read|review|revise|practi[cs]e|check|confirm|ask|tell|remind|visit|go|wash|fix|print|sign|file|renew|cancel|schedule|wrap|start|find|invite)(?=[\s,.])/i;

interface Deeds {
  parse: (raw: string) => ParsedTask; // часть фразы, дальше не делится
  split: RegExp; // граница частей фразы
  verb: RegExp;
  day: RegExp; // день в части; «за пятницу», «после 20 числа» — не он
  aim: RegExp; // день, на который заказывают: «столик на субботу»
  weekday: RegExp;
  pair: RegExp; // день сразу за днём: «в среду | в пятницу»
  more: RegExp; // «в пятницу с Олей», «в пятницу в зале» — ещё день того же дела
  second: RegExp; // «и в пятницу презентация» — второе дело, хоть и без глагола
}

/** Срок — день дела. К событию готовятся заранее: «концерт в субботу, купить
 *  билеты в четверг» — четверг. Из двух дел срок у первого: «в понедельник сдать
 *  отчёт и в пятницу презентацию». Прочее (перечни, «или», два события) — null:
 *  решает общий разбор. Чужая часть остаётся в названии целиком. */
function byDeed(text: string, g: Deeds): ParsedTask | null {
  // ponytail: вставленный текст длиннее фразы делить не на что — на каждой границе два разбора.
  if (text.length > 300) return null;
  for (const m of text.matchAll(g.split)) {
    const [left, right] = [text.slice(0, m.index), ` ${text.slice(m.index + m[0].length)}`];
    if (!g.day.test(`${left} `) || !g.day.test(right)) continue;
    const [a, b] = [g.parse(left.trim()), g.parse(right.trim())];
    // Часть из одного срока («в среду» и «в пятницу зал») — не дело, а перечень.
    if (!a.dueDate || !b.dueDate || a.title === left.trim() || b.title === right.trim()) continue;
    // Дни недели называют по порядку: в среду «в понедельник …, в пятницу …» —
    // пятница после того понедельника, хотя ближайшая и раньше.
    const iso = (d: string) => getISODay(new Date(`${d}T00:00`));
    const inOrder =
      g.weekday.test(left) && g.weekday.test(right) && iso(b.dueDate) > iso(a.dueDate) && (!b.dueTime || !!a.dueTime);
    const later = b.dueDate >= a.dueDate || inOrder;
    // «В понедельник отчёт и в пятницу презентация» — тоже два дела.
    const doLeft = g.verb.test(`${left} `) || (inOrder && /^\s/.test(m[0]) && g.second.test(right));
    const aim = g.aim.test(`${left} `);
    const pair = g.pair.test(`${left}|${right}`);
    if (later && doLeft && !aim && !(pair && g.more.test(right))) return { ...a, title: `${a.title}${m[0]}${right.trim()}` };
    // «Йога вт и чт, взять коврик» — перечень дней, а не второе дело.
    const list = pair && (!m[0].startsWith(',') || right.search(g.weekday) === 0);
    // Но «вылет в понедельник, собрать вещи в воскресенье» — в выходной перед ним.
    const before = b.dueDate < a.dueDate && (!inOrder || iso(b.dueDate) - iso(a.dueDate) > 4);
    if (before && g.verb.test(right) && (!doLeft || aim) && !list) return { ...b, title: `${left.trim()}${m[0]}${b.title}` };
    return null;
  }
  return null;
}

// Повтор ставится, только если «каждый понедельник» — день самого дела. «Не
// каждый», «на каждый», «каждый понедельник сентября», «каждый понедельник
// планёрка, в среду врач» — сомнительно: слова остаются в названии, повтора нет.
interface Doubt {
  before: RegExp; // чем кончается текст перед повтором
  after: RegExp; // чем начинается текст за ним
  day: RegExp; // ещё один день, кроме «за пятницу», «на выходные»
}

/** Текст без слов повтора; null — сомнительно, повтор не ставим. */
function withoutRepeat(text: string, m: RegExpMatchArray, doubt: Doubt, timed = false): string | null {
  const before = text.slice(0, m.index).trimEnd();
  const after = text.slice(m.index! + m[0].length);
  if (doubt.before.test(before) || doubt.after.test(after) || doubt.day.test(`${before} `) || doubt.day.test(after)) return null;
  // «Каждый понедельник и …», «…, кроме праздников» — без дела впереди остался бы обрубок.
  if (!before.trim() && /^,?\s+(?:и|или|а|но|кроме|and|or|but|except)\s/i.test(after)) return null;
  // «Созвон [каждый понедельник] — обсудить бюджет»: тире остаётся между частями.
  const head = before + (/(?:\s[—–-]|:)$/.test(before) ? '' : (m[0].match(/\s[—–-]$/)?.[0] ?? ''));
  // «Врач, [каждый понедельник], с Олей», «утром [каждый понедельник], зарядка» —
  // запятая уходит с повтором; «[каждый понедельник] утром, зарядка», «врач [каждую
  // среду] вечером, взять карту» — встаёт перед частью дня: с запятой та ниже не узнаётся.
  const ends = /(?:^|[,:]|\s[—–-]|\s(?:утром|дн[её]м|вечером|ночью|morning|afternoon|evening|night))$/i.test(head);
  return head + after.replace(/^(\s(?:утром|дн[её]м|вечером|ночью))?,\s?/i, (all, part = '') => (timed && part ? all : `${ends ? '' : ','}${part} `));
}

/** Единая точка разбора: грамматика выбирается по языку интерфейса. */
export function parseQuickTask(raw: string): ParsedTask {
  const { text, restore } = spokenNumbers(raw, true);
  const p = getLang() === 'en' ? parseQuickTaskEn(text) : parseQuickTaskRu(text);
  return text === raw ? p : { ...p, title: titleFrom(restore(p.title), raw) };
}

const DAY_RU = `(?:(?:следующ|эт|ближайш)\\S+\\s)?(?:\\d{1,2}\\s)?${DATE_WORD}(?=[\\s,.])`;
const NEAR = '(?:со?|у|во?|на|ко?|до|за|по|из|от|для)\\s'; // дальше место или люди, а не новое дело
const DEEDS_RU: Deeds = {
  parse: (raw) => parseQuickTaskRu(raw, true),
  split: /[,.;]\s(?:(?:а|и|но|потом|затем)\s)?|\s(?:а|и|но|потом|затем)\s/gi,
  verb: VERB,
  day: new RegExp(`(?:^|\\s(?!(?:за|после|от)\\s)\\S+)\\s${DAY_RU}`, 'i'),
  aim: new RegExp(`\\sна\\s${DAY_RU}`, 'i'),
  weekday: new RegExp(`\\s(?:${[WEEKDAYS, WEEKDAYS_BY].flatMap(Object.keys).join('|')})(?=[\\s,.]|$)`, 'i'),
  pair: new RegExp(`${DATE_WORD}(?:\\sв\\s[\\d:]+)?\\|\\s(?:(?:во?|на|ко?|до)\\s)?${DAY_RU}`, 'i'),
  more: new RegExp(`^\\s(?:(?:во?|на|ко?|до)\\s)?${DAY_RU}\\s${NEAR}`, 'i'),
  second: new RegExp(`^\\sво?\\s(?:${Object.keys(WEEKDAYS).join('|')})\\s(?!${NEAR})`, 'i'),
};

const DAY_END = '(?=[\\s,.!?:;)…/–—-])'; // «четверг!», «понедельник; …», «ср-пт» — тоже день
const NOT_CLOCK = `(?!\\d{1,2}\\.(?:00|1[3-9]|[2-5]\\d)${DAY_END})`; // «в 18.00», «в 9.30» — не ещё один день
const DOUBT_RU: Doubt = {
  before: /\s(?:не|ни|на|за|про|об?|у|для|от|из|со?|ко?|по|до|через|после|перед|кроме|почти|и|или|а|но|что|чтобы|ли|кто|сколько|как|почему|зачем|раньше|около|примерно|где-то|начиная|накануне|незадолго)$|\s\d{1,2},?$|\s(?:котор\S+|чтобы|ли)\s[^,]*$|,\s(?:\S{1,3}\s)?(?:когда|если|где|что|ч[её]м|чей|чь[яюеё]|почему|зачем|кто|кого|кому|кем|скольк[оиу]|куда|откуда|как(?:ой|ая|ое|ие|ого|ом|их|им|ую)?)\s[^,]*$|(?:(?:раз\sв|кажд\S+)\s\S+|ч[её]тн\S+)\sнедел|\sраз\sв\s(?!день|неделю)\S+(?:\s\S+)?$/i,
  after: new RegExp(
    `^,?\\s(?:через\\s(?:раз|одн)|.*(?:(?:раз\\sв|кажд\\S+)\\s\\S+|ч[её]тн\\S+)\\sнедел|раз\\sв\\s(?!день|неделю)|по\\s(?:не)?ч[её]тным|или\\s|и\\s(?:(?:во?|по|на|до)\\s|\\d)|(?:месяца|квартала|года|лета|${Object.keys(MONTHS).join('|')})[\\s,.]|(?:утром|дн[её]м|вечером|ночью)\\s(?:и|или)\\s)`, 'i'),
  day: new RegExp(
    `(?:^|\\s(?!(?:за|на|ко?|до|после|от|со?|из|для|про|\\d{1,2})\\s)\\S+)[\\s,]+(?:(?:во?|следующ\\S+|эт\\S+|ближайш\\S+)\\s){0,2}(?:\\d{1,2}\\s)?${NOT_CLOCK}${DATE_WORD}${DAY_END}`, 'i'),
};
// «Каждый третий [вторник]», «каждое [1 сентября]», «каждого 10 и [25 числа]»:
// без даты остался бы обрубок — она остаётся в названии.
const STUB_RU = /[\s(]кажд(?:ый|ая|ую|ое|ого)(?:\s(?:[и—–-]|\d\S*|\S+(?:[ыио]й|[уюь]ю|[оеь]е),?))*$/i;

function parseQuickTaskRu(raw: string, nested = false): ParsedTask {
  const whole = ` ${raw} `.replace(/\s+/g, ' ');
  let text = whole;
  let dueDate: string | null = null;
  let startDate: string | null = null;
  let dueTime: string | null = null;
  let recurrence: Recurrence | null = null;
  let priority: Priority = 0;
  const tags: string[] = [];

  // Токен забирает пробел перед собой и оставляет пробел за собой: между
  // соседями всегда один, и «в среду [в 19] и в пятницу» остаётся перечнем.
  const drop = (m: RegExpMatchArray) => {
    text = text.slice(0, m.index) + text.slice(m.index! + m[0].length);
  };
  const cut = (re: RegExp) => {
    const m = text.match(re);
    if (m) drop(m);
    return m;
  };
  const dropDate = (m: RegExpMatchArray) => {
    // «Первый [понедельник] каждого месяца» — тот же обрубок с другой стороны.
    if (/^\sкаждого\sмесяца[\s,]/i.test(text.slice(m.index! + m[0].length))) return;
    if (/^\s(?:во?|на|ко?|до|с)\s/i.test(m[0]) || !STUB_RU.test(text.slice(0, m.index))) drop(m);
  };

  // Границы слов через пробельный lookahead — \b в JS не работает с кириллицей.

  // Теги: все «#слово».
  for (;;) {
    const m = cut(/\s#([^\s#]+)(?=\s)/);
    if (!m) break;
    tags.push(m[1]);
  }

  // Приоритет: «!»=низкий, «!!»=средний, «!!!»=высокий (отдельным словом).
  const prioM = cut(/\s(!{1,3})(?=\s)/);
  if (prioM) priority = Math.min(3, prioM[1].length) as Priority;

  const deed = nested ? null : byDeed(text, DEEDS_RU);
  if (deed) return { ...deed, priority, tags };

  // Время: «в 18:00», «18:30», иначе «в 9» → 09:00.
  // Разделитель — только двоеточие: точка осталась бы неотличима от
  // десятичных чисел («2.50 кг» → ложно 02:50 и порча заголовка).
  // Невозможное («25:00», «8:70») не время: остаётся в тексте, как в EN-ветке.
  // Половину суток уточняет часть дня: рядом с часом («вечером в 8», «в 7
  // вечера») или поодаль, но до запятой («вечером встреча в 7»): в «завтра в
  // 10:00 врач, вечером кино» она про другое. Запятая не в счёт, пока перед
  // частью дня нет дела («завтра вечером, в 8 ужин») или его нет у самого часа
  // («ужин вечером, в 8», «встреча вечером, в 7 у метро»).
  const PART = '(утром|дн[её]м|вечером|ночью|утра|дня|вечера|ночи)';
  const WORD = '(утром|дн[её]м|вечером|ночью)'; // перед часом — только так: «через 3 дня в 10»
  const ONCE = `(?!\\sи\\s${WORD.replace('(', '(?:')})`; // «в 9 утром и вечером» — два раза, а не час
  const OWN = `(утра|дня|вечера|ночи|${WORD.replace('(', '(?:')}${ONCE})`; // «в 7 вечера и утром» — час назван
  text = text.replace(
    new RegExp(`^(\\s(?:(?:(?:во?|на|ко?|до)\\s)?(?:(?:следующ|эт|ближайш)\\S+\\s)?(?:\\d{1,2}\\s)?${DATE_WORD},?\\s)?${PART}),(?=\\s)`, 'i'),
    '$1',
  );
  // «Завтра в 9 30», «завтра к 9», «в полдень» — тот же час, записанный иначе.
  text = text.replace(/\sв\sполдень(?=[\s,])/i, ' в 12:00');
  const by9 = text.match(/\sк\s(?=(?:[01]?\d|2[0-3])[\s,])/i);
  if (by9 && !/\sв\s\d/i.test(text)) {
    const [before, rest] = [text.slice(0, by9.index), text.slice(by9.index! + by9[0].length)];
    const after = rest.replace(/^\d+/, '');
    const plain = new RegExp(`^(?:,|\\s(?:$|${NEAR}|\\d\\d[\\s,]|час|утр|дн[её]м|дня|вечер|ноч|${DATE_WORD}[\\s,]))`, 'i').test(after);
    const month = new RegExp(`^\\s(?:${Object.keys(MONTHS).join('|')}|числ)`, 'i').test(after);
    const verb = after.search(VERB) === 0;
    // «Ипотеку к 20» — число, «ужин к 7», «завтра к 8 в гости» — вечер: час остаётся в
    // названии, если не сказаны часть дня или день.
    const h = parseInt(rest, 10);
    const late = h > 7 && h < 13 && /ужин|гост[иь]|кино|театр|концерт/i.test(text.split(/\sвечером\s/i)[0]);
    const sure =
      new RegExp(`\\s${WORD}[\\s,]`, 'i').test(`${before} `) ||
      (new RegExp(`^\\s(?:час|${PART}[\\s,])`, 'i').test(after) && !/^12\s(?:час\S*\s)?ночи/i.test(rest)) ||
      (h !== 6 && h !== 7 && !late && new RegExp(`\\s${DATE_WORD}[\\s,]`, 'i').test(text));
    if (sure && !month && !/\d$/.test(before) && (plain || verb || (new RegExp(`\\s${DATE_WORD}$`, 'i').test(before) && !DATIVE.test(after)))) {
      text = `${before} в ${rest}`;
    }
  }
  const spoken = text.match(/\s(в\s(?:[01]?\d|2[0-3]))\s([0-5][05])(?=[\s,])/i);
  const minutes = !!spoken && !NOT_MINUTES.test(text.slice(spoken.index! + spoken[0].length));
  if (minutes) text = text.replace(spoken![0], ` ${spoken![1]}:${spoken![2]}`);
  let hourAt = -1; // где стоял вырезанный час — по нему выбирается день недели
  let clock = cut(
    new RegExp(`\\s(?:${WORD}\\s)?(?:(?:в|к|до|на|с)\\s)?([01]?\\d|2[0-3]):([0-5]\\d)(?:\\s${OWN})?,?(?=\\s)`, 'i'),
  );
  if (!clock) {
    const bare = new RegExp(
      `\\s(?:${WORD}\\s)?в\\s([01]?\\d|2[0-3])()(?:\\s(?:час(?:а|ов|ам)?(?:\\s${OWN})?|${OWN}))?,?(?=\\s)`,
      'gi',
    );
    for (const m of text.matchAll(bare)) {
      // «Раз в 3 дня» — промежуток, «ещё раз в 3 дня» — время.
      if (/(?:дня|час\S*),?$/i.test(m[0]) && /(?:^|\s(?!(?:ещ[её]|как|этот|\S+[ыио]й)\s)\S+)\sраза?$/i.test(text.slice(0, m.index))) continue;
      const named = / час|(?:утр|дн|веч|ноч)\S*$/i.test(m[0]);
      const before = text.slice(0, m.index);
      const after = text.slice(m.index + m[0].length);
      // «В 9, 10 и 11 классах» — перечень, а не час.
      if (named || !(counts(+m[2], !!m[1], before, after) || (m[0].endsWith(',') && /^\s*\d/.test(after)))) {
        clock = m;
        drop(m);
        break;
      }
    }
  }
  if (clock) {
    hourAt = clock.index!;
    let h = +clock[2];
    let part = (clock[1] ?? clock[4] ?? clock[5] ?? '').toLowerCase();
    if (!part) {
      const at = clock.index!; // час уже вырезан: с этого места — то, что стояло за ним
      // «В 9 врач, потом кино вечером»: диктовка запятых не ставит, а «и» до девяти
      // чаще соединяет людей — «в 7 встреча с Олей и Петей вечером».
      const next = h < 9 ? /,|\s(?:а|потом|затем)\s/ : /,|\s(?:а|и|потом|затем)\s(?!вечером|утром|дн[её]м|ночью)/;
      let from = text.lastIndexOf(',', at) + 1;
      // «Утром садик и в 9 врач кино вечером» — три дела, вечер не у врача.
      const third = h >= 9 && new RegExp(`\\s${WORD}\\s(?!рожд).*\\s(?:а|и|потом|затем)$`, 'i').test(text.slice(from, at));
      const tail = third || clock[0].endsWith(',') ? '' : text.slice(at).split(next)[0];
      // «Вечером гости, в 10 на рынок» — уже утро другого дела: с девяти место не в счёт.
      const ownless = h < 9 ? /^\s*$|^\s(?:у|со?|во?|на|около|возле)\s/i : /^\s*$/;
      if (from && !text.slice(from, at).trim() && ownless.test(tail)) {
        from = text.lastIndexOf(',', from - 2) + 1;
      }
      // «Таблетки утром и в 20», «вечером заказать такси на завтра на 7:00» — час другого дела.
      from += text.slice(from, at).match(/^.*\s(?:а|потом|затем)(?=\s|$)/)?.[0].length ?? 0;
      const head = text.slice(from, at);
      const left = !new RegExp(`\\s(?:и|или|на\\s${DATE_WORD})$`, 'i').test(head) &&
        head.match(new RegExp(`(\\S*)\\s${WORD}${ONCE}(?=[\\s,]|$)(?!\\sрожд)`, 'i'));
      const far =
        (left || null) ??
        tail.match(new RegExp(`^(\\s${DATE_WORD})\\s${WORD}(?=\\s)`, 'i')) ??
        tail.match(new RegExp(`(\\S*)\\s${WORD}\\s*$`, 'i'));
      // «С днём знаний» — праздник, а не время; «в 9 и вечером» — второй раз.
      if (far && !/^(?:с|и|или)$/i.test(far[1])) {
        part = far[2].toLowerCase();
        const i = (left ? from : at) + far.index! + far[1].length;
        const till = i + 1 + part.length;
        // «Врач, [вечером], кино», «встреча [вечером], с Олей» — запятая уходит с ней.
        const cutTo = text[till] === ',' && (text[i - 1] === ',' || (left && tail.trim())) ? till + 1 : till;
        text = text.slice(0, i) + text.slice(cutTo);
        if (i < at) hourAt -= cutTo - i;
      }
    }
    const day = !part && (minutes || !clock[3]) && !EARLY.test(whole) && !/^\s(?:утром|ночью)\s/i.test(text.slice(clock.index));
    if (day && h >= 1 && h <= 5) h += 12;
    if (/^дн/.test(part) && h >= 1 && h <= 6) h += 12; // «в 11 дня» — это 11:00
    if (/^веч/.test(part) && h >= 1 && h < 12) h += 12;
    if (/^ноч/.test(part) && h >= 9 && h <= 12) h = (h + 12) % 24; // 11 → 23, 12 → 0
    dueTime = `${pad2(h)}:${clock[3] || '00'}`;
  }

  // «Через N …» / «через неделю/месяц» — раньше остальных дат. «Через час
  // после еды» отсчитывают не от сейчас — остаётся в названии.
  const today = () => startOfDay(new Date());
  const relM = cut(/\sчерез\s(\d+)?\s?(день|дня|дней|неделю|недели|недель|месяц|месяца|месяцев),?(?=\s)(?!\sпосле\s(?!обеда|работы|школы|ужина|завтрака))/i);
  if (relM) {
    const n = relM[1] ? parseInt(relM[1], 10) : 1;
    const unit = relM[2].toLowerCase();
    if (unit.startsWith('д')) dueDate = toKey(addDays(today(), n));
    else if (unit.startsWith('н')) dueDate = toKey(addWeeks(today(), n));
    else dueDate = toKey(addMonths(today(), n));
  } else if (!dueTime) {
    // «Завтра менять повязку через 6 часов» — отсчёт не от сейчас.
    const m = text.match(/\sчерез\s(?:(\d+)\s|(пол(?:тора\s)?))?(минут[уы]?|час(?:а|ов)?),?(?=\s)(?!\sпосле\s)/i);
    // «Вечером тесто, через полчаса в духовку» — тоже.
    const before = text.slice(0, m?.index);
    const own = new RegExp(`^\\s(?:сегодня\\s)?(?:во?\\s)?(?!сегодня)(?:\\d{1,2}\\s)?(?:${DATE_WORD}|${WORD})\\s.*,$`, 'i');
    if (m && !own.test(before) && !/(?:^|\s(?!(?:на|до)\s)\S+)\s(?:после)?завтра\s/i.test(before)) {
      drop(m);
      const n = m[1] ? parseInt(m[1], 10) : m[2] ? (m[2].length > 3 ? 1.5 : 0.5) : 1;
      const at = inMinutes(n * (/^ч/i.test(m[3]) ? 60 : 1));
      dueDate = at.date;
      dueTime = at.time;
    }
  }

  // Период «с 10 по 25 [августа | .08]»: правая граница может нести месяц —
  // левая наследует его через windowFrom. Голая пара «с 3 по 5» — тоже период:
  // в планировщике «по» говорят про даты (часы — «до»); риск фраз вроде
  // «с 3 по 5 страницу» осознан — разбор виден в подсказке под полем.
  // Год в периоде не разбираем: годовые окна — в полной форме задачи.
  // Сматчившаяся, но невалидная конструкция («с 25 июня по 10 июня») блокирует
  // одиночный разбор дат: иначе он выгрыз бы «25 июня» из середины и оставил
  // в заголовке обрубок «с по 10 июня».
  let periodRejected = false;
  if (!dueDate) {
    const MON = '(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)';
    const m = text.match(
      new RegExp(`\\sс\\s(\\d{1,2})(?:\\s${MON}|\\.(\\d{1,2}))?\\sпо\\s(\\d{1,2})(?:\\s${MON}|\\.(\\d{1,2}))?(?=\\s)`, 'i'),
    );
    if (m) {
      const lMon = m[2] ? MONTHS[m[2].toLowerCase()] : m[3] ? parseInt(m[3], 10) - 1 : null;
      const rMon = m[5] ? MONTHS[m[5].toLowerCase()] : m[6] ? parseInt(m[6], 10) - 1 : null;
      const w = windowFrom(parseInt(m[1], 10), lMon, parseInt(m[4], 10), rMon);
      if (w) {
        startDate = w.start;
        dueDate = w.due;
        drop(m);
      } else {
        periodRejected = true;
      }
    }
  }

  // «День рождения 20 августа, купить подарок завтра» — срок у дела, а не у события.
  // «20 августа, в четверг» — уточнение: день недели тот же.
  const laterDay = (m: RegExpMatchArray, date: string) => {
    const DAY = `\\s(?:сегодня|завтра|послезавтра|во?\\s(${Object.keys(WEEKDAYS).join('|')}))(?=[\\s,])`;
    const day = m[0].endsWith(',') && text.slice(m.index! + m[0].length).match(new RegExp(DAY, 'i'));
    return day && !(day[1] && WEEKDAYS[day[1].toLowerCase()] === getISODay(new Date(`${date}T00:00`)));
  };
  // Когда делать — главнее, чем к чему: «завтра оплатить кредит до 20 числа», «в
  // четверг торт к субботе», «вечером сделать дз к пятнице». Только до запятой: «в
  // пятницу корпоратив, к четвергу забрать платье». Без «к», «до», «на» соседний
  // день — уточнение: «в пятницу 14 числа».
  const deedDay = (m: RegExpMatchArray) => {
    const DAY = `\\s(?:сегодня|завтра|послезавтра|во?\\s(?:${Object.keys(WEEKDAYS).join('|')}))`;
    const after = m[0].endsWith(',') ? '' : text.slice(m.index! + m[0].length).split(',')[0];
    let from = text.lastIndexOf(',', m.index! - 1) + 1;
    // «Завтра оплатить кредит, до 20 числа»: за запятой только сам срок.
    if (from && !text.slice(from, m.index).trim() && !after.trim()) from = text.lastIndexOf(',', from - 2) + 1;
    const before = text.slice(from, m.index);
    const rest = ` ${before}|${after} `;
    const near = /^\s(?:ко?|до|на)\s/i.test(m[0]) ? rest : rest.replace(new RegExp(`${DAY},?\\||\\|${DAY}(?=[\\s,])`, 'i'), ' ');
    if (new RegExp(`${DAY}(?=[\\s,|])`, 'i').test(near)) return true;
    if (!/^\s(?:ко?|до)\s/i.test(m[0])) return false;
    // Час или часть дня — тоже «когда», если от срока их отделяет само дело.
    const part = before.match(new RegExp(`(\\S*)\\s${WORD}\\s(?=\\S)`, 'i'));
    const hour = hourAt >= from && hourAt < m.index! && /^\s(?:\S+\s)?в\s/i.test(clock![0]) && VERB.test(`${text.slice(hourAt, m.index)} `);
    return !!hour || (!!part && part[1].toLowerCase() !== 'с');
  };

  // Конкретные даты: «15 июня [2027]», «15.06[.2027]». Вырезаем из текста
  // ТОЛЬКО валидную дату — иначе «2.50 кг» потерял бы «2.50» из заголовка.
  if (!dueDate && !periodRejected) {
    const m = text.match(
      new RegExp(`\\s${BEFORE_DATE}(\\d{1,2})(?:-?го)?\\s(${Object.keys(MONTHS).join('|')})(?:\\s(\\d{4}))?,?(?=\\s)`, 'i'),
    );
    if (m) {
      const d = explicitDate(parseInt(m[1], 10), MONTHS[m[2].toLowerCase()], m[3] ? parseInt(m[3], 10) : null);
      const street = /\sул(?:\.|иц\S+)$/i.test(text.slice(0, m.index)); // «на улицу 8 Марта»
      if (d && !street && !laterDay(m, d) && !(/^\s(?:ко?|до|на)\s/i.test(m[0]) && deedDay(m))) {
        dueDate = d;
        dropDate(m);
      }
    }
  }
  if (!dueDate && !periodRejected) {
    // «iOS 18.2», «обновить Safari до 18.2», «12.5 тысяч» — не даты. Считают после
    // дроби в родительном: «5.9 литра», а «5.9 литр молока купить» — дата.
    const VERSION = /\s(?:верси\S*|v|ios|ipados|macos|android|windows)$/i;
    const UPDATE = /\sобнов\S*\s\S*[a-z]\S*$/i; // «обновить цены на ozon до 5.9» — срок
    const UNIT = /^\s(?:тыс(?:яч[аи]?)?|млн|млрд|миллион(?:а|ов)|руб(?:л(?:я|ей))?|₽|%|процент(?:а|ов)|кг|г|км|м|л|мл|литр(?:а|ов)|метр(?:а|ов)|час(?:а|ов))(?=[\s,.])/i;
    let seen = 0;
    for (const m of text.matchAll(/\s(?:(к|до|на|с)\s)?(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?(,?)(?=\s)/gi)) {
      const before = text.slice(0, m.index);
      // Что шло следом до того, как вырезали час: «15.09 в 18 литр молока».
      const day = ` ${m[2]}.${m[3]}`;
      seen = whole.indexOf(day, seen) + day.length;
      const next = whole.slice(seen);
      // «Сдать новую версию до 15.09» — срок.
      if (VERSION.test(before) && !/^ \d\d\.0/.test(day) && !(m[1] && /верси\S*$/i.test(before))) continue;
      if (m[3].length === 1 && ((+m[2] < 6 && /\sрейтинг$/i.test(before)) || (/^до$/i.test(m[1]) && UPDATE.test(before)))) continue;
      // «15.09» так пишут только дату; «м Сокол», «г. Тверь» — не метры и граммы.
      if (UNIT.test(next) && !/^ \d\d\.0/.test(day) && !/^\s[мг]\.?\s\p{Lu}/u.test(next)) continue;
      // Перед запятой месяц — двумя цифрами: «Safari 18.2, проверить» — не
      // февраль. Но предлог, начало фразы и час следом («5.9, в 18:00») — дата.
      const loose = m[5] && m[3].length === 1 && !m[4] && !m[1] && before.trim();
      if (loose && (/\s(?:оценка|вес)$/i.test(before) || !/^,\s(?:в\s\d|\d{1,2}:)/.test(next))) continue;
      const d = explicitDate(parseInt(m[2], 10), parseInt(m[3], 10) - 1, m[4] ? parseInt(m[4], 10) : null);
      if (d && !laterDay(m, d) && !(m[1] && m[1] !== 'с' && deedDay(m))) {
        dueDate = d;
        drop(m);
        break;
      }
    }
  }

  if (!dueDate && !periodRejected) {
    // «Каждого 10 числа», «до 20 числа каждого месяца» — повтор, как «каждый
    // понедельник» ниже.
    const EVERY = 'кажд(?:ого|ое|ый)(?:\\sмесяца?)?';
    const NTH = `(?:не\\sпоз(?:днее|же)\\s(?:чем\\s)?)?${BEFORE_DATE}(\\d{1,2})(?:-?(?:го|е))?\\sчисл[ао]`;
    const every = text.match(
      new RegExp(`\\s(?:${EVERY}\\s${NTH}(?:\\s(?:каждого\\s)?месяца)?|${NTH}\\s${EVERY})(?:\\s[—–-])?(?=[\\s,])`, 'i'),
    );
    // «25 числа каждый сдаёт» — про людей: без «месяца» повтор только у «каждого
    // 10 числа», «каждое 25 число».
    // «20 - 25 числа», «с 20-го до 25-го числа», «за 3 дня до 25 числа» — срок не этот день.
    const range = /\s(?:\d{1,2}(?:-?го)?(?:\sчисла)?\s(?:[—–-]|до|по)|за\s(?:\S+\s){0,2}(?:день|дня|дней|сутки|недел\S+|месяц)\sдо)\s\d{1,2}(?:-?(?:го|е))?\sчисл/i.test(text);
    const rest = every && !nested && !range && /^\sкажд(?:ого|ое)\s|\sмесяц/i.test(every[0]) ? withoutRepeat(text, every, DOUBT_RU, !!dueTime) : null;
    // «Собрание 5-го класса», «у 2-го заказчика» — номер, «зарплата 5-го и 20-го» — перечень.
    const ORDINAL = '-?го(?:\\sчисла)?(?!\\s(?:класса|подъезда|этажа|корпуса|дома|отдела|размера|уровня|квартала|сезона|тура|курса|блока|тома|реб[её]нка|года|разряда|участка|кабинета|сорта)[\\s,.])';
    const m = every ?? text.match(new RegExp(`\\s${BEFORE_DATE}(\\d{1,2})(?:\\sчисла|${ORDINAL}),?(?=\\s)(?!\\sследующ)`, 'i'));
    // «После 20 числа», «счёт от 10 числа» — не срок.
    const numbered =
      !every && m && /го,?$/i.test(m[0]) &&
      (/[^\s,]$/.test(text.slice(0, m.index)) && /^\s(?!(?:на|за)\s)\S*(?:[ая]|[ое]го)[\s,.]/i.test(text.slice(m.index! + m[0].length)) ||
        (text.match(/\s\d{1,2}-?го(?=[\s,])/gi) ?? []).length > 1);
    const other = !every && m && (numbered || /\s(?:после|от)$/i.test(text.slice(0, m.index)) || deedDay(m));
    const day = m && !other ? parseInt(m[1] ?? m[2], 10) : 0;
    const d = nearestFutureDay(day, rest !== null);
    if (d) {
      dueDate = d;
      if (rest !== null) {
        text = rest;
        recurrence = { type: 'monthly', interval: 1, dayOfMonth: day };
      } else if (m && !every) dropDate(m);
    }
  }

  // Относительные дни (послезавтра — раньше завтра, иначе «завтра» съест начало)
  if (!dueDate) {
    // Один день или перечень: «понедельник и среду», «вт, чт», «в среду или в пятницу».
    const WD = `(?:${Object.keys(WEEKDAYS).join('|')})`;
    const list = (prep: string) => `(${WD}(?:(?:,\\s?|\\s(?:(?:и|или)\\s)?)(?:(?:${prep}кажд(?:ый|ую|ое))\\s)?${WD})*)`;
    const DAYS = list('во?|');
    const isoDays = (days: string) =>
      days
        .toLowerCase()
        .split(/[\s,]+/)
        .filter((w) => w in WEEKDAYS)
        .map((w) => WEEKDAYS[w]);
    const nearest = (days: string) => isoDays(days).map(nextWeekday).sort()[0];
    // У каждого дня свой час («в среду в 19 и в пятницу в 20») — срок по тому
    // дню, чей час взят; один час на всех — ближайший день перечня.
    const hours = hourAt >= 0 && (clock![0].endsWith(',') || /\sв\s\d{1,2}(?=[\s,])|\d:\d\d/.test(text.slice(hourAt)));
    const ofList = (m: RegExpMatchArray) => {
      const cutAt = hourAt - m.index!;
      return nearest(hours && cutAt > 0 && cutAt < m[0].length ? m[0].slice(0, cutAt) : m[0]);
    };
    const EVERY = new RegExp(`(?:\\sво?)?\\sкажд(?:ый|ую|ое)\\s${DAYS}(?:\\s[—–-])?(?=[\\s,])`, 'i');
    const every = text.match(EVERY);
    let by = text.match(
      new RegExp(`\\s(?:ко?|до)\\s(следующ(?:ему|его|ей)\\s)?(${Object.keys(WEEKDAYS_BY).join('|')}),?(?=\\s)`, 'i'),
    );
    // «В четверг торт к субботе», «вечером дз к пятнице», «за 2 дня до субботы».
    if (by && (deedDay(by) || /\sза\s(?:\d+\s)?(?:день|дня|дней|сутки|час(?:а|ов)?|недел\S+|месяц\S*)$/i.test(text.slice(0, by.index)))) by = null;
    if (cut(new RegExp(`\\s${BEFORE_DATE}сегодня,?(?=\\s)`, 'i'))) {
      dueDate = todayKey();
    } else if (cut(new RegExp(`\\s${BEFORE_DATE}послезавтра,?(?=\\s)`, 'i'))) {
      dueDate = toKey(addDays(today(), 2));
    } else if (cut(new RegExp(`\\s${BEFORE_DATE}завтра,?(?=\\s)`, 'i'))) {
      dueDate = toKey(addDays(today(), 1));
    } else if (every) {
      // Срок — ближайший такой день, повтор — каждую неделю. «Вторник или
      // четверг», «в среду в 19 и в пятницу в 20» одной задачей не повторить.
      dueDate = ofList(every);
      const tail = text.slice(every.index! + every[0].length);
      const HOUR = `(?:(?:(?:[вк]|со?)\\s)?\\d|(?:(?:рано\\s)?${WORD}|с\\sутра|в\\sобед|(?:до|после)\\s(?:обеда|работы))[\\s,])`;
      const twice =
        clock &&
        (/^\s(?:в\s\d|\d{1,2}:\d\d)/i.test(tail) ||
          (/[\s,]/.test(every[1]) && new RegExp(`\\s${WD}\\s${HOUR}.*[\\s,]${WD}\\s${HOUR}`, 'i').test(whole)));
      // «Бассейн каждый вторник, в субботу [баня]» — два дела, а не два дня одного:
      // за перечнем новое слово, а не «вечером», «с Олей», «в зале».
      // Запятая, вырезанная вместе с часом («в 17:00, четверг танцы»), здесь нужна.
      const said = (clock?.[0].endsWith(',') && `${text.slice(0, hourAt)},${text.slice(hourAt)}`.match(EVERY)) || every;
      const next = said.input!.slice(said.index! + said[0].length);
      const apart = /,\s?(?:во?\s|кажд)/i.test(said[1]);
      // «…и в пятницу на рисование», «…и в субботу в баню» — куда, а не где: тоже второе дело.
      const place = /\sво?\s/i.test(said[1]) ? '(?:со?|у)\\s|(?:во?|на)\\s\\S*[^\\sи]е(?=[\\s,])' : NEAR;
      const two =
        /\S/.test(text.slice(0, every.index)) &&
        (/\sво?\s|\sкажд/i.test(said[1]) || (said[1].includes(',') && isoDays(said[1]).length < 3)) &&
        !new RegExp(`^(?:\\s${WORD})?(?:\\s*$${apart ? '' : `|,|\\s(?:${place}|(?:после|перед|онлайн|дома)[\\s,])`})`, 'i').test(next);
      const rest = nested || twice || two || /\sили\s/i.test(every[1]) ? null : withoutRepeat(text, every, DOUBT_RU, !!dueTime);
      if (rest !== null) {
        text = rest;
        recurrence = { type: 'weekly', interval: 1, weekdays: [...new Set(isoDays(every[1]))].sort() };
      }
    } else if (by) {
      drop(by);
      const iso = WEEKDAYS_BY[by[2].toLowerCase()];
      dueDate = by[1] ? weekdayNextWeek(iso) : nextWeekday(iso);
    } else {
      // «В следующий понедельник» — до простых дней недели, иначе
      // «понедельник» распознался бы без «следующий» (ближайший, не тот).
      for (const [word, iso] of Object.entries(WEEKDAYS)) {
        const re = new RegExp(`\\s(?:(?:в|во|на)\\s)?следующ(?:ий|ую|ее)\\s${word},?(?=\\s)`, 'i');
        if (re.test(text)) {
          cut(re);
          dueDate = weekdayNextWeek(iso);
          break;
        }
      }
    }
    if (!dueDate) {
      const find = (s: string) => [...s.matchAll(new RegExp(`\\s(?:на\\s${list('')}|(?:(во?)\\s)?${DAYS})(?=[\\s,])`, 'gi'))];
      // «Отчёт за пятницу в понедельник» — срок понедельник.
      const noPast = find(text.replace(new RegExp(`\\sза\\s${WD}(?=[\\s,])`, 'gi'), (w) => ` ${'_'.repeat(w.length - 1)}`));
      const days = noPast.length ? noPast : find(text);
      // Час и день — из одной части фразы: «отчёт в понедельник, в четверг созвон в
      // 15». День с «на» — не дела: «билеты на пятницу в 19, купить в четверг».
      const end = clock?.[0].endsWith(',') ? hourAt : text.indexOf(',', hourAt);
      const own = days.filter(
        (d) => hourAt >= 0 && !d[1] && d.index >= text.lastIndexOf(',', hourAt - 1) + 1 && (end < 0 || d.index < end),
      );
      const pool = own.length ? own : days;
      // День с «в» главнее: «билеты на пятницу купить в понедельник», но не сразу за
      // запятой: «перенести на среду, в пятницу занята». Из двух с «в» срок — первый
      // («в понедельник сдать отчёт за пятницу»), а при «или» и «и» — ближайший.
      const inDays = pool.filter((d) => d[2]);
      const [m] = inDays.length && text[inDays[0].index - 1] !== ',' ? inDays : pool;
      const last = inDays.at(-1);
      const either =
        m === inDays[0] && last !== m && !hours &&
        /\s(?:или|и\sесли|также)(?:\s[^\s,]+){0,3}$|\sи$/i.test(text.slice(m.index + m[0].length, last!.index));
      if (m) {
        dueDate = either ? nearest(inDays.map((d) => d[0]).join(' ')) : ofList(m);
        // Из перечня вырезать нечего без обрубка: название цело.
        const rest = m[2] && m !== days.find((d) => d[2]);
        if (!either && !rest && !/[\s,]/.test(m[1] ?? m[3])) {
          // Запятая уходит с датой, если дальше нет другого дня.
          if (days.length === 1 && text[m.index + m[0].length] === ',') m[0] += ',';
          dropDate(m);
        }
      }
    }
  }

  // Части дня — как время по умолчанию; без даты означают «сегодня».
  if (!dueTime) {
    for (const [word, time] of Object.entries(DAY_PARTS)) {
      const at = text.replace(/\sс\sдн[её]м(?=\s)/gi, (m) => '_'.repeat(m.length)).search(new RegExp(`\\s${word}(?=\\s)`, 'i'));
      // «С днём рождения», «с днём знаний» — праздник, а не время.
      if (at >= 0 && !/\sс$/i.test(text.slice(0, at)) && !/^\s\S+\sрожд/i.test(text.slice(at))) {
        text = text.slice(0, at) + text.slice(at + 1 + word.length);
        dueTime = time;
        if (!dueDate) dueDate = todayKey();
        break;
      }
    }
  }

  // Явное время без даты («позвонить в 18:00») — как части дня: значит сегодня.
  // Иначе время терялось бы: dueTime обнулялся при пустой дате (см. return).
  if (dueTime && !dueDate) dueDate = todayKey();

  return {
    title: titleFrom(recurrence ? withoutEdge(text) : text, raw),
    dueDate,
    startDate,
    dueTime: dueDate ? dueTime : null,
    recurrence,
    priority,
    tags,
  };
}

// ---------------------------------------------------------------------------
// Английская грамматика. Зеркалит русскую по возможностям; отличия осознанны:
//  — числовая дата ТОЛЬКО через слэш «15/06» (день/месяц, порядок UK/AU/CA);
//    точечную «1.5» не берём — в EN точка это десятичный разделитель, и
//    «run 1.5 km» превратился бы в 1 мая. Американский порядок month/day
//    не делаем до подготовки US-фазы (решение из выписки i18n).
//  — части дня только предложные («in the morning», «at night», «tonight»):
//    голое «morning» — обычное существительное, «morning run» потерял бы слово.

export const WEEKDAYS_EN: Record<string, number> = {
  monday: 1, mon: 1,
  tuesday: 2, tues: 2, tue: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thurs: 4, thur: 4, thu: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
  sunday: 7, sun: 7,
};

// «May» — ещё и модальный глагол: «review may 3 drafts» распознается как
// 3 мая. Осознанный компромисс: форма «may need 3…» датой не является
// (между словом и числом глагол), а разбор виден в подсказке под полем.
const MONTHS_EN: Record<string, number> = {
  january: 0, jan: 0, february: 1, feb: 1, march: 2, mar: 2, april: 3, apr: 3,
  may: 4, june: 5, jun: 5, july: 6, jul: 6, august: 7, aug: 7,
  september: 8, sept: 8, sep: 8, october: 9, oct: 9, november: 10, nov: 10,
  december: 11, dec: 11,
};

// Длинные имена раньше коротких, иначе «tuesday» распознался бы как «tue»+хвост.
const byLenDesc = (a: string, b: string) => b.length - a.length;
const WEEKDAY_ALT = Object.keys(WEEKDAYS_EN).sort(byLenDesc).join('|');
// Полные имена дней можно писать голыми («gym friday»), сокращения — только
// с предлогом («on fri», «this sat»): голые «sat»/«sun»/«wed» — обычные
// английские слова («buy sun cream»), без предлога они съедали бы слово из
// заголовка и назначали ложную дату. Полное имя — от шести букв («thurs» — 5).
const WEEKDAY_FULL_ALT = Object.keys(WEEKDAYS_EN).filter((w) => w.length >= 6).sort(byLenDesc).join('|');
const MONTH_ALT = Object.keys(MONTHS_EN).sort(byLenDesc).join('|');

// Как BEFORE_DATE: «pay by June 20» не должно оставить «pay by».
const BEFORE_DATE_EN = '(?:(?:by|until|till|before|on|for|from)\\s)?';

const DAY_PARTS_EN: Record<string, string> = {
  morning: '09:00',
  afternoon: '14:00',
  evening: '19:00',
};

export const DATE_EN = `(?:today|tomorrow|tonight|(?:(?:on|this|next|by|until|till|before|for)\\s)?(?:${WEEKDAY_FULL_ALT})|(?:on|this|next|by|until|till|before|for)\\s(?:${WEEKDAY_ALT})|(?:${MONTH_ALT})\\s\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:st|nd|rd|th)?\\s(?:of\\s)?(?:${MONTH_ALT}))(?=[\\s,.|]|$)`;
const NEAR_EN = '(?:with|at|in|on|for|to|from|by|near)\\s';
const DEEDS_EN: Deeds = {
  parse: (raw) => parseQuickTaskEn(raw, true),
  split: /[,.;]\s(?:(?:and|but|then)\s)*|\s(?:and\sthen|and|but|then)\s/gi,
  verb: VERB_EN,
  day: new RegExp(`\\s(?!(?:after|since)\\s)\\S*\\s?${DATE_EN}`, 'i'),
  aim: new RegExp(`\\sfor\\s${DATE_EN}`, 'i'),
  weekday: new RegExp(`\\s(?:${WEEKDAY_ALT})(?=[\\s,.]|$)`, 'i'),
  pair: new RegExp(`${DATE_EN}\\|\\s${DATE_EN}`, 'i'),
  more: new RegExp(`^\\s${DATE_EN}\\s${NEAR_EN}`, 'i'),
  second: new RegExp(`^\\son\\s(?:${WEEKDAY_ALT})\\s(?!${NEAR_EN})`, 'i'),
};

const DOUBT_EN: Doubt = {
  before: /\s(?:not|for|from|by|after|since|until|till|before|of|and|or|but|almost|nearly|except|why|if|whether|when|that|than|like|around|about)\s*$|\s(?:bi-?weekly|every\s\S+\sweeks?)(?:\s|$)|\s(?:that|which|who|if|whether)\s[^,]*$|\s\d{1,2},?\s*$/i,
  after: new RegExp(`^[\\s,]+(?:(?:(?:and|or|to|until|till|thru|through|every|&|\\+)\\s+)?(?:${WEEKDAY_ALT})${DAY_END}|every\\sother\\s|(?:.*\\s)?(?:bi-?weekly|every\\s\\S+\\sweeks?)${DAY_END}|or\\s|of\\s|and\\s+(?:(?:on|at|by|every|the|morning|afternoon|evening|night)\\s|\\d)|at\\s\\d+\\s+and\\s)`, 'i'),
  day: new RegExp(
    `(?:^|\\s(?!(?:for|by|until|till|before|after|since|to|from|of)\\s)\\S+)\\s+(?:(?:on|this|next|every)\\s(?:${WEEKDAY_ALT})|(?:on\\s)?the\\s\\d{1,2}(?:st|nd|rd|th)|today|tomorrow|tonight|${WEEKDAY_FULL_ALT})${DAY_END}`, 'i'),
};
const STUB_EN = /\severy(?:\s(?:other|alternate|single|first|second|third|fourth|last|\d\S*))?$/i; // как STUB_RU

/** 12-часовое время в 24-часовое; час вне 1..12 — мусор, время не ставим. */
function from12h(h: number, suffix: string): number | null {
  if (h < 1 || h > 12) return null;
  if (suffix === 'am') return h === 12 ? 0 : h;
  return h === 12 ? 12 : h + 12;
}

function parseQuickTaskEn(raw: string, nested = false): ParsedTask {
  let text = ` ${raw} `;
  let dueDate: string | null = null;
  let startDate: string | null = null;
  let dueTime: string | null = null;
  let recurrence: Recurrence | null = null;
  let priority: Priority = 0;
  const tags: string[] = [];

  const cut = (re: RegExp) => {
    const m = text.match(re);
    if (m) text = text.replace(m[0], ' ');
    return m;
  };
  const dropDate = (m: RegExpMatchArray) => {
    // «First [monday] of every month» — как в русской ветке.
    if (/^\sof\s(?:every|each)\smonth[\s,]/i.test(text.slice(m.index! + m[0].length))) return;
    if (!STUB_EN.test(text.slice(0, m.index))) text = `${text.slice(0, m.index)} ${text.slice(m.index! + m[0].length)}`;
  };

  // Схема та же, что в русской ветке: текст обёрнут пробелами, распознанные
  // токены заменяются пробелом, границы слов — пробельный lookahead.

  for (;;) {
    const m = cut(/\s#([^\s#]+)(?=\s)/);
    if (!m) break;
    tags.push(m[1]);
  }

  const prioM = cut(/\s(!{1,3})(?=\s)/);
  if (prioM) priority = Math.min(3, prioM[1].length) as Priority;

  const deed = nested ? null : byDeed(text, DEEDS_EN);
  if (deed) return { ...deed, priority, tags };

  // «At 9 30», «tomorrow by 9» — тот же час, записанный иначе.
  text = text.replace(
    new RegExp(`(\\sat\\s\\d{1,2})\\s([0-5][05])(?=[\\s,])(?!\\s(?:\\S*[^s\\s]s|people|min|km|kg|%|(?:of\\s)?(?:${MONTH_ALT}))[\\s,])`, 'i'),
    '$1:$2',
  );
  if (!/\sat\s\d/i.test(text)) {
    text = text.replace(new RegExp(`(\\s${DATE_EN})\\sby\\s(?=(?:[1-589]|1\\d|2[0-3])[\\s,])|(^|\\s[^\\s\\d]\\S*)\\sby\\s(?=(?:[1-589]|1\\d|2[0-3])\\s${DATE_EN})`, 'i'), '$1$2 at ');
  }

  // Время: «at 18:30», «6:30pm», «at 6pm», «at 8 in the evening», «at 6» →
  // 06:00, «at noon»/«at midnight». Правило то же, что у дат ниже: вырезается
  // ТОЛЬКО валидное время — «at 13pm» и «99:30» остаются в тексте (это
  // опечатка, а не время; кламп придумал бы за человека то, чего он не писал).
  let bareHour = false; // голое «at 9» — утро или вечер? уточнит «tonight»
  {
    const m = text.match(/\s(?:(?:at|by|until|till|before|for|from)\s)?(\d{1,2}):(\d{2})(?:\s?(am|pm))?,?(?=\s)/i);
    if (m) {
      const rawH = parseInt(m[1], 10);
      const mm = parseInt(m[2], 10);
      const suffix = m[3]?.toLowerCase();
      const h = suffix ? from12h(rawH, suffix) : rawH <= 23 ? rawH : null;
      if (h != null && mm <= 59) {
        dueTime = `${pad2(h)}:${pad2(mm)}`;
        text = text.replace(m[0], ' ');
        bareHour = !suffix && rawH >= 1 && rawH < 12;
      }
    }
  }
  if (!dueTime) {
    const m = text.match(/\s(?:(?:at|by|until|till|before|for|from)\s)?(\d{1,2})\s?(am|pm),?(?=\s)/i);
    if (m) {
      const h = from12h(parseInt(m[1], 10), m[2].toLowerCase());
      if (h != null) {
        dueTime = `${pad2(h)}:00`;
        text = text.replace(m[0], ' ');
      }
    }
  }
  if (!dueTime) {
    // «At 8 in the evening» — как русское «в 8 вечера»: часть дня уточняет
    // половину суток и вырезается вместе с часом. Раньше голого «at H»,
    // иначе тот забрал бы час и оставил «in the evening» мусором в заголовке.
    const m = text.match(/\sat\s(\d{1,2})\s(?:in\sthe\s|this\s)(morning|afternoon|evening)(?=\s)/i);
    if (m) {
      let h = parseInt(m[1], 10);
      if (m[2].toLowerCase() !== 'morning' && h >= 1 && h < 12) h += 12;
      if (h <= 23) {
        dueTime = `${pad2(h)}:00`;
        text = text.replace(m[0], ' ');
      }
    }
  }
  if (!dueTime) {
    const m = text.match(/\sat\s(\d{1,2}),?(?=\s)/i);
    if (m) {
      const h = parseInt(m[1], 10);
      if (h <= 23 && !countsEn(h, text.slice(m.index! + m[0].length))) {
        dueTime = `${pad2(h >= 1 && h <= 5 && !EARLY_EN.test(raw) ? h + 12 : h)}:00`;
        text = text.replace(m[0], ' ');
        bareHour = h >= 1 && h < 12;
      }
    } else if (cut(/\sat\snoon(?=\s)/i)) {
      // Только с предлогом: голые noon/midnight — обычные существительные
      // («buy midnight snack»), как и части дня ниже.
      dueTime = '12:00';
    } else if (cut(/\sat\smidnight(?=\s)/i)) {
      dueTime = '00:00';
    }
  }

  // «In 3 days» / «in a week» — раньше остальных дат, как «через N» в русской.
  const today = () => startOfDay(new Date());
  const relM = cut(/\sin\s(?:(\d+)|an?)\s(day|days|week|weeks|month|months)(?=\s)(?!\safter\s)/i);
  if (relM) {
    const n = relM[1] ? parseInt(relM[1], 10) : 1;
    const unit = relM[2].toLowerCase();
    if (unit.startsWith('d')) dueDate = toKey(addDays(today(), n));
    else if (unit.startsWith('w')) dueDate = toKey(addWeeks(today(), n));
    else dueDate = toKey(addMonths(today(), n));
  } else if (!dueTime) {
    // «Run 5 km in 30 minutes» — длительность, а не срок: перед ней число.
    const m = text.match(/\sin\s(?:(\d+)|an?|half\san)\s(minutes?|hours?)(?=\s)(?!\safter\s)/i);
    const own = new RegExp(`^\\s(?!today)(?:this\\s(?:morning|afternoon|evening)|${DATE_EN})\\s.*,$`, 'i');
    if (m && !own.test(text.slice(0, m.index)) && !/\d\S*(?:\s\p{L}+)?$/u.test(text.slice(0, m.index))) {
      text = text.replace(m[0], ' ');
      const at = inMinutes((m[1] ? parseInt(m[1], 10) : /\shalf\s/i.test(m[0]) ? 0.5 : 1) * (/^h/i.test(m[2]) ? 60 : 1));
      dueDate = at.date;
      dueTime = at.time;
    }
  }

  // Период «from 10 to 25 June» / «from June 10 to June 25». Правая граница
  // ОБЯЗАНА нести месяц: голое «from 9 to 5» — рабочие часы и живые обороты,
  // а не даты. Левая может быть голой — месяц наследует от правой (через
  // границу месяца/года — назад, см. windowFrom). Слэш-даты «from 10/06…»
  // не разбираем: «from 1/2 to 3/4» — imperial-дроби, а не окно.
  // Сматчившаяся, но невалидная конструкция блокирует одиночный разбор
  // месячных дат — как в русской ветке, чтобы не выгрызть кусок из середины.
  let periodRejected = false;
  if (!dueDate) {
    const tok = `(?:(${MONTH_ALT})\\s)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s(${MONTH_ALT}))?`;
    const m = text.match(new RegExp(`\\sfrom\\s${tok}\\sto\\s${tok}(?=\\s)`, 'i'));
    if (m) {
      const mon = (pre?: string, post?: string) =>
        pre ? MONTHS_EN[pre.toLowerCase()] : post ? MONTHS_EN[post.toLowerCase()] : null;
      const rMon = mon(m[4], m[6]);
      if (rMon != null) {
        const w = windowFrom(parseInt(m[2], 10), mon(m[1], m[3]), parseInt(m[5], 10), rMon);
        if (w) {
          startDate = w.start;
          dueDate = w.due;
          text = text.replace(m[0], ' ');
        } else {
          periodRejected = true;
        }
      }
    }
  }

  // «On friday pay rent by June 20», «this evening do homework for friday» — когда
  // делать главнее, чем к чему.
  const deedDay = (m: RegExpMatchArray) =>
    /^\s(?:by|until|till|before|for)\s/i.test(m[0]) &&
    new RegExp(`^\\s(?:${WEEKDAY_FULL_ALT})\\s|\\s(?:today|tomorrow|tonight|this\\s(?:morning|afternoon|evening)|on\\s(?:${WEEKDAY_ALT}))(?=[\\s,|])`, 'i').test(
      `${text.slice(0, m.index).split(',').at(-1)} |${m[0].endsWith(',') ? '' : text.slice(m.index! + m[0].length).split(',')[0]} `,
    );

  // Конкретные даты: «15 June [2027]», «June 15[, 2027]» (порядковые st/nd/rd/th
  // допустимы), «15/06[/2027]». Вырезается только валидная дата — правило то же.
  // Запятая допустима перед годом («June 15, 2027») и хвостом после даты
  // («June 15, prep docs») — вырезается вместе с датой, чтобы не сиротела.
  if (!dueDate && !periodRejected) {
    const m = text.match(
      new RegExp(`\\s${BEFORE_DATE_EN}(?:the\\s)?(\\d{1,2})(?:st|nd|rd|th)?\\s(?:of\\s)?(${MONTH_ALT})(?:,?\\s(\\d{4}))?,?(?=\\s)`, 'i'),
    );
    if (m) {
      const d = explicitDate(parseInt(m[1], 10), MONTHS_EN[m[2].toLowerCase()], m[3] ? parseInt(m[3], 10) : null);
      if (d && !deedDay(m)) {
        dueDate = d;
        dropDate(m);
      }
    }
  }
  if (!dueDate && !periodRejected) {
    const m = text.match(
      new RegExp(`\\s${BEFORE_DATE_EN}(${MONTH_ALT})\\s(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s(\\d{4}))?,?(?=\\s)`, 'i'),
    );
    if (m) {
      const d = explicitDate(parseInt(m[2], 10), MONTHS_EN[m[1].toLowerCase()], m[3] ? parseInt(m[3], 10) : null);
      if (d && !deedDay(m)) {
        dueDate = d;
        dropDate(m);
      }
    }
  }
  if (!dueDate) {
    const m = text.match(new RegExp(`\\s${BEFORE_DATE_EN}(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}))?(?=\\s)`, 'i'));
    if (m) {
      // «1/2», «3/4», «5/8» — обыкновенные дроби (полдюйма, три четверти
      // и прочие imperial-размеры), а не даты: однозначный числитель меньше
      // однозначного знаменателя 2/3/4/8 без года датой не считаем.
      // «5/9», «15/6», «05/08» — по-прежнему даты (день/месяц).
      const day = parseInt(m[1], 10);
      const mon = parseInt(m[2], 10);
      const fraction =
        !m[3] && m[1].length === 1 && m[2].length === 1 && day < mon && [2, 3, 4, 8].includes(mon);
      const d = fraction ? null : explicitDate(day, mon - 1, m[3] ? parseInt(m[3], 10) : null);
      if (d) {
        dueDate = d;
        text = text.replace(m[0], ' ');
      }
    }
  }

  // «By the 25th» — как «до 25 числа»; «on the 2nd floor» — не дата, поэтому
  // «on the» только в конце фразы.
  if (!dueDate && !periodRejected) {
    // «The 10th of every month» — повтор, как «каждого 10 числа».
    const every = text.match(/(?:\s(?:by|on|until|till|before))?\sthe\s(\d{1,2})(?:st|nd|rd|th)\sof\s(?:every|each)\smonth(?:\s[—–-])?(?=[\s,])/i);
    // «From the 20th to the 25th», «3 days before the 25th» — как в русской ветке.
    const range = /\s(?:\d\S*\s(?:to|until|till|through|thru|[—–-])|(?:days?|weeks?)\sbefore)\sthe\s\d/i.test(text);
    const rest = every && !nested && !range ? withoutRepeat(text, every, DOUBT_EN) : null;
    const m =
      every ??
      text.match(/\s(?:(?:by|until|till|before)\sthe\s(\d{1,2})(?:st|nd|rd|th)(?=\s)(?!\sof\s)|on\sthe\s(\d{1,2})(?:st|nd|rd|th)(?=\s*$))/i);
    // «Tomorrow pay rent by the 15th» — день дела главнее срока внутри него.
    const deed = !every && m && (/\s(?:today|tomorrow|tonight)(?=[\s,])/i.test(text) || deedDay(m));
    const day = m && !deed ? parseInt(m[1] ?? m[2], 10) : 0;
    const d = nearestFutureDay(day, rest !== null);
    if (d) {
      dueDate = d;
      if (rest !== null) {
        text = rest;
        recurrence = { type: 'monthly', interval: 1, dayOfMonth: day };
      } else if (m && !every) text = text.replace(m[0], ' ');
    }
  }

  // Относительные дни («day after tomorrow» — раньше «tomorrow», иначе
  // «tomorrow» съел бы середину фразы и оставил мусор в заголовке).
  if (!dueDate) {
    const every = text.match(new RegExp(`(?:\\son)?\\severy\\s(${WEEKDAY_ALT})(?:\\s(morning|afternoon|evening|night))?(?:\\s[—–-])?(?=[\\s,])`, 'i'));
    if (cut(new RegExp(`\\s${BEFORE_DATE_EN}today,?(?=\\s)`, 'i'))) {
      dueDate = todayKey();
    } else if (cut(new RegExp(`\\s${BEFORE_DATE_EN}(?:the\\s)?day\\safter\\stomorrow(?=\\s)`, 'i'))) {
      dueDate = toKey(addDays(today(), 2));
    } else if (cut(new RegExp(`\\s${BEFORE_DATE_EN}tomorrow,?(?=\\s)`, 'i'))) {
      dueDate = toKey(addDays(today(), 1));
    } else if (every) {
      const iso = WEEKDAYS_EN[every[1].toLowerCase()];
      dueDate = nextWeekday(iso);
      const rest = nested ? null : withoutRepeat(text, every, DOUBT_EN);
      if (rest !== null) {
        text = rest;
        recurrence = { type: 'weekly', interval: 1, weekdays: [iso] };
        // «Every friday evening at 7» — 19:00, без часа — как «this evening», «tonight».
        const part = every[2]?.toLowerCase();
        if (part && !dueTime) dueTime = DAY_PARTS_EN[part] ?? '19:00';
        else if (dueTime && dueTime < '12' && bareHour && part && part !== 'morning') dueTime = `${+dueTime.slice(0, 2) + 12}${dueTime.slice(2)}`;
      }
    } else {
      // «Next monday» — до простых дней недели (ближайший ≠ на следующей неделе).
      const nextM = cut(new RegExp(`\\s${BEFORE_DATE_EN}next\\s(${WEEKDAY_ALT}),?(?=\\s)`, 'i'));
      if (nextM) {
        dueDate = weekdayNextWeek(WEEKDAYS_EN[nextM[1].toLowerCase()]);
      } else {
        // Сокращения — только после предлога (см. WEEKDAY_FULL_ALT выше).
        const wdRe = `\\s(?:(?:on|this|by|until|till|before|for)\\s(${WEEKDAY_ALT})|(${WEEKDAY_FULL_ALT})),?(?=\\s)`;
        const wdM = [...text.matchAll(new RegExp(wdRe, 'gi'))].find((m) => !deedDay(m));
        if (wdM) {
          dropDate(wdM);
          dueDate = nextWeekday(WEEKDAYS_EN[(wdM[1] ?? wdM[2]).toLowerCase()]);
        }
      }
    }
  }

  // Части дня; «tonight» = сегодня вечером. Без даты означают «сегодня».
  if (!dueTime) {
    const partM = cut(/\s(?:in\sthe|this)\s(morning|afternoon|evening)(?=\s)/i);
    if (partM) {
      dueTime = DAY_PARTS_EN[partM[1].toLowerCase()];
      if (!dueDate) dueDate = todayKey();
    } else if (cut(/\sat\snight(?=\s)/i)) {
      dueTime = '22:00';
      if (!dueDate) dueDate = todayKey();
    }
  }
  if (cut(/\stonight(?=\s)/i)) {
    if (!dueTime) {
      dueTime = '19:00';
    } else if (bareHour) {
      // «Tonight at 9» — вечер: голый час без am/pm поднимаем во вторую
      // половину суток. Явные «9am»/«21:00» tonight не переписывает.
      dueTime = `${pad2(parseInt(dueTime.slice(0, 2), 10) + 12)}:${dueTime.slice(3)}`;
    }
    if (!dueDate) dueDate = todayKey();
  }

  if (dueTime && !dueDate) dueDate = todayKey();

  return {
    title: titleFrom(recurrence ? withoutEdge(text) : text, raw),
    dueDate,
    startDate,
    dueTime: dueDate ? dueTime : null,
    recurrence,
    priority,
    tags,
  };
}

// Ключи словаря — русские строки, перевод в момент вызова (t в колбэке рендера,
// не в константе модуля — константы вычисляются до setLang).
const PRIORITY_HINT: Record<Priority, string> = { 0: '', 1: '!низкий', 2: '!!средний', 3: '!!!высокий' };

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Короткая подсказка под полем быстрого ввода — что распознано. */
export function describeParsed(p: ParsedTask, note?: string | null): string | null {
  const parts: string[] = [];
  if (p.dueDate) {
    const label = p.startDate
      ? formatDueRange(p.startDate, p.dueDate)
      : formatDueDate(p.dueDate);
    // Английский месяц — имя собственное: «December 31», но «tomorrow».
    const month = getLang() === 'en' && /^[A-Z][a-z]+\s\d/.test(label);
    const weekday = t(WEEKDAY_LABELS[isoWeekday(p.dueDate) - 1]);
    parts.push(
      (month ? label : lowerFirst(label)) +
        (p.recurrence?.type === 'weekly' ? `, ${getLang() === 'en' ? weekday : weekday.toLowerCase()}` : ''),
    );
    if (p.dueTime) parts.push(t('в {time}', { time: p.dueTime }));
    // «напомню» — про этот день и час, а не про каждый повтор: следующий встаёт после отметки.
    if (note) parts.push(note);
  }
  // «17 августа, пн · каждую неделю», «… · каждую неделю по Вт, Чт», «… · каждый месяц 10-го числа».
  // Дни повтора — словами, когда по дате их не видно: их несколько или первый раз
  // перенесли на другой день.
  const own = p.dueDate && p.recurrence?.type === 'weekly' && p.recurrence.weekdays.join() === String(isoWeekday(p.dueDate));
  if (own) parts.push(t('каждую неделю'));
  else if (p.recurrence)
    parts.push(`${p.recurrence.type === 'weekly' ? t('каждую неделю') : t('каждый месяц')} ${lowerFirst(describeRecurrence(p.recurrence))}`);
  if (p.priority > 0) parts.push(t(PRIORITY_HINT[p.priority]));
  for (const tag of p.tags) parts.push(`#${tag}`);
  return parts.length ? parts.join(' · ') : null;
}
