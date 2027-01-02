import { getLang } from './i18n';

// Числа словами: микрофон клавиатуры пишет и «в 9», и «в девять». Слова становятся
// цифрами только там, где это час или срок («в девять», «через два дня», «двадцатого
// января»), а дальше решает общий разбор (nlDate.ts): «в три магазина» — не час.
// Без lookbehind: до iOS 16.4 Safari на нём не загрузил бы приложение вовсе.

const ONES = 'один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать двадцать'.split(' ');
const TO = 'часу двум трем четырем пяти шести семи восьми девяти десяти одиннадцати двенадцати'.split(' '); // «к девяти»
const NTH = 'перв втор треть четверт пят шест седьм восьм девят десят одиннадцат двенадцат тринадцат четырнадцат пятнадцат шестнадцат семнадцат восемнадцат девятнадцат двадцат'.split(' '); // «девятого», «девятое»
const ONES_EN = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');
const MORE: Record<string, number> = { двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, тридцат: 30, пару: 2, две: 2, час: 1, четверти: 15, пятнадцати: 15, двадцати: 20, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50 };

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
const MINUTES = '(?:ноль[\\s-](?:ноль|пять)|(?:двадцать|тридцать|сорок|пятьдесят)(?:\\sпять)?|десять|пятнадцать)';
const MONTH = '(?:январ|феврал|март|апрел|ма|июн|июл|август|сентябр|октябр|ноябр|декабр)[ая]';
/** «Раз в час», «60 км в час», «500 руб в час», «уложиться в час» — не время. */
const PER_HOUR = /(?:\d|\s(?:раза?|км|километр\S*|рубл\S*|руб\.?|р\.?|₽|доллар\S*|евро|тысяч\S*|человека?|штук|литр\S*|страниц\S*|уложиться|успеть))$/i;
/** За полчаса до часа — половина первого; часы и минуты врозь, как их и говорят. */
const before = (h: number, m: number) => `${h > 1 ? h - 1 : 12} ${m}`;
const pad = (n: number) => String(n).padStart(2, '0');

/** Что искать (впереди всегда пробел) и чем заменить; null — оставить как есть. */
type Rule = [RegExp, (words: string[], head: string, rest: string, one: boolean) => string | null];
const re = (body: string) => new RegExp(`\\s${body}`, 'gi');
/** «В 10 забрать торт к вечеру»: час дела уже назван, «к вечеру» — не про него. «К вечеру в семь» — про него. */
const part = (word: string): Rule[1] => (_, head, rest, one) => {
  const before = /(?:\sв\s\d{1,2}|\d:\d\d)\s(?!\d\d$|час\S*$)\S/i.test(head);
  return one && (before || (word === 'утром' && /^\s(?!в\s\d).*(?:\sв\s\d|\d:\d\d)/i.test(rest))) ? null : word;
};
/** «К вечеру пятницы»: такой срок разбор дат не знает — остаётся словами. «К вечеру встречи», «к обеду с друзьями» — событие. */
const OF_DAY = '(?!\\s(?:понедельника|вторника|среды|четверга|пятницы|субботы|воскресенья))';
const PARTY = `${OF_DAY}(?!\\s(?:со?\\s|встреч))`;
/** «В двадцать пятый кабинет» — не 20 часов. */
const HOURS = `двадцать\\s(?:один|два|три)|${any(ONES.slice(1, 19))}|двадцать(?!\\s(?:${any([...ONES.slice(0, 9), 'одно'])}${END}|${any(NTH.slice(0, 9))}[аоуыи]))`;
/** «Два часов в ремонт», «выставка часов в 19:00» — сами часы. */
const SHOP = new RegExp(`(?:\\d|\\s(?:${any(ONES)}|${any(TO)}|ремонт|выставк\\S|магазин\\S*|мастерск\\S*|для))$`, 'i');
const RU: Rule[] = [
  [re(`час(?:ов|иков)\\sв(?=\\s(?:\\d|${any(ONES)}))`), (_, head) => (SHOP.test(head) ? null : 'в')],
  [re(`в\\s(час(?=\\s${MINUTES}${END})|${HOURS})(?:\\s(${MINUTES}))?${END}(?!\\sчас(?:а|ов)?\\s${MINUTES})`), ([h, m]) => `в ${num(h)}${m ? ` ${pad(num(m))}` : ''}`],
  [re(`в\\sчас${END}(?!\\sпик)`), (_, head) => (PER_HOUR.test(head) ? null : 'в 1')],
  [re(`в\\sпол(?:овин[еу]\\s|[-\\s]?)(${any(NTH.slice(0, 12))}(?:ого|его))${END}`), ([h]) => `в ${before(num(h), 30)}`],
  [re(`(?:в\\s)?без\\s(четверти|пятнадцати|двадцати(?:\\sпяти)?|десяти|пяти)\\s(?:минут\\s)?(час|${any(ONES.slice(0, 12))})${END}`), ([m, h]) => `в ${before(num(h), 60 - num(m))}`],
  [re(`к\\s(${any(TO)})${END}`), ([h]) => `к ${num(h)}`],
  [re(`с\\s(?:самого\\s)?утр(?:а|еца)(?:\\sпораньше)?${END}(?!\\s(?:до|и\\sдо))${OF_DAY}`), part('утром')],
  [re(`(?:в\\sобед${END}${OF_DAY}|к\\sобеду${END}${PARTY})`), part('днём')],
  [re(`к\\sвечеру${END}${PARTY}`), part('вечером')],
  [re(`через\\s(пару|две|тридцать|сорок|${any(ONES)})(?=\\s(?:день|дня|дней|недел|месяц|час|минут))`), ([n]) => `через ${num(n)}`],
  // «До двадцать третьего» — число, а «до третьего этажа» — нет.
  [re(`до\\s((?:двадцать|тридцать)\\s${any(NTH.slice(0, 9))}(?:ого|его)|(?:двад|трид|\\S+над)цатого)(?=[,.!?;]|$|\\s(?:и|а|потом|ещ[её])\\s)`), ([n]) => `до ${num(n)}-го`],
  [re(`(${ORDINAL})(?=\\s(?:${MONTH}|числ[ао])${END}|\\sпо\\s(?:${ORDINAL}|\\d))`), ([n], head) => (/\s(?:про|насч[её]т|об?|за)$/i.test(head) ? null : String(num(n)))],
];
const EN: Rule[] = [
  [re(`at\\s(${ONES_EN.join('|')})(?:\\s(ten|fifteen|(?:twenty|thirty|forty|fifty)(?:[-\\s]five)?))?${END}(?!\\s(?:go|time|another|point|place|of)${END})`), ([h, m]) => `at ${num(h)}${m ? ` ${num(m)}` : ''}`],
  [re(`at\\shalf\\spast\\s(${ONES_EN.join('|')})${END}`), ([h]) => `at ${num(h)} 30`],
  [re(`in\\s(${ONES_EN.slice(1).join('|')})(?=\\s(?:day|week|month|hour|minute)s)`), ([n]) => `in ${num(n)}`],
];

/** Текст с часами и сроками цифрами и обратная замена: что сроком не стало, в
 *  названии остаётся словами. one — это одно дело, а не вся наговорённая фраза. */
export function spokenNumbers(raw: string, one = false): { text: string; restore: (s: string) => string } {
  const subs: [string, string][] = [];
  let text = ` ${raw}`;
  for (const [rule, to] of getLang() === 'en' ? EN : RU)
    text = text.replace(rule, (all: string, ...rest: (string | number)[]) => {
      const at = rest.findIndex((x) => typeof x === 'number');
      const from = rest[at] as number;
      const digits = to(rest.slice(0, at) as string[], text.slice(0, from), text.slice(from + all.length), one);
      if (digits === null) return all;
      subs.push([digits, all.slice(1)]);
      // «В девять десять страниц»: час вырезан, а «10» — уже не минуты.
      const tail = digits.match(/^(?:в|at)\s\d+\s(\d+)$/);
      if (tail) subs.push([tail[1], all.slice(1).split(/\s/).slice(2).join(' ')]);
      return ` ${digits}`;
    });
  // «В 9» — не начало «в 9 30», «5 января» — не хвост «25 января»: меняем целыми словами,
  // длинные раньше. Одинаковые цифры — словами последнего: первое могло стать сроком.
  const whole = (digits: string) => new RegExp(`(^|\\s)${digits}${END}`, 'i');
  const mine = [...new Map(subs)].filter(([digits]) => !whole(digits).test(raw)).sort(([a], [b]) => b.length - a.length);
  return { text: text.slice(1), restore: (s) => mine.reduce((out, [digits, words]) => out.replace(whole(digits), (_, gap: string) => gap + words), s) };
}
