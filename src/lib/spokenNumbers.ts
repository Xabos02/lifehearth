import { getLang } from './i18n';

// Числа словами: микрофон клавиатуры пишет и «в 9», и «в девять». Слова становятся
// цифрами только там, где это час или срок («в девять», «через два дня», «двадцатого
// января»), а дальше решает общий разбор (nlDate.ts): «в три магазина» — не час.
// Без lookbehind: до iOS 16.4 Safari на нём не загрузил бы приложение вовсе.

const ONES = 'один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать двадцать'.split(' ');
const TO = 'часу двум трем четырем пяти шести семи восьми девяти десяти одиннадцати двенадцати'.split(' '); // «к девяти»
const NTH = 'перв втор треть четверт пят шест седьм восьм девят десят одиннадцат двенадцат тринадцат четырнадцат пятнадцат шестнадцат семнадцат восемнадцат девятнадцат двадцат'.split(' '); // «девятого», «девятое»
const ONES_EN = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');
const MORE: Record<string, number> = { двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, тридцат: 30, пару: 2, две: 2, час: 1, четверти: 15, пятнадцати: 15, двадцати: 20, fifteen: 15, thirty: 30, forty: 40 };

/** «Двадцать пять» и «двадцать пятого» — 25. */
const num = (words: string): number =>
  words.toLowerCase().replace(/ё/g, 'е').split(/[\s-]+/).reduce((sum, word) => {
    const nth = word.replace(/(?:ого|его|ое|е)$/, '');
    return sum + (MORE[word] ?? MORE[nth] ?? Math.max(ONES.indexOf(word), TO.indexOf(word), ONES_EN.indexOf(word), NTH.indexOf(nth)) + 1);
  }, 0);

// Длинные раньше: «двенадцать» — не «две».
const any = (words: string[]) => `(?:${[...words].sort((a, b) => b.length - a.length).join('|').replace(/е/g, '[её]')})`;
const END = '(?=[\\s,.!?:;]|$)';
const ORDINAL = `(?:(?:двадцать|тридцать)\\s)?(?:${any(NTH)}(?:ого|его|ое|е)|тридцат(?:ого|ое))`;
const MINUTES = '(?:ноль\\sпять|(?:двадцать|тридцать|сорок|пятьдесят)(?:\\sпять)?|десять|пятнадцать)';
const MONTH = '(?:январ|феврал|март|апрел|ма|июн|июл|август|сентябр|октябр|ноябр|декабр)[ая]';
/** «Раз в час», «60 км в час» — не время. */
const PER_HOUR = /(?:\d|\s(?:раза?|км|километр\S*|рубл\S*|тысяч\S*|человека?|штук|литр\S*|страниц\S*))$/i;
/** За полчаса до часа — половина первого; часы и минуты врозь, как их и говорят. */
const before = (h: number, m: number) => `${h > 1 ? h - 1 : 12} ${m}`;
const pad = (n: number) => String(n).padStart(2, '0');

/** Что искать (впереди всегда пробел) и чем заменить; null — оставить как есть. */
type Rule = [RegExp, (words: string[], head: string) => string | null];
const re = (body: string) => new RegExp(`\\s${body}`, 'gi');
const RU: Rule[] = [
  [re(`час(?:ов|иков)\\sв(?=\\s(?:\\d|${any(ONES)}))`), (_, head) => (/(?:\d|[ьи])$/.test(head) ? null : 'в')],
  [re(`в\\s(двадцать\\s(?:один|два|три)|${any(ONES.slice(1))})(?:\\s(${MINUTES}))?${END}`), ([h, m]) => `в ${num(h)}${m ? ` ${pad(num(m))}` : ''}`],
  [re(`в\\sчас${END}(?!\\sпик)`), (_, head) => (PER_HOUR.test(head) ? null : 'в 1')],
  [re(`в\\sпол(?:овин[еу]\\s|[-\\s]?)(${any(NTH.slice(0, 12))}(?:ого|его))${END}`), ([h]) => `в ${before(num(h), 30)}`],
  [re(`(?:в\\s)?без\\s(четверти|пятнадцати|двадцати(?:\\sпяти)?|десяти|пяти)\\s(?:минут\\s)?(час|${any(ONES.slice(0, 12))})${END}`), ([m, h]) => `в ${before(num(h), 60 - num(m))}`],
  [re(`к\\s(${any(TO)})${END}`), ([h]) => `к ${num(h)}`],
  [re(`с\\s(?:самого\\s)?утр(?:а|еца)(?:\\sпораньше)?${END}(?!\\s(?:до|и\\sдо))`), () => 'утром'],
  [re(`(?:в\\sобед|к\\sобеду)${END}`), () => 'днём'],
  [re(`к\\sвечеру${END}`), () => 'вечером'],
  [re(`через\\s(пару|две|тридцать|сорок|${any(ONES)})(?=\\s(?:день|дня|дней|недел|месяц|час|минут))`), ([n]) => `через ${num(n)}`],
  [re(`(${ORDINAL})(?=\\s(?:${MONTH}|числ[ао])${END}|\\sпо\\s(?:${ORDINAL}|\\d))`), ([n]) => String(num(n))],
];
const EN: Rule[] = [
  [re(`at\\s(${ONES_EN.join('|')})(?:\\s(fifteen|thirty|forty[-\\s]five))?${END}`), ([h, m]) => `at ${num(h)}${m ? ` ${num(m)}` : ''}`],
  [re(`at\\shalf\\spast\\s(${ONES_EN.join('|')})${END}`), ([h]) => `at ${num(h)} 30`],
  [re(`in\\s(${ONES_EN.slice(1).join('|')})(?=\\s(?:day|week|month|hour|minute)s)`), ([n]) => `in ${num(n)}`],
];

/** Текст с часами и сроками цифрами и обратная замена: что сроком не стало, в
 *  названии остаётся словами. */
export function spokenNumbers(raw: string): { text: string; restore: (s: string) => string } {
  const subs: [string, string][] = [];
  let text = ` ${raw}`;
  for (const [rule, to] of getLang() === 'en' ? EN : RU)
    text = text.replace(rule, (all: string, ...rest: (string | number)[]) => {
      const at = rest.findIndex((x) => typeof x === 'number');
      const digits = to(rest.slice(0, at) as string[], text.slice(0, rest[at] as number));
      if (digits === null) return all;
      subs.push([digits, all.slice(1)]);
      // «В девять десять страниц»: час вырезан, а «10» — уже не минуты.
      const tail = digits.match(/^(?:в|at)\s\d+\s(\d+)$/);
      if (tail) subs.push([tail[1], all.slice(1).split(/\s/).slice(2).join(' ')]);
      return ` ${digits}`;
    });
  const mine = subs.filter(([digits]) => !raw.includes(digits));
  return { text: text.slice(1), restore: (s) => mine.reduce((out, [digits, words]) => out.replace(digits, words), s) };
}
