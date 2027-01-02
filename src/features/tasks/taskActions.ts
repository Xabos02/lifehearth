import type { Priority, Recurrence, Task } from '../../db/types';
import { db } from '../../db/db';
import { create, now, remove, uid, update, updateMany } from '../../db/repo';
import { nextOccurrence } from '../../lib/recurrence';
import { nextWindowStart, withMove } from '../../lib/taskDates';
import { todayKey } from '../../lib/dates';
import { autoRemind, cancelReminder, scheduleReminder, scheduleReminders } from '../../lib/push';
import type { CaptureItem } from '../../lib/captureSplit';
import { orderUnderHigh, renumberUnderHigh } from '../../lib/taskOrder';
import { unlinkDeadProjects } from './projectTree';

/** Порядок новой задачи или проекта в списке — самый верх: новое видно
 *  сразу, а не где-то в конце. Им же поднимает задачу выбор высокого
 *  приоритета. Отрицательное число меньше любого порядка, что раздают
 *  перенос ((i+1)*1000) и прежнее создание (Date.now()), а из нескольких
 *  выше стоит то, что добавили или подняли позже — и в ту же миллисекунду.
 *  Ставится один раз: дальше задачу или проект можно утащить куда угодно, и
 *  следующее сохранение их не вернёт наверх. */
export const newSortOrder = (): number => (lastOrder = Math.min(-Date.now(), lastOrder - 1));
let lastOrder = 0;

/** Порядок новой задачи в её списке «Задач»: важная — на самый верх,
 *  обычная — сразу под важными во главе списка (orderUnderHigh). Список — как
 *  на экране (activeByProject в TasksPage): активные того же проекта, задачи
 *  удалённых проектов — в «Без проекта», а временные при группировке — своей
 *  группой отдельно от обычных. list — когда создают несколько подряд: читать
 *  все дела на каждое — секунды; созданное добавляет в него тот, кто создаёт. */
export async function newTaskSortOrder(
  projectId: string | null,
  priority: Priority,
  temporary = false,
  list?: Task[],
): Promise<number> {
  if (priority === 3) return newSortOrder();
  const top = newSortOrder();
  list = (list ?? (await tasksOf(projectId, temporary))).sort((a, b) => a.sortOrder - b.sortOrder);
  const order = orderUnderHigh(list, top);
  if (order !== null) return order;
  const fresh = renumberUnderHigh(list);
  await updateMany(db.tasks, fresh.writes.map(({ id, sortOrder }) => ({ id, changes: { sortOrder } })));
  const moved = new Map(fresh.writes.map((w) => [w.id, w.sortOrder]));
  for (const task of list) task.sortOrder = moved.get(task.id) ?? task.sortOrder;
  return fresh.order;
}

/** Дела из текста («Захват», строка заметки) — одной транзакцией: все или ни
 *  одного. С конца, потому что новая задача встаёт над прежними, а порядок
 *  должен остаться как в списке. */
export async function createTasks(items: CaptureItem[]): Promise<Task[]> {
  const made: Task[] = [];
  await db.transaction('rw', db.tasks, db.projects, db.settings, async () => {
    const list = await tasksOf(null);
    for (const { title, notes, priority, tags, dueDate, startDate, dueTime, recurrence } of [...items].reverse()) {
      const task = await create(db.tasks, {
        title,
        notes,
        projectId: null,
        goalId: null,
        priority,
        dueDate,
        startDate,
        dueTime,
        duration: null,
        remindBefore: autoRemind(dueTime),
        completedAt: null,
        checklist: [],
        recurrence,
        tags,
        sortOrder: await newTaskSortOrder(null, priority, false, list),
      });
      made.push(task);
      list.push(task);
    }
  });
  return made;
}

/** Активные задачи одного списка «Задач». */
export async function tasksOf(projectId: string | null, temporary = false): Promise<Task[]> {
  const [tasks, projects, settings] = await Promise.all([
    db.tasks.toArray(),
    db.projects.toArray(),
    db.settings.get('app'),
  ]);
  const grouped = settings?.groupTemporary !== false;
  return unlinkDeadProjects(tasks, projects).filter(
    (t) =>
      !t.deletedAt &&
      !t.frozenAt &&
      (!t.completedAt || isSleeping(t)) &&
      (t.projectId ?? null) === projectId &&
      (!grouped || Boolean(t.temporary) === temporary),
  );
}

/**
 * Переключение выполненности задачи.
 * Для повторяющейся задачи при выполнении создаётся следующее повторение —
 * кроме ручного повтора: он засыпает на месте до launchTasks.
 * Возвращает dueDate нового повторения (для тоста «Повторится …») или null.
 */
export async function toggleTask(task: Task): Promise<string | null> {
  if (task.completedAt) {
    await update(db.tasks, task.id, { completedAt: null, spawnedId: null });
    void scheduleReminder(task); // снова активна — вернуть напоминание
    // Снятая отметка с повторяющейся задачи убирает и созданный при
    // выполнении следующий повтор — пока он живой, не выполнен и не тронут
    // (тот же срок, что мы ему дали). Иначе после промаха по чекбоксу
    // оставались две задачи: исходная и «следующая» через неделю.
    if (task.spawnedId) {
      const spawned = await db.tasks.get(task.spawnedId);
      // Только нетронутый: правленный повтор — уже чья-то работа, её не стираем.
      if (spawned && !spawned.deletedAt && !spawned.completedAt && spawned.recurrence && (await untouched(spawned, task))) {
        void cancelReminder(spawned.id, spawned.remindBefore != null);
        await remove(db.tasks, spawned.id);
      }
    }
    return null;
  }

  await update(db.tasks, task.id, { completedAt: now() });
  void cancelReminder(task.id, task.remindBefore != null); // выполнена — напоминание не нужно

  // Ручной повтор следующего не создаёт: задача засыпает на месте, пока её
  // не запустят (launchTasks).
  if (task.recurrence && task.recurrence.type !== 'manual') return scheduleNext(task, task.recurrence);

  return null;
}

/** Начало периода следующего круга; у задачи без периода его нет. */
function windowStart(task: Task, nextDue: string): string | null {
  return task.startDate && task.dueDate ? nextWindowStart(task.startDate, task.dueDate, nextDue) : null;
}

/** Повтор всё ещё такой, каким его завели из task. Одной метки updatedAt мало:
 *  перенос соседей перенумеровывает весь список, и копия с новым местом
 *  выглядела правленной — после снятой отметки оставались две задачи. */
async function untouched(spawned: Task, task: Task): Promise<boolean> {
  if (spawned.updatedAt === spawned.createdAt) return true;
  const rec = task.recurrence;
  if (!rec || rec.type === 'manual') return false;
  const content = (t: Task) =>
    JSON.stringify([
      t.title, t.notes, t.projectId, t.priority, t.dueTime ?? null, t.duration ?? null, t.remindBefore ?? null,
      t.recurrence, t.tags, t.checklist.map((i) => i.text),
    ]);
  const due = nextOccurrence(rec, task.dueDate);
  return (
    content(spawned) === content(task) &&
    spawned.dueDate === due &&
    (spawned.startDate ?? null) === windowStart(task, due) &&
    !spawned.temporary && // повтор по расписанию заводится без этой пометки
    !spawned.goalId && !spawned.frozenAt && !spawned.photos?.length && !spawned.checklist.some((i) => i.done) &&
    (await db.taskFiles.where('taskId').equals(spawned.id).count()) === 0
  );
}

/** Следующий круг по расписанию для отмеченной задачи: копия со сроком, у
 *  исходной — spawnedId. Возвращает срок копии. Зовёт и редактор: спящую
 *  ручную задачу перевели на расписание — она уже сделана, и следующий круг
 *  заводится сразу, как при отметке, иначе серия молча обрывалась бы. */
export async function scheduleNext(task: Task, rec: Exclude<Recurrence, { type: 'manual' }>): Promise<string> {
  const nextDue = nextOccurrence(rec, task.dueDate);
  const next = await spawnNext({ ...task, recurrence: rec }, nextDue);
  await update(db.tasks, task.id, { spawnedId: next.id });
  return nextDue;
}

/** Копия повторяющейся задачи для следующего круга: со сроком dueDate (null —
 *  без срока, как у ручного повтора), с чистым чеклистом. */
async function spawnNext(task: Task, dueDate: string | null): Promise<Task> {
  const next = await create(db.tasks, {
    title: task.title,
    notes: task.notes,
    projectId: task.projectId,
    // goalId НЕ переносим: иначе каждое выполнение повторяющейся задачи
    // плодило бы новую запись в прогрессе цели (знаменатель рос бы безгранично).
    goalId: null,
    priority: task.priority,
    dueDate,
    // Окно повторяется вместе с дедлайном той же длины: «каждый месяц с 10
    // по 25» остаётся «с 10 по 25», а не превращается в точку.
    startDate: dueDate ? windowStart(task, dueDate) : null,
    // Время и напоминание без срока не значат ничего — как в форме задачи.
    dueTime: dueDate ? (task.dueTime ?? null) : null,
    duration: dueDate ? (task.duration ?? null) : null,
    remindBefore: dueDate ? (task.remindBefore ?? null) : null,
    completedAt: null,
    checklist: task.checklist.map((i) => ({ id: uid(), text: i.text, done: false })),
    recurrence: task.recurrence,
    tags: [...task.tags],
    // Запущенная ручная задача встаёт на то же место — и во «Временных», если
    // была там. Повтор по расписанию пометку не переносит, как и раньше.
    ...(task.recurrence?.type === 'manual' && { temporary: task.temporary }),
    sortOrder: task.sortOrder,
  });
  if (dueDate) void scheduleReminder(next); // напоминание для следующего повторения
  return next;
}

/** «Спит» — отмеченная задача ручного повтора, которую ещё не запустили
 *  заново: стоит на своём месте в списке, а не в «Выполненных». Замороженная
 *  не спит: отмеченная из «Календаря» или цели, она иначе выпала бы из обоих
 *  списков «Задач» — активный не берёт замороженные, «Выполненные» — спящие. */
export function isSleeping(task: Task): boolean {
  return Boolean(task.completedAt) && task.recurrence?.type === 'manual' && !task.spawnedId && !task.frozenAt;
}

/**
 * Запуск спящих задач ручного повтора. Отмеченная остаётся выполненной — в
 * истории и статистике, — а на её месте в работу встаёт свежая копия без
 * срока: при гибком графике срок, поставленный за человека, был бы враньём.
 * Снятие отметки с отмеченной (промах) убирает и копию — как у расписания.
 */
export async function launchTasks(tasks: Task[]): Promise<void> {
  for (const { id } of tasks) {
    if (launching.has(id)) continue;
    launching.add(id);
    try {
      // Свежая запись, а не снимок из рендера: тот мог устареть.
      const task = await db.tasks.get(id);
      if (!task || task.deletedAt || !isSleeping(task)) continue;
      const next = await spawnNext(task, null);
      await update(db.tasks, id, { spawnedId: next.id });
    } finally {
      launching.delete(id);
    }
  }
}

// Двойной тап по ↻ (или ↻ у строки, следом ↻ у заголовка) приходит, пока
// первая запись ещё не легла: оба вызова видят задачу спящей — две копии.
const launching = new Set<string>();

/**
 * Отметить задачу «пропущена» (не выполнена): фиксируем пропуск для статистики
 * и возвращаем задачу в штатный режим — повторяющаяся переходит к следующему
 * повтору, разовая переносится на сегодня (перестаёт быть просроченной).
 */
export async function skipTask(task: Task): Promise<void> {
  if (task.completedAt) return;
  const skippedCount = (task.skippedCount ?? 0) + 1;
  // Ручной повтор без расписания пропускается как разовая задача.
  const rec = task.recurrence?.type === 'manual' ? null : task.recurrence;
  const nextDue = rec ? nextOccurrence(rec, task.dueDate) : todayKey();
  // Повторяющаяся уносит окно с собой; разовая переносится на сегодня точкой —
  // её окно уже прожито.
  const nextStart = rec ? windowStart(task, nextDue) : null;
  await update(db.tasks, task.id, withMove(task, { dueDate: nextDue, startDate: nextStart, skippedCount }));
  void scheduleReminder({ ...task, dueDate: nextDue });
}

/** Повторяется по расписанию. «Вручную» сюда не входит: без расписания это разовая задача. */
export const repeatsByRule = (task: Task): boolean => Boolean(task.recurrence && task.recurrence.type !== 'manual');

/**
 * Перенести дела на день day разом: просроченные — на сегодня (канва
 * design/today-overdue, А), незакрытое за неделю — на понедельник («Итог недели»).
 * Повторяющиеся по расписанию не трогаем: их срок ведёт правило. Пропуском
 * перенос не считается, окно «с — по», как и в skipTask, уже прожито.
 * Возвращает отмену для «Вернуть»: прежние сроки, окна, недели и напоминания.
 */
export async function moveToDay(tasks: Task[], day = todayKey()): Promise<() => Promise<void>> {
  const before = tasks.filter((t) => !repeatsByRule(t));
  // По очереди: на медленной сети снятие от «Вернуть» обгоняло бы постановку, и
  // отменённое напоминание оставалось на сервере. Уходит то, что в базе сейчас:
  // пока очередь шла, дело успевают перенести ещё раз, отметить или удалить.
  // Дела без напоминания на сервер не ходят.
  let sent: Promise<unknown> = Promise.resolve();
  const send = async ({ id }: Task) => {
    const t = await db.tasks.get(id);
    const waits = t && !t.deletedAt && !t.completedAt && !t.frozenAt;
    await (waits ? scheduleReminder(t) : cancelReminder(id));
  };
  const write = async (rows: Task[]) => {
    await updateMany(db.tasks, rows.map(({ id, dueDate, startDate, movedWeeks }) => ({ id, changes: { dueDate, startDate, movedWeeks } })));
    sent = sent.then(() => Promise.all(rows.filter((t) => t.remindBefore != null).map(send)));
  };
  await write(before.map((t) => ({ ...t, ...withMove(t, { dueDate: day, startDate: null }) })));
  return async () => {
    // Срок с тех пор поменяли — это уже решение человека, его не трогаем.
    const now = await db.tasks.bulkGet(before.map((t) => t.id));
    await write(before.filter((_, i) => now[i]?.dueDate === day && !now[i].startDate));
  };
}

/**
 * Заморозка: ставим задачи на паузу (frozenAt = сейчас) и снимаем их напоминания.
 * Замороженная задача исключена из Today/статистики/активного списка и не
 * краснеет/желтеет — «как будто для неё остановилось время».
 */
export async function freezeTasks(tasks: Task[]): Promise<void> {
  const ts = now();
  for (const t of tasks) {
    if (t.frozenAt || t.completedAt) continue;
    await update(db.tasks, t.id, { frozenAt: ts });
    void cancelReminder(t.id, t.remindBefore != null);
  }
}

/**
 * Разморозка одной задачи. Если за время паузы срок утёк в прошлое — переносим
 * на сегодня (повтор продолжится со следующего выполнения), чтобы задача не
 * всплыла мгновенно просроченной. Возвращаем напоминание.
 */
export async function unfreezeTask(task: Task): Promise<void> {
  if (!task.frozenAt) return;
  const changes: Partial<Omit<Task, 'id' | 'createdAt'>> = { frozenAt: null };
  if (task.dueDate && task.dueDate < todayKey()) changes.dueDate = todayKey();
  await update(db.tasks, task.id, changes);
  void scheduleReminder({ ...task, ...changes } as Task);
}

/** Разморозить все замороженные задачи разом. */
export async function unfreezeAll(): Promise<void> {
  const frozen = (await db.tasks.toArray()).filter((t) => !t.deletedAt && t.frozenAt);
  for (const t of frozen) await unfreezeTask(t);
}

/** Дело вернули после удаления («Вернуть», «Корзина»): удаление сняло и напоминание,
 *  gone — снятие, ещё бывшее в пути. Дело читаем после него: за это время его могли
 *  отметить, перенести или снова удалить. */
export async function remindAgain(id: string, gone?: Promise<void>): Promise<void> {
  await gone;
  const task = await db.tasks.get(id);
  if (task && !task.deletedAt && !task.completedAt && !task.frozenAt) await scheduleReminders([task]);
}
