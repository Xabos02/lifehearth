import { getLang } from './i18n';

/** Набранное в поле → число; NaN — ещё не число. Запятая и точка — дробь,
 *  пробелы («55 000») не мешают. Поле — текстовое с inputMode="decimal":
 *  type="number" в браузере с нерусским языком глотало запятую, и «299,90»
 *  становилось 29 990. Тысячи запятой пишут в английском («1,500»), а
 *  «1,500.50» и «1,000,000» иначе не прочитать ни в каком. */
export function parseDecimal(raw: string): number {
  let s = raw.replace(/\s/g, '');
  if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/.test(s) && (getLang() === 'en' || /,.*[,.]/.test(s))) {
    s = s.replace(/,/g, '');
  }
  s = s.replace(',', '.');
  return s === '' ? NaN : Number(s);
}

/** Что пускать в такое поле: «340 стр» и «299,90 ₽» — это 340 и 299,90. */
export const decimalChars = (raw: string) => raw.replace(/[^\d.,\s]/g, '');
