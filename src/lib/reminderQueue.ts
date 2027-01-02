// Задачи, чьи напоминания не удалось поставить.
//
// Напоминание живёт на сервере: приложение отправляет ему «разбуди в 14:15».
// Если в этот момент нет сети — а задачу как раз и заводят на ходу, в метро
// или на смене, — запрос падает. Раньше на этом всё и заканчивалось: интерфейс
// показывал напоминание как поставленное, но его не существовало, и повторить
// попытку было некому. Напоминание, заведённое офлайн, не срабатывало никогда.
//
// Очередь привязана к устройству, поэтому localStorage, а не база: подписка на
// уведомления своя у каждого устройства, и переносить эти записи на второе
// незачем.

import type { Task } from '../db/types';
import { toKey } from './dates';

const KEY = 'life-hub-reminder-retry';

function read(): string[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function write(ids: string[]) {
  try {
    if (ids.length) localStorage.setItem(KEY, JSON.stringify(ids));
    else localStorage.removeItem(KEY);
  } catch {
    /* приватный режим: очередь — не та вещь, ради которой стоит падать */
  }
}

/** Запомнить задачу, которой не досталось напоминания. */
export function queueReminderRetry(taskId: string): void {
  const ids = read();
  if (ids.includes(taskId)) return;
  // Потолок на случай долгого офлайна: очередь не должна расти без предела. Но и не
  // впритык к длинному списку из «Захвата»: лишнее выпадает молча.
  write([...ids, taskId].slice(-1000));
}

/** Задача больше не ждёт повтора: напоминание поставлено или снято. */
export function clearReminderRetry(taskId: string): void {
  const ids = read();
  if (!ids.includes(taskId)) return;
  write(ids.filter((id) => id !== taskId));
}

export function pendingReminderRetries(): string[] {
  return read();
}

// Отложенные с карточки напоминания: задача → когда напомнить. Сама задача не
// меняется: перенос её часа увёл бы за собой и все следующие повторы («каждый
// день в 9» после «Через час» стало бы «каждый день в 10»). Здесь же, рядом с
// очередью, по той же причине — напоминание ставит это устройство.
//
// Помнить нужно, чтобы повтор без сети и правка названия поставили отложенное
// время, а не сняли напоминание как прошедшее. for — срок, при котором
// откладывали: его сменили — отложенное больше не в счёт (кроме stale ниже),
// пока не вернут.

const SNOOZE_KEY = 'life-hub-reminder-snooze';
type Snoozes = Record<string, { at: number; for: string; off?: boolean }>;
type Dated = Pick<Task, 'id' | 'dueDate' | 'dueTime' | 'remindBefore'>;

const termOf = (t: Dated) => `${t.dueDate} ${t.dueTime ?? ''} ${t.remindBefore}`;

function readSnoozes(): Snoozes {
  try {
    const all = JSON.parse(localStorage.getItem(SNOOZE_KEY) ?? '{}') as Snoozes;
    return Object.fromEntries(Object.entries(all).filter(([, s]) => s.at > Date.now()));
  } catch {
    return {};
  }
}

function writeSnoozes(all: Snoozes) {
  try {
    localStorage.setItem(SNOOZE_KEY, JSON.stringify(all));
  } catch {
    /* приватный режим */
  }
}

export function setSnooze(t: Dated, at: number): void {
  writeSnoozes({ ...readSnoozes(), [t.id]: { at, for: termOf(t) } });
}

export function clearSnooze(taskId: string): void {
  const { [taskId]: gone, ...rest } = readSnoozes();
  if (gone) writeSnoozes(rest);
}

/** Новый срок отменил отложенное. Не стираем, а выключаем: вернут прежний срок
 *  («Вернуть» после переноса, правка обратно) — вернётся и отложенное. */
export function switchSnooze(taskId: string, on: boolean): void {
  const all = readSnoozes();
  if (all[taskId]) writeSnoozes({ ...all, [taskId]: { ...all[taskId], off: !on } });
}

/** Когда напомнить об отложенной задаче; null — не откладывали, время прошло
 *  или у задачи с тех пор сменили срок. stale — напоминать по её сроку уже
 *  поздно: другого напоминания не будет, и отложенное в силе и при новом. Кроме
 *  перенесённого на день раньше и прежнего срока, и самого отложенного: «Завтра»
 *  нажали по ошибке и вернули срок. */
export function snoozedUntil(t: Dated, stale: boolean): number | null {
  const s = readSnoozes()[t.id];
  if (!s || s.for === termOf(t)) return s?.at ?? null;
  return stale && !s.off && (s.for.slice(0, 10) <= t.dueDate! || toKey(new Date(s.at)) <= t.dueDate!) ? s.at : null;
}
