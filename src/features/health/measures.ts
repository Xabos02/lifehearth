import { db } from '../../db/db';
import { createWithId, remove, update } from '../../db/repo';
import type { MetricLog } from '../../db/types';
import { addDaysKey, isDateKey, todayKey } from '../../lib/dates';
import { updateSettings } from '../../hooks/useSettings';
import { getLang } from '../../lib/i18n';

// Замеры вкладки «Здоровье»: вес, сон, пульс покоя, давление.
//
// Хранятся в таблицах metrics / metricLogs — они давно есть в базе, синке и
// копии, но экраном не пользовались. Идентификаторы метрик заданы, а не
// случайны: два устройства заводят «вес» независимо, и с случайными id после
// синка было бы два веса. Это дневник, не диагностика: приложение показывает
// числа и тренд, выводов не делает.

export type MeasureKey = 'weight' | 'sleep' | 'pulse' | 'bpSys' | 'bpDia' | 'hemoglobin' | 'ferritin';

export interface MeasureDef {
  key: MeasureKey;
  id: string;
  title: string;
  unit: string;
  color: string;
  /** Точность хранения: до скольких знаков округляется введённое. */
  decimals: number;
  /** Разумные границы ввода — не медицинские, а от опечаток. */
  min: number;
  max: number;
  /** С чего начинать поле, если замеров ещё нет. */
  placeholder: number;
}

export const MEASURES: MeasureDef[] = [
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

/** Метрика под замер существует и жива; вернуть её id. */
async function ensureMetric(def: MeasureDef): Promise<string> {
  const have = await db.metrics.get(def.id);
  if (have && !have.deletedAt) return have.id;
  if (have) {
    await update(db.metrics, def.id, { deletedAt: null } as never);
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

/** Набранное в поле → число; NaN — ещё не число. Сон набирают и временем:
 *  «7:30» — 7 часов 30 минут. С запятой и точкой — десятичная дробь, как у
 *  остальных замеров. */
export function parseMeasure(raw: string, key: MeasureKey): number {
  const time = key === 'sleep' ? /^(\d{1,2}):([0-5]\d)$/.exec(raw) : null;
  return time ? Number(time[1]) + Number(time[2]) / 60 : Number(raw.replace(',', '.'));
}

/** Записать замер на день. Второй замер в тот же день заменяет первый —
 *  вес утром и вес вечером в одной клетке дневника только путают. Округление
 *  — по точности замера (decimals), чтобы в базу не уезжал 78,30000000000001. */
export async function logMeasure(key: MeasureKey, date: string, value: number): Promise<void> {
  const def = measureDef(key);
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
  if (key === 'weight') await syncProfileWeight();
}

export async function removeMeasureLog(id: string): Promise<void> {
  await remove(db.metricLogs, id);
  if (id.startsWith(`${measureDef('weight').id}:`)) await syncProfileWeight();
}

/** Вес — ещё и в профиле: его читают «Главная» и ИМТ. Один источник правды
 *  — дневник; профиль догоняет последний живой замер после ЛЮБОЙ записи веса:
 *  своего замера, удаления и замера, пришедшего синком с другого устройства
 *  (sync.ts) — раньше синк профиль не трогал, и «Главная» с ИМТ оставались
 *  на прежнем числе. Нет замеров — нет и веса. */
export async function syncProfileWeight(): Promise<void> {
  // Те же замеры, что видит вкладка (measureTrend): без записей с битым или
  // будущим днём — синк привозит их с устройств в другом часовом поясе.
  const today = todayKey();
  const logs = (await db.metricLogs.where('metricId').equals(measureDef('weight').id).toArray()).filter(
    (l) => !l.deletedAt && isDateKey(l.date) && l.date <= today,
  );
  const latest = logs.sort((a, b) => b.date.localeCompare(a.date))[0];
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

/** Тренд по живым замерам одной метрики. Один замер на день: если после
 *  синка на дату пришло два лога, берётся тот, что правили позже. Чистая
 *  функция — для юнитов. */
export function measureTrend(logs: MetricLog[], today: string, windowDays = 30): MeasureTrend {
  const byDate = new Map<string, MetricLog>();
  for (const l of logs) {
    // Запись без дня форма успела сохранить до проверки — у людей она уже в
    // базе. Пропускаем, иначе вкладка падает при каждом открытии.
    if (l.deletedAt || l.date > today || !isDateKey(l.date)) continue;
    const have = byDate.get(l.date);
    if (!have || l.updatedAt > have.updatedAt) byDate.set(l.date, l);
  }
  const alive = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const last = alive.length ? alive[alive.length - 1] : null;
  const prev = alive.length >= 2 ? alive[alive.length - 2] : null;
  const from = addDaysKey(today, -(windowDays - 1));
  const series = alive.filter((l) => l.date >= from).map((l) => ({ date: l.date, value: l.value }));
  const delta30 = last && series.length >= 2 ? round1(last.value - series[0].value) : null;
  const deltaPrev = last && prev ? round1(last.value - prev.value) : null;
  const week = alive.filter((l) => l.date >= addDaysKey(today, -6));
  const avg7 = week.length ? week.reduce((s, l) => s + l.value, 0) / week.length : null;
  return { last, delta30, deltaPrev, avg7, series };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** «78,4» / «78.4» — число с нужным числом знаков, разделитель по языку
 *  (PROTOCOL §7.7): в английском запятая читается как разделитель тысяч. */
export function formatMeasure(value: number, def: MeasureDef): string {
  const s = value.toFixed(def.decimals);
  return getLang() === 'ru' ? s.replace('.', ',') : s;
}
