// Задачи, которые раздел создаёт сам. Ровно то место, где цикл перестаёт быть
// отдельным островом и начинает участвовать в планировании.
//
// Три правила, за которые заплачено чужими ошибками:
//
// 1. Все шаблоны выключены по умолчанию и включаются поштучно. Связка полезна
//    тому, кто её попросил, и навязчива всем остальным.
// 2. Не больше двух активных автозадач одновременно. Пять штук за цикл убивают
//    доверие не только к разделу, но и ко всему списку задач.
// 3. Задачу, которую человек тронул руками, мы больше не двигаем. Приложение,
//    молча переписывающее то, что ты отредактировал, — хуже приложения, которое
//    вообще ничего не умеет.
//
// Планирование — чистая функция: на вход прогноз и текущие задачи, на выход
// список операций. Так его можно прогнать тестами, не поднимая базу.

import type { Task } from '../../db/types';
import type { AutoTaskMarks, CycleSettings, LocalDate } from '../../db/cycleTypes';
import { addDaysKey, toKey } from '../dates';
import { daysBetween } from './derive';
import type { CyclePredictionResult } from './predict';
import { t } from '../i18n';
import { EN } from '../i18n/en';

export type AutoTaskKey = 'supplies' | 'checkup';

export interface AutoTaskTemplate {
  key: AutoTaskKey;
  /** Нейтральный заголовок — по умолчанию. Список задач видно с чужого плеча
   *  чаще, чем сам раздел. */
  title: string;
  /** Прямой заголовок — если человек включил «писать прямо». */
  directTitle: string;
  hint: string;
}

export const AUTO_TASK_TEMPLATES: Record<AutoTaskKey, AutoTaskTemplate> = {
  supplies: {
    key: 'supplies',
    title: 'Пополнить запасы',
    directTitle: 'Купить прокладки или тампоны',
    hint: 'Появляется за несколько дней до ожидаемой менструации',
  },
  checkup: {
    key: 'checkup',
    title: 'Плановый визит к врачу',
    directTitle: 'Записаться к гинекологу',
    hint: 'Раз в год, без привязки к циклу',
  },
};

/** За сколько дней до НИЖНЕЙ границы прогноза ставить «пополнить запасы».
 *  Именно до нижней, а не до центральной: задача, появившаяся после начала
 *  менструации, бесполезна, а появившаяся слишком рано — просто висит. */
const SUPPLIES_LEAD_DAYS = 4;

/** Максимум незавершённых автозадач одновременно. */
export const MAX_ACTIVE_AUTO_TASKS = 2;

/** Раз в сколько дней напоминать о плановом визите. */
const CHECKUP_PERIOD_DAYS = 365;

/** Первый день менструации уточнили — цикл остался тем же. */
const SAME_CYCLE_DAYS = 7;

export interface AutoTaskPlan {
  create: { originKey: AutoTaskKey; title: string; dueDate: LocalDate }[];
  /** Сдвиг даты у уже созданной задачи — прогноз поехал. */
  reschedule: { id: string; dueDate: LocalDate }[];
  /** Задача больше не нужна: шаблон выключили или прогноза нет. Удаляем только
   *  нетронутые. */
  remove: string[];
  /** Что изменилось в пометках раздела. Созданные дописывает syncAutoTasks:
   *  id появляется у него. */
  marks: AutoTaskMarks;
}

export interface PlanInput {
  settings: CycleSettings;
  prediction: CyclePredictionResult;
  /** Все задачи раздела, включая выполненные. */
  existing: Task[];
  today: LocalDate;
  /** Тексты, которые сейчас считаются «нашими»: задачу с другим заголовком
   *  человек переименовал, и трогать её нельзя. */
  neutralTitles?: boolean;
  /** Раздел есть у этого профиля (cycleAllowed). Пол сильнее тумблера: у
   *  мужского профиля «Женских дней» не существует — и их задач тоже. */
  sectionAvailable?: boolean;
}

const titleFor = (tpl: AutoTaskTemplate, neutral: boolean): string =>
  neutral ? t(tpl.title) : t(tpl.directTitle);

/** Задачу редактировали руками? Тогда она больше не наша.
 *
 *  Проверяем по updatedAt нельзя: отметка «выполнено» тоже его меняет, и по
 *  нему любая закрытая задача выглядела бы отредактированной. Поэтому смотрим
 *  на следы правки — то, чего у только что созданной задачи не бывает.
 *
 *  Заголовка мало. Задачу, поставленную приложением, человек дополняет:
 *  дописывает заметку, заводит чек-лист, двигает срок под свой график. Раньше
 *  всё это не считалось: приложение при следующем пересчёте возвращало свою
 *  дату, и перенесённая на выходные задача снова оказывалась в будни. */
function isUntouched(task: Task, template: AutoTaskTemplate): boolean {
  // Заголовок хранится в задаче на языке, действовавшем при создании, — после
  // смены языка задача не должна считаться «переименованной». Сверяем со всеми
  // известными формами шаблона: русскими и их словарными переводами.
  const sameTitle = [
    template.title,
    template.directTitle,
    EN[template.title] ?? template.title,
    EN[template.directTitle] ?? template.directTitle,
  ].includes(task.title);
  if (!sameTitle) return false;
  // Дописанная заметка, заведённый чек-лист, добавленные снимки, привязка к
  // проекту или цели — всё это следы того, что задачу взяли в работу.
  if ((task.notes ?? '').trim()) return false;
  if ((task.checklist ?? []).length > 0) return false;
  if ((task.photos ?? []).length > 0) return false;
  if (task.projectId || task.goalId) return false;
  return true;
}

export function planAutoTasks(input: PlanInput): AutoTaskPlan {
  const { settings, prediction, existing, today } = input;
  const neutral = input.neutralTitles ?? settings.neutralNotificationText;
  const plan: AutoTaskPlan = { create: [], reschedule: [], remove: [], marks: {} };
  const marks = settings.autoTaskMarks ?? {};
  /** Первый пересчёт после прежней версии: пометок ещё нет ни одной. */
  const legacy = settings.autoTaskMarks === undefined;

  const enabled = settings.integrations.autoTasks && input.sectionAvailable !== false;
  const byKey = new Map<string, Task[]>();
  /** Вместе с удалёнными: удалённая — тоже ответ человека. */
  const everOf = (key: AutoTaskKey) =>
    existing.filter((t) => t.origin === 'cycle' && t.originKey === key);
  for (const t of existing) {
    if (t.origin !== 'cycle' || t.deletedAt) continue;
    const arr = byKey.get(t.originKey ?? '');
    if (arr) arr.push(t);
    else byKey.set(t.originKey ?? '', [t]);
  }
  const activeOf = (key: AutoTaskKey) =>
    (byKey.get(key) ?? []).filter((t) => !t.completedAt);
  /** Раздел ещё ведёт эту задачу: поставил её он, на этом устройстве, и человек
   *  её не правил и срок не переносил. Было: своей считалась любая задача с
   *  нашим названием, и второй телефон, где связка выключена, отправлял задачи
   *  первого в корзину. После прежней версии свои — все, если связка включена. */
  const isOurs = (task: Task, key: AutoTaskKey) => {
    const mark = marks[key];
    return (
      isUntouched(task, AUTO_TASK_TEMPLATES[key]) &&
      (legacy ? settings.integrations.autoTasks : mark?.id === task.id && mark.due === task.dueDate)
    );
  };
  const remove = (task: Task, key: AutoTaskKey) => {
    plan.remove.push(task.id);
    plan.marks[key] = null;
  };

  // Шаблоны выключили (или раздела у профиля нет) — убираем только то, чего
  // человек не касался. Задачу, которую он переименовал или уже выполнил,
  // оставляем: это его запись.
  if (!enabled) {
    for (const key of Object.keys(AUTO_TASK_TEMPLATES) as AutoTaskKey[]) {
      for (const t of activeOf(key)) if (isOurs(t, key)) remove(t, key);
    }
    return plan;
  }

  const activeTotal = [...byKey.values()].flat().filter((t) => !t.completedAt).length;
  // Бюджет считается от уже созданных плюс тех, что запланированы в этом же
  // проходе: иначе два шаблона подряд создали бы по задаче каждый, не увидев
  // друг друга, и лимит превратился бы в украшение.
  const budgetLeft = () =>
    MAX_ACTIVE_AUTO_TASKS - activeTotal - plan.create.length > 0;

  // --- Пополнить запасы ---
  const liveSupplies = activeOf('supplies');
  const supplies = liveSupplies.find((t) => t.id === marks.supplies?.id) ?? liveSupplies[0];
  const cycle = prediction.fromCycleStart;
  if (prediction.lo80 === undefined || cycle === undefined || !settings.predictionsEnabled) {
    // Прогноза нет (выключен, беременность, мало циклов) — и срока у задачи нет.
    if (supplies && isOurs(supplies, 'supplies')) remove(supplies, 'supplies');
  } else {
    const due = addDaysKey(prediction.lo80, -SUPPLIES_LEAD_DAYS);
    if (supplies) {
      if (isOurs(supplies, 'supplies')) {
        if (supplies.dueDate !== due) plan.reschedule.push({ id: supplies.id, dueDate: due });
        plan.marks.supplies = { id: supplies.id, due, cycle };
      }
    } else {
      // В этом цикле задача уже была: её выполнили или удалили.
      const mark = marks.supplies;
      const before = legacy
        ? everOf('supplies').find((t) => (t.completedAt || t.deletedAt) && (t.dueDate ?? '') >= cycle)
        : undefined;
      if (before) plan.marks.supplies = { id: before.id, due: before.dueDate!, cycle };
      const answered = mark?.cycle
        ? Math.abs(daysBetween(mark.cycle, cycle)) < SAME_CYCLE_DAYS ||
          // Перенесённую из прошлого цикла удалили уже в этом — ответ на этот.
          everOf('supplies').some(
            (t) => t.id === mark.id && t.deletedAt && !t.completedAt && toKey(new Date(t.deletedAt)) >= cycle,
          )
        : before !== undefined;
      // Не создаём задачу в прошлом: она появилась бы сразу просроченной.
      if (!answered && due >= today && budgetLeft()) {
        plan.create.push({
          originKey: 'supplies',
          title: titleFor(AUTO_TASK_TEMPLATES.supplies, neutral),
          dueDate: due,
        });
      }
    }
  }

  // --- Плановый визит ---
  const [checkup] = activeOf('checkup');
  const mark = marks.checkup;
  // Удалили, не выполнив, — значит, не нужна. Вернёт её переключатель раздела.
  const dropped = legacy ? everOf('checkup').find((t) => t.deletedAt && !t.completedAt) : undefined;
  const dismissed =
    dropped !== undefined ||
    (mark != null && !everOf('checkup').some((t) => t.id === mark.id && t.completedAt));
  if (checkup ?? dropped) {
    const seen = (checkup ?? dropped)!;
    if (legacy) plan.marks.checkup = { id: seen.id, due: seen.dueDate ?? '' };
  } else if (!dismissed && budgetLeft()) {
    const done = everOf('checkup')
      .filter((t) => t.completedAt)
      .sort((a, b) => (a.completedAt! < b.completedAt! ? 1 : -1))[0];
    const lastDate = done?.completedAt ? toKey(new Date(done.completedAt)) : undefined;
    // Первый раз ставим не сегодня, а через месяц: человек только включил
    // раздел, и задача «к врачу» в первый же день выглядит как диагноз.
    const due = lastDate === undefined ? addDaysKey(today, 30) : addDaysKey(lastDate, CHECKUP_PERIOD_DAYS);
    if (due >= today) {
      plan.create.push({
        originKey: 'checkup',
        title: titleFor(AUTO_TASK_TEMPLATES.checkup, neutral),
        dueDate: due,
      });
    }
  }

  return plan;
}
