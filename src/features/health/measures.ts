import { db } from '../../db/db';
import { createWithId, now, remove, uid, update, updateMany } from '../../db/repo';
import type { Metric, MetricLog } from '../../db/types';
import { addDaysKey, formatDayRange, formatDueDate, isDateKey, todayKey } from '../../lib/dates';
import { updateSettings } from '../../hooks/useSettings';
import { splitHours } from '../../lib/decimal';
import { formatDuration } from '../../lib/duration';
import { formatNum } from '../../lib/finance';
import { getLang, t } from '../../lib/i18n';

// Замеры вкладки «Здоровье»: вес, сон, пульс покоя, давление, анализы и свои
// показатели.
//
// Хранятся в таблицах metrics / metricLogs — они давно есть в базе, синке и
// копии, но экраном не пользовались. Идентификаторы метрик заданы, а не
// случайны: два устройства заводят «вес» независимо, и с случайными id после
// синка было бы два веса. Это дневник, не диагностика: приложение показывает
// числа и тренд, выводов не делает.

export type MeasureKey = 'weight' | 'sleep' | 'pulse' | 'bpSys' | 'bpDia' | 'hemoglobin' | 'ferritin';

export interface MeasureDef {
  /** У встроенных — MeasureKey, у своих — id метрики. */
  key: string;
  id: string;
  title: string;
  unit: string;
  color: string;
  /** Точность хранения: до скольких знаков округляется введённое. */
  decimals: number;
  /** Разумные границы ввода — не медицинские, а от опечаток. */
  min: number;
  max: number;
  /** С чего начинать поле, если замеров ещё нет; у своих подсказать нечего. */
  placeholder?: number;
  /** Свой показатель: название и единицу написал человек — их не переводят. */
  own?: true;
}

export const MEASURES: (MeasureDef & { key: MeasureKey })[] = [
  { key: 'weight', id: 'health:weight', title: 'Вес', unit: 'кг', color: 'var(--lh-accent)', decimals: 1, min: 20, max: 300, placeholder: 75 },
  { key: 'sleep', id: 'health:sleep', title: 'Сон', unit: 'ч', color: 'var(--app-accent-2)', decimals: 2, min: 0, max: 24, placeholder: 7 },
  { key: 'pulse', id: 'health:pulse', title: 'Пульс покоя', unit: 'уд/мин', color: 'var(--app-success)', decimals: 0, min: 25, max: 220, placeholder: 60 },
  { key: 'bpSys', id: 'health:bp-sys', title: 'Давление верхнее', unit: 'мм рт. ст.', color: 'var(--app-warning)', decimals: 0, min: 60, max: 260, placeholder: 120 },
  { key: 'bpDia', id: 'health:bp-dia', title: 'Давление нижнее', unit: 'мм рт. ст.', color: 'var(--app-warning)', decimals: 0, min: 30, max: 160, placeholder: 80 },
  // Редкие, из анализов. Сравнивать с «нормой» приложение не берётся —
  // референсы у лабораторий разные; показывает предыдущее значение рядом.
  { key: 'hemoglobin', id: 'health:hemoglobin', title: 'Гемоглобин', unit: 'г/л', color: 'var(--focus-accent)', decimals: 0, min: 40, max: 250, placeholder: 130 },
  { key: 'ferritin', id: 'health:ferritin', title: 'Ферритин', unit: 'нг/мл', color: 'var(--focus-accent-2)', decimals: 0, min: 1, max: 2000, placeholder: 50 },
];

export function measureDef(key: MeasureKey): MeasureDef {
  return MEASURES.find((m) => m.key === key)!;
}

// Свои показатели и цели — строки той же таблицы metrics под своими
// приставками. Прежние версии читают в ней только встроенные id: чужие строки
// они не показывают, но хранят, обменивают и кладут в копию.
const OWN = 'health:own:';
const goalId = (metricId: string) => `health:goal:${metricId}`;

/** Свои показатели, которые завёл человек, по порядку появления. */
export function ownMeasures(rows: Metric[]): MeasureDef[] {
  return rows
    .filter((m) => m.id.startsWith(OWN) && !m.deletedAt)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))
    .map((m) => ({ key: m.id, id: m.id, title: m.title, unit: m.unit, color: m.color, decimals: 3, min: 0, max: 999_999, own: true }));
}

/** Завести свой показатель (id — null) или поправить название и единицу. */
export async function saveOwnMeasure(id: string | null, title: string, unit: string): Promise<void> {
  if (id) return update(db.metrics, id, { title, unit });
  const sortOrder = await db.metrics.count();
  await createWithId(db.metrics, OWN + uid(), { title, unit, currentValue: 0, targetValue: null, color: 'var(--lh-accent)', sortOrder });
}

/** Показатель уходит вместе с целью и замерами и без содержимого: удалённые
 *  строки остаются в базе и в копии файлом. Замеры — первыми и разом:
 *  приложение закрывают, едва показатель пропал с экрана, и недоудалённое потом
 *  нечем было бы убрать.
 *  ponytail: замер, записанный на другом устройстве до обмена, в базе остаётся,
 *  хоть его и не видно; дочищать при приёме, когда sync.ts откроют. */
export async function removeOwnMeasure(id: string): Promise<void> {
  const deletedAt = now();
  const logs = await db.metricLogs.where('metricId').equals(id).toArray();
  await updateMany(db.metricLogs, logs.map((l) => ({ id: l.id, changes: { value: 0, deletedAt } })));
  const empty = { title: '', unit: '', currentValue: 0, targetValue: null, deletedAt };
  await updateMany(db.metrics, [id, goalId(id)].map((x) => ({ id: x, changes: empty })));
}

export interface MeasureGoal {
  target: number;
  /** «Не меньше» (сон, шаги) или «не больше». Выбирает человек: из нынешнего
   *  числа не угадать — цель, перевыполненная сегодня, завтра читалась бы
   *  наоборот. */
  atLeast: boolean;
}

export function goalOf(rows: Metric[], metricId: string): MeasureGoal | null {
  const g = rows.find((m) => m.id === goalId(metricId) && !m.deletedAt);
  return g && g.targetValue !== null ? { target: g.targetValue, atLeast: g.unit !== '≤' } : null;
}

/** Поставить, сменить или снять (null) цель. Своей строкой, а не в targetValue
 *  замера: ту каждое устройство заводит само, первым замером и с пустой целью
 *  (ensureMetric), — новый телефон, подключённый позже, стёр бы поставленную. */
export async function setMeasureGoal(metricId: string, goal: MeasureGoal | null): Promise<void> {
  if (!goal) return remove(db.metrics, goalId(metricId));
  await createWithId(db.metrics, goalId(metricId), {
    title: '',
    unit: goal.atLeast ? '≥' : '≤',
    currentValue: 0,
    targetValue: goal.target,
    color: '',
    sortOrder: 0,
  });
}

/** Сколько осталось до цели; 0 — дошли. Меньше половины шага, с которым число
 *  показывают (у сна — минута), — тоже дошли: «осталось 0 мин» не бывает. */
export function goalLeft(def: MeasureDef, goal: MeasureGoal, now: number): number {
  const left = goal.atLeast ? goal.target - now : now - goal.target;
  const step = def.key === 'sleep' ? 1 / 60 : 10 ** -def.decimals;
  return left < step / 2 ? 0 : left;
}

/** «до цели осталось 2,4 кг» — на карточке и в истории замеров. */
export function goalText(def: MeasureDef, goal: MeasureGoal, now: number): string {
  const left = goalLeft(def, goal, now);
  return left === 0 ? t('цель достигнута') : t('до цели осталось {v}', { v: measureText(left, def) });
}

/** Метрика под замер существует и жива; вернуть её id. */
async function ensureMetric(def: MeasureDef): Promise<string> {
  const have = await db.metrics.get(def.id);
  if (have && !have.deletedAt) return have.id;
  if (have) {
    // С именем: у удалённого своего показателя оно стёрто.
    await update(db.metrics, def.id, { title: def.title, unit: def.unit, deletedAt: null });
    return def.id;
  }
  // Все недостающие виды — разом, а не только этот: строка метрики,
  // созданная в миг первого замера своего вида, по совпадению времени
  // выдала бы серверу, какой это анализ (id на проводе непрозрачные, время
  // правки — нет; задача 35).
  for (const d of MEASURES) {
    if (await db.metrics.get(d.id)) continue;
    await createWithId(db.metrics, d.id, {
      title: d.title,
      unit: d.unit,
      currentValue: 0,
      targetValue: null,
      color: d.color,
      sortOrder: MEASURES.indexOf(d),
    });
  }
  return def.id;
}

/** Id лога — из метрики и дня. Не случайный: вес, введённый утром на
 *  телефоне и вечером на ноутбуке до обмена, с случайными id стал бы двумя
 *  записями за один день после синка; с заданным — одной, побеждает более
 *  поздняя правка. */
export function measureLogId(metricId: string, date: string): string {
  return `${metricId}:${date}`;
}

/** Записать замер на день. Второй замер в тот же день заменяет первый —
 *  вес утром и вес вечером в одной клетке дневника только путают. Округление
 *  — по точности замера (decimals), чтобы в базу не уезжал 78,30000000000001. */
export async function logMeasure(key: MeasureKey | MeasureDef, date: string, value: number): Promise<void> {
  const def = typeof key === 'string' ? measureDef(key) : key;
  // Границы — от опечаток, не медицинские: «796» из профиля с недобранной
  // запятой в дневник не попадает.
  if (!Number.isFinite(value) || value < def.min || value > def.max) return;
  // Стёртое поле даты отдаёт '' — оно меньше любой даты и проходило «не позже
  // сегодня»; запись без дня потом роняла вкладку в format().
  if (!isDateKey(date)) return;
  const metricId = await ensureMetric(def);
  const v = Number(value.toFixed(def.decimals));
  const id = measureLogId(metricId, date);
  const same = await db.metricLogs.get(id);
  if (same) await update(db.metricLogs, id, { value: v, deletedAt: null } as never);
  else await createWithId(db.metricLogs, id, { metricId, date, value: v });
  // Строку метрики на замер не трогаем: её currentValue никто не читает, а
  // правка в ту же миллисекунду, что и замер, связывала бы на сервере замер
  // с его видом (задача 35).
  if (def.key === 'weight') await syncProfileWeight();
}

/** Замер за день или null. */
export async function measureOn(metricId: string, date: string): Promise<MetricLog | null> {
  const logs = await db.metricLogs.where('metricId').equals(metricId).toArray();
  return measureDays(logs, date).find((l) => l.date === date) ?? null;
}

/** Удалить замер за день. По дню, а не по id: ранние версии писали записи со
 *  случайным id, и такой двойник всплывал бы на месте удалённого. */
export async function removeMeasure(metricId: string, date: string): Promise<void> {
  const logs = await db.metricLogs.where('metricId').equals(metricId).toArray();
  for (const l of logs) if (l.date === date && !l.deletedAt) await remove(db.metricLogs, l.id);
  if (metricId === measureDef('weight').id) await syncProfileWeight();
}

/** Вес — ещё и в профиле: его читают «Главная» и ИМТ. Один источник правды
 *  — дневник; профиль догоняет последний живой замер после ЛЮБОЙ записи веса:
 *  своего замера, удаления и замера, пришедшего синком с другого устройства
 *  (sync.ts) — раньше синк профиль не трогал, и «Главная» с ИМТ оставались
 *  на прежнем числе. Нет замеров — нет и веса. */
export async function syncProfileWeight(): Promise<void> {
  // Те же замеры, что видит вкладка.
  const logs = await db.metricLogs.where('metricId').equals(measureDef('weight').id).toArray();
  const latest = measureDays(logs, todayKey()).at(-1);
  const s = await db.settings.get('app');
  await updateSettings({ profile: { ...s?.profile, weightKg: latest ? latest.value : null } });
}

export interface MeasureTrend {
  last: MetricLog | null;
  /** Разница с первым замером в окне 30 дней; null — сравнивать не с чем. */
  delta30: number | null;
  /** Разница с предыдущим замером, без окна — для редких (анализы). */
  deltaPrev: number | null;
  /** Среднее за последние 7 дней по дням с замерами, без округления —
   *  округляет показ (для сна это часы и минуты, и десятые давали «7 ч 18 м»). */
  avg7: number | null;
  /** Точки для линии за окно, по дате. */
  series: { date: string; value: number }[];
}

/** Живые замеры одной метрики по дням, от старых к новым. Один на день: если
 *  после синка на дату пришло два лога, берётся тот, что правили позже. Без
 *  записей с битым или будущим днём — синк привозит их с устройств в другом
 *  часовом поясе. */
export function measureDays(logs: MetricLog[], today: string): MetricLog[] {
  const byDate = new Map<string, MetricLog>();
  for (const l of logs) {
    // Запись без дня форма успела сохранить до проверки — у людей она уже в
    // базе. Пропускаем, иначе вкладка падает при каждом открытии.
    if (l.deletedAt || l.date > today || !isDateKey(l.date)) continue;
    const have = byDate.get(l.date);
    if (!have || l.updatedAt > have.updatedAt) byDate.set(l.date, l);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Тренд по живым замерам одной метрики. Чистая функция — для юнитов. */
export function measureTrend(logs: MetricLog[], today: string, windowDays = 30): MeasureTrend {
  const alive = measureDays(logs, today);
  const last = alive.length ? alive[alive.length - 1] : null;
  const prev = alive.length >= 2 ? alive[alive.length - 2] : null;
  const from = addDaysKey(today, -(windowDays - 1));
  const series = alive.filter((l) => l.date >= from).map((l) => ({ date: l.date, value: l.value }));
  const delta30 = last && series.length >= 2 ? round3(last.value - series[0].value) : null;
  const deltaPrev = last && prev ? round3(last.value - prev.value) : null;
  const week = alive.filter((l) => l.date >= addDaysKey(today, -6));
  const avg7 = week.length ? week.reduce((s, l) => s + l.value, 0) / week.length : null;
  return { last, delta30, deltaPrev, avg7, series };
}

/** Среднее за срок. У своего показателя точность — по его же замерам и ещё
 *  знак: «среднее 10 611,333 шага» никто не мерил. Пустой срок — NaN. */
export function measureAverage(series: { value: number }[], def: MeasureDef): number {
  const mean = series.reduce((sum, p) => sum + p.value, 0) / series.length;
  if (!def.own) return mean;
  const digits = Math.max(0, ...series.map((p) => String(p.value).split('.')[1]?.length ?? 0));
  return Number(mean.toFixed(Math.min(digits + 1, def.decimals)));
}

/** Число, которое карточка показывает крупно; от него же считается цель. У сна
 *  это среднее за неделю: одна ночь ещё ничего не говорит. */
export function measureNow(def: MeasureDef, trend: MeasureTrend): number | null {
  return def.key === 'sleep' ? trend.avg7 : (trend.last?.value ?? null);
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Куски линии графика: где замеров не было дольше `gap` дней, она рвётся —
 *  прямая через пустоту показала бы вес, которого никто не мерил. */
export function lineRuns<P extends { date: string }>(series: P[], gap: number): P[][] {
  const runs: P[][] = [];
  for (const p of series) {
    const run = runs.at(-1);
    if (run && p.date <= addDaysKey(run.at(-1)!.date, gap)) run.push(p);
    else runs.push([p]);
  }
  return runs;
}

/** Название и единица: встроенные — на языке интерфейса, свои — как написаны. */
export const measureTitle = (def: MeasureDef) => (def.own ? def.title : t(def.title));
export const measureUnit = (def: MeasureDef) => (def.own ? def.unit : t(def.unit));

/** «78,4» / «78.4» — число с нужным числом знаков, разделитель по языку
 *  (PROTOCOL §7.7): в английском запятая читается как разделитель тысяч. У
 *  своего показателя число знаков неизвестно — показываем, сколько ввели. */
export function formatMeasure(value: number, def: MeasureDef): string {
  if (def.own) return formatNum(Number(value.toFixed(def.decimals)));
  const s = value.toFixed(def.decimals);
  return getLang() === 'ru' ? s.replace('.', ',') : s;
}

/** Значение с единицей: «78,4 кг», «7 ч 30 м», «12 500». Меньше часа — «48 мин»:
 *  «48 м» без часов рядом читается как метры. */
export function measureText(value: number, def: MeasureDef): string {
  if (def.key === 'sleep') {
    const [h, m] = splitHours(value);
    if (h === 0) return formatDuration(m);
    return m ? `${h}\u00A0${t('ч')}\u00A0${m}\u00A0${t('м')}` : `${h}\u00A0${t('ч')}`;
  }
  const unit = measureUnit(def);
  return unit ? `${formatMeasure(value, def)}\u00A0${unit}` : formatMeasure(value, def);
}

/** Разница со знаком: «+0,8», «−1,2». Единицу дописывает тот, кому она нужна. */
export function signed(n: number, text: string): string {
  return n > 0 ? `+${text}` : n < 0 ? `−${text}` : text;
}

/** День замера: «Сегодня», «Вчера», «26 ноября», прошлый год — с годом. */
export function dayText(date: string): string {
  const today = todayKey();
  const near = date >= addDaysKey(today, -1) || date.slice(0, 4) === today.slice(0, 4);
  return near ? formatDueDate(date) : formatDayRange(date, date, { year: true });
}
