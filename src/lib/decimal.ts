import { getLang } from './i18n';

/** Набранное в поле → число; NaN — ещё не число. Запятая и точка — дробь,
 *  пробелы («55 000») не мешают. Поле — текстовое с inputMode="decimal":
 *  type="number" в браузере с нерусским языком глотало запятую, и «299,90»
 *  становилось 29 990. Тысячи запятой пишут в английском («1,500»), а
 *  «1,500.50» и «1,000,000» иначе не прочитать ни в каком. Единица по краям
 *  не мешает («340 стр», «299,90 ₽»), а «2-3», «1:30», «50 тыс» и минус —
 *  не прочитано: ни одному полю отрицательное не нужно, а 50 ₽ вместо 50 000
 *  записались бы молча. */
export function parseDecimal(raw: string): number {
  if (/\d\s*(?:[кk](?!\p{L})|тыс|т\.?\s?р(?!\p{L})|млн|млрд|милли(?:он|ард)|thousand|[mb]illion)/iu.test(raw)) return NaN;
  let s = raw.replace(/\s/g, '').replace(/^[^\d.,:\p{Pd}−]+|[^\d:-]+$/gu, '');
  if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/.test(s) && (getLang() === 'en' || /,.*[,.]/.test(s))) {
    s = s.replace(/,/g, '');
  }
  s = s.replace(',', '.');
  return /^(?:\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN;
}

/** Часы — числом или временем: «1:30» — полтора часа. */
export function parseHours(raw: string): number {
  const time = /^(\d{1,2}):([0-5]\d)$/.exec(raw.trim());
  return time ? Number(time[1]) + Number(time[2]) / 60 : parseDecimal(raw);
}
