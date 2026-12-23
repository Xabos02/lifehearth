import { format } from 'date-fns';
import { getLang, t } from '../../lib/i18n';
import { addDaysKey, dateLocale, fromKey, todayKey, weekStartKey } from '../../lib/dates';
import type { Workout, WorkoutTemplate } from '../../db/types';
import { EFFORT_LABELS, resolveKind, workoutKind } from './workouts';
import { formatDuration } from '../../lib/duration';
import type { TodayAdvice } from './workoutStats';
import type { Session } from './sessions';

// Слова раздела «Спорт», общие для вкладки и строки на «Сегодня».

/** «сегодня» / «вчера» / «позавчера» / день недели на этой неделе / «5 сентября». */
export function relativeDay(date: string, today: string): string {
  if (date === today) return t('сегодня');
  if (date === addDaysKey(today, -1)) return t('вчера');
  if (date === addDaysKey(today, -2)) return t('позавчера');
  if (date >= weekStartKey(today)) return format(fromKey(date), 'EEEE', { locale: dateLocale() });
  return format(fromKey(date), 'd MMMM', { locale: dateLocale() });
}

/** «19 дек»; прошлый год — с годом: история длиннее двенадцати месяцев
 *  иначе показывала бы два одинаковых «19 дек». */
export function shortDay(date: string): string {
  return format(fromKey(date), date.slice(0, 4) === todayKey().slice(0, 4) ? 'd MMM' : 'd MMM yyyy', { locale: dateLocale() });
}

/** Название вида: своё — как его ввёл человек, встроенное — переводом. */
export function kindLabel(w: Pick<Workout, 'type' | 'customLabel'>): string {
  const kind = resolveKind(w);
  return w.type === 'custom' ? kind.label : t(kind.label);
}

/** «тяжело» — «как прошло» записи или занятия. Форма пишет оценку во все виды
 *  занятия, поэтому без повторов; у разных видов она разойдётся только после
 *  правки одного из них. */
export function effortText(items: Workout[]): string {
  const values = new Set(items.map((w) => w.effort));
  return EFFORT_LABELS.filter((e) => values.has(e.value))
    .map((e) => t(e.label).toLowerCase())
    .join(', ');
}

/** Заметки занятия — тоже без повторов: форма пишет одну во все виды. */
export function sessionNotes(items: Workout[]): string[] {
  return [...new Set(items.map((w) => w.note).filter(Boolean))];
}

/** «бег 5,2 км» / «гири». */
export function describeWorkout(w: Workout): string {
  const kind = resolveKind(w);
  // Своё название — данные человека, не строка интерфейса: не переводим и
  // не трогаем регистр, который он сам выбрал.
  const label = w.type === 'custom' ? kind.label : t(kind.label).toLowerCase();
  const dist = w.distanceKm != null ? ` ${formatKm(w.distanceKm)}` : '';
  return `${label}${dist}`;
}

/** Занятие целиком: «Тренировка А · 1 ч 8 мин» — имя шаблона, а без него виды:
 *  «бег 2 км, силовая, бокс · 1 ч 8 мин». */
export function describeSession(s: Session): string {
  const what = s.templateName ?? [...new Set(s.items.map(describeWorkout))].join(', ');
  return s.minutes > 0 ? `${what}\u00A0· ${formatDuration(s.minutes)}` : what;
}

/** Дробь по языку (§7.7): «2,5» / «2.5» — в английском запятая читается
 *  как разделитель тысяч. Знаков — сколько есть, но не больше `digits`. */
export function decimal(v: number, digits = 2): string {
  const s = String(Number(v.toFixed(digits)));
  return getLang() === 'ru' ? s.replace('.', ',') : s;
}

/** «4,25 км» — ровно то, что ввели: до десятых пробежка 4,25 читалась «4,3». */
export function formatKm(km: number): string {
  return `${decimal(km)} ${t('км')}`;
}

export function adviceTitle(advice: TodayAdvice): string {
  // Без тире в первой: на 375px «Первая тренировка —» переносилось так, что
  // тире уезжало в начало второй строки.
  return {
    start: t('Первая тренировка сегодня?'),
    done: t('Сегодня уже была'),
    rest: t('Сегодня — отдых'),
    train: t('Сегодня — тренировка'),
  }[advice];
}

/** «Последняя — позавчера, бег 5,2 км · 30 мин» или приглашение к первой. */
export function lastLine(last: Session | undefined, today: string): string {
  return last
    ? t('Последняя — {when}, {what}', { when: relativeDay(last.date, today), what: describeSession(last) })
    : t('Отметьте первую — и календарь начнёт считать ритм.');
}

/** «Бег, Силовая, Бокс · 1 ч 10 мин» — строка под названием шаблона. Виды без
 *  повторов; время — общее по плану, а если его не задали — сумма минут
 *  видов; совсем без минут — одни виды, «0 мин» не пишем. */
export function templateSummary(tpl: Pick<WorkoutTemplate, 'items' | 'totalMinutes'>): string {
  const names = [...new Set(tpl.items.map((i) => (i.type === 'custom' ? (i.customLabel ?? '') : t(workoutKind(i.type).label))))];
  const minutes = tpl.totalMinutes || tpl.items.reduce((sum, i) => sum + i.minutes, 0);
  return minutes > 0 ? `${names.join(', ')} · ${formatDuration(minutes)}` : names.join(', ');
}
