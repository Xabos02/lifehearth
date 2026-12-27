import { db } from '../db/db';
import { alive } from '../db/repo';
import type { Habit, Task } from '../db/types';
import { formatKm, kindLabel } from '../features/health/workoutText';
import { shownWorkouts } from '../features/health/workoutRepo';
import { byType, sessionCount, totals } from '../features/health/workoutStats';
import { formatMeasure, MEASURES, measureTitle, measureTrend, measureUnit, ownMeasures, type MeasureDef } from '../features/health/measures';
import { formatDayRange, formatRu, todayKey, toKey } from './dates';
import { formatDuration } from './duration';
import { averageOver, formatAvg, levelByDate, windowDates } from './energy';
import { financeSummary, formatRub } from './finance';
import { doneDates, isActiveOn } from './habits';
import { goalProgress, goalProgressLabel } from './progress';
import { goalSaved } from './savings';
import { t, tPlur, tPlural } from './i18n';

// Человекочитаемый markdown-отчёт по всем разделам. Для экспорта/печати.
//
// «Женских дней» здесь нет и быть не должно: ни отметок, ни названий задач,
// которые завёл раздел (Task.origin). Нет и «Семьи» — там записи других людей.

/** За сколько дней, вместе с сегодняшним, считаются привычки, тренировки, силы и замеры. */
const WINDOW_DAYS = 30;

/** Единица цели — деньги: «₽», «тыс. руб.», «р.», «USD».
 *  ponytail: единицу человек пишет сам, валюта словами вне списка («тенге»)
 *  не узнаётся; понадобится — дописать сюда. */
const MONEY_UNIT = /\p{Sc}|рубл|(^|\P{L})(р|руб)(\P{L}|$)|доллар|евро|\b(rub|rubles?|usd|eur|dollars?|euros?)\b/iu;

const STATUS_RU: Record<string, string> = {
  planned: 'в планах',
  inProgress: 'в процессе',
  done: 'завершено',
  dropped: 'брошено',
};

/** Дни окна, когда привычка была в плане, и сколько из них отмечено. День до
 *  её появления и ещё не отмеченное сегодня — не пропуск. */
function habitDays(habit: Habit, done: Set<string>, window: string[], today: string) {
  const since = [...done, toKey(new Date(habit.createdAt))].reduce((a, b) => (a < b ? a : b));
  const planned = window.filter((d) => d >= since && isActiveOn(habit, d) && (d !== today || done.has(d)));
  return { planned: planned.length, done: planned.filter((d) => done.has(d)).length };
}

export interface Report {
  text: string;
  // Личное, что попало в файл, поимённо: о нём экран говорит до отправки.
  measures: string[]; // замеры здоровья
  money: string[]; // суммы
}

export async function buildReport(): Promise<Report> {
  const today = todayKey();
  const window = windowDates(today, WINDOW_DAYS);
  const from = window[0];
  const [
    tasks, goals, learning, expenses, places, energy,
    habits, habitLogs, workouts, energyLogs, metrics, metricLogs, notes, savings, deposits,
  ] = await Promise.all([
    db.tasks.toArray().then(alive),
    db.goals.toArray().then(alive),
    db.learningItems.toArray().then(alive),
    db.expenseItems.toArray().then(alive),
    db.placeItems.toArray().then(alive),
    db.energyItems.toArray().then(alive),
    db.habits.toArray().then((rows) => alive(rows).filter((h) => !h.archivedAt).sort((a, b) => a.sortOrder - b.sortOrder)),
    db.habitLogs.toArray().then(alive),
    db.workouts.toArray().then(shownWorkouts),
    db.energyLogs.toArray().then(alive),
    db.metrics.toArray(),
    db.metricLogs.toArray().then(alive),
    db.notes.filter((n) => !n.deletedAt).count(),
    db.savingsGoals.toArray().then((rows) => alive(rows).filter((g) => !g.archivedAt)),
    db.savingsDeposits.toArray().then(alive),
  ]);

  const tasksByGoal = new Map<string, Task[]>();
  for (const t of tasks) {
    if (t.goalId) {
      const arr = tasksByGoal.get(t.goalId) ?? [];
      arr.push(t);
      tasksByGoal.set(t.goalId, arr);
    }
  }

  // Замороженные на паузе: не открыты и не просрочены, как и на экране. Задачи
  // «Женских дней» — только в счёте цели, к которой их привязал сам человек:
  // без них отчёт расходился бы с экраном цели.
  const own = tasks.filter((t) => t.origin !== 'cycle');
  const open = own.filter((t) => !t.completedAt && !t.frozenAt);
  const overdue = open.filter((t) => t.dueDate && t.dueDate < today);
  const doneTotal = own.filter((t) => t.completedAt).length;

  const L: string[] = [];
  L.push(`# ${t('LifeHearth — отчёт')}`);
  L.push(`_${formatRu(today, 'd MMMM yyyy')}_`);
  L.push('');

  L.push(`## ${t('Задачи')}`);
  L.push(`- ${t('Открыто')}: **${open.length}**`);
  L.push(`- ${t('Просрочено')}: **${overdue.length}**`);
  L.push(`- ${t('Выполнено всего')}: **${doneTotal}**`);
  L.push('');

  const money: string[] = [];
  const activeGoals = goals.filter((g) => g.status === 'active');
  if (activeGoals.some((g) => g.progressMode === 'numeric' && MONEY_UNIT.test(g.unitLabel))) money.push(t('Суммы в целях'));
  if (activeGoals.length) {
    L.push(`## ${t('Цели')} (${tPlur(activeGoals.length, ['активная цель', 'активные цели', 'активных целей'])})`);
    for (const g of activeGoals) {
      const linked = tasksByGoal.get(g.id) ?? [];
      L.push(`- **${g.title}** — ${goalProgressLabel(g, linked)} (${goalProgress(g, linked)}%)`);
    }
    L.push('');
  }

  if (habits.length) {
    L.push(`## ${t('Привычки (за 30 дней)')}`);
    for (const h of habits) {
      const days = habitDays(h, doneDates(h, habitLogs.filter((l) => l.habitId === h.id)), window, today);
      const frozen = h.frozenRanges?.find((r) => r.to === undefined);
      const parts = [
        days.planned > 0 &&
          t('{done} из {n} {days}', { done: days.done, n: days.planned, days: tPlural(days.planned, ['дня', 'дней', 'дней']) }),
        frozen && t('заморожена с {date}', { date: formatRu(frozen.from) }),
      ].filter(Boolean);
      L.push(`- **${h.name}** — ${parts.join(', ') || t('считать пока нечего')}`);
    }
    L.push('');
  }

  if (workouts.length) {
    const count = sessionCount(workouts, from, today);
    const { minutes } = totals(workouts, from, today);
    L.push(`## ${t('Тренировки (за 30 дней)')}`);
    L.push(`- ${t('Всего')}: **${tPlur(count, ['тренировка', 'тренировки', 'тренировок'])}**${minutes ? ` · ${formatDuration(minutes)}` : ''}`);
    for (const k of byType(workouts, from, today)) {
      const parts = [
        tPlur(k.count, ['раз', 'раза', 'раз']),
        k.minutes > 0 && formatDuration(k.minutes),
        k.distanceKm > 0 && formatKm(k.distanceKm),
      ].filter(Boolean);
      L.push(`- ${kindLabel({ type: k.type, customLabel: k.customLabel ?? null })}: ${parts.join(' · ')}`);
    }
    L.push('');
  }

  // Давление — две метрики одной строкой, как на вкладке «Здоровье».
  const measures: string[] = [];
  const measureLines: string[] = [];
  for (const def of [...MEASURES.filter((m) => m.key !== 'bpDia'), ...ownMeasures(metrics)]) {
    const defs = def.key === 'bpSys' ? [def, MEASURES.find((m) => m.key === 'bpDia')!] : [def];
    const trends = defs.map((d) => measureTrend(metricLogs.filter((l) => l.metricId === d.id), today, WINDOW_DAYS));
    const last = trends[0].last;
    if (!last || !trends.every((x) => x.last)) continue;
    const title = defs.length > 1 ? t('Давление') : measureTitle(def);
    const line = `- ${title}: **${measureText(defs, trends.map((x) => x.last!.value))}** (${formatDayRange(last.date, last.date, { year: true })})`;
    // Среднее — только когда за окно больше одного замера: иначе это он сам.
    const avg = trends.map((x) => x.series.reduce((sum, p) => sum + p.value, 0) / x.series.length);
    // В вопросе перед отправкой они внутри фразы: встроенные — строчными, свои — как написаны.
    measures.push(def.own ? title : title.toLowerCase());
    measureLines.push(trends.every((x) => x.series.length > 1) ? `${line}, ${t('в среднем за 30 дней {v}', { v: measureText(defs, avg) })}` : line);
  }
  if (measures.length) L.push(`## ${t('Замеры')}`, ...measureLines, '');

  const level = averageOver(levelByDate(energyLogs), window);
  if (level.n > 0) {
    L.push(`## ${t('Энергия')}`);
    L.push(`- ${t('В среднем за 30 дней')}: **${formatAvg(level.avg)}${t(' из 5')}** (${tPlur(level.n, ['отметка', 'отметки', 'отметок'])})`);
    L.push('');
  }

  if (expenses.length) {
    const s = financeSummary(expenses);
    money.push(t('Расходы'), ...(s.income > 0 ? [t('Доходы')] : []), t('Баланс'));
    L.push(`## ${t('Финансы (в месяц)')}`);
    L.push(`- ${t('Расходы')}: **${formatRub(s.expense)}**`);
    if (s.income > 0) L.push(`- ${t('Доходы')}: **${formatRub(s.income)}**`);
    L.push(`- ${t('Баланс')}: **${formatRub(s.balance)}**`);
    if (s.byCategory.length) {
      L.push(`- ${t('По категориям')}:`);
      for (const c of s.byCategory) L.push(`  - ${c.category}: ${formatRub(c.amount)}`);
    }
    L.push('');
  }

  if (learning.length) {
    const done = learning.filter((i) => i.status === 'done').length;
    const inProgress = learning.filter((i) => i.status === 'inProgress').length;
    L.push(`## ${t('Развитие')}`);
    L.push(`- ${t('Обучение: завершено {done}, в процессе {inProgress}, всего {total}', { done, inProgress, total: learning.length })}`);
    for (const i of learning) {
      L.push(`  - ${i.title}${i.author ? ` — ${i.author}` : ''} (${t(STATUS_RU[i.status] ?? i.status)})`);
    }
    L.push('');
  }

  if (energy.length || places.length || notes > 0 || savings.length) {
    L.push(`## ${t('Прочее')}`);
    if (notes > 0) L.push(`- ${t('Заметок')}: ${notes}`);
    if (savings.length) {
      money.push(t('Накопления'));
      L.push(`- ${t('Всего накоплено')}: ${formatRub(savings.reduce((sum, g) => sum + goalSaved(g.id, deposits), 0))}`);
    }
    if (energy.length) L.push(`- ${t('Способов восстановления энергии')}: ${energy.length}`);
    if (places.length) L.push(`- ${t('Мест и рекомендаций')}: ${places.length}`);
    L.push('');
  }

  return { text: L.join('\n'), measures, money };
}

/** «78,4 кг», «120 / 80 мм рт. ст.»; сон — часами и минутами, а не «7,50 ч». */
function measureText(defs: MeasureDef[], values: number[]): string {
  if (defs[0].key === 'sleep') return formatDuration(Math.round(values[0] * 60));
  return `${values.map((v, i) => formatMeasure(v, defs[i])).join(' / ')} ${measureUnit(defs[0])}`.trimEnd();
}

export function reportFilename(): string {
  return `${t('life-hub-отчёт')}-${todayKey()}.md`;
}
