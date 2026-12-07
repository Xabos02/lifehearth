// Что показывать в ленте «приближение к целям» над списком задач.
//
// Чистые функции отдельно от компонента: здесь склонения и порядок сортировки —
// ровно то, где ошибка не видна на глаз и живёт месяцами. Первая версия
// печатала «Осталось 3 3 задачи», потому что plur уже включает число в строку,
// а рядом стояло ещё одно. Такое ловится тестом за секунду и глазами — далеко
// не всегда.

import type { Goal } from '../db/types';
import { getLang, t, tPlur } from './i18n';
import { plur, plural } from './plural';

/** Подпись срока. null — срок не поджимает и показывать его не нужно.
 *
 *  Постоянная строка «осталось 214 дней» превращает срок в фон и заглушает те
 *  случаи, где он действительно значит «пора». */
export function deadlineLabel(days: number | null): { text: string; tone: 'warning' | 'danger' } | null {
  if (days === null) return null;
  if (days < 0) return { text: t('Срок прошёл'), tone: 'danger' };
  if (days === 0) return { text: t('Срок сегодня'), tone: 'warning' };
  if (days >= 7) return null;
  return { text: daysLeftText(days), tone: 'warning' };
}

/** Подпись срока на карточке в «Целях». null — подписи нет.
 *
 *  Не deadlineLabel: лента над задачами показывает срок, только когда он
 *  поджимает, а в «Цели» приходят смотреть на сами цели — там срок виден
 *  всегда, пока цель в работе. Раньше эта логика жила копией в карточке и
 *  разошлась с лентой: лента в день срока писала «Срок сегодня», карточка —
 *  «Осталось 0 дней». */
export function goalCardDeadline(goal: Goal, days: number, value = 0): { text: string; danger: boolean } | null {
  // Завершённой и архивной цели срок уже ни о чём не говорит: красная
  // «Просрочена» у сделанного читалась как упрёк за то, что закрыто. Цель,
  // взятая на 100%, но не отмеченная, — то же самое: лента над задачами её
  // срок уже прячет, карточка теперь тоже.
  if (goal.status === 'completed' || goal.status === 'archived' || value >= 100) return null;
  if (days < 0) return { text: t('Просрочена'), danger: true };
  if (days === 0) return { text: t('Срок сегодня'), danger: true };
  return { text: daysLeftText(days), danger: days < 7 };
}

/** «Осталось 3 дня». Русское «Остался/Осталось» согласует род с числом —
 *  словарный ключ этого не выразит, английская фраза строится своей веткой. */
function daysLeftText(days: number): string {
  return getLang() === 'en'
    ? `${tPlur(days, ['день', 'дня', 'дней'])} left`
    : `${plural(days, ['Остался', 'Осталось', 'Осталось'])} ${plur(days, ['день', 'дня', 'дней'])}`;
}

/** Порядок в ленте: впереди то, что горит.
 *
 *  Цель со сроком идёт раньше бессрочной, среди срочных — ближайшая. Дальше по
 *  убыванию прогресса: почти взятая цель подталкивает сильнее, чем едва
 *  начатая. */
export function compareAhead(
  a: { days: number | null; value: number },
  b: { days: number | null; value: number },
): number {
  if (a.days !== null && b.days !== null) return a.days - b.days;
  if (a.days !== null) return -1;
  if (b.days !== null) return 1;
  return b.value - a.value;
}
