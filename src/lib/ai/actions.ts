// Инструменты ЗАПИСИ ассистента. Просьба Влада 20.11.2026: «дай ИИ права
// вносить изменения… он даже не может мне создать шаблон тренировок».
//
// Решение Влада о подтверждении (20.11): создание, правка и отметка
// «выполнено» — сразу, под ответом карточка «Сделано · Отменить»; удаление
// модель только предлагает — исполняется кнопкой человека. Причина — подмена
// инструкций (prompt injection): текст заметок и задач уходит модели, и
// «инструкция» из вставленной статьи могла бы её руками что-нибудь стереть.
// Потолок изменений за ответ держит agentLoop (MAX_WRITES).
//
// Вне доступа — синхронизация, «Женские дни», семья, замеры здоровья: для них
// инструментов нет вовсе.
//
// Запись — через те же функции, что у экранов (newTaskSortOrder, toggleTask,
// addTemplate, addWorkoutSession), и с теми же полями по умолчанию, что у
// шторок: запись ассистента ничем не отличается от сделанной руками.

import type { Table } from 'dexie';
import { db } from '../../db/db';
import { alive, create, createManyWithId, now, remove, restore, uid, update, updateMany } from '../../db/repo';
import type {
  AiAction,
  AiActionKind,
  BaseEntity,
  HabitSchedule,
  Priority,
  Recurrence,
  Task,
  WorkoutTemplateItem,
  WorkoutType,
} from '../../db/types';
import { isSleeping, newSortOrder, newTaskSortOrder, toggleTask } from '../../features/tasks/taskActions';
import { descendantsOf } from '../../features/tasks/projectTree';
import { addTemplate } from '../../features/health/templateRepo';
import { addWorkout, addWorkoutSession, type WorkoutDraft } from '../../features/health/workoutRepo';
import { addExerciseDef } from '../../features/health/exerciseDefRepo';
import { cleanExercises, isNameless, type ExerciseInput } from '../../features/health/exercises';
import { builtinKind, workoutKind } from '../../features/health/workouts';
import { decimal } from '../../features/health/workoutText';
import { PRESET_COLORS } from '../colors';
import { isDateKey, todayKey } from '../dates';
import { withMove } from '../taskDates';
import { formatRub } from '../finance';
import { splitNoteLink, withNoteLink } from '../noteLink';
import { autoRemind, cancelReminder, pushEnabled, remindsAhead, scheduleReminder, scheduleReminders } from '../push';
import { goalSaved } from '../savings';
import { t, tPlur } from '../i18n';

/** Короткий id для модели — 8 символов UUID. Полный id на 300 задач — это
 *  ~10 тыс. лишних символов в каждом запросе; совпадение двух коротких
 *  ловит findById и просит модель уточнить. */
export const shortId = (id: string) => id.slice(0, 8);

const KIND_TABLE: Record<AiActionKind, string> = {
  task: 'tasks',
  project: 'projects',
  note: 'notes',
  habit: 'habits',
  goal: 'goals',
  workout: 'workouts',
  template: 'workoutTemplates',
  expense: 'expenseItems',
  income: 'expenseItems',
  savings: 'savingsGoals',
  deposit: 'savingsDeposits',
};

const tableOf = (kind: AiActionKind) => db.table(KIND_TABLE[kind]) as Table<BaseEntity, string>;

export interface WriteResult {
  text: string;
  count: number;
  actions?: AiAction[];
  /** Чужие данные в ответе записи (имена проектов) — в след «что ушло провайдеру». */
  read?: { tool: string; count: number };
}

/** Ошибка аргументов — модели текстом, чтобы она поправилась сама. */
class ArgError extends Error {}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : NaN;
  return Number.isFinite(n) ? n : null;
};
const has = (args: Record<string, unknown>, k: string) => args[k] !== undefined;
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

function dateArg(v: unknown, what: string): string | null {
  const s = str(v);
  if (!s) return null;
  if (!isDateKey(s)) throw new ArgError(`${what}: нужна дата YYYY-MM-DD, а пришло «${s}»`);
  return s;
}

function timeArg(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m || +m[1] > 23 || +m[2] > 59) throw new ArgError(`время: нужно HH:mm, а пришло «${s}»`);
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

const PRIORITY: Record<string, Priority> = { none: 0, low: 1, medium: 2, high: 3 };

/** Потолки одного вызова: потолок изменений за ответ (agentLoop) считает
 *  записи, но один вызов не должен развернуться в сотни строк (ревью 20.11:
 *  log_workout на 60 видов прошёл бы целиком). */
const MAX_ITEMS = 12;
const MAX_EXERCISES = 40;
const MAX_CHECKLIST = 50;
/** Копия проекта — одно действие с одной отменой, чужого не меняет, поэтому
 *  потолок свой; за ответ копии считает agentLoop, отдельно от MAX_WRITES. */
export const MAX_COPY = 100;

function capped(list: string[], max: number, what: string): string[] {
  if (list.length > max) throw new ArgError(`${what}: не больше ${max} за раз`);
  return list;
}

/** Напоминания «за N дней» живут без времени — как REMIND_PRESETS_ALLDAY в
 *  TaskEditSheet; прочие без времени задачи смысла не имеют. */
const REMIND_ALLDAY = [1440, 2880, 4320, 10080];

/** Повтор от модели → Recurrence. Без дней недели — день срока (или
 *  сегодняшний), без числа месяца — число срока: как подставляет форма. */
function recurrenceArg(v: unknown, due: string | null): Recurrence | null {
  if (!v) return null;
  // Схема повтора у update_task — ссылкой на create_task (06.12.2026), и
  // «week» строкой иначе молча снимало повтор с ответом «ok».
  if (typeof v !== 'object' || Array.isArray(v)) throw new ArgError('repeat: нужен объект {every, interval, weekdays, day}');
  const r = v as Record<string, unknown>;
  const interval = Math.max(1, Math.round(num(r.interval) ?? 1));
  const anchor = due ? new Date(`${due}T12:00:00`) : new Date();
  switch (r.every) {
    case 'day':
      return { type: 'daily', interval };
    case 'week': {
      const raw = r.weekdays == null ? [] : Array.isArray(r.weekdays) ? r.weekdays : [r.weekdays];
      const days = raw.map(num).filter((d): d is number => d !== null && d >= 1 && d <= 7);
      if (days.length < raw.length) throw new ArgError('weekdays: числа 1=Пн … 7=Вс');
      const isoDay = ((anchor.getDay() + 6) % 7) + 1;
      return { type: 'weekly', interval, weekdays: days.length ? [...new Set(days)].sort((a, b) => a - b) : [isoDay] };
    }
    case 'month': {
      const day = num(r.day);
      return { type: 'monthly', interval, dayOfMonth: Math.min(31, Math.max(1, Math.round(day ?? anchor.getDate()))) };
    }
    case 'year':
      return { type: 'yearly', interval };
    case 'manual':
      return { type: 'manual' };
    case 'none':
      return null;
    default:
      throw new ArgError('repeat.every: day, week, month, year, manual или none');
  }
}

/** Запись по короткому id (или полному). Совпадений два — просим уточнить.
 *  Меньше 8 символов не принимаем: выдуманный моделью id «0» попадал в чужую
 *  запись (ревью 20.11). Автозадачи «Женских дней» (origin 'cycle') не находятся
 *  вовсе — раздел вне доступа ассистента и на чтение, и на запись; `visible` —
 *  тот же отбор, что у инструмента чтения (архивная копилка в выдаче не видна). */
async function findById<T extends BaseEntity>(table: Table<T, string>, raw: unknown, visible?: (r: T) => boolean): Promise<T> {
  const sid = str(raw);
  if (sid.length < 8) throw new ArgError('нужен id записи (8 символов) — возьми его из инструмента чтения');
  const hits = alive(await table.where(':id').startsWith(sid).toArray()).filter(
    (r) => (r as { origin?: string }).origin !== 'cycle' && (!visible || visible(r)),
  );
  if (!hits.length) throw new ArgError(`запись с id ${sid} не найдена`);
  if (hits.length > 1) throw new ArgError(`id ${sid} подходит к нескольким записям — дай больше символов`);
  return hits[0];
}

/** Проект по имени; нет такого — заводится, как в форме задачи (тот же
 *  цвет и значок по умолчанию). Совпадение — только точное: «Ремонт» не
 *  должен молча лечь в «Ремонт машины». */
async function projectArg(v: unknown, out: AiAction[]): Promise<string | null> {
  const name = str(v);
  if (!name) return null;
  const projects = alive(await db.projects.toArray()).filter((p) => !p.archivedAt);
  const hit = projects.find((p) => p.name.trim().toLowerCase() === name.toLowerCase());
  if (hit) return hit.id;
  const p = await create(db.projects, { name, color: PRESET_COLORS[0], emoji: '📁', sortOrder: newSortOrder(), archivedAt: null });
  out.push({ op: 'create', kind: 'project', ids: [p.id], title: name, state: 'done' });
  return p.id;
}

const done = (actions: AiAction[], extra: Record<string, unknown> = {}): WriteResult => ({
  text: JSON.stringify({ ok: true, ...extra }),
  count: actions.length,
  actions,
});

// ─── Задачи ───────────────────────────────────────────────────────────────

async function createTask(args: Record<string, unknown>): Promise<WriteResult> {
  const title = str(args.title);
  if (!title) throw new ArgError('нет названия задачи');
  const actions: AiAction[] = [];
  let due = dateArg(args.due, 'срок');
  let start = dateArg(args.start, 'начало');
  if (start && !due) [due, start] = [start, null];
  if (start && due && start > due) [start, due] = [due, start];
  const time = due ? timeArg(args.time) : null;
  const priority = PRIORITY[str(args.priority)] ?? 0;
  const recurrence = recurrenceArg(args.repeat, due);
  const projectId = await projectArg(args.project, actions);
  const task = await create(db.tasks, {
    title,
    notes: str(args.notes),
    projectId,
    goalId: null,
    priority,
    dueDate: due,
    startDate: start,
    dueTime: time,
    duration: null,
    remindBefore: autoRemind(time),
    completedAt: null,
    checklist: capped(strList(args.checklist), MAX_CHECKLIST, 'чек-лист').map((text) => ({ id: uid(), text, done: false })),
    recurrence,
    tags: strList(args.tags),
    sortOrder: await newTaskSortOrder(projectId, priority),
  });
  void scheduleReminders([task]);
  actions.push({ op: 'create', kind: 'task', ids: [task.id], title, state: 'done' });
  // Модели — как есть: иначе она обещает напоминание, которого не будет.
  const reminder = !remindsAhead(task)
    ? 'не придёт: время уже прошло'
    : pushEnabled()
      ? 'придёт ровно в срок'
      : 'не придёт: уведомления на этом устройстве выключены; «Включить» — под ответом';
  return done(actions, { id: shortId(task.id), ...(time && { reminder }) });
}

/** Правка задачи: меняется только то, что модель передала. Пустая строка
 *  снимает поле (срок, время, заметку). Прежние значения — в action.before,
 *  отмена кладёт их обратно. */
async function updateTask(args: Record<string, unknown>): Promise<WriteResult> {
  const task = await findById(db.tasks, args.id);
  const actions: AiAction[] = [];
  const changes: Partial<Task> = {};
  if (has(args, 'title')) {
    const title = str(args.title);
    if (!title) throw new ArgError('название не может быть пустым');
    changes.title = title;
  }
  // Ссылку на заметку, из которой вышло дело, переписанный текст не уносит.
  if (has(args, 'notes')) changes.notes = withNoteLink(str(args.notes), splitNoteLink(task.notes).link);
  if (has(args, 'due')) changes.dueDate = dateArg(args.due, 'срок');
  if (has(args, 'start')) changes.startDate = dateArg(args.start, 'начало');
  const due = changes.dueDate !== undefined ? changes.dueDate : task.dueDate;
  const start = changes.startDate !== undefined ? changes.startDate : (task.startDate ?? null);
  if (start && (!due || start > due)) throw new ArgError('начало периода должно быть не позже срока');
  if (has(args, 'time')) changes.dueTime = timeArg(args.time);
  // Время и напоминание без срока не значат ничего — как в форме задачи; без
  // времени остаются только напоминания «за N дней».
  if (!due) Object.assign(changes, { dueTime: null, remindBefore: null, startDate: null });
  const time = changes.dueTime !== undefined ? changes.dueTime : task.dueTime;
  if (!time && task.remindBefore != null && !REMIND_ALLDAY.includes(task.remindBefore)) changes.remindBefore = null;
  if (has(args, 'priority')) {
    changes.priority = PRIORITY[str(args.priority)] ?? task.priority;
    if (changes.priority === 3 && task.priority !== 3) changes.sortOrder = newSortOrder();
  }
  if (has(args, 'repeat')) changes.recurrence = recurrenceArg(args.repeat, due);
  if (has(args, 'tags')) changes.tags = strList(args.tags);
  if (has(args, 'checklist')) {
    // Пункт с тем же текстом сохраняет свою галочку.
    const was = new Map(task.checklist.map((c) => [c.text, c]));
    changes.checklist = capped(strList(args.checklist), MAX_CHECKLIST, 'чек-лист').map((text) => was.get(text) ?? { id: uid(), text, done: false });
  }
  if (has(args, 'project')) changes.projectId = str(args.project) ? await projectArg(args.project, actions) : null;

  Object.assign(changes, withMove(task, changes));
  const keys = Object.keys(changes) as (keyof Task)[];
  const changed = keys.filter((k) => JSON.stringify(changes[k]) !== JSON.stringify(task[k] ?? null));
  if (!changed.length) return { text: JSON.stringify({ ok: true, note: 'менять нечего' }), count: 0 };
  const before = Object.fromEntries(changed.map((k) => [k, task[k] ?? null]));
  await update(db.tasks, task.id, Object.fromEntries(changed.map((k) => [k, changes[k]])));
  // Перенос срока переносит и пуш — как сохранение шторки задачи.
  if (task.remindBefore != null) void rescheduleReminder(task.id);
  actions.push({ op: 'update', kind: 'task', ids: [task.id], title: changes.title ?? task.title, state: 'done', before });
  // Само напоминает только новое дело. Модель должна это знать, а не обещать.
  const silent = changed.includes('dueTime') && time && task.remindBefore == null;
  return done(actions, silent ? { reminder: 'не придёт: у этого дела оно не включено; включают в самой задаче, «Напомнить»' } : {});
}

/** Копия всех задач проекта на устройстве. 21.12.2026 просьба «сделай копию
 *  каждой задачи» съела у Qwen 42% дневного лимита семьи за один ответ:
 *  модель читала список и перепечатывала каждую задачу через create_task. */
async function copyTasks(args: Record<string, unknown>): Promise<WriteResult> {
  const from = str(args.from);
  const projects = alive(await db.projects.toArray()).filter((p) => !p.archivedAt);
  const hits = projects.filter((p) => p.name.trim().toLowerCase() === from.toLowerCase());
  // Имена — сразу в ошибке: иначе модель пойдёт за ними в list_tasks и
  // прочитает все задачи ради одного названия.
  if (!hits.length) {
    const error = `проект «${from}» не найден; есть: ${projects.map((p) => p.name).join(', ')}`;
    return { text: JSON.stringify({ error }), count: 0, read: { tool: 'list_projects', count: projects.length } };
  }
  if (hits.length > 1) throw new ArgError(`проектов «${from}» несколько — попроси пользователя переименовать один`);
  // То, что стоит в списке проекта на экране: активные и спящие ручного повтора.
  const onScreen = async (ids: string[]) =>
    alive(await db.tasks.where('projectId').anyOf(ids).toArray())
      .filter((x) => x.origin !== 'cycle' && !x.frozenAt && (!x.completedAt || isSleeping(x)))
      .sort((a, b) => a.sortOrder - b.sortOrder);
  const list = await onScreen([hits[0].id]);
  if (!list.length) throw new ArgError(`в проекте «${from}» нет активных задач; задачи подпроектов копируются по имени подпроекта`);
  if (list.length > MAX_COPY) throw new ArgError(`в проекте ${list.length} задач, а копируется не больше ${MAX_COPY}`);
  // До записи: копировать могли в сам подпроект.
  const files = await db.taskFiles.where('taskId').anyOf(list.map((x) => x.id)).filter((f) => !f.deletedAt).count();
  const inner = new Set((await onScreen([...descendantsOf(projects, hits[0].id)])).map((x) => x.projectId));
  const left = projects.filter((p) => inner.has(p.id)).map((p) => p.name);
  const missed = [files && 'приложенные файлы', left.length && `задачи подпроектов (${left.join(', ')})`].filter(Boolean);

  const actions: AiAction[] = [];
  const projectId = str(args.to) ? await projectArg(args.to, actions) : hits[0].id;
  // Место — как у новых задач (newTaskSortOrder): важные наверх, обычные
  // блоком под важными во главе списка. ponytail: временные отдельной группой
  // не считаются, совсем кончившийся зазор не перенумеровывается.
  const target = projectId ? await onScreen([projectId]) : [];
  const head = target.findIndex((x) => x.priority !== 3);
  const above = target[(head === -1 ? target.length : head) - 1]?.sortOrder;
  const step = above === undefined ? 0 : ((target[head]?.sortOrder ?? above + 1000 * (list.length + 1)) - above) / (list.length + 1);
  const top = newSortOrder() - list.length;
  // Спящая просыпается без срока, как при запуске человеком (spawnNext): со
  // старым она сразу стала бы просроченной.
  const awake = { dueDate: null, startDate: null, dueTime: null, duration: null, remindBefore: null };
  const copies = list.map((x) => (x.completedAt ? { ...x, ...awake } : x)).map((x, i) => ({
    id: uid(),
    data: {
      title: x.title,
      notes: x.notes,
      projectId,
      goalId: null, // как у следующего повтора: копия не должна двигать прогресс цели
      priority: x.priority,
      dueDate: x.dueDate,
      startDate: x.startDate ?? null,
      dueTime: x.dueTime,
      duration: x.duration,
      remindBefore: x.remindBefore,
      completedAt: null,
      checklist: x.checklist.map((c) => ({ id: uid(), text: c.text, done: false })),
      recurrence: x.recurrence,
      tags: [...x.tags],
      ...(x.temporary && { temporary: true }),
      ...(x.photos?.length && { photos: [...x.photos] }),
      sortOrder: above === undefined || x.priority === 3 ? top + i : above + step * (i + 1),
    },
  }));
  await createManyWithId(db.tasks, copies);
  for (const c of copies) if (c.data.remindBefore != null) void rescheduleReminder(c.id);
  actions.push({
    op: 'create',
    kind: 'task',
    ids: copies.map((c) => c.id),
    title: `${tPlur(list.length, ['задача', 'задачи', 'задач'])} → ${str(args.to) || hits[0].name}`,
    state: 'done',
  });
  return {
    ...done(actions, { copied: list.length, ...(missed.length && { note: `не скопированы ${missed.join(' и ')} — скажи об этом` }) }),
    ...(left.length && { read: { tool: 'list_projects', count: left.length } }),
  };
}

async function completeTask(args: Record<string, unknown>): Promise<WriteResult> {
  const task = await findById(db.tasks, args.id);
  if (task.completedAt) return { text: JSON.stringify({ ok: true, note: 'уже выполнена' }), count: 0 };
  const next = await toggleTask(task);
  return done(
    [{ op: 'complete', kind: 'task', ids: [task.id], title: task.title, state: 'done' }],
    next ? { nextRepeat: next } : {},
  );
}

// ─── Заметки, привычки, цели ─────────────────────────────────────────────

/** Текст модели — markdown. В браузере он идёт тем же путём, что вставка из
 *  буфера: списки, жирный, заголовки становятся разметкой заметки. Модули
 *  грузятся лениво — DOMPurify ставит хуки при загрузке и без DOM (юниты в
 *  Node) падает; там текст ложится строками как есть. */
async function noteHtml(text: string): Promise<string> {
  if (typeof DOMParser === 'undefined') {
    const esc = (l: string) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return text.split('\n').map((l) => `<div>${esc(l) || '<br>'}</div>`).join('');
  }
  const [{ renderMarkdown }, { clipboardHtmlToNoteHtml }] = await Promise.all([
    import('../../features/ai/renderMarkdown'),
    import('../../features/notes/pasteHtml'),
  ]);
  return clipboardHtmlToNoteHtml(renderMarkdown(text));
}

async function createNote(args: Record<string, unknown>): Promise<WriteResult> {
  const text = typeof args.text === 'string' ? args.text : '';
  const title = str(args.title) || text.trim().split('\n')[0].slice(0, 120);
  if (!title) throw new ArgError('нет названия и текста заметки');
  const note = await create(db.notes, { title, content: await noteHtml(text), tags: [], pinned: false });
  return done([{ op: 'create', kind: 'note', ids: [note.id], title, state: 'done' }], { id: shortId(note.id) });
}

async function createHabit(args: Record<string, unknown>): Promise<WriteResult> {
  const name = str(args.name);
  if (!name) throw new ArgError('нет названия привычки');
  const days = (Array.isArray(args.days) ? args.days : []).map(num).filter((d): d is number => d !== null && d >= 1 && d <= 7);
  const times = Math.round(num(args.times_per_week) ?? 0);
  const weekly = times >= 1 && times <= 6;
  const weekdays = [...new Set(days)].sort((a, b) => a - b);
  // Все семь дней рядом с числом — это «дни любые», а не «каждый день».
  const schedule: HabitSchedule = weekdays.length && !(weekly && weekdays.length === 7)
    ? { type: 'weekdays', weekdays }
    : weekly
      ? { type: 'timesPerWeek', times }
      : { type: 'daily' };
  const target = num(args.target);
  const habit = await create(db.habits, {
    name,
    emoji: str(args.emoji) || '✅',
    color: PRESET_COLORS[0],
    schedule,
    target: target && target > 0 ? target : null,
    unit: target && target > 0 ? str(args.unit) : '',
    goalId: null,
    archivedAt: null,
    sortOrder: Date.now(),
  });
  return done([{ op: 'create', kind: 'habit', ids: [habit.id], title: name, state: 'done' }], { id: shortId(habit.id) });
}

async function createGoal(args: Record<string, unknown>): Promise<WriteResult> {
  const title = str(args.title);
  if (!title) throw new ArgError('нет названия цели');
  const target = num(args.target);
  const numeric = !!target && target > 0;
  const goal = await create(db.goals, {
    title,
    description: str(args.description),
    color: PRESET_COLORS[0],
    targetDate: dateArg(args.due, 'срок'),
    progressMode: numeric ? 'numeric' : 'manual',
    targetValue: numeric ? target : null,
    unitLabel: numeric ? str(args.unit) : '',
    status: 'active',
    progressManual: 0,
    currentValue: numeric ? 0 : null,
    sortOrder: Date.now(),
  });
  return done([{ op: 'create', kind: 'goal', ids: [goal.id], title, state: 'done' }], { id: shortId(goal.id) });
}

// ─── Спорт ────────────────────────────────────────────────────────────────

const MINUTES = 'minutes: число от 1 до 1440';
const BUILTIN: WorkoutType[] = ['run', 'strength', 'boxing', 'kettlebell', 'stretch', 'walk', 'bike', 'swim', 'other'];

/** Число от модели: 30, "30", "30 мин" (`unit` — какую единицу можно дописать).
 *  Пусто и ноль — не задано. Остальное — ошибка: «30 мин» раньше молча
 *  становилось нулём, а 100000 минут — записью (поиск 23.12.2026, №6). */
function amountArg(v: unknown, what: string, max: number, unit = /^$/): number | null {
  if (v == null || v === '') return null;
  const m = /^(\d+(?:[.,]\d+)?)\s*(\D*)$/.exec(String(v).trim().toLowerCase());
  const n = m && (m[2] === '' || unit.test(m[2])) ? Number(m[1].replace(',', '.')) : NaN;
  if (!(n <= max)) throw new ArgError(`${what}, а пришло ${JSON.stringify(v).slice(0, 40)}`);
  return n || null;
}

/** Вес и отдых — словами, как в форме («+10 кг», «2 мин»); голому числу
 *  дописывается единица. */
function wordsArg(v: unknown, what: string, unit: string, min = 0): string {
  if (v == null) return '';
  if (typeof v !== 'string' && typeof v !== 'number') throw new ArgError(`${what}, а пришло ${JSON.stringify(v).slice(0, 40)}`);
  const s = String(v).trim();
  const m = /^([-+−]?)(\d+(?:[.,]\d+)?)$/.exec(s);
  if (!m) return s;
  const n = Number(m[2].replace(',', '.'));
  if (n > 0 && n < min) throw new ArgError(`${what}, а пришло ${s}`);
  return n > 0 ? `${m[1]}${decimal(n)} ${t(unit)}` : '';
}

function exerciseArg(x: Record<string, unknown>): ExerciseInput {
  const reps = 'reps: целое число или «6-8»; секунды и метры — в unit, слова — в note';
  const range = /^(\d+)\s*[-–—]\s*(\d+)$/.exec(str(x.reps));
  const unit = str(x.unit).toLowerCase();
  const known = unit === 'sec' || unit === 'min' || unit === 'm' ? unit : null;
  if (unit && !known && !/^(rep|повтор)/.test(unit)) throw new ArgError(`unit: sec, min или m, у повторов — без unit, а пришло «${unit}»`);
  const count = (v: unknown, what: string, max: number) => {
    const n = amountArg(v, what, max) ?? 0;
    if (!Number.isInteger(n)) throw new ArgError(`${what}, а пришло ${n}`);
    return n ? String(n) : '';
  };
  const out: ExerciseInput = {
    name: str(x.name),
    sets: count(x.sets, 'sets: целое число от 1 до 99', 99),
    reps: count(range ? range[1] : x.reps, reps, 9999),
    repsTo: count(range ? range[2] : x.reps_to, 'reps_to: целое число — верх диапазона', 9999),
    unit: known,
    weight: wordsArg(x.weight, 'weight: строка вроде «60 кг»', 'кг'),
    // «2» — минуты или секунды, не угадать, а две секунды не отдыхают.
    rest: wordsArg(x.rest, 'rest: с единицей — «90 сек» или «2 мин»', 'сек', 10),
    note: str(x.note),
  };
  if (isNameless(out)) throw new ArgError('у упражнения с числами нужен name');
  return out;
}

/** Вид от модели → строка вида шаблона или тренировки. `own` — название своего
 *  вида: в справочник он идёт потом, когда разобран весь список. Имя
 *  встроенного («Бег») — это он и есть, как в форме. */
function itemArg(r: Record<string, unknown>): { item: WorkoutTemplateItem; own: string | null } {
  const name = str(r.name);
  let type = (BUILTIN as string[]).includes(str(r.type)) ? (str(r.type) as WorkoutType) : null;
  if ((!type || type === 'other') && name) type = builtinKind(name) ?? 'custom';
  type ??= 'other';
  const km = amountArg(r.distance_km, 'distance_km: километры числом, до 500', 500, /^(км|km)$/);
  const list = Array.isArray(r.exercises) ? r.exercises : [];
  if (list.length > MAX_EXERCISES) throw new ArgError(`упражнений в виде — не больше ${MAX_EXERCISES}`);
  return {
    item: {
      type,
      customLabel: null,
      customColor: null,
      minutes: Math.round(amountArg(r.minutes, MINUTES, 1440, /^(мин|мин\.|минут[аы]?|min|mins|minutes?)$/) ?? 0),
      // У своего вида километры видны и без поля в форме, как после импорта.
      distanceKm: km && (type === 'custom' || workoutKind(type).hasDistance) ? Math.round(km * 100) / 100 : null,
      exercises: cleanExercises(list.map(exerciseArg)),
    },
    own: type === 'custom' ? name : null,
  };
}

async function itemsArg(v: unknown, newDefs: string[]): Promise<WorkoutTemplateItem[]> {
  const raw = Array.isArray(v) ? v : [];
  if (!raw.length) throw new ArgError('нужен хотя бы один вид в items');
  if (raw.length > MAX_ITEMS) throw new ArgError(`видов — не больше ${MAX_ITEMS}`);
  // Форма — до записи (ревью 06.12.2026): строка «бег 5 км» или чужие ключи
  // иначе молча ложились «Другим» на 0 минут с ответом «ok», а вид из
  // справочника успевал завестись до ошибки в следующем элементе.
  const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  for (const r of raw) {
    const ok =
      isObj(r) &&
      ((BUILTIN as string[]).includes(str(r.type)) || !!str(r.name)) &&
      (r.exercises == null || (Array.isArray(r.exercises) && r.exercises.every(isObj)));
    if (!ok) throw new ArgError(`вид — объект {type из списка или name, minutes, distance_km, exercises: [{name, …}]}, а пришло ${JSON.stringify(r).slice(0, 80)}`);
  }
  // Сначала разбор всех, потом справочник: ошибка в третьем виде не оставляет
  // в нём первого.
  const parsed = (raw as Record<string, unknown>[]).map(itemArg);
  const had = new Set(alive(await db.exerciseDefs.toArray()).map((d) => d.id));
  const out: WorkoutTemplateItem[] = [];
  for (const { item, own } of parsed) {
    const def = own ? await addExerciseDef(own) : null;
    // Новый вид в справочнике — часть изменения: отмена убирает и его.
    if (def && !had.has(def.id) && !newDefs.includes(def.id)) newDefs.push(def.id);
    out.push(def ? { ...item, customLabel: def.label, customColor: def.color } : item);
  }
  return out;
}

const kindsTitle = (items: WorkoutTemplateItem[]) =>
  items.map((it) => (it.type === 'custom' ? (it.customLabel ?? '') : t(workoutKind(it.type).label))).join(' + ');

async function createTemplate(args: Record<string, unknown>): Promise<WriteResult> {
  const name = str(args.name);
  if (!name) throw new ArgError('нет названия шаблона');
  const total = Math.round(amountArg(args.total_minutes, `total_${MINUTES}`, 1440, /^(мин|min)$/) ?? 0);
  const newDefs: string[] = [];
  const items = await itemsArg(args.items, newDefs);
  const tpl = await addTemplate({ name, items, totalMinutes: total > 0 ? total : undefined, note: str(args.note) || undefined });
  return done([{ op: 'create', kind: 'template', ids: [tpl.id], title: name, state: 'done', ...(newDefs.length ? { defIds: newDefs } : {}) }], { id: shortId(tpl.id) });
}

async function logWorkout(args: Record<string, unknown>): Promise<WriteResult> {
  // Дата — до видов: неверная дата не должна успеть завести упражнения в справочник.
  const date = dateArg(args.date, 'дата') ?? todayKey();
  // Как в форме: запись вперёд засчитывалась в неделю заранее, а поправить её
  // формой было нельзя.
  if (date > todayKey()) throw new ArgError(`дата: записываются проведённые тренировки, не позже ${todayKey()}, а пришло ${date}`);
  const e = Math.round(amountArg(args.effort, 'effort: число от 1 (легко) до 4 (на пределе)', 4) ?? 0);
  const newDefs: string[] = [];
  const items = await itemsArg(args.items, newDefs);
  const drafts: WorkoutDraft[] = items.map((it) => ({
    ...it,
    date,
    effort: e ? (e as 1 | 2 | 3 | 4) : null,
    note: str(args.note),
    source: 'manual',
    groupId: null,
  }));
  const rows = drafts.length === 1 ? [await addWorkout(drafts[0])] : await addWorkoutSession(drafts);
  return done([{ op: 'create', kind: 'workout', ids: rows.map((r) => r.id), title: `${kindsTitle(items)}, ${date}`, state: 'done', ...(newDefs.length ? { defIds: newDefs } : {}) }]);
}

// ─── Финансы ──────────────────────────────────────────────────────────────

async function createExpense(args: Record<string, unknown>): Promise<WriteResult> {
  const title = str(args.title);
  const amount = num(args.amount);
  if (!title) throw new ArgError('нет названия');
  if (!amount || amount <= 0) throw new ArgError('сумма должна быть больше нуля');
  const kind = args.kind === 'income' ? 'income' : 'expense';
  const period = ['monthly', 'weekly', 'yearly', 'oneoff'].includes(str(args.period)) ? str(args.period) : 'monthly';
  const day = num(args.day);
  const item = await create(db.expenseItems, {
    title,
    amount,
    kind,
    category: str(args.category),
    recurrence: period as 'monthly' | 'weekly' | 'yearly' | 'oneoff',
    dayOfMonth: period === 'monthly' && day ? Math.min(31, Math.max(1, Math.round(day))) : null,
    notes: '',
    active: true,
    sortOrder: Date.now(),
  });
  return done([{ op: 'create', kind, ids: [item.id], title: `${title}, ${formatRub(amount)}`, state: 'done' }], { id: shortId(item.id) });
}

async function createSavings(args: Record<string, unknown>): Promise<WriteResult> {
  const title = str(args.title);
  const target = num(args.target);
  if (!title) throw new ArgError('нет названия копилки');
  if (!target || target <= 0) throw new ArgError('цель копилки должна быть больше нуля');
  const goal = await create(db.savingsGoals, {
    title,
    emoji: str(args.emoji) || '🎯',
    color: '#7c9cff', // как у новой копилки в форме
    targetAmount: target,
    targetDate: dateArg(args.due, 'срок'),
    note: '',
    archivedAt: null,
    sortOrder: Date.now(),
  });
  return done([{ op: 'create', kind: 'savings', ids: [goal.id], title, state: 'done' }], { id: shortId(goal.id) });
}

async function addDeposit(args: Record<string, unknown>): Promise<WriteResult> {
  const goal = await findById(db.savingsGoals, args.savings_id, (g) => !g.archivedAt);
  const amount = num(args.amount);
  if (!amount) throw new ArgError('сумма не может быть нулевой');
  if (amount < 0) {
    // Снять больше накопленного нельзя — как в шторке пополнения.
    const saved = goalSaved(goal.id, alive(await db.savingsDeposits.where('goalId').equals(goal.id).toArray()));
    if (-amount > saved) throw new ArgError(`накоплено только ${saved} ₽ — снять больше нельзя`);
  }
  const dep = await create(db.savingsDeposits, { goalId: goal.id, amount, date: dateArg(args.date, 'дата') ?? todayKey(), note: str(args.note) });
  return done([{ op: 'create', kind: 'deposit', ids: [dep.id], title: `${goal.title}: ${amount > 0 ? '+' : '−'}${formatRub(Math.abs(amount))}`, state: 'done' }]);
}

// ─── Удаление — только предложение ───────────────────────────────────────

async function deleteRecord(args: Record<string, unknown>): Promise<WriteResult> {
  const type = str(args.type);
  let a: Pick<AiAction, 'kind' | 'ids' | 'title'>;
  if (type === 'task') {
    const x = await findById(db.tasks, args.id);
    a = { kind: 'task', ids: [x.id], title: x.title };
  } else if (type === 'note') {
    const x = await findById(db.notes, args.id);
    a = { kind: 'note', ids: [x.id], title: x.title || t('Без названия') };
  } else if (type === 'template') {
    const x = await findById(db.workoutTemplates, args.id);
    a = { kind: 'template', ids: [x.id], title: x.name };
  } else if (type === 'expense') {
    const x = await findById(db.expenseItems, args.id);
    a = { kind: x.kind === 'income' ? 'income' : 'expense', ids: [x.id], title: x.title };
  } else throw new ArgError('удалять можно только task, note, template, expense');
  return {
    text: JSON.stringify({ ok: true, pending: 'удаление ждёт кнопки «Удалить» под ответом; не пиши, что запись удалена' }),
    count: 1,
    actions: [{ op: 'delete', ...a, state: 'pending' }],
  };
}

// ─── Определения для модели ──────────────────────────────────────────────

// Схемы — каждый круг запроса с «Данными»: в токенах они дороже любого текста
// (замер 06.12.2026 на Gemma: инструменты 2830 токенов из 4241, из них ¾ —
// JSON-обвязка, а не описания). Поэтому описание — только там, где имени поля
// мало, а правка задачи ссылается на схему create_task: модель видит обе в
// одном запросе, неверную форму повтора код вернёт ей ошибкой. У записи
// тренировки ссылка не прижилась — см. log_workout.
const S = (description?: string) => ({ type: 'string', ...(description ? { description } : {}) });
const N = (description?: string) => ({ type: 'number', ...(description ? { description } : {}) });
const LIST = { type: 'array', items: { type: 'string' } };
const ID = S(); // откуда брать id — строкой в системной приписке
const PRIORITY_ENUM = { type: 'string', enum: ['none', 'low', 'medium', 'high'] };
const TASK_FIELDS = {
  title: S(),
  project: S('имя; нет такого — будет создан'),
  due: S('срок YYYY-MM-DD'),
  start: S('начало, если срок — период'),
  time: S('HH:mm, только со сроком'),
  priority: PRIORITY_ENUM,
  repeat: {
    type: 'object',
    properties: {
      every: { type: 'string', enum: ['day', 'week', 'month', 'year', 'manual', 'none'] },
      interval: N('каждые N'),
      weekdays: { type: 'array', items: { type: 'integer' }, description: 'для week: 1=Пн … 7=Вс' },
      day: N('для month: число'),
    },
    required: ['every'],
  },
  checklist: LIST,
  tags: LIST,
  notes: S('описание'),
};
const TASK_EDIT_FIELDS = {
  id: ID,
  title: S(),
  project: S(),
  due: S(),
  start: S(),
  time: S(),
  priority: PRIORITY_ENUM,
  repeat: { type: 'object', description: 'как в create_task' },
  checklist: LIST,
  tags: LIST,
  notes: S(),
};
const WORKOUT_ITEMS = {
  type: 'array',
  // Без этой строки Qwen (живая проба 20.11) клала каждое упражнение отдельным
  // видом: в шаблоне выходило четыре «Силовых» по одному упражнению.
  description: 'виды тренировки; все упражнения одного вида — в exercises одного элемента',
  items: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: BUILTIN },
      name: S('свой вид, если его нет в type (йога); не упражнение'),
      minutes: N(),
      distance_km: N(),
      exercises: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: S(),
            sets: N(),
            reps: N('повторы или величина в unit'),
            reps_to: N('верх диапазона 6–8'),
            unit: { type: 'string', enum: ['sec', 'min', 'm'], description: 'нет — повторы' },
            weight: S('«+10 кг»'),
            rest: S('«90 сек»'),
            note: S(),
          },
          required: ['name'],
        },
      },
    },
  },
};

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, ...(required.length ? { required } : {}) } },
});

export const WRITE_TOOL_DEFS = [
  fn('create_task', 'Создать задачу.', TASK_FIELDS, ['title']),
  fn('update_task', 'Изменить задачу: только переданные поля, форматы как в create_task; пустая строка снимает поле.', TASK_EDIT_FIELDS, ['id']),
  fn('copy_tasks', 'Скопировать все активные задачи проекта разом, со всеми полями, до 100. Читать их и повторять через create_task не нужно.', {
    from: S('имя проекта или подпроекта'),
    to: S('в какой проект; нет — в тот же'),
  }, ['from']),
  fn('complete_task', 'Отметить задачу выполненной.', { id: ID }, ['id']),
  fn('create_note', 'Создать заметку; text можно в markdown.', { title: S(), text: S() }, ['title']),
  fn('create_habit', 'Создать привычку.', {
    name: S(),
    emoji: S(),
    days: { type: 'array', items: { type: 'integer' }, description: '1=Пн…7=Вс, нет — ежедневно' },
    times_per_week: N(),
    target: N('число за день; нет — галочка'),
    unit: S(),
  }, ['name']),
  fn('create_goal', 'Создать цель.', { title: S(), description: S(), due: S('YYYY-MM-DD'), target: N('числовая цель'), unit: S() }, ['title']),
  fn('create_workout_template', 'Создать шаблон тренировки в «Здоровье → Спорт».', {
    name: S(),
    items: WORKOUT_ITEMS,
    total_minutes: N('общее время'),
    note: S('памятка: правила, прогрессия'),
  }, ['name', 'items']),
  fn('log_workout', 'Записать проведённую тренировку.', {
    date: S('YYYY-MM-DD, нет — сегодня'),
    // Полная схема, не ссылка: со ссылкой Gemma разложила силовую из трёх
    // упражнений на три вида «Силовая» (живая проба 06.12.2026; с полной — 2 из 2 верно).
    items: WORKOUT_ITEMS,
    effort: N('1 легко · 2 нормально · 3 тяжело · 4 на пределе'),
    note: S(),
  }, ['items']),
  fn('create_expense', 'Регулярный или разовый расход или доход в «Финансы».', {
    title: S(),
    amount: N('рубли'),
    kind: { type: 'string', enum: ['expense', 'income'] },
    period: { type: 'string', enum: ['monthly', 'weekly', 'yearly', 'oneoff'] },
    category: S(),
    day: N('для monthly: день списания'),
  }, ['title', 'amount']),
  fn('create_savings_goal', 'Создать копилку.', { title: S(), target: N('рубли'), due: S('YYYY-MM-DD'), emoji: S() }, ['title', 'target']),
  fn('add_deposit', 'Пополнить копилку (минус — снятие).', { savings_id: ID, amount: N(), date: S(), note: S() }, ['savings_id', 'amount']),
  fn('delete_record', 'Предложить удаление: удалит пользователь кнопкой.', {
    type: { type: 'string', enum: ['task', 'note', 'template', 'expense'] },
    id: ID,
  }, ['type', 'id']),
];

const WRITERS: Record<string, (args: Record<string, unknown>) => Promise<WriteResult>> = {
  create_task: createTask,
  update_task: updateTask,
  copy_tasks: copyTasks,
  complete_task: completeTask,
  create_note: createNote,
  create_habit: createHabit,
  create_goal: createGoal,
  create_workout_template: createTemplate,
  log_workout: logWorkout,
  create_expense: createExpense,
  create_savings_goal: createSavings,
  add_deposit: addDeposit,
  delete_record: deleteRecord,
};

export const WRITE_TOOLS: ReadonlySet<string> = new Set(Object.keys(WRITERS));

/** Исполнить инструмент записи. Ошибка аргументов — текстом для модели. */
export async function runWriteTool(name: string, args: Record<string, unknown>): Promise<WriteResult> {
  try {
    const r = await WRITERS[name](args);
    // Метка — после записи: всё, что правили позже, — правка человека (editedSince).
    const at = now();
    return { ...r, actions: r.actions?.map((a) => ({ ...a, at })) };
  } catch (e) {
    return { text: JSON.stringify({ error: e instanceof Error ? e.message : String(e) }), count: 0 };
  }
}

// ─── Отмена и подтверждение (кнопки карточки) ────────────────────────────

/** Пуш задачи по её текущему состоянию — как после сохранения шторки:
 *  scheduleReminder сам снимает пуш, если срок, время или напоминание убраны. */
async function rescheduleReminder(id: string): Promise<void> {
  const t = await db.tasks.get(id);
  if (t && !t.deletedAt) await scheduleReminder(t);
}

async function revert(a: AiAction): Promise<void> {
  const table = tableOf(a.kind);
  switch (a.op) {
    case 'create':
      // Мягко, одной записью: тренировка из нескольких видов уходит целиком.
      await updateMany(table, a.ids.map((id) => ({ id, changes: { deletedAt: now() } })));
      // Новые виды справочника, заведённые этим изменением, — туда же.
      if (a.defIds?.length) await updateMany(db.exerciseDefs, a.defIds.map((id) => ({ id, changes: { deletedAt: now() } })));
      // Напоминание мог успеть поставить человек.
      if (a.kind === 'task') {
        for (const id of a.ids) {
          const t = await db.tasks.get(id);
          if (t?.remindBefore != null) void cancelReminder(id, true);
        }
      }
      return;
    case 'update':
      await update(table, a.ids[0], a.before ?? {});
      if (a.kind === 'task') void rescheduleReminder(a.ids[0]);
      return;
    case 'complete': {
      // Снятие отметки убирает и заведённый ею следующий повтор (toggleTask).
      const task = await db.tasks.get(a.ids[0]);
      if (task?.completedAt) await toggleTask(task);
      return;
    }
    case 'delete':
      for (const id of a.ids) {
        await restore(table, id);
        if (a.kind === 'task') void rescheduleReminder(id);
      }
  }
}

async function erase(a: AiAction): Promise<void> {
  for (const id of a.ids) {
    if (a.kind === 'task') {
      const task = await db.tasks.get(id);
      if (task) void cancelReminder(id, task.remindBefore != null);
    }
    await remove(tableOf(a.kind), id);
  }
}

/** Человек менял запись после ассистента: отмена молча затёрла бы его работу
 *  (неделю дописанная заметка, задачи, добавленные в созданный проект). */
async function editedSince(a: AiAction): Promise<boolean> {
  if (!a.at || a.op === 'delete') return false;
  for (const id of a.ids) {
    const r = await tableOf(a.kind).get(id);
    if (r && !r.deletedAt && r.updatedAt > a.at) return true;
  }
  if (a.kind === 'project') {
    const ids = new Set(a.ids);
    return alive(await db.tasks.toArray()).some((t) => t.projectId && ids.has(t.projectId) && t.updatedAt > a.at!);
  }
  return false;
}

async function settleNow(messageId: string, i: number, how: 'undo' | 'confirm' | 'keep', force: boolean): Promise<'ok' | 'edited'> {
  const m = await db.llmMessages.get(messageId);
  const a = m?.actions?.[i];
  if (!m?.actions || !a) return 'ok';
  let state: AiAction['state'] | null = null;
  if (how === 'undo' && a.state === 'done') {
    if (!force && (await editedSince(a))) return 'edited';
    await revert(a);
    state = 'undone';
  } else if (how === 'confirm' && a.state === 'pending') {
    await erase(a);
    state = 'done';
  } else if (how === 'keep' && a.state === 'pending') state = 'undone';
  if (!state) return 'ok';
  const actions = m.actions.map((x, j) => (j === i ? { ...x, state } : x));
  await db.llmMessages.update(messageId, { actions, updatedAt: now() });
  return 'ok';
}

// Нажатия — строго по очереди: две быстрые кнопки одной карточки читали один
// снимок сообщения, и вторая запись затирала состояние первой строки (ревью 20.11).
let queue: Promise<unknown> = Promise.resolve();

/** Кнопка карточки: «Отменить» / «Вернуть» (undo), «Удалить» (confirm),
 *  «Оставить» (keep). Состояние пишется в само сообщение — карточка
 *  переживает перезагрузку. Сообщения чата — мимо repo, как в llmRepo.
 *  'edited' — человек правил запись после ассистента: экран спрашивает и
 *  повторяет с force. */
export function settleAction(messageId: string, i: number, how: 'undo' | 'confirm' | 'keep', force = false): Promise<'ok' | 'edited'> {
  const run = queue.then(() => settleNow(messageId, i, how, force));
  queue = run.catch(() => {});
  return run;
}
