// Сравнение при поиске — одно на все экраны: общий «Поиск», «Заметки»,
// «Места», чат семьи, чаты ИИ. У каждого было своё, и «Заметки» жили без «ё»:
// «свекла» находила «Свёклу» в общем поиске и не находила в них.
//
// Порядок слов, окончания и опечатки (findMatches) прощают все, кроме чата
// семьи: он пока ищет фразу целиком (lib/family/searchMessages.ts).

/** Регистр не важен, «ё» и «е» — одна буква, неразрывный пробел (им разделены
 *  колонки вставленной таблицы) — обычный. Длину строки не меняет: место
 *  совпадения годится и для исходного текста. */
export function searchText(s: string): string {
  return s.toLowerCase().replace(/ё/g, 'е').replace(/\s/g, ' ');
}

/** Запрос — тем же правилом и без лишних пробелов. */
export function searchQuery(s: string): string {
  return searchText(s.trim().replace(/\s+/g, ' '));
}

const WORD = /[\p{L}\p{N}]+/gu;
const LETTER = /[\p{L}\p{N}]/u;

let split = { q: '', words: [] as string[] };

/** Слова запроса. Помним последний разбор: запрос один на все записи.
 *
 *  Составное слово — по частям, как и в тексте («санкт-петербурге», «т-банка»),
 *  но не из одних коротких кусков («из-за», «wi-fi») и не числа: «10-15» — одно
 *  целое. Знаки по краям и отдельное тире не ищем; от коротких отбрасываем только
 *  препинания: «c++» — не «c». */
function queryWords(q: string): string[] {
  if (split.q === q) return split.words;
  const all = q
    .split(' ')
    .flatMap((raw) => {
      const parts = raw.split(/[-,/]/).filter(Boolean);
      return /\d/.test(raw) || parts.every((part) => part.length < 3) ? [raw] : parts;
    })
    .map((raw) => {
      const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      return word.length >= 3 ? word : raw.replace(/^[.,:;!?()«»"]+|[.,:;!?()«»"]+$/g, '');
    })
    .filter((word) => /[\p{L}\p{N}\p{So}]/u.test(word));
  const words = [...new Set(all)];
  // Осталась буква-другая («5.», «- в») — только как набрано: слов на неё полбазы.
  split = { q, words: words.length > 1 || words[0]?.length > 2 ? words : [q] };
  return split.words;
}

/** Место слова в тексте, с позиции from. Одна-две буквы — только с начала
 *  слова: «в» и «5» внутри слов есть в каждой второй записи. А кончаться обязано
 *  там же: число — всегда («1 мая» — не «12 мая»), буквы — если слово уже дописано
 *  (done): «д 5» — не «дома 5». */
function indexOfWord(hay: string, word: string, from = 0, done = false): number {
  let at = hay.indexOf(word, from);
  if (word.length >= 3) return at;
  const more = /\d$/.test(word) ? /\d/ : done && LETTER.test(word.at(-1)!) ? LETTER : null;
  while (at >= 0 && (LETTER.test(hay[at - 1] ?? '') || more?.test(hay[at + word.length] ?? '')))
    at = hay.indexOf(word, at + 1);
  return at;
}

// Окончания. Два слова — одно и то же, если после общего начала у обоих
// остаётся по окончанию.
// ponytail: без словаря, поэтому «день — дня», «сдал — сдать» и «куплю —
// купить» разные, а «платье — платить» похожи. Станет мешать — стеммер Snowball.
const ENDINGS = new Set([
  '',
  ...(
    'а я о е ы и у ю й ь ой ей ою ею ом ем ам ям ах ях ами ями ов ев ия ие ию ии ий ью ья ье ьи ьям ьями ьях ьев ьем ' +
    'иям иями иях ием ый ая яя ое ее ые ого его ому ему ым им ую юю ых их ыми ими'
  ).split(' '),
]);
/** У глаголов и «цветок → цветы»: короткому началу (до 4 букв) их не даём —
 *  «Вера» нашла бы «верить». */
const LONG_ENDINGS = new Set(
  (
    'ок ть ать ять еть ить уть л ла ло ли ал ала ало али ял яла яло яли ел ела ело ели ил ила ило или ' +
    'ет ит ут ют ат ят ешь ишь ете ите'
  ).split(' '),
);
/** Беглая гласная: «сумок» — «сумка», «огурец» — «огурцы», «писем» — «письма». */
const FLEETING = /^[ое]([бвгджзклмнпрстфхцчшщ])ь?$/;

function isFleeting(a: string, b: string): boolean {
  const consonant = FLEETING.exec(a)?.[1];
  const rest = b.startsWith('ь') ? b.slice(1) : b;
  return consonant !== undefined && rest[0] === consonant && ENDINGS.has(rest.slice(1));
}

/** Одно слово в разных формах. */
function sameWord(a: string, b: string): boolean {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  for (; at >= 2; at--) {
    const x = a.slice(at);
    const y = b.slice(at);
    if (x.length > 5 || y.length > 5) return false;
    const ending = (s: string) => ENDINGS.has(s) || (at >= 4 && LONG_ENDINGS.has(s.replace(/с[яь]$/, '')));
    // После двух букв начала окончание обязано быть у обоих: «Аня — Ане», «чай —
    // чая», но не «пой — по».
    if ((at >= 3 || (x && y)) && ending(x) && ending(y)) return true;
    if (isFleeting(x, y) || isFleeting(y, x)) return true;
  }
  return false;
}

/** Слово без окончания, если без него остаётся от пяти букв. */
function stem(word: string): string {
  for (let n = Math.min(4, word.length - 5); n > 0; n--) {
    const end = word.slice(-n);
    if (ENDINGS.has(end)) return word.slice(0, -n);
  }
  return word;
}

/** Слова различаются одной опечаткой: буква лишняя, пропущена, чужая или две
 *  соседние переставлены. */
function oneTypo(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    a.slice(i + 1) === b.slice(i) ||
    a.slice(i) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  );
}

/** 2 — то же слово с другим окончанием, 1 — с опечаткой (от пяти букв в обоих:
 *  иначе «масло» — «мало»), 0 — другое слово. В числах ошибка — другое число. */
function similarity(query: string, word: string): number {
  if (query.length < 3 || /\d/.test(query)) return 0;
  if (sameWord(query, word)) return 2;
  // Одна опечатка не меняет сразу обе первые буквы: так почти все слова длинных
  // заметок отпадают, не доходя до разбора.
  const sameStart =
    query[0] === word[0] || query[1] === word[1] || query[1] === word[0] || query[0] === word[1];
  if (query.length < 5 || word.length < 5 || !sameStart) return 0;
  // Опечатка и другое окончание сразу: «квортира» — «квартиру».
  return oneTypo(query, word) || oneTypo(stem(query), stem(word)) ? 1 : 0;
}

/** Запись, готовая к поиску. words — по требованию: почти всем хватает hay. */
export interface SearchDoc {
  hay: string;
  words?: string[];
}

export function searchDoc(text: string): SearchDoc {
  return { hay: searchText(text) };
}

/** От этого уровня — точное совпадение, ниже — «Похожее». */
const EXACT = 3;

/** Насколько запись подходит запросу: 4 — целая фраза, 3 — все слова в любом
 *  порядке, 2 — в другой форме, 1 — с опечаткой, 0 — нет. q — searchQuery. */
export function matchLevel(doc: SearchDoc, q: string): number {
  if (doc.hay.includes(q)) return 4;
  let level = EXACT;
  const words = queryWords(q);
  for (const word of words) {
    // Последнее слово ещё печатают: «интернет о» — уже «Оплатить интернет».
    if (indexOfWord(doc.hay, word, 0, word !== words.at(-1)) >= 0) continue;
    doc.words ??= [...new Set(doc.hay.match(WORD))];
    // Сокращение из двух букв — похожее: «ул садовая» — «Улица Садовая». Рядом нужно
    // слово подлиннее или число: «до п» по дороге к «до пятницы» нашло бы полбазы.
    const short = /^\p{L}{2}$/u.test(word) && words.some((w) => w.length > 2 || /\d/.test(w));
    let best = short && indexOfWord(doc.hay, word) >= 0 ? 1 : 0;
    for (const w of doc.words) {
      best = Math.max(best, similarity(word, w));
      if (best === 2) break;
    }
    if (!best) return 0;
    level = Math.min(level, best);
  }
  return level;
}

/** Точные совпадения и похожие, ближайшие первыми, при равных — в прежнем
 *  порядке. Запрос пуст — всё как есть. q — searchQuery. */
export function findMatches<T>(items: T[], doc: (item: T) => SearchDoc, q: string): { exact: T[]; similar: T[] } {
  if (!q) return { exact: items, similar: [] };
  const found = items
    .map((item) => ({ item, level: matchLevel(doc(item), q) }))
    .filter((x) => x.level > 0)
    .sort((a, b) => b.level - a.level);
  const pick = (exact: boolean) => found.filter((x) => x.level >= EXACT === exact).map((x) => x.item);
  return { exact: pick(true), similar: pick(false) };
}

/** Найденные места текста по порядку, без наложений: фраза целиком, иначе
 *  каждое слово запроса, а где его самого нет — похожие. Одна-две буквы — только
 *  отдельным словом: «к врачу» не красит «купить корм». q — searchQuery. */
export function matchRanges(text: string, q: string): [number, number][] {
  if (!q) return [];
  const hay = searchText(text);
  const found: [number, number][] = [];
  for (let at = hay.indexOf(q); at >= 0; at = hay.indexOf(q, at + q.length)) found.push([at, at + q.length]);
  if (!found.length)
    for (const word of queryWords(q)) {
      let at = indexOfWord(hay, word, 0, true);
      if (at < 0)
        for (const m of hay.matchAll(WORD)) if (similarity(word, m[0])) found.push([m.index, m.index + m[0].length]);
      for (; at >= 0; at = indexOfWord(hay, word, at + word.length, true)) found.push([at, at + word.length]);
    }

  const merged: [number, number][] = [];
  for (const [from, to] of found.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from < last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** Кусок вокруг совпадения: найденное слово в длинной заметке иначе пряталось
 *  за обрезкой строки, и было непонятно, почему она нашлась. Из нескольких мест
 *  берём самое длинное: «в» и «5» ничего не объясняют. В одной строке tail
 *  больше: её конец обрежет вёрстка. q — searchQuery. */
export function snippet(text: string, q: string, radius = 40, tail = radius): string {
  if (text.length <= radius * 2) return text;
  const [first, ...others] = matchRanges(text, q);
  if (!first) return text;
  const [at, end] = others.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a), first);
  const from = Math.max(0, at - radius);
  const to = Math.min(text.length, end + tail);
  return `${from > 0 ? '…' : ''}${text.slice(from, to).trim()}${to < text.length ? '…' : ''}`;
}
