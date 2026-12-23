import { t, tPlural } from '../../../lib/i18n';
import type { WorkoutExercise, WorkoutTemplateItem } from '../../../db/types';
import { cleanExercises } from '../exercises';
import { exerciseRow, itemFromSaved, kindOfItem, savedFromItem } from '../workoutItem';
import { decimal } from '../workoutText';
import type { LiveState } from './liveState';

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

/** «2 км»; без дистанции — ''. */
function distanceChip(it: WorkoutTemplateItem): string {
  return it.distanceKm != null && it.distanceKm > 0 ? `${decimal(it.distanceKm)}\u00A0${t('км')}` : '';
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

/** Что взял сегодня: повторы и вес по ходу. */
export type ExercisePatch = Partial<Pick<WorkoutExercise, 'reps' | 'repsTo' | 'weight'>>;

/** Правка упражнения по ходу — через ту же чистку, что у формы: «8–6» встаёт
 *  по порядку, пустые вес и верхняя граница из записи убираются. Подходы и
 *  ключи отметок не меняются. Метка плана снимается и без изменений: «Готово»
 *  — это «да, столько и вышло». */
export function patchExercise(items: WorkoutTemplateItem[], ki: number, ei: number, patch: ExercisePatch): WorkoutTemplateItem[] {
  const edit = (e: WorkoutExercise): WorkoutExercise => {
    const [out] = cleanExercises([exerciseRow({ ...e, ...patch, plan: undefined })]);
    if (!out) return e;
    // Единица без числа в форме не хранится, а здесь это «стёр, впишу потом»:
    // без неё планка в секундах открылась бы снова повторами.
    return e.unit ? { ...out, unit: e.unit } : out;
  };
  return items.map((it, k) => (k !== ki ? it : { ...it, exercises: it.exercises?.map((e, i) => (i === ei ? edit(e) : e)) }));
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

/** Секундомеру верим от 5 минут до 5 часов: короче — открыли, чтобы отметить
 *  прошедшую, длиннее — забыли закончить. */
const TRUST_MIN = 5;
const TRUST_MAX = 5 * 60;

/** Минуты по видам для записи. Вид с отметками: от последней отметки ДРУГИХ
 *  видов, сделанной до его первой отметки (или от старта), до его последней —
 *  по времени, а не по порядку в форме: начал с силовой, пока дорожка занята, —
 *  бег не забирает её минуты.
 *
 *  Отметки пачкой (вид из нескольких подходов отмечен меньше чем за минуту,
 *  или вся тренировка — разом в конце) и вид без отметок времени не говорят.
 *  Им достаётся остаток прошедшего времени, поделённый по плану формы: раньше
 *  туда шёл сам план, и в записи стояло «Силовая 45 мин» при тренировке в 18,
 *  а секундомер на 52 минуты записывался бегом на 30.
 *
 *  Единственный вид без упражнений (бег «30 мин») — тоже секундомер: «готово»
 *  там жмут когда придётся, а занимаются до «Закончить». Дольше пяти часов у
 *  одного вида — забыли закончить: минуты из формы. */
export function kindMinutes(
  items: WorkoutTemplateItem[],
  sets: LiveSet[],
  done: Record<string, number>,
  startedAt: number,
  endedAt: number,
): number[] {
  const solo = sets.length === 1 && sets[0].ei < 0;
  const marked = solo ? [] : sets.filter((x) => done[x.key] != null);
  const all = marked.map((x) => done[x.key]);
  const batch = all.length >= 2 && Math.max(...all) - Math.min(...all) < 60_000;
  const known = items.map((_, k) => {
    const own = marked.filter((x) => x.ki === k).map((x) => done[x.key]);
    if (own.length === 0) return null;
    const first = Math.min(...own);
    const last = Math.max(...own);
    if (batch || (own.length >= 2 && last - first < 60_000)) return null;
    const before = marked.filter((x) => x.ki !== k && done[x.key] < first).map((x) => done[x.key]);
    const from = before.length ? Math.max(...before) : startedAt;
    return Math.max(1, Math.round((last - from) / 60_000));
  });
  const total = Math.round(((all.length ? Math.max(...all) : endedAt) - startedAt) / 60_000);
  const keep = keptKinds(items, sets, done);
  const rest = items.filter((_, k) => keep[k] && known[k] == null);
  const plan = rest.reduce((sum, it) => sum + it.minutes, 0);
  const left = total - known.reduce<number>((sum, m) => sum + (m ?? 0), 0);
  const trust = total >= TRUST_MIN && total <= TRUST_MAX;
  return items.map((it, k) => {
    const m = known[k];
    if (m != null) return m > TRUST_MAX ? it.minutes : m;
    if (!keep[k] || !trust) return it.minutes;
    return Math.max(1, Math.round(plan > 0 ? (left * it.minutes) / plan : left / rest.length));
  });
}

/** Километры вида из поля итога — разбором формы: запятая или точка, до сотых;
 *  пусто и ноль — null, дистанции в записи нет. */
export const kmFromText = (it: WorkoutTemplateItem, text: string): number | null =>
  savedFromItem({ ...itemFromSaved(it), distance: text }).distanceKm;

/** Время и километры итога — одни на экран и на запись: минуты видов
 *  (исправленные на итоге — вместо посчитанных), км (исправленные — вместо
 *  плана формы) и конец. Дольше пяти часов от старта — забыли
 *  закончить: конец тогда — старт и сумма минут, а не 14 часов. */
export function finishTimes(
  st: Pick<LiveState, 'items' | 'done' | 'startedAt' | 'endedAt' | 'minutes' | 'km'>,
  sets: LiveSet[],
): { keep: boolean[]; counted: number[]; minutes: number[]; km: (number | null)[]; forgot: boolean; endedAt: number } {
  const end = st.endedAt ?? Date.now();
  const keep = keptKinds(st.items, sets, st.done);
  const counted = kindMinutes(st.items, sets, st.done, st.startedAt, end);
  const minutes = counted.map((m, k) => st.minutes[k] ?? m);
  const km = st.items.map((it, k) => (k in st.km ? st.km[k] : (it.distanceKm ?? null)));
  const forgot = end - st.startedAt > TRUST_MAX * 60_000;
  const sum = minutes.reduce((acc, m, k) => acc + (keep[k] ? m : 0), 0);
  return { keep, counted, minutes, km, forgot, endedAt: forgot ? st.startedAt + sum * 60_000 : end };
}

/** Упражнения вида, как их сделали, — с номером в программе: только с
 *  отметками, подходов — сколько отмечено. Раньше в запись уходил план целиком:
 *  два подхода подтягиваний из десяти записывались силовой с брусьями и шеей.
 *  Вид без единой отметки — как в форме: экран вели секундомером (keptKinds). */
export function doneExercises(
  it: WorkoutTemplateItem,
  k: number,
  sets: LiveSet[],
  done: Record<string, number>,
): { ei: number; ex: WorkoutExercise }[] {
  const list = (Array.isArray(it.exercises) ? it.exercises : []).map((ex, ei) => ({ ei, ex }));
  const marks = sets.filter((x) => x.ki === k && done[x.key] != null);
  if (marks.length === 0) return list;
  return list.flatMap(({ ei, ex }) => {
    const n = marks.filter((x) => x.ei === ei).length;
    if (n === 0) return [];
    return [{ ei, ex: ex.sets == null ? ex : { ...ex, sets: n } }];
  });
}

/** Вид для записи: поля формы и сделанные упражнения. */
export function doneItem(it: WorkoutTemplateItem, k: number, sets: LiveSet[], done: Record<string, number>): WorkoutTemplateItem {
  return it.exercises?.length ? { ...it, exercises: doneExercises(it, k, sets, done).map((x) => x.ex) } : it;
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
  return ml === 0 ? t('Без воды') : `${decimal(ml / 1000)}\u00A0${t('л')}`;
}
