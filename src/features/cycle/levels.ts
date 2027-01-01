import type { BleedingLevel } from '../../db/cycleTypes';

/** Шкала кровотечения. Пять значений вместо принятого у Apple и Google
 *  разделения на «поток» и «межменструальное кровотечение»: человеку проще
 *  выбрать одно из пяти, чем понять, в какое из двух полей писать. Семантика
 *  восстанавливается расчётом. */
export const LEVELS: { value: BleedingLevel; label: string; dots: number }[] = [
  { value: 'none', label: 'Не было', dots: 0 },
  { value: 'spotting', label: 'Мазня', dots: 0 },
  { value: 'light', label: 'Скудно', dots: 1 },
  { value: 'medium', label: 'Умеренно', dots: 2 },
  { value: 'heavy', label: 'Обильно', dots: 3 },
];
