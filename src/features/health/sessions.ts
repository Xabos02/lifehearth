import type { Workout, WorkoutExercise, WorkoutTemplate } from '../../db/types';
import { addDaysKey } from '../../lib/dates';
import { nameKey } from './exercises';

// Занятия и история упражнений — чистые функции над списком живых записей
// (канва design/workout-log, 23.12.2026). В базе занятие лежит по видам с
// общим groupId (db/types.ts); человек помнит его целиком: «Тренировка А».

export interface Session {
  key: string;
  date: string;
  /** Записи занятия в порядке ввода. */
  items: Workout[];
  templateName: string | null;
  minutes: number;
}

/** Записи → занятия, свежие первыми. День входит в ключ: у занятий,
 *  разорванных переносом до 1.78.0, groupId общий, а дни разные. */
export function sessions(workouts: Workout[]): Session[] {
  const by = new Map<string, Workout[]>();
  for (const w of workouts) {
    const key = `${w.groupId ?? w.id}|${w.date}`;
    const list = by.get(key);
    if (list) list.push(w);
    else by.set(key, [w]);
  }
  return [...by]
    .map(([key, list]) => {
      const items = list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return {
        key,
        date: items[0].date,
        items,
        templateName: items.find((w) => w.templateName)?.templateName ?? null,
        minutes: items.reduce((sum, w) => sum + w.minutes, 0),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.items[0].createdAt.localeCompare(a.items[0].createdAt));
}

export interface PastExercise {
  date: string;
  /** Запись, из которой взято, — ключ строки. */
  id: string;
  exercise: WorkoutExercise;
}

/** Как упражнение делали раньше, свежее первым. Имя — без учёта регистра и
 *  пробелов по краям, как в подсказках (exerciseSuggestions). */
export function exerciseHistory(workouts: Workout[], name: string): PastExercise[] {
  const key = nameKey(name);
  const out: PastExercise[] = [];
  for (const s of sessions(workouts))
    for (const w of s.items)
      for (const e of w.exercises ?? []) if (key && nameKey(e?.name) === key) out.push({ date: w.date, id: w.id, exercise: e });
  return out;
}

const exerciseNames = (items: { exercises?: WorkoutExercise[] }[]) =>
  new Set(items.flatMap((x) => x.exercises ?? []).map((e) => nameKey(e?.name)).filter(Boolean));

/** По какому шаблону занятие, если имя не подсказало: у записей до 23.12.2026
 *  его нет, а переименованный шаблон по старому не находится. Тот, с кем больше
 *  всего общих упражнений, — от двух или все, что были; ничья — не угадываем.
 *  Только для совета: в журнале имени не выдумываем. */
function guessTemplate(s: Session, templates: WorkoutTemplate[]): WorkoutTemplate | null {
  const names = exerciseNames(s.items);
  const common = templates.map((tpl) => [...exerciseNames(tpl.items)].filter((n) => names.has(n)).length);
  const best = Math.max(0, ...common);
  if (!best || (best < 2 && best < names.size) || common.filter((n) => n === best).length > 1) return null;
  return templates[common.indexOf(best)];
}

/** Какой шаблон следующий: тот из ходовых, что дольше всех не делали.
 *  «Тренировка А» и «Б» через раз — после А предлагается Б. Ходовые —
 *  записанные за 28 дней; пока такой один или ни одного, впереди те, что
 *  ещё не пробовали, в порядке списка. */
export function nextTemplate(templates: WorkoutTemplate[], workouts: Workout[], today: string): WorkoutTemplate | null {
  const last = new Map<string, string>();
  const from = addDaysKey(today, -28);
  for (const s of sessions(workouts)) {
    if (s.date > today || s.date < from) continue;
    const name = (templates.find((tpl) => tpl.name === s.templateName) ?? guessTemplate(s, templates))?.name;
    if (name && s.date > (last.get(name) ?? '')) last.set(name, s.date);
  }
  const used = templates.filter((tpl) => last.has(tpl.name));
  const pool = used.length >= 2 ? used : templates;
  return pool.reduce<WorkoutTemplate | null>(
    (best, tpl) => (!best || (last.get(tpl.name) ?? '') < (last.get(best.name) ?? '') ? tpl : best),
    null,
  );
}
