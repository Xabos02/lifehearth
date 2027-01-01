// Единственная точка записи в таблицы раздела «Женские дни».
//
// Сознательно НЕ использует db/repo: тот на каждой записи дёргает
// scheduleSyncSoon(), а данные цикла по умолчанию не покидают устройство.
// Изоляция здесь архитектурная, а не в виде галочки в интерфейсе: таблицы
// раздела отсутствуют в SYNCED_TABLES (lib/sync.ts), запись идёт мимо общего
// репозитория, и чтобы данные цикла случайно уехали в облако, недостаточно
// забыть про условие — нужно осознанно добавить таблицу в allowlist.
// Тот же принцип для семьи: в семейный payload попадают только явно
// перечисленные таблицы, и cycle* среди них нет.
//
// Второе отличие от общего репозитория — отсутствие мягкого удаления.
// deletedAt нужен, чтобы удаление доехало до другого устройства; здесь
// синхронизации нет, а «удалённая, но лежащая в базе» запись о цикле — это
// ровно то, чего человек не ожидает, когда нажимает «удалить».

import { db } from '../../db/db';
import type {
  AutoTaskMarks,
  Cycle,
  CycleDayLog,
  CycleEpisode,
  CycleOverride,
  CycleSettings,
  EpisodeKind,
  LocalDate,
  SymptomDef,
  SymptomEntry,
} from '../../db/cycleTypes';
import { MENSTRUAL_LEVELS } from '../../db/cycleTypes';
import { addDaysKey, todayKey } from '../dates';
import { cycleAllowed } from '../sections';
import { deriveCycles, overrideFor } from './derive';
import { builtInSymptoms, cleanLabel, findSymptom } from './symptoms';
import { planAutoTasks } from './autoTasks';
import { predictNextPeriod } from './predict';

const now = (): string => new Date().toISOString();

export const DEFAULT_CYCLE_SETTINGS: Omit<CycleSettings, 'updatedAt'> = {
  id: 'app',
  mode: 'tracking',
  predictionsEnabled: true,
  // Фертильность выключена: человек, пришедший считать дни до месячных, не
  // просил показывать ему окно зачатия.
  fertilityDisplay: 'off',
  dayStartHour: 0,
  lock: 'none',
  hideFromNavigation: false,
  showOnTodayScreen: false,
  neutralNotificationText: true,
  // Раздел ВХОДИТ в резервную копию по умолчанию. Синхронизация ему закрыта, и
  // без копии данные существовали бы ровно в одном экземпляре: потеря телефона
  // = потеря всей истории безвозвратно. Кто предпочтёт закрытость сохранности —
  // выключит в настройках раздела и будет знать, чем платит.
  includeInGeneralBackup: true,
  syncEnabled: false,
  integrations: {
    todayCard: false,
    calendarMarks: false,
    energyCorrelation: false,
    habitsCorrelation: false,
    autoTasks: false,
    planningHints: false,
  },
};

/** Заводит настройки раздела и справочник симптомов при первом открытии.
 *  Идемпотентна: повторный вызов ничего не перезаписывает. */
export async function ensureCycleSetup(): Promise<void> {
  const ts = now();
  const existing = await db.cycleSettings.get('app');
  if (!existing) await db.cycleSettings.put({ ...DEFAULT_CYCLE_SETTINGS, updatedAt: ts });

  const count = await db.cycleSymptoms.count();
  if (count === 0) await db.cycleSymptoms.bulkPut(builtInSymptoms(ts));
}

/** «Задачи по циклу» включили заново: то, что раньше удаляли, снова нужно, а
 *  перенесённое и выполненное остаётся как есть. */
async function marksToKeep(marks: AutoTaskMarks = {}): Promise<AutoTaskMarks> {
  const keep = async (mark: AutoTaskMarks['supplies']) => {
    const task = mark && (await db.tasks.get(mark.id));
    return task && (task.completedAt || !task.deletedAt) ? mark : null;
  };
  return { supplies: await keep(marks.supplies), checkup: await keep(marks.checkup) };
}

export async function updateCycleSettings(changes: Partial<CycleSettings>): Promise<void> {
  const stored = await db.cycleSettings.get('app');
  // Задачи прежней версии получают пометку до правки: без неё выключенная связка
  // не отличила бы свои от приехавших с другого устройства.
  if (stored?.integrations.autoTasks && !stored.autoTaskMarks) await syncAutoTasks().catch(() => 0);
  const current = await db.cycleSettings.get('app');
  const base: CycleSettings = current ?? { ...DEFAULT_CYCLE_SETTINGS, updatedAt: now() };
  await db.cycleSettings.put({
    ...base,
    ...changes,
    // integrations вложенный — поверхностный spread затёр бы соседние флаги.
    integrations: { ...base.integrations, ...(changes.integrations ?? {}) },
    ...(changes.integrations?.autoTasks && !base.integrations.autoTasks
      ? { autoTaskMarks: await marksToKeep(base.autoTaskMarks) }
      : {}),
    id: 'app',
    updatedAt: now(),
  });
  // Настройки решают, какие автозадачи нужны: выключили «Задачи по циклу» —
  // нетронутые уходят в корзину сразу, а не при следующей отметке дня.
  // Ошибку глушим, как в rebuildCycles: настройки уже записаны, и сбой с
  // задачами не должен отклонять их сохранение — иначе снятие кода не дошло
  // бы до lockCycleSection(), а сохранение — до очистки полей.
  try {
    await syncAutoTasks();
  } catch {
    /* автозадачи подождут следующего пересчёта */
  }
}

type DayPatch = Omit<
  CycleDayLog,
  'date' | 'createdAt' | 'updatedAt' | 'isBleedingDay' | 'source' | 'symptomKeys'
> & { symptoms?: SymptomEntry[] };

/** Запись дня. Единственное место, где считается isBleedingDay и
 *  синхронизируется денормализованный symptomKeys — держать это в вызывающем
 *  коде значило бы рано или поздно разъехаться. */
export async function putDay(date: LocalDate, patch: DayPatch): Promise<void> {
  const ts = now();
  const prev = await db.cycleDays.get(date);
  const merged: CycleDayLog = {
    ...prev,
    ...patch,
    date,
    isBleedingDay:
      patch.bleeding !== undefined && MENSTRUAL_LEVELS.includes(patch.bleeding) ? 1 : 0,
    symptomKeys: (patch.symptoms ?? prev?.symptoms ?? []).map((s) => s.key),
    createdAt: prev?.createdAt ?? ts,
    updatedAt: ts,
    // Запись «не сегодняшним» днём помечается: заполняемость, проставленная
    // задним числом пачкой, не значит того же, что ежедневные отметки.
    backdated: date !== todayKey() ? true : (prev?.backdated ?? false),
    source: prev?.source ?? 'user',
  };
  await db.cycleDays.put(merged);
  await rebuildCycles();
}

/** Полное удаление записи дня — без мягкого удаления, см. шапку файла. */
export async function deleteDay(date: LocalDate): Promise<void> {
  await db.cycleDays.delete(date);
  await rebuildCycles();
}

export async function putEpisode(
  episode: Omit<CycleEpisode, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
): Promise<string> {
  const ts = now();
  const id = episode.id ?? crypto.randomUUID();
  const prev = id ? await db.cycleEpisodes.get(id) : undefined;
  await db.cycleEpisodes.put({
    ...episode,
    id,
    createdAt: prev?.createdAt ?? ts,
    updatedAt: ts,
  });
  await rebuildCycles();
  return id;
}

export async function deleteEpisode(id: string): Promise<void> {
  await db.cycleEpisodes.delete(id);
  await rebuildCycles();
}

export interface StateChange {
  /** Что станет с последней записью: сдвинется начало (законченная откроется
   *  снова), кончится накануне, сотрётся; back — сотрётся, а продолжится та, что
   *  была вплотную перед ней. Пусто — ничего. */
  fate?: 'moves' | 'ends' | 'erased' | 'back';
  /** Запись вплотную перед последней: её конец сдвинется, при back — откроется. */
  before?: CycleEpisode;
  /** Прошлая запись, на которую приходится дата: так выбрать нельзя. */
  blockedBy?: CycleEpisode;
}

/** Что сделает выбор — шторке, чтобы сказать заранее, и самой записи. Менять
 *  можно только последний эпизод, поэтому они никогда не пересекаются. */
export function stateChange(episodes: CycleEpisode[], kind: EpisodeKind | null, from: LocalDate): StateChange {
  const sorted = [...episodes].sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  const last = sorted.pop();
  const prev = sorted.pop();
  if (!last) return {};
  if (prev && from <= prev.endDate!) {
    const touching = !last.endDate && addDaysKey(prev.endDate!, 1) === last.startDate;
    const older = sorted.pop();
    if (touching && kind === last.kind && from > prev.startDate) return { fate: 'moves', before: prev };
    if (touching && kind === prev.kind && !(older && from <= older.endDate!)) return { fate: 'back', before: prev };
    return { blockedBy: prev };
  }
  const inside = !last.endDate || from <= last.endDate;
  if (kind === last.kind) return inside ? { fate: 'moves' } : {};
  if (from > last.startDate) return inside || !kind ? { fate: 'ends' } : {};
  // Раньше законченной записи новую не поставить: та стала бы внутренней.
  return kind && last.endDate ? { blockedBy: last } : { fate: 'erased' };
}

/** Выбор «Обычный цикл / Беременность / После родов / Контрацепция»: с даты from
 *  идёт kind, null — обычный цикл. */
export async function setCycleState(kind: EpisodeKind | null, from: LocalDate): Promise<void> {
  const ts = now();
  await db.transaction('rw', db.cycleEpisodes, async () => {
    const all = await db.cycleEpisodes.orderBy('startDate').toArray();
    const last = all[all.length - 1];
    const { fate, before, blockedBy } = stateChange(all, kind, from);
    if (blockedBy) return;
    if (fate === 'moves' && before) await db.cycleEpisodes.put({ ...before, endDate: addDaysKey(from, -1), updatedAt: ts });
    if (fate === 'erased' || fate === 'back') await db.cycleEpisodes.delete(last.id);
    if (fate === 'ends') await db.cycleEpisodes.put({ ...last, endDate: addDaysKey(from, -1), updatedAt: ts });
    if (kind) {
      const prev = fate === 'moves' ? last : fate === 'back' ? before : undefined;
      await db.cycleEpisodes.put({
        id: prev?.id ?? crypto.randomUUID(),
        kind,
        startDate: from,
        createdAt: prev?.createdAt ?? ts,
        updatedAt: ts,
      });
    }
  });
  await rebuildCycles();
}

/** Пользовательская правка цикла: исключить из статистики, подтвердить дату
 *  начала. Живёт отдельной таблицей именно потому, что cycles пересчитывается
 *  с нуля и стёр бы решение человека. */
export async function putOverride(
  startDate: LocalDate,
  changes: Partial<Omit<CycleOverride, 'startDate' | 'createdAt' | 'updatedAt'>>,
): Promise<void> {
  const ts = now();
  await db.transaction('rw', db.cycleOverrides, async () => {
    // Правка могла быть сделана до того, как уточнили первый день, — переносим
    // её под нынешнюю дату, иначе прежняя осталась бы лежать рядом с новой.
    const prev = overrideFor(startDate, await db.cycleOverrides.toArray());
    if (prev && prev.startDate !== startDate) await db.cycleOverrides.delete(prev.startDate);
    await db.cycleOverrides.put({
      ...prev,
      ...changes,
      startDate,
      createdAt: prev?.createdAt ?? ts,
      updatedAt: ts,
    });
  });
  await rebuildCycles();
}

/** Пересчёт кэша циклов.
 *
 *  Таблица переписывается целиком, а не правится точечно: правка одного дня в
 *  середине истории меняет границы двух соседних циклов, а иногда и всех
 *  последующих. Точечное обновление здесь — прямой путь к рассинхрону кэша с
 *  источником истины.
 *  Транзакция на три таблицы: между чтением дней и записью циклов не должно
 *  быть окна, в котором таблица циклов пуста, — в него попадёт useLiveQuery и
 *  моргнёт пустым экраном. */
export async function rebuildCycles(): Promise<Cycle[]> {
  const cycles = await rebuildCyclesOnly();
  // Автозадачи двигаем ПОСЛЕ транзакции, а не внутри: db.tasks в её область не
  // входит, и обращение к ней изнутри Dexie просто запретит. Ошибку здесь
  // глушим: не сумели подвинуть задачу — это не повод потерять пересчёт цикла.
  try {
    await syncAutoTasks();
  } catch {
    /* автозадачи подождут следующего пересчёта */
  }
  return cycles;
}

async function rebuildCyclesOnly(): Promise<Cycle[]> {
  return db.transaction(
    'rw',
    [db.cycleDays, db.cycles, db.cycleOverrides, db.cycleEpisodes],
    async () => {
      const [days, overrides, episodes] = await Promise.all([
        db.cycleDays.toArray(),
        db.cycleOverrides.toArray(),
        db.cycleEpisodes.toArray(),
      ]);
      const cycles = deriveCycles({ days, overrides, episodes, today: todayKey(), now: now() });
      await db.cycles.clear();
      if (cycles.length > 0) await db.cycles.bulkPut(cycles);
      return cycles;
    },
  );
}

/** Приводит автозадачи в соответствие с прогнозом, настройками раздела и полом.
 *
 *  Живёт здесь, а не в компоненте: вызывается после каждого пересчёта циклов,
 *  правки настроек раздела и смены пола (updateSettings), и вызывающему коду
 *  не нужно помнить, что после правки надо ещё и задачи подвинуть. Пол сильнее
 *  тумблера: у мужского профиля раздела нет, и нетронутые автозадачи уходят в
 *  корзину, как при выключенной связке.
 *
 *  Пишет в db.tasks НАПРЯМУЮ, минуя db/repo: тот дёргает планировщик
 *  синхронизации, а автозадача — производная от данных цикла и уезжать с
 *  устройства не должна, пока это не решено явно.
 *
 *  Возвращает число изменений — удобно в тестах и логах. */
export function syncAutoTasks(): Promise<number> {
  // Транзакция — от двух пересчётов разом: каждый не видел задачу другого, и
  // «Пополнить запасы» вставала дважды.
  return db.transaction(
    'rw',
    [db.tasks, db.cycleSettings, db.settings, db.cycles, db.cycleEpisodes],
    applyAutoTasks,
  );
}

async function applyAutoTasks(): Promise<number> {
  const [settings, app, cycles, episodes] = await Promise.all([
    db.cycleSettings.get('app'),
    db.settings.get('app'),
    db.cycles.orderBy('startDate').toArray(),
    db.cycleEpisodes.toArray(),
  ]);
  if (!settings) return 0;

  const existing = await db.tasks.where('origin').equals('cycle').toArray();
  const prediction = predictNextPeriod({ cycles, episodes, today: todayKey() });
  const plan = planAutoTasks({
    settings,
    sectionAvailable: cycleAllowed(app?.gender),
    prediction,
    existing,
    today: todayKey(),
  });

  const ts = now();
  let changed = 0;
  const marks: AutoTaskMarks = { supplies: null, checkup: null, ...settings.autoTaskMarks, ...plan.marks };

  for (const c of plan.create) {
    const id = crypto.randomUUID();
    marks[c.originKey] = { id, due: c.dueDate, cycle: prediction.fromCycleStart };
    await db.tasks.put({
      id,
      title: c.title,
      notes: '',
      projectId: null,
      goalId: null,
      priority: 0,
      dueDate: c.dueDate,
      dueTime: null,
      duration: null,
      remindBefore: null,
      completedAt: null,
      checklist: [],
      recurrence: null,
      tags: [],
      sortOrder: Date.now(),
      origin: 'cycle',
      originKey: c.originKey,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    });
    changed += 1;
  }
  for (const r of plan.reschedule) {
    await db.tasks.update(r.id, { dueDate: r.dueDate, updatedAt: ts });
    changed += 1;
  }
  for (const id of plan.remove) {
    // Мягкое удаление, а не полное.
    //
    // Полное выглядело логично («задачу человек не заводил»), но давало две
    // беды. Задача уходила мимо корзины — вместе с заметками и чек-листом,
    // которые человек мог к ней дописать, и вернуть их было нечем. И оно не
    // доезжало до второго устройства: синхронизация возит пометку об удалении,
    // а не отсутствие записи, — телефон присылал задачу обратно, и она
    // воскресала.
    // Пишем напрямую, а не через общий репозиторий: тот дёргает планировщик
    // синхронизации на каждой записи, а этому файлу трогать его нельзя —
    // инвариант приватности раздела (см. cycle/privacy.test.ts). Пометки
    // достаточно: обмен подхватит задачу по времени правки на ближайшем круге.
    await db.tasks.update(id, { deletedAt: ts, updatedAt: ts });
    changed += 1;
  }
  // Мимо updateCycleSettings: та сама зовёт этот пересчёт.
  if (JSON.stringify(marks) !== JSON.stringify(settings.autoTaskMarks ?? {})) {
    await db.cycleSettings.update('app', { autoTaskMarks: marks });
  }
  return changed;
}

/** Свой симптом. Название, которое в справочнике уже есть, второй раз не
 *  заводится: дни с ним легли бы в отчёт двумя строками. Убранный симптом с
 *  таким названием возвращается вместе со своей историей. */
export async function addCustomSymptom(label: string): Promise<SymptomDef> {
  // Справочник, начатый со своего симптома, встроенных уже не получил бы.
  await ensureCycleSetup();
  const ts = now();
  // Транзакция — от двойного нажатия: второй вызов ждёт первый и находит его.
  return db.transaction('rw', db.cycleSymptoms, async () => {
    const all = await db.cycleSymptoms.toArray();
    const same = findSymptom(all, label);
    const def: SymptomDef = same
      ? { ...same, enabled: true, updatedAt: ts }
      : {
          key: 'custom_' + crypto.randomUUID().slice(0, 8),
          group: 'custom',
          scale: 'severity',
          label: cleanLabel(label),
          builtIn: false,
          enabled: true,
          order: Math.max(0, ...all.map((s) => s.order)) + 10,
          createdAt: ts,
          updatedAt: ts,
        };
    await db.cycleSymptoms.put(def);
    return def;
  });
}

/** Прежние отметки получают новое имя сами: они держатся за ключ. */
export async function renameSymptom(key: string, label: string): Promise<void> {
  await db.cycleSymptoms.update(key, { label: cleanLabel(label), updatedAt: now() });
}

/** «Убрать» — это спрятать, а не стереть: дни с симптомом остаются, и отчёту
 *  для врача нужно его название. К тому же строк в справочнике не становится
 *  меньше, чем в облачной копии, и та не считает это потерей (cloudBackup.ts). */
export async function setSymptomEnabled(key: string, enabled: boolean): Promise<void> {
  await db.cycleSymptoms.update(key, { enabled, updatedAt: now() });
}

/** Полное стирание раздела. Нужно и как кнопка в настройках, и как реакция на
 *  «удалить всё» — данные о цикле относятся к специальной категории, и
 *  возможность бесследно их убрать должна быть явной. */
export async function wipeCycleData(): Promise<void> {
  // Сначала — задачи раздела: после стирания настроек узнать свои будет нечем.
  await updateCycleSettings({ integrations: { autoTasks: false } as CycleSettings['integrations'] });
  await db.transaction(
    'rw',
    [
      db.cycleDays,
      db.cycles,
      db.cycleOverrides,
      db.cycleEpisodes,
      db.cyclePredictions,
      db.cycleSettings,
      db.cycleSymptoms,
    ],
    async () => {
      await Promise.all([
        db.cycleDays.clear(),
        db.cycles.clear(),
        db.cycleOverrides.clear(),
        db.cycleEpisodes.clear(),
        db.cyclePredictions.clear(),
        db.cycleSettings.clear(),
        db.cycleSymptoms.clear(),
      ]);
    },
  );
}
