/** Набранное в поле → число; NaN — ещё не число. Запятая и точка — дробь,
 *  пробелы («55 000») не мешают. Поле — текстовое с inputMode="decimal":
 *  type="number" в браузере с нерусским языком глотало запятую, и «299,90»
 *  становилось 29 990. */
export function parseDecimal(raw: string): number {
  const s = raw.replace(/\s/g, '').replace(',', '.');
  return s === '' ? NaN : Number(s);
}
