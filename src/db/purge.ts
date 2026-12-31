// Удалённое навсегда.
//
// Отсутствие строки обменом не передать, поэтому от записи остаётся пустая
// строка с пометкой purgedAt: по ней остальные устройства стирают содержимое и
// файлы у себя. Здесь — её вид; пишет её purge() в repo.ts, принимает sync.ts.

import type {
  BaseEntity,
  EnergyItem,
  ExpenseItem,
  Goal,
  Habit,
  LearningItem,
  Note,
  PlaceItem,
  Project,
  Task,
  WorkoutTemplate,
} from './types';

/** Удалена навсегда, и после этого в строку никто не писал.
 *
 *  Сверяется время, а не наличие пометки: прежняя версия о ней не знает и
 *  оставляет её на месте, когда восстанавливает запись из корзины или
 *  сохраняет поверх открытую форму. Любая такая запись меняет updatedAt — и
 *  строка снова обычная, на экране или в корзине. */
export function isPurged(row: Pick<BaseEntity, 'updatedAt' | 'purgedAt'> | undefined): boolean {
  return Boolean(row?.purgedAt) && row?.purgedAt === row?.updatedAt;
}

/** На миллисекунду позже. Время пустой строки — от удалённой версии, а не
 *  «сейчас»: иначе она затёрла бы правку, сделанную без связи после удаления. */
export function later(at: string): string {
  return new Date((Date.parse(at) || Date.now()) + 1).toISOString();
}

/** Стёртая строка, ожившая ради файла, который приложили после удаления (revive
 *  в sync.ts): она на экране, но содержимого в ней нет. Время — сразу за пометкой. */
export function isHollow(row: Pick<BaseEntity, 'updatedAt' | 'purgedAt'>): boolean {
  return Boolean(row.purgedAt) && row.updatedAt === later(row.purgedAt!);
}

/** Когда содержимое правили: служебные перезаписи время строки сдвигают, а этого
 *  не меняют (prior). */
export function writtenAt(row: Pick<BaseEntity, 'updatedAt' | 'prior'>): string {
  return row.prior?.at === row.updatedAt ? row.prior.was : row.updatedAt;
}

/** Что остаётся от записи каждой таблицы корзины. Перечислены поля, которые
 *  остаются, а не которые пустеют: новое поле само не переживёт удаление. Вид,
 *  папка и порядок сохранены, чтобы прежняя версия не встретила непривычную
 *  строку, а название говорит ей, что это. */
const BLANK = {
  tasks: (r: Task, title: string): Omit<Task, keyof BaseEntity> => ({
    title, notes: '', projectId: r.projectId, goalId: r.goalId, priority: r.priority, dueDate: null, dueTime: null,
    duration: null, remindBefore: null, completedAt: r.completedAt, checklist: [], recurrence: null, tags: [], sortOrder: r.sortOrder,
  }),
  notes: (r: Note, title: string): Omit<Note, keyof BaseEntity> => ({
    title, content: '', tags: [], pinned: r.pinned, folderId: r.folderId,
  }),
  goals: (r: Goal, title: string): Omit<Goal, keyof BaseEntity> => ({
    title, description: '', targetDate: null, status: r.status, progressMode: r.progressMode, progressManual: 0,
    targetValue: null, currentValue: null, unitLabel: '', color: r.color, sortOrder: r.sortOrder,
  }),
  projects: (r: Project, name: string): Omit<Project, keyof BaseEntity> => ({
    name, color: r.color, emoji: '', sortOrder: r.sortOrder, archivedAt: r.archivedAt, parentId: r.parentId,
  }),
  habits: (r: Habit, name: string): Omit<Habit, keyof BaseEntity> => ({
    name, emoji: '', color: r.color, schedule: r.schedule, target: null, unit: '', goalId: r.goalId,
    archivedAt: r.archivedAt, sortOrder: r.sortOrder,
  }),
  learningItems: (r: LearningItem, title: string): Omit<LearningItem, keyof BaseEntity> => ({
    title, author: '', kind: r.kind, status: r.status, goalId: r.goalId, progressUnit: 'percent', progressTarget: 100,
    progressCurrent: 0, notes: '', startedAt: null, finishedAt: null,
  }),
  expenseItems: (r: ExpenseItem, title: string): Omit<ExpenseItem, keyof BaseEntity> => ({
    title, amount: 0, kind: r.kind, category: '', recurrence: r.recurrence, dayOfMonth: null, notes: '', active: false,
    sortOrder: r.sortOrder,
  }),
  energyItems: (r: EnergyItem, title: string): Omit<EnergyItem, keyof BaseEntity> => ({
    title, description: '', category: '', effectiveness: r.effectiveness, effort: r.effort, sortOrder: r.sortOrder,
  }),
  placeItems: (r: PlaceItem, title: string): Omit<PlaceItem, keyof BaseEntity> => ({
    title, kind: r.kind, description: '', source: '', location: '', link: '', photo: null, tags: [], status: r.status,
    sortOrder: r.sortOrder,
  }),
  workoutTemplates: (r: WorkoutTemplate, name: string): Omit<WorkoutTemplate, keyof BaseEntity> => ({
    name, items: [], sortOrder: r.sortOrder,
  }),
};

export type PurgeTable = keyof typeof BLANK;

/** Пустая строка на место удаляемой навсегда. seen — самое позднее время, что
 *  здесь видели у самой записи и её файлов, files — куски этих файлов: по ним и
 *  по prior остальные узнают, чего удаливший не видел (hasUnseen в sync.ts).
 *  В корзину клала прежняя версия — prior нет, но файлы известны и тогда. */
export function blankOf(table: PurgeTable, row: BaseEntity, name: string, seen: string, files: string[]): BaseEntity {
  const at = later(seen);
  return {
    ...BLANK[table](row as never, name),
    id: row.id, createdAt: row.createdAt, updatedAt: at, deletedAt: row.deletedAt, purgedAt: at,
    prior: { at: '', was: '', ...row.prior, files },
  };
}

/** Что живёт только вместе с записью: файлы, отметки, части плана. */
export const PARTS = [
  { of: 'notes', table: 'noteFiles', key: 'noteId' },
  { of: 'tasks', table: 'taskFiles', key: 'taskId' },
  { of: 'tasks', table: 'taskPhotos', key: 'taskId' },
  { of: 'habits', table: 'habitLogs', key: 'habitId' },
  { of: 'learningItems', table: 'learningLogs', key: 'itemId' },
  { of: 'learningItems', table: 'learningParts', key: 'itemId' },
] as const;

/** Файл, приложенный к записи, снимок из неё самой или отметка. Снимок рядом с
 *  записью кладёт и простой просмотр (notePhotos.ts, taskPhotos.ts), а когда его
 *  добавил человек, изменилась и запись, — поэтому судьбу снимка решает она. */
export function partKind(part: object): 'file' | 'photo' | 'mark' {
  const { fileId, photoId } = part as { fileId?: string; photoId?: string };
  if (photoId || fileId?.startsWith('p-')) return 'photo';
  return fileId ? 'file' : 'mark';
}
