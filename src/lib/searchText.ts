// Сравнение при поиске — одно на все экраны: общий «Поиск», «Заметки»,
// «Места», чат семьи, чаты ИИ. У каждого было своё, и «Заметки» жили без «ё»:
// «свекла» находила «Свёклу» в общем поиске и не находила в них.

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

/** Кусок вокруг совпадения: найденное слово в длинной заметке иначе пряталось
 *  за обрезкой строки, и было непонятно, почему она нашлась. q — searchQuery. */
export function snippet(text: string, q: string, radius = 40): string {
  const at = q ? searchText(text).indexOf(q) : -1;
  if (at < 0 || text.length <= radius * 2) return text;
  const from = Math.max(0, at - radius);
  const to = Math.min(text.length, at + q.length + radius);
  return `${from > 0 ? '…' : ''}${text.slice(from, to).trim()}${to < text.length ? '…' : ''}`;
}
