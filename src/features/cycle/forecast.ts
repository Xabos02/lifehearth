import { AMENORRHEA_DAYS } from '../../lib/cycle/anomalies';
import type { CyclePredictionResult } from '../../lib/cycle/predict';
import { formatDayRange, formatRu } from '../../lib/dates';
import { t, tPlur } from '../../lib/i18n';

/** Даты ожидаемой менструации без прошедших: срок пошёл — только его конец,
 *  кончился — ничего. */
export function expectedDates(p: CyclePredictionResult, today: string): string | null {
  if (p.lo80 === undefined || p.hi80 === undefined || today > p.hi80) return null;
  if (today <= p.lo80) return formatDayRange(p.lo80, p.hi80);
  // В последний день срока «сегодня» обещало бы одну дату.
  return today === p.hi80 ? t('со дня на день') : t('до {date}', { date: formatRu(p.hi80) }).replace(/ /g, '\u00A0');
}

/** Как называем прогноз словами на карточке раздела.
 *
 *  Диапазон показывается всегда, одиночная дата — никогда. Ширина диапазона
 *  должна быть постоянным элементом, а не тем, что появляется в плохие времена:
 *  иначе её сужение и расширение читается как поломка, а не как информация
 *  «мой цикл стал стабильнее». Формулировка «±2 дня» запрещена: при типичном
 *  разбросе это интервал, мимо которого промахивается каждый третий цикл,
 *  а «±2» человек читает как «точно».
 *
 *  Прошедших дат здесь нет: «Следующая менструация — 25–29 июля» первого
 *  августа читается как поломка. Срок пошёл — называем только его конец,
 *  кончился — говорим, что отметки нет. */
export function predictionText(p: CyclePredictionResult, today: string): { title: string; note?: string } | null {
  if (p.confidence === 'none' || p.lo80 === undefined || p.hi80 === undefined) return null;

  if (today > p.hi80) {
    // Сознательно не «задержка»: это слово подразумевает вывод, который
    // приложение делать не вправе.
    const note = t('Прошло на {n} больше ожидаемого.', {
      n: tPlur(p.daysPastPrediction, ['день', 'дня', 'дней']),
    });
    return {
      title: t('Пока не отмечена'),
      // Через три месяца рядом уже стоит «повод показаться врачу» (anomalies.ts).
      note:
        p.currentDay! > AMENORRHEA_DAYS
          ? note
          : `${note} ${t('У циклов бывает разброс — это само по себе ни о чём не говорит.')}`,
    };
  }
  const open = today > p.lo80;
  const dates = expectedDates(p, today)!;
  const until = t('Ожидается {dates}', { dates });

  if (p.confidence === 'population_prior') {
    return {
      title: open ? until : t('Примерно {range}', { range: dates }),
      note: t('Пока это оценка по усреднённым данным, а не по вашим: циклов слишком мало.'),
    };
  }
  if (p.confidence === 'very_wide' || p.confidence === 'wide') {
    // Подпись называет ту причину, по которой интервал действительно широк
    // (predict.ts, wideBecause), а не одну на уровень уверенности: при трёх
    // ровных циклах «заметно разной длины» было неправдой.
    return {
      title: open ? until : t('Между {range}', { range: formatDayRange(p.lo80, p.hi80, { between: true }) }),
      note:
        p.wideBecause === 'spread'
          ? t('Прогноз ориентировочный: разница между вашими циклами больше двух недель.')
          : p.wideBecause === 'few_cycles'
            ? t('Своих циклов пока мало — разброс взят по усреднённым данным, поэтому диапазон широкий.')
            : p.wideBecause === 'drift'
              ? t('Последние циклы по длине заметно отличаются от прежних, поэтому диапазон широкий.')
              : t('Циклы заметно разной длины, поэтому диапазон широкий.'),
    };
  }
  if (open) {
    return {
      title: until,
      note: today === p.hi80
        ? t('Сегодня последний из ожидаемых дней.')
        : t('Срок уже идёт: может начаться в любой из этих дней.'),
    };
  }
  return {
    title: t('Скорее всего {range}', { range: formatDayRange(p.lo50!, p.hi50!) }),
    note: t('Примерно в четырёх случаях из пяти — между {range}.', {
      range: formatDayRange(p.lo80, p.hi80, { between: true }),
    }),
  };
}
