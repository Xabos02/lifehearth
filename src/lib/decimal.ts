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

/** Часы и минуты двумя полями → часы: на цифровой клавиатуре iPhone двоеточия
 *  нет, и «7:30» одним полем не набрать. Пустое поле рядом с заполненным —
 *  ноль; оба пустые или 60 минут — ещё не число. На компьютере пишут и всё в
 *  первое: две цифры после знака — минуты («7:30», «7.30»), одна — дробь («7,5»). */
export function parseHoursMinutes(h: string, m: string): number {
  h = h.trim();
  if (!m && /^\d{1,2}[.,]\d$/.test(h)) return parseDecimal(h);
  const time = m ? null : /^(\d{1,2})[.,:](\d\d)$/.exec(h);
  if (time) [, h, m] = time;
  if (!(h || m) || !/^\d{0,2}$/.test(h) || !/^(?:[0-5]?\d)?$/.test(m)) return NaN;
  return Number(h) + Number(m) / 60;
}

/** Обратно: часы → [часы, минуты]. До минут округляется вся длительность, а не
 *  остаток отдельно: 6,995 ч давало «6 ч 60 м» вместо «7 ч». */
export function splitHours(hours: number): [number, number] {
  const total = Math.round(hours * 60);
  return [Math.floor(total / 60), total % 60];
}
