import { getLang, t as tr } from './i18n';
import { DATE_EN, DATE_WORD, parseQuickTask, VERB, VERB_EN, WEEKDAYS, WEEKDAYS_BY, WEEKDAYS_EN } from './nlDate';
import { spokenNumbers } from './spokenNumbers';

// Наговорённая строка — по делу на кусок: «позвонить маме потом купить лампочки а в
// пятницу врач в девять». Диктовка клавиатуры приходит и без запятых, поэтому
// граница — не знак, а слова: «потом», «ещё», новый день, следующий
// глагол. Не уверены хоть в одном куске — строка остаётся одним делом: письмо и
// мысль с двумя глаголами резать нельзя, а склеенное разделит «Разобрать точнее».

export interface Piece {
  row: string;
  /** День, названный раньше и действующий на это дело: «завтра», «вечером». */
  lead: string;
}

type Kind =
  | 'word'
  | 'day'
  | 'hour'
  | 'part' // «вечером»: час примерный и действует на следующие дела
  | 'prep' // «после школы», «обязательно»: вступление к делу
  | 'skip' // «ну», «надо»: в название не идёт
  | 'then' // «потом»
  | 'also' // «ещё»
  | 'and'
  | 'but'; // «а в пятницу»

interface Lexicon {
  tokens: [Kind, RegExp][];
  verb: (word: string) => boolean;
  /** Ждут второго глагола: «сходить в магазин купить хлеб», «напомнить мужу забрать». */
  leads: RegExp;
  /** Дело без глагола: «врач», «собрание». */
  event: RegExp;
  adjective: RegExp;
  preposition: RegExp;
  /** Глаголы, которым прямое дополнение не нужно: «и поговорить с мастером». */
  alone: RegExp;
  /** Глагол, которому больше ничего не нужно: «позавтракать», «заправиться». */
  whole: RegExp;
  pronoun: RegExp;
  /** Сборы к делу, а не новое: «врач в среду, взять полис». */
  along: RegExp;
  /** Глагол нужен и второму: «позвонить маме, потом папе». */
  call: RegExp;
  /** С этого начинают не дело, а обращение: «Приходите». */
  order: RegExp;
  /** «Приедут внуки надо пирог испечь»: с этого слова — дело. */
  need: RegExp;
  /** Второй глагол без союза и запятой — новое дело. */
  bare: boolean;
}

const END = '(?=[\\s,.!?:;…]|$)';
const sticky = (body: string) => new RegExp(`(?:${body})${END}`, 'iuy');
const word = (body: string) => new RegExp(`^(?:${body})$`, 'i');

const RU: Lexicon = {
  tokens: [
    ['then', sticky('(?:(?:а|и|ну|но)\\s)?(?:потом|затем|после\\sэтого|дальше|далее)(?:\\sуже)?')],
    ['also', sticky('(?:(?:а|и|да|ну)\\s){0,2}(?:(?:плюс\\s)?(?:ещ[её]|также)(?!\\s(?:раз|один|одну|одно|бы|чуть|немного|больше)[\\s,.])|плюс(?![,.]|\\s(?:и|а|потом)\\s)|кстати|кроме\\sтого|заодно)')],
    ['day', sticky(`с\\s\\d{1,2}(?:\\s\\p{L}+|\\.\\d{1,2})?\\sпо\\s\\d{1,2}(?:\\s(?:числ[ао]|\\p{L}+[ая])|\\.\\d{1,2})?`)],
    ['day', sticky(`(?:(?:во?|на|ко?|до|со?|кажд(?:ый|ые|ую|ое|ого))\\s)?(?:(?:следующ|эт|ближайш)\\S+\\s)?(?:\\d{1,2}(?:-?го)?\\s)?${DATE_WORD}`)],
    ['day', sticky('на\\s(?:этой|следующей|той)\\sнеделе|на\\sвыходных|в\\sконце\\s(?:недели|месяца|года)|раз\\sв\\s(?:день|неделю|месяц|год)|(?:пн|вт|ср|чт|пт|сб)-(?:вт|ср|чт|пт|сб|вс)|кажд(?:ый|ое|ую)\\s(?:день|утро|вечер|неделю|месяц|год)|по\\s(?:понедельник|вторник|сред|четверг|пятниц|суббот|воскресень|утр|вечер|выходн|будн)(?:ам|ям|ым)|ежедневно')],
    ['hour', sticky('с\\s\\d{1,2}\\sдо\\s\\d{1,2}(?:\\s(?:утра|дня|вечера))?|(?:(?:в|к|до|с)\\s)?(?:[01]?\\d|2[0-3]):[0-5]\\d(?:\\s(?:утра|дня|вечера|ночи))?|(?:в|к)\\s(?:[01]?\\d|2[0-3])(?:\\s[0-5][05])?(?:\\sчас(?:а|ов|ам)?)?(?:\\s(?:утра|дня|вечера|ночи|утром|дн[её]м|вечером|ночью))?|в\\sполдень|через\\s(?:\\d+\\s)?(?:полчаса|минут[уы]?|час(?:а|ов)?)')],
    ['part', sticky('(?:рано\\s)?утром|дн[её]м|вечером|ночью|(?:до|после)\\sобеда')],
    ['prep', sticky('(?:после|до|перед)\\s(?:(?!этого)\\S+(?=\\s\\S*(?:ть|ти|чь)(?:ся|сь)?[\\s,.])|него|не[её]|них|ним|ней|ними)|до\\sэтого|перед\\sэтим|по\\s(?:дороге|пути)|обязательно|срочно|не(?=\\sзабыть)')],
    ['skip', sticky('ну|так(?!\\sназываем)|блин|значит|короче|в\\sобщем|вот|слушай|ладно|итак|сначала|первым\\sделом|(?:мне\\s)?(?:надо|нужно|необходимо)(?:\\s(?:бы|будет|ещ[её](?!\\sраз)))*')],
    ['and', sticky('и|да\\sи')],
    ['but', sticky('а|но')],
  ],
  verb: (w) => VERB.test(` ${w} `),
  leads: word('помочь|попросить|напомнить|сказать|поручить|научить|предложить|позвать|уговорить|договориться|решить|успеть|попробовать|постараться|начать|закончить|забыть|собраться|пойти|сходить|съездить|поехать|зайти|заехать|забежать|заскочить|выйти|научиться|учиться'),
  event: word('при(?:д|ед|вез|нес|лет)\\S*т|гости|поликлиника|больница|аптека|магазин|банк|почта|рынок|прогулка|репетиция|медосмотр|примерка|врач|доктор|стоматолог|зубной|логопед|педиатр|окулист|терапевт|невролог|ортодонт|ветеринар|психолог|массаж|при[её]м|прививка|анализы|узи|мрт|рентген|зал|тренировка|тренажерка|тренаж[её]рка|бассейн|йога|пилатес|плавание|танцы|футбол|хоккей|теннис|бег|пробежка|секция|кружок|рисование|музыка|шахматы|гимнастика|матч|урок|уроки|занятие|занятия|репетитор|лекция|семинар|пара|экзамен|зач[её]т|контрольная|консультация|встреча|собрание|созвон|совещание|план[её]рка|звонок|интервью|собеседование|презентация|переговоры|конференция|обед|ужин|завтрак|свидание|праздник|свадьба|юбилей|утренник|корпоратив|вечеринка|концерт|кино|театр|спектакль|выставка|экскурсия|фотограф|фотосессия|стрижка|маникюр|педикюр|парикмахер|барбер|косметолог|поезд|самол[её]т|рейс|смена|дежурство|доставка|курьер|мастер|сантехник|электрик|уборка|стирка|ремонт|шиномонтаж|техосмотр|сервис|дача|баня|рыбалка|отпуск|дедлайн|день\\sрождения|день|субботник'),
  adjective: /(?:ая|ое|ее|ый|ий|ой)$/i,
  preposition: word('со?|у|во?|на|ко?|до|за|по|из|от|для|об?|при|без|через|под|над|про|возле|около'),
  alone: word('позвонить|написать|сходить|съездить|зайти|заехать|поехать|пойти|записаться|поговорить|заплатить|встретиться|погулять|отпроситься|убраться'),
  whole: /(?:ться|завтракать|обедать|ужинать|пылесосить|гулять|бегать)$/i,
  pronoun: word('его|е[её]|их|ему|ей|им|там|туда|обратно|вс[её]'),
  along: word('не|взять|захватить|принести|надеть|иметь'),
  call: word('позвонить|написать'),
  order: /(?:ите|йте)(?:сь)?$/i,
  need: /надо|нужно|необходимо/i,
  bare: true,
};

const EN: Lexicon = {
  tokens: [
    ['then', sticky('(?:and\\s)?(?:then|after\\sthat|next)(?!\\s(?:week|month|year|to|mon|tue|wed|thu|fri|sat|sun))')],
    ['also', sticky('(?:and\\s)?also|plus')],
    ['day', sticky(`(?:(?:by|until|till|before|for|from|every)\\s)?${DATE_EN}|in\\s(?:\\d+|an?)\\s(?:days?|weeks?|months?)`)],
    ['hour', sticky('from\\s\\d{1,2}\\sto\\s\\d{1,2}|(?:(?:at|by)\\s)?\\d{1,2}(?::\\d\\d)?\\s?(?:am|pm)|(?:at|by)\\s\\d{1,2}(?::\\d\\d|\\s[0-5][05])?|at\\s(?:noon|midnight)|in\\s(?:\\d+|an?|half\\san)\\s(?:minutes?|hours?)')],
    ['part', sticky('(?:in\\sthe|this)\\s(?:morning|afternoon|evening)|at\\snight')],
    ['skip', sticky("so|well|ok|okay|first|i\\s(?:need|have)\\sto|need\\sto|don't\\sforget\\sto")],
    ['and', sticky('and')],
    ['but', sticky('but')],
  ],
  verb: (w) => VERB_EN.test(` ${w} `),
  leads: word('go|ask|tell|remind'),
  event: word('doctor|dentist|vet|gym|yoga|training|practice|class|lesson|exam|meeting|call|interview|lunch|dinner|breakfast|party|concert|movie|theat(?:er|re)|haircut|flight|train|appointment|delivery|cleaning|birthday'),
  adjective: /(?!)/,
  preposition: word('with|at|in|on|for|to|from|by|near|of|about'),
  alone: word('call|text|email|write|go'),
  whole: /(?!)/,
  pronoun: word('it|them|him|her|there|back'),
  along: word("no|don't|bring|take"),
  call: word('call|text|email'),
  order: /(?!)/,
  need: /need|have/i,
  bare: false,
};

interface Token {
  kind: Kind;
  text: string;
  /** Знаки после слова, как в тексте, и что они значат: запятая, конец или ничего. */
  tail: string;
  end: '' | ',' | '.';
}

// «ул. Ленина», «10 шт. яиц» — точка сокращения, а не конца.
const SHORT = /^(?:ул|г|д|кв|корп|стр|тел|доб|руб|шт|уп|кг|гр?|л|мл|мин|час|им|пр|пер|пл|обл|р|см|т|п|с|st|dr|mr|mrs|no|etc|\d+)$/i;

/** Сроки без дня: разбор дат их не знает или ждёт часа, но делом они не станут. */
const VAGUE = /^(?:кажд|ежедн|раз|по\s|на\s|в\sконце|\p{L}{2}-|every|с\s\d+\sдо|from)/iu;

function tokenize(line: string, lex: Lexicon): Token[] {
  const out: Token[] = [];
  let at = 0;
  while (at < line.length) {
    let kind: Kind = 'word';
    let text = '';
    for (const [k, re] of lex.tokens) {
      re.lastIndex = at;
      const m = re.exec(line);
      if (!m) continue;
      const last = at + m[0].length >= line.replace(/[\s.,!?:;…]+$/, '').length;
      // «Оставить на потом», «позвонить потом» — слово самого дела, а не граница.
      if ((k === 'then' || k === 'also') && (last || /^(?:на|не|яндекс)$/i.test(out.at(-1)?.text ?? ''))) continue;
      // «В 3 магазина», «в 5 кабинете» — не час, «1.5 кг» — не день; «с днём рождения» — не время.
      if ((k === 'hour' || k === 'day') && !VAGUE.test(m[0]) && !parseQuickTask(line.slice(at).split(/[.,:!;…]\s/)[0].split(' ').slice(0, 5).join(' '))[k === 'day' ? 'dueDate' : 'dueTime']) continue;
      if (k === 'part' && /^с$/i.test(out.at(-1)?.text ?? '')) continue;
      [kind, text] = [k, m[0]];
      break;
    }
    text ||= /^\S+/.exec(line.slice(at))![0];
    const clean = text.replace(/[\s,.!?:;…]+$/, '') || text;
    const tail = line.slice(at + clean.length).match(/^[,.!?:;…]*/)![0];
    at += clean.length + tail.length;
    const dash = /^\s[-–—](?=\s)/.exec(line.slice(at))?.[0] ?? '';
    at += dash.length;
    while (line[at] === ' ') at++;
    const stop = /[.!;…]/.test(tail) && !(kind === 'word' && tail === '.' && SHORT.test(clean));
    const token: Token = { kind, text: clean, tail: tail + dash, end: stop ? '.' : (dash && kind === 'word') || (tail && tail[0] !== '.' && !(tail === ':' && kind !== 'word' && out.length)) ? ',' : '' };
    // «Каждый вт, чт», «в понедельник и среду», «в пятницу 15 января» — один срок.
    const and = out.at(-1)?.kind === 'and';
    const prev = out.at(and ? -2 : -1);
    if (kind === 'day' && prev?.kind === 'day' && BARE.test(clean) && (and || prev.end === ',' || /\d/.test(prev.text) !== /\d/.test(clean))) {
      const link = and ? ` ${out.pop()!.text}` : '';
      Object.assign(prev, token, { text: `${prev.text}${prev.tail}${link} ${clean}` });
    } else out.push(token);
  }
  return out;
}

/** День без предлога: «четверг», «15 января», «January 15». */
const BARE = new RegExp(`^(?:\\d|[a-z]{3,9}\\s\\d|(?:${[WEEKDAYS, WEEKDAYS_BY, WEEKDAYS_EN].flatMap(Object.keys).join('|')})$)`, 'i');

// Чужое письмо, ссылка или телефон: слова похожи, а дел для себя в них нет.
export const LETTER = /(?:^|\n)коллеги\s*(?:[,!\n]|$)|https?:|www\.|\?|\+?\d[\d ()-]{8,}|(?:^|\s)(?:ваш|your\s|привет|здравствуй|добр(?:ый|ое|ого)\s|спасибо|уважаем|просим|просьба|сообщаем|напоминаем|приглашаем|прошу\s|с\sуважением|(?:hi|hello|dear|thanks)[\s,.!])/i;

/** После этих слов мысль не закончена: «в субботу или воскресенье», «узнать, когда в среду врач». */
const HANGS = /^(?:или|либо|бы|иногда|когда|если|что|чтобы|как|пока|котор\S+|сколько|ли|где|куда|кто|кроме|начиная|по|не|or|when|if|that|until|except|starting|what)$/i;

/** С этих слов мысль продолжается: «решить, что подарить», «узнать, где купить», «мастера, который починит». */
const CLAUSE = /^(?:что|чтобы|чего|чему?|ч[её]м|как|где|куда|откуда|когда|кто|кого|кому?|кем|зачем|почему|сколько|ли|есть|если|можно|(?:котор|как)(?:ый|ой|ая|ую|ое|ие|ые|их|им|ого|ому))$/i;
/** «Купить хлеб и быстро приготовить ужин»: слово после «и» — про следующий глагол. */
const HOW = /^(?:быстро|вместе|сразу|там|туда|всем|вс[её]|все|ничего|хорошо|красиво|ещ[её]|его|е[её]|их|ей|ему|им|где|куда|что|как|когда|(?!вино|зерно|окно|кино|пшено)\S{2,}но)$/i;

/** «Сколько стоит ремонт», «которую отдала в химчистку»: у придаточного уже есть своё сказуемое. */
const SAID = /(?:[аеиоуюя]т|[аеиоуыя]л[аои]?)(?:ся|сь)?$/i;

const DUE: Kind[] = ['day', 'hour', 'part'];
const isDay = (t: Token) => t.kind === 'day' && !/^(?:ко?|до|со?|by|until|till|before|from)\s/i.test(t.text);

/** Дела наговорённой строки; null — это одно дело. */
export function speechSplit(raw: string): Piece[] | null {
  // ponytail: минута речи — около 900 знаков; длиннее — это уже письмо.
  if (raw.length > 1500 || raw.split(/\s/).length < 4 || LETTER.test(raw)) return null;
  const lex = getLang() === 'en' ? EN : RU;
  const { text, restore } = spokenNumbers(raw.replace(/\s+/g, ' ').trim());
  const all = tokenize(text, lex);
  if (HANGS.test(all[0].text)) return null;
  numbered(all, lex);
  if (all[0].kind === 'word' && all[0].tail.includes(':')) return null; // «Идея: …. …»
  // «Дела на завтра: …» — заголовок в строке: день не у первого дела, а у всех.
  const head = all.findIndex((t) => t.tail.includes(':'));
  if (head > 0 && all[head].kind !== 'word' && all.slice(0, head).every((t) => t.kind === 'word' && !t.end)) return null;
  const event = (i: number) =>
    lex.event.test(all[i]?.text ?? '') || (lex.adjective.test(all[i]?.text ?? '') && !all[i].end && lex.event.test(all[i + 1]?.text ?? ''));

  interface Deed {
    from: number;
    at: number; // первое слово
    words: number;
    verb: boolean;
    event: boolean;
    waits: boolean; // «сходить …» ещё без своего «купить»
    day: boolean;
    date?: string;
    hour: boolean;
    part: boolean;
    strong: boolean;
    lead: string;
    near: string; // день прошлого дела: «поезд в субботу, выехать в 6:30»
  }
  const start = (from: number, strong: boolean, lead: string, near: string): Deed => ({ from, at: -1, words: 0, verb: false, event: false, waits: false, day: false, hour: false, part: false, strong, lead, near });
  // «Завтра. Первое: …», «Завтра: …» — день всего списка.
  const headed = all[0].kind === 'day' && all[0].end !== '';
  const deeds: Deed[] = [start(0, false, '', '')];
  let lead = '';
  let sure = false;

  const take = (i: number) => {
    const deed = deeds.at(-1)!;
    const t = all[i];
    if (t.kind === 'word') {
      if (lex.verb(t.text)) {
        deed.waits = lex.leads.test(t.text);
        deed.verb = true;
      }
      if (!deed.words) [deed.at, deed.event] = [i, event(i)];
      deed.words++;
      return;
    }
    if (isDay(t)) [deed.day, deed.date] = [true, t.text];
    if (t.kind === 'hour') deed.hour = true;
    if (t.kind === 'part') deed.part = true;
  };

  for (let i = 0; i < all.length; ) {
    if (all[i].kind === 'word' && (i === 0 || deeds.at(-1)!.words === 0)) {
      take(i++);
      continue;
    }
    // Мост — всё между словами двух дел: связки, сроки, вступления.
    let c = i;
    while (c < all.length && all[c].kind !== 'word') c++;
    const deed = deeds.at(-1)!;
    const bridge = all.slice(i, c);
    const at = c < all.length && deed.words ? cutAt(i, c, deed, bridge) : -1;
    if (at < 0) {
      for (let k = i; k < c; k++) take(k);
    } else {
      for (let k = i; k < at; k++) take(k);
      const has = (...kinds: Kind[]) => bridge.some((t) => kinds.includes(t.kind));
      // Новое предложение — новый день: «Завтра врач. Купить хлеб», но «Завтра врач. Потом аптека».
      const dot = !headed && !has('then') && all.slice(i - 1, at).some((t) => t.end === '.');
      if (dot) lead = '';
      // В тот же день: «в пять забрать сына, потом в аптеку», «перед ней прогон», «и заодно
      // померить давление», «врач в среду в 9 и в 12 обед».
      const after = deed.hour && (has('then') || bridge.some((t) => t.kind === 'prep' && /\s(?:не|ни|эт)/i.test(t.text)));
      const along = deed.date && !/^кажд/i.test(deed.date) && bridge.some((t) => /заодно/i.test(t.text));
      if (!lead && (after || along)) lead = deed.date ?? tr('Сегодня');
      const own = all.slice(at, c).map((t) => t.kind);
      if (deed.date && own[0] === 'and' && !own.includes('day') && (own.includes('hour') || own.includes('part'))) lead = deed.date;
      // «Торт на субботу, в пять забрать сына» — «на» не о том, когда делать.
      const near = dot || /^(?:кажд|every|на\s|for\s)/i.test(deed.date ?? '') ? '' : (deed.date ?? deed.near);
      deeds.push(start(at, has('then', 'also'), lead, near));
      for (let k = at; k < c; k++) take(k);
    }
    // День, с которого начали дело, — и для следующих: «завтра врач, потом аптека».
    // Часть дня — только когда день не назван: «вечером проверить уроки, погладить».
    if (!deeds.at(-1)!.words) {
      const head = all.slice(deeds.at(-1)!.from, c);
      const days = head.filter((t) => t.kind === 'day');
      if (days.length) lead = days.find((t) => isDay(t) && !/^(?:кажд|every)/i.test(t.text))?.text ?? '';
      else lead ||= head.find((t) => t.kind === 'part')?.text ?? '';
    }
    if (c < all.length) take(c);
    i = c + 1;
  }

  /** Где начинается новое дело: номер слова от i до c или −1. */
  function cutAt(i: number, c: number, left: Deed, bridge: Token[]): number {
    /** У глагола своё дополнение: «отправить счета», «позвонить». */
    const own = (k: number) => {
      const object = all[k + 1];
      return lex.alone.test(all[k].text) || (object?.kind === 'word' && !all[k].end && !lex.preposition.test(object.text) && !lex.pronoun.test(object.text));
    };
    if (i === c && lex.preposition.test(all[i - 1].text)) return -1; // «для Насти», «до шести» — не глагол
    const need = bridge.findIndex((t) => t.kind === 'skip' && lex.need.test(t.text));
    const has = (...kinds: Kind[]) => bridge.some((t) => kinds.includes(t.kind));
    const place = (k: Kind) => i + bridge.findIndex((t) => t.kind === k);
    const verb = lex.verb(all[c].text);
    const named = event(c);
    const prep = lex.preposition.test(all[c].text);
    const due = bridge.some((t) => DUE.includes(t.kind));
    let n = c; // конец слов нового дела
    while (n < all.length && all[n].kind === 'word' && !(n > c && all[n - 1].end)) n++;
    const ends = all.slice(c, Math.min(n, c + 6)).some((t) => lex.verb(t.text)); // «маме позвонить»
    const stops = all.slice(i - 1, c).map((t) => t.end);
    const stop = stops.includes('.') ? stops.lastIndexOf('.') : stops.lastIndexOf(',');
    const yes = (at: number, strong = true) => {
      sure ||= strong;
      return at;
    };

    if (HANGS.test(all[i - 1].text)) return -1;
    // «Позвонить маме, а лучше заехать» — поправка.
    if (/^(?:лучше|можно|только)$/i.test(all[i - 1].text) && all[i - 2]?.kind === 'but' && stop < 0 && !has('then', 'also', 'and', 'but')) return -1;
    if (stop >= 0 && stops[stop] === '.') return yes(i + stop);
    // «Починить велосипед: заменить цепь, подкачать колёса» — одно дело с пояснением.
    const colon = (t: Token) => t.kind === 'word' && t.tail.includes(':');
    if (colon(all[i - 1]) ? !due || verb : all.slice(left.from, i - 1).some(colon)) return -1;
    // «А завтра не проспать», «а в субботу можно в кино»: назван новый срок — новое дело.
    if (has('but') && !/^нет$/i.test(all[c].text) && all.slice(place('but'), c).some((t) => DUE.includes(t.kind))) return yes(place('but'));
    if (CLAUSE.test(all[c].text) || (prep && CLAUSE.test(all[c + 1]?.text ?? ''))) return -1;
    // «Чтобы он потом перезвонил», «узнать где можно починить»: у придаточного ещё нет глагола.
    const hang = all.slice(left.from, i).map((t) => CLAUSE.test(t.text)).lastIndexOf(true);
    const open = hang >= 0 && !all.slice(left.from + hang + 1, i).some((t, k, a) => lex.verb(t.text) || (k < a.length - 1 && SAID.test(t.text)));
    if (open && stop < 0 && (has('then') ? !verb && !named && !ends : verb && !has('and', 'also', 'but'))) return -1;
    // «Учить английский дальше по учебнику», «next meeting» — не граница.
    if (has('then') && (verb || (named && lex.bare) || stop >= 0 || due || (!prep && lex.verb(all[n - 1].text)) || !/^(?:дальше|далее|next)$/i.test(all[place('then')].text))) return yes(place('then'));
    if (has('also')) {
      if (left.words === 1 && !left.verb && !left.event) return -1; // «молоко ещё купить»
      const list = prep && !due && left.words > 1 && /\s/.test(all[place('also')].text); // «…и ещё в банк»
      return verb || named || ends || (due && !prep) || list ? yes(place('also')) : -1;
    }
    if (left.event && lex.along.test(all[c].text) && !has('prep')) return -1;
    // «А не завтра», «но лучше в среду» — поправка, а не дело.
    if (has('but') && /^(?:не|нет|лучше|можно|только)$/i.test(all[c].text)) return -1;
    if (has('but')) return due || verb || named || ends ? yes(place('but')) : -1;
    // «Купить хлеб, молоко, сыр помыть окна»: «сыр» — ещё из перечисления, граница — глагол.
    const listed = left.verb && lex.verb(all[left.at].text) && all.slice(left.at, i - 1).some((t) => t.end === ',');
    if (listed && !verb && !due && ends && !lex.verb(all[n - 1].text) && own(all.findIndex((t, k) => k >= c && lex.verb(t.text)))) return -1;
    // «Встреча с Анной в 15, обсудить отпуск», «позвонить в школу, узнать про экскурсию».
    if (stop >= 0 && !all.slice(i + stop, c).some((t) => DUE.includes(t.kind)) && (left.event || lex.call.test(all[left.at].text)) && /^(?:обсудить|узнать|уточнить|спросить)$/i.test(all[c].text) && !DUE.includes(all[n]?.kind)) return -1;
    if (stop >= 0) {
      const fits =
        verb ||
        (named && (left.event || left.day || left.hour || left.part || due)) ||
        (ends && (left.verb || left.event)) ||
        (due && !prep && (left.verb || left.day));
      if (fits) return yes(i + stop);
      if (!due) return -1;
    }
    if (left.waits && verb && !stops.includes(',')) return -1;
    /** Прежнее дело сказано целиком: «купить хлеб», «позавтракать», но не «начать готовить». */
    const told = left.verb && (lex.verb(all[i - 1].text) ? lex.whole.test(all[i - 1].text) && !left.waits : left.words > 1);
    const full = told || (left.event && (left.hour || left.part || due));
    // «Показания передать и за интернет заплатить»: дополнение впереди глагола.
    const done = left.verb && !lex.verb(all[left.at].text) && lex.verb(all[i - 1].text) && !lex.leads.test(all[i - 1].text);
    if (need >= 0 && (verb || ends) && (left.event || done || (left.verb && left.words > 1)))
      return yes(i + bridge.findIndex((t) => ['and', 'prep', 'skip'].includes(t.kind)));
    if (has('and')) {
      // «Шахматы в 4 и вечером пицца», но «таблетки утром и вечером».
      const pair = all[place('and') - 1].kind === all[place('and') + 1].kind;
      const timed = left.hour || left.part || all.slice(i, place('and')).some((t) => t.kind === 'hour' || t.kind === 'part');
      const more = (left.day && bridge.some(isDay)) || (timed && !pair);
      if ((due && (verb || named || ends || (!prep && more))) || ((verb || ends) && has('prep')) || (ends && !verb && done)) return yes(place('and'));
      // «Сдать отчёт и отправить счета» — два дела, «собрать документы и отправить в банк» — одно.
      return verb && own(c) && full ? yes(place('and'), all[c + 1]?.kind === 'word') : -1;
    }
    // Второй день или второй час — уже у другого дела. «Утром в 8» — один срок.
    const again = bridge.findIndex((t, k) => {
      if (t.kind === 'day' ? !isDay(t) : t.kind === 'hour' ? /^(?:до|until|till)\s/i.test(t.text) : t.kind !== 'part') return false;
      const was = bridge.slice(0, k).some((x) => x.kind === t.kind);
      return was || left[t.kind as 'day' | 'hour' | 'part'] || (t.kind === 'part' && left.hour) || (t.kind === 'hour' && left.part && named);
    });
    if (ends && done && !verb && !prep) return yes(has('prep') ? place('prep') : again >= 0 ? i + again : c);
    // Без союза и запятой — только когда прежнее дело сказано целиком. «Анализы сдать» — одно.
    const object = bridge.length > 0 || left.verb || (all[c + 1]?.kind === 'word' && !all[c].end);
    // «Ёлку убрать и игрушки сложить в коробку»: граница — «и», а не глагол; «и быстро приготовить» — одно.
    const and = all.slice(0, i).map((t) => t.kind).lastIndexOf('and');
    if (verb && lex.bare && full && and > left.at && i - and > 1 && i - and <= 4 && !all.slice(and, i).some((t) => t.end || lex.verb(t.text))) {
      if (HOW.test(all[and + 1].text)) return -1;
      if (!own(c) && !lex.whole.test(all[c].text)) return yes(and);
    }
    const next =
      (verb && lex.bare && full && object) ||
      (due && named && full) ||
      (due && ends && !verb && left.verb && left.words > 1) ||
      (again >= 0 && (!prep || /^(?:во?|на|ко?|to|at)$/i.test(all[c].text)));
    if (!next) return -1;
    if (again >= 0) return yes(i + again);
    if (has('prep')) return yes(place('prep'));
    // Свой такой же срок есть дальше — этот остаётся прежнему: «отчёт в пятницу обед в субботу».
    const stopAt = all.findIndex((t, k) => k >= n && (t.end || ['then', 'also', 'and', 'but'].includes(t.kind)));
    const last = all[stopAt < 0 ? all.length - 1 : all[stopAt].end ? stopAt : stopAt - 1];
    const later = DUE.includes(all[n]?.kind) && DUE.includes(last.kind) ? all.slice(n, n + 2).map((t) => t.kind) : [];
    if (left.verb && !all[n - 1].end && bridge.some((t) => DUE.includes(t.kind) && later.includes(t.kind))) return yes(c);
    // «Завтра позвонить маме купить хлеб в пятницу врач»: день впереди дел — и этот тоже.
    if (bridge.some(isDay) ? lead !== '' || (named && left.verb) : named && left.verb) return yes(i + bridge.findIndex((t) => t.kind !== 'skip'));
    return yes(c);
  }

  if (deeds.length < 2 || !sure) return null;
  let verb = -1;
  const pieces = deeds.map((deed, k): Piece | null => {
    if (!deed.words) return null;
    const own = all.slice(deed.from, deeds[k + 1]?.from);
    while (deeds[k + 1] && ['and', 'but', 'skip', 'also'].includes(own.at(-1)!.kind)) own.pop();
    const first = deed.at - deed.from;
    const head = own[first].text;
    if (deed.verb) verb = deed.at;
    // «Съездить в банк, потом в аптеку» — и в аптеку съездить.
    const same = !deed.verb && !deed.event && verb >= 0 && (lex.preposition.test(head) ? all[verb + 1].text === head : lex.call.test(all[verb].text) && deed.words < 3);
    const fits =
      !lex.order.test(head) &&
      (deed.verb || deed.event || ((deed.day || deed.hour || deed.part) && deed.words < 7) || (deed.strong && deed.words < 8));
    if (!fits) return null;
    const before = own.slice(0, first).filter((t) => [...DUE, 'prep'].includes(t.kind));
    const rest = own.slice(first).map((t, j, a) => t.text + (j < a.length - 1 ? t.tail : ''));
    const row = restore([...before.map((t) => t.text), ...(same ? [all[verb].text] : []), ...rest].join(' '));
    return { row: row[0].toUpperCase() + row.slice(1), lead: deed.day ? '' : deed.lead || (deed.hour || deed.part ? deed.near : '') };
  });
  return pieces.every((p) => p !== null) ? pieces : null;
}

/** «Первое … второе … третье …»: счёт — те же «потом». */
function numbered(all: Token[], lex: Lexicon) {
  const one = /^(?:перв(?:ое|ым)|во-первых|first|one)$/i;
  const at = all.slice(0, 3).findIndex((t) => one.test(t.text));
  // «Приготовить первое и второе» — обед, а не счёт.
  if (at < 0 || all.slice(0, at).some((t) => lex.verb(t.text))) return;
  all[at].kind = 'skip';
  const next = /^(?:второе|во-вторых|третье|в-третьих|четв[её]ртое|пятое|шестое|седьмое|second|third|fourth|fifth)$/i;
  for (const t of all) if (t.kind === 'word' && next.test(t.text)) t.kind = 'then';
}
