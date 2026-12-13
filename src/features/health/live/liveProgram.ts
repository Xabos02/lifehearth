import { getLang, t, tPlural } from '../../../lib/i18n';
import type { WorkoutExercise, WorkoutTemplateItem } from '../../../db/types';
import { kindOfItem } from '../workoutItem';

// Программа идущей тренировки — чистые функции над видами формы (канва
// design/workout-live, вариант Б, 13.12.2026). Подход — одна отметка: у
// упражнения их `sets`, у вида без упражнений (пробежка «12 мин») — одна.

export interface LiveSet {
  /** Ключ отметки: '1.0.2' — вид, упражнение, подход; '0.k' — вид без упражнений. */
  key: string;
  ki: number;
  /** −1 — вид без упражнений. */
  ei: number;
  /** Номер подхода с нуля. */
  s: number;
  /** Подходов у упражнения. */
  n: number;
  name: string;
  kindLabel: string;
  chips: string[];
  note: string;
  restSec: number | null;
}

/** Подпись вида: встроенный — переводом, своё название — как ввели. */
function kindName(it: WorkoutTemplateItem): string {
  const kind = kindOfItem(it);
  return it.type === 'custom' ? kind.label : t(kind.label);
}

/** Дробь по языку (§7.7): «2,5» / «2.5» — в английском запятая читается
 *  как разделитель тысяч. */
const km = (v: number) => (getLang() === 'ru' ? String(v).replace('.', ',') : String(v));

/** «2 км»; без дистанции — ''. */
export function distanceChip(it: WorkoutTemplateItem): string {
  return it.distanceKm != null && it.distanceKm > 0 ? `${km(it.distanceKm)}\u00A0${t('км')}` : '';
}

/** «12 мин», «2 км» — план вида из формы. */
export function kindChips(it: WorkoutTemplateItem): string[] {
  return [it.minutes > 0 ? t('{m}\u00A0мин', { m: it.minutes }) : '', distanceChip(it)].filter(Boolean);
}

/** Объём подхода: «6–8 повторов», «12–15 сек», «3 мин», «20 м»; без числа — ''. */
export function amountChip(e: WorkoutExercise): string {
  if (!e.reps) return '';
  const range = `${e.reps}${e.repsTo ? `–${e.repsTo}` : ''}`;
  if (e.unit === 'sec') return `${range}\u00A0${t('сек')}`;
  if (e.unit === 'min') return `${range}\u00A0${t('мин')}`;
  if (e.unit === 'm') return `${range}\u00A0${t('м')}`;
  return `${range}\u00A0${tPlural(e.repsTo ?? e.reps, ['повтор', 'повтора', 'повторов'])}`;
}

/** Отдых словами человека → секунды: «2 мин» → 120, «90 сек» → 90,
 *  «1,5 мин» → 90, «2–3 мин» → 120 (нижняя граница), «1:30» → 90. Без
 *  единицы, ноль и мусор — null: угадывать «90» как секунды или минуты
 *  незачем, таймер просто не встанет. Потолок — 30 минут. */
export function restSec(rest?: string): number | null {
  if (!rest) return null;
  let sec: number | null = null;
  const clock = /(\d+):([0-5]\d)/.exec(rest);
  if (clock) sec = Number(clock[1]) * 60 + Number(clock[2]);
  else {
    // «1 мин 30 сек» и «1м30с» — сумма пар; у диапазона «2–3 мин» — нижняя граница.
    const re = /(\d+(?:[.,]\d+)?)(?:\s*[–—-]\s*\d+(?:[.,]\d+)?)?\s*(мин[а-я]*|min[a-z]*|сек[а-я]*|sec[a-z]*|с|s|м|m)(?![a-zа-я])/gi;
    for (const m of rest.matchAll(re)) {
      const n = Number(m[1].replace(',', '.'));
      sec = (sec ?? 0) + (/^(мин|min|м$|m$)/i.test(m[2]) ? n * 60 : n);
    }
  }
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return null;
  return Math.min(Math.round(sec), 30 * 60);
}

/** Виды формы → подходы по порядку. */
export function flattenSets(items: WorkoutTemplateItem[]): LiveSet[] {
  const out: LiveSet[] = [];
  items.forEach((it, ki) => {
    const kindLabel = kindName(it);
    const list = Array.isArray(it.exercises) ? it.exercises : [];
    if (list.length === 0) {
      out.push({ key: `${ki}.k`, ki, ei: -1, s: 0, n: 1, name: kindLabel, kindLabel, chips: kindChips(it), note: '', restSec: null });
      return;
    }
    list.forEach((e, ei) => {
      const n = Math.max(1, e.sets ?? 1);
      const chips = [amountChip(e), e.weight ?? '', e.rest ? t('отдых {rest}', { rest: e.rest }) : ''];
      // Дорожка без повторов — единственное упражнение бега: её объём — план вида.
      if (!e.reps && list.length === 1) chips.push(...kindChips(it));
      const base = { ki, ei, n, name: e.name, kindLabel, chips: chips.filter(Boolean), note: e.note ?? '', restSec: restSec(e.rest) };
      for (let s = 0; s < n; s++) out.push({ ...base, key: `${ki}.${ei}.${s}`, s });
    });
  });
  return out;
}

/** Первый неотмеченный подход; −1 — отмечено всё. */
export function currentIndex(sets: LiveSet[], done: Record<string, number>): number {
  return sets.findIndex((x) => done[x.key] == null);
}

/** Первый неотмеченный после i; −1 — дальше ничего. */
export function nextAfter(sets: LiveSet[], done: Record<string, number>, i: number): number {
  for (let j = i + 1; j < sets.length; j++) if (done[sets[j].key] == null) return j;
  return -1;
}

/** Отдых после подхода i: только если следом идёт подход того же вида. После
 *  бега силовая начинается сразу, после изометрии — раунд бокса. */
export function restAfter(sets: LiveSet[], i: number, done: Record<string, number>): number | null {
  // Дальше — первый неотмеченный, а не сосед по списку: из «Вся программа»
  // можно отметить подход вперёд, и тогда после шеи сразу бокс, без отдыха.
  const next = sets.findIndex((x, k) => k !== i && done[x.key] == null);
  if (next < 0 || sets[next].ki !== sets[i].ki) return null;
  return sets[i].restSec;
}

/** Минуты по видам для записи. Вид с отметками: от последней отметки ДРУГИХ
 *  видов, сделанной до его первой отметки (или от старта), до его последней —
 *  по времени, а не по порядку в форме: начал с силовой, пока дорожка занята, —
 *  бег не забирает её минуты. Отметки пачкой (вид из нескольких подходов
 *  отмечен меньше чем за минуту, или вся тренировка — разом в конце) времени
 *  не говорят — тогда минуты формы. Вид без отметок — тоже минуты формы. */
export function kindMinutes(
  items: WorkoutTemplateItem[],
  sets: LiveSet[],
  done: Record<string, number>,
  startedAt: number,
): number[] {
  const marked = sets.filter((x) => done[x.key] != null);
  const all = marked.map((x) => done[x.key]);
  const batch = all.length >= 2 && Math.max(...all) - Math.min(...all) < 60_000;
  return items.map((it, k) => {
    const own = marked.filter((x) => x.ki === k).map((x) => done[x.key]);
    if (own.length === 0) return it.minutes;
    const first = Math.min(...own);
    const last = Math.max(...own);
    if (batch || (own.length >= 2 && last - first < 60_000)) return it.minutes;
    const before = marked.filter((x) => x.ki !== k && done[x.key] < first).map((x) => done[x.key]);
    const from = before.length ? Math.max(...before) : startedAt;
    return Math.max(1, Math.round((last - from) / 60_000));
  });
}

/** Какие виды войдут в запись. Вид, где не отмечен ни один подход, не делали
 *  (бросили на середине — бокс после силовой не дошёл): записать его — засчитать
 *  несделанное в неделю и календарь. Не отмечено вообще ничего — экран вели как
 *  секундомер, и записывается вся программа формы, как у «Сохранить». */
export function keptKinds(items: WorkoutTemplateItem[], sets: LiveSet[], done: Record<string, number>): boolean[] {
  const marked = items.map((_, k) => sets.some((x) => x.ki === k && done[x.key] != null));
  return marked.some(Boolean) ? marked : marked.map(() => true);
}

/** Подход, к которому цепляется заметка: в отдыхе — только что сделанный,
 *  иначе текущий; всё отмечено — последний отмеченный. */
export function noteSetIndex(sets: LiveSet[], done: Record<string, number>, resting: boolean): number {
  const cur = currentIndex(sets, done);
  if (!resting && cur >= 0) return cur;
  let last = -1;
  sets.forEach((x, i) => {
    if (done[x.key] != null && (last < 0 || done[x.key] >= done[sets[last].key])) last = i;
  });
  return last >= 0 ? last : cur >= 0 ? cur : sets.length - 1;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Общее время: «04:30», «18:40», «1:12:40» — часы без ведущего нуля. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Остаток отдыха: «1:42», «0:05» — вверх до секунды, чтобы «0:00» не висел. */
export function formatRest(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

/** Где был человек: «Подтягивания с поясом · подход 2» или «Дорожка». */
export function whereLabel(set: LiveSet): string {
  return set.n > 1 ? `${set.name} · ${t('подход {n}', { n: set.s + 1 })}` : set.name;
}

/** Воды с собой: «0,75 л»; 0 — «Без воды». */
export function formatWater(ml: number): string {
  return ml === 0 ? t('Без воды') : `${km(ml / 1000)}\u00A0${t('л')}`;
}
