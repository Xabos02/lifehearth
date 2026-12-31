import { db, SCHEMA_VERSION, showCycleForFemale } from './db';
import { isPurged, later } from './purge';
import { now } from './repo';
import type { BaseEntity, Settings } from './types';
import { t } from '../lib/i18n';
import { todayKey } from '../lib/dates';

const TABLES = [
  'projects',
  'tasks',
  'goals',
  'habits',
  'habitLogs',
  'notes',
  'noteFiles',
  'noteFolders',
  'learningItems',
  'learningLogs',
  'learningParts',
  'expenseItems',
  'savingsGoals',
  'savingsDeposits',
  'energyItems',
  'energyLogs',
  'placeItems',
  'metrics',
  'metricLogs',
  'reminderSections',
  'reminderItems',
  // Семейный контент (расшифрован локально): без него потеря устройства =
  // потеря всей истории чата. Конфиги семей (таблица family) НЕ включаем —
  // там ключ шифрования и токен, бэкап-файлу им не место.
  'familyMembers',
  'familyTasks',
  'familyMessages',
  // Раздел «Женские дни». Эти таблицы не синхронизируются между устройствами
  // (см. SYNCED_TABLES в lib/sync.ts), но в резервную копию входят: иначе
  // потеря телефона означала бы потерю всей истории цикла безвозвратно, а
  // восстановить её неоткуда — данные существуют в одном экземпляре.
  // Облачная копия шифруется аккаунтным ключом на устройстве, сервер видит
  // только шифротекст. Файловая копия НЕ шифрована — об этом человека
  // предупреждает экран экспорта.
  // Таблицу cycles (кэш циклов) не включаем сознательно: она выводится из
  // cycleDays и пересчитывается после импорта. Класть в файл производные
  // данные — значит однажды получить файл, где кэш противоречит источнику.
  'cycleDays',
  'cycleOverrides',
  'cycleEpisodes',
  'cycleSettings',
  'cycleSymptoms',
  'cyclePredictions',
  // Настройки приложения: тема, начало недели, раскладка разделов, пройденный
  // онбординг, скрытые подсказки. Без них восстановление возвращает данные, но
  // не возвращает приложение в привычный вид. Секреты сюда не попадают: ключи
  // синхронизации живут в отдельной таблице sync, её в копии нет.
  'settings',
  'taskPhotos',
  'taskFiles',
  'workouts',
  'exerciseDefs',
  'workoutTemplates',
] as const;

type TableName = (typeof TABLES)[number];

export interface BackupFile {
  app: 'life-hub';
  schemaVersion: number;
  exportedAt: string;
  data: Record<TableName, unknown[]>;
}

/** ДАННЫЕ раздела «Женские дни» — записи о днях. Выделены отдельно, потому что
 *  их попадание в копию — единственное, чем человек управляет сам. Выключил и
 *  восстановился — раздел очищается, это и есть смысл настройки. */
const CYCLE_TABLES: readonly TableName[] = [
  'cycleDays',
  'cycleOverrides',
  'cycleEpisodes',
  'cyclePredictions',
];

/** НАСТРОЙКИ раздела и справочник симптомов. Сюда же по ошибке попадали
 *  cycleSettings и cycleSymptoms, и это давало самоотменяющуюся приватность:
 *  человек ставил код доступа и выключал раздел из копий, а любое
 *  восстановление стирало строку настроек. Дальше ensureCycleSetup молча
 *  заводил её заново с умолчаниями — lock:'none', hideFromNavigation:false,
 *  includeInGeneralBackup:true. То есть раздел, спрятанный и запароленный
 *  ровно против чужих глаз, снова появлялся в меню без кода, и следующая
 *  копия опять уносила его в облако.
 *
 *  Настройки — не данные раздела. Их не кладём в копию вовсе и при
 *  восстановлении не трогаем: importBackup пропускает отсутствующий ключ. */
const CYCLE_CONFIG_TABLES: readonly TableName[] = ['cycleSettings', 'cycleSymptoms'];

/** withoutCycle — разовая копия файлом без раздела, когда код к нему не
 *  введён. Ключей cycle* в файле нет вовсе, а не пустые массивы: importBackup
 *  отсутствующую таблицу не трогает, и восстановление такой копии оставит
 *  историю цикла на месте. Пустые массивы её бы стёрли. Это не то же самое,
 *  что выключенная настройка «Включать в копию»: там пустой массив — осознанное
 *  «в копии раздела нет, при восстановлении очистить». */
export async function exportBackup({ withoutCycle = false }: { withoutCycle?: boolean } = {}): Promise<BackupFile> {
  // Настройка раздела решает, попадёт ли он в копию. По умолчанию попадает:
  // синхронизация ему закрыта, и без копии история существует в одном
  // экземпляре. Кто выключил — получает файл без раздела, и это его выбор,
  // а не молчаливое решение приложения.
  const cycleSettings = await db.cycleSettings.get('app');
  const includeCycle = cycleSettings?.includeInGeneralBackup !== false;

  const data = {} as Record<TableName, unknown[]>;
  for (const name of TABLES) {
    if (withoutCycle && (CYCLE_TABLES.includes(name) || CYCLE_CONFIG_TABLES.includes(name))) continue;
    if (!includeCycle && CYCLE_CONFIG_TABLES.includes(name)) {
      // Ключа нет вовсе — importBackup такую таблицу не тронет, и код доступа
      // с настройкой приватности переживут восстановление.
      continue;
    }
    if (!includeCycle && CYCLE_TABLES.includes(name)) {
      // Пустой массив, а не пропуск ключа: importBackup отсутствующую таблицу
      // не трогает вовсе, и старые данные пережили бы восстановление — то
      // есть «выключил и восстановился» не очистило бы раздел, как ожидалось.
      // Пустой массив честно означает «в этой копии раздела нет».
      data[name] = [];
      continue;
    }
    // включая soft-deleted — бэкап должен быть полным
    data[name] = await db.table(name).toArray();
  }
  // Согласие на внешнее даёт человек на этом телефоне (задача 34): в копию оно
  // не уходит, иначе восстановление на другом телефоне согласилось бы за него.
  data.settings = data.settings.map((row) => {
    const rest = { ...(row as Record<string, unknown>) };
    delete rest.consentAt;
    delete rest.consentAskedAt;
    return rest;
  });
  return { app: 'life-hub', schemaVersion: SCHEMA_VERSION, exportedAt: now(), data };
}

/** Закрыт ли раздел «Женские дни» кодом так, что код нужен и для копии файлом.
 *  Раздел, выключенный из копий, в файл не попадает — спрашивать нечего. */
export async function cycleBackupLocked(): Promise<boolean> {
  const s = await db.cycleSettings.get('app');
  return s?.lock === 'pin' && s.pin !== undefined && s.includeInGeneralBackup !== false;
}

export function backupFilename(): string {
  return `life-hub-backup-${todayKey()}.json`;
}

/** Не данные человека: настройки есть у всех с первого запуска (тема,
 *  раскладка, флаги обучения), а настройки «Женских дней» и справочник
 *  симптомов раздел заводит сам при первом открытии (ensureCycleSetup). */
const NOT_DATA: readonly TableName[] = ['settings', ...CYCLE_CONFIG_TABLES];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Когда снята последняя копия — файлом или в облако; null — копии нет.
 *  Облачная в счёт, пока телефон в аккаунте: ключ, которым она закрыта, лежит
 *  в его настройках, и без него копию отсюда не открыть. */
export async function lastCopyAt(): Promise<string | null> {
  const s = await db.settings.get('app');
  const cloud = (await db.sync.get('config')) && s?.lastCloudBackupAt;
  return [s?.lastBackupAt, cloud].filter((at) => at != null).sort().at(-1) ?? null;
}

/** Пора ли звать сделать копию — точка на вкладке «Главная», «Пора сделать
 *  резервную копию» на карточке настроек и оранжевый цвет строки о копии в
 *  «Состоянии данных». Копии нет или она старше недели — и при этом есть что
 *  сохранять.
 *
 *  Без второго условия точка горела на только что созданном профиле, через
 *  секунду после знакомства: сохранять было нечего, а приложение уже
 *  тревожилось (прогон 13–17.09). Что сохранять — заполненный профиль или хоть
 *  одна запись в таблицах копии; записи в корзине считаются — копия уносит и
 *  их. Таблицы смотрим до первой непустой и читаем один ключ, а не строки:
 *  зовётся из живого запроса таб-бара, который открыт всегда. */
export async function isBackupDue(): Promise<boolean> {
  const last = await lastCopyAt();
  if (last && Date.now() - new Date(last).getTime() <= WEEK_MS) return false;
  const s = await db.settings.get('app');
  if (Object.values(s?.profile ?? {}).some(Boolean)) return true;
  for (const name of TABLES) {
    if (NOT_DATA.includes(name)) continue;
    if ((await db.table(name).limit(1).primaryKeys()).length > 0) return true;
  }
  return false;
}

export interface ImportPreview {
  counts: Record<TableName, number>;
  exportedAt: string;
}

export function validateBackup(parsed: unknown): BackupFile {
  const b = parsed as BackupFile;
  if (!b || typeof b !== 'object' || b.app !== 'life-hub') {
    throw new Error(t('Это не файл резервной копии LifeHearth'));
  }
  if (typeof b.schemaVersion !== 'number' || b.schemaVersion > SCHEMA_VERSION) {
    throw new Error(t('Резервная копия создана более новой версией приложения'));
  }
  if (!b.data || typeof b.data !== 'object') {
    throw new Error(t('Файл резервной копии повреждён: нет данных'));
  }
  for (const name of TABLES) {
    if (b.data[name] !== undefined && !Array.isArray(b.data[name])) {
      throw new Error(t('Файл резервной копии повреждён: неверная структура данных'));
    }
  }
  return b;
}

export function previewBackup(b: BackupFile): ImportPreview {
  const counts = {} as Record<TableName, number>;
  // Считаем живые: строки из корзины лежат в копии тоже, но человек сверяет
  // числа с тем, что видит в разделах.
  for (const name of TABLES) {
    counts[name] = (b.data[name] ?? []).filter((r) => !(r as { deletedAt?: string | null }).deletedAt).length;
  }
  return { counts, exportedAt: b.exportedAt };
}

/** Таблицы кусков: их содержимое приезжает синком отдельно от «своих» записей,
 *  поэтому пустой список в копии значит «ещё не доехало», а не «пусто». */
const CHUNK_TABLES = new Set(['taskPhotos', 'noteFiles', 'taskFiles']);

/** Замена данных содержимым бэкапа, в одной транзакции. */
export async function importBackup(b: BackupFile): Promise<void> {
  const tables = TABLES.map((name) => db.table(name));
  // Семейный курсор сбрасываем вместе с таблицами: в них вернулось прежнее, а
  // комната присылает только то, что новее курсора, — сделанное после копии не
  // пришло бы никогда. Соединения на это время закрыты: иначе курсор двинуло бы
  // то, что приходит прямо сейчас.
  const { connectAllFamilies, pauseAllFamilies } = await import('../lib/family/familyChat');
  pauseAllFamilies();
  await db.transaction('rw', [...tables, db.family], async () => {
    await db.family.toCollection().modify({ lastSeq: 0 });
    // Строка настроек заменяется целиком, но согласие — этого телефона: копия
    // со старого его не приносит, копия без него (все снятые до 1.39.0) не
    // стирает. Иначе сразу после «Восстановить из облака» всё внешнее встало
    // бы на паузу, а окно всплыло бы второй раз.
    const here = await db.settings.get('app');
    for (const name of TABLES) {
      let rows = b.data[name];
      if (name === 'settings' && rows) {
        rows = rows.map((r) => {
          const row: Partial<Settings> = { ...(r as object), consentAt: here?.consentAt, consentAskedAt: here?.consentAskedAt };
          // «Ключ сохранён» из копии годится, только если знает свой аккаунт:
          // копия файлом бывает и от прежнего. Здешнюю отметку не стирает.
          if (!row.recoveryKeySavedFor || here?.recoveryKeySavedFor) {
            row.recoveryKeySavedAt = here?.recoveryKeySavedAt;
            row.recoveryKeySavedFor = here?.recoveryKeySavedFor;
          }
          row.leftAccountId ??= here?.leftAccountId;
          // Копия до v25 несёт «Женские дни» спрятанными старым умолчанием —
          // та же правка, что апгрейд v25 сделал на этом телефоне.
          if (b.schemaVersion < 25) showCycleForFemale(row);
          return row;
        });
      }
      // Таблицу, отсутствующую в файле, НЕ трогаем — иначе частичный или
      // старый бэкап молча затёр бы её текущие данные без возможности отката.
      if (rows === undefined) continue;
      // Пустой список кусков вложений — тоже «нет данных», а не «сотри всё».
      //
      // Куски приезжают синком отдельно от своих записей и могут ещё быть в
      // пути. Копия, снятая устройством, до которого они не доехали, содержит
      // пустой список — и очистка по нему стёрла бы на этом устройстве
      // фотографии и вложения, которые здесь есть. Данные при этом целы на
      // сервере, но локально исчезают, а человек об этом не узнает.
      if (rows.length === 0 && CHUNK_TABLES.has(name)) continue;
      const table = db.table(name);
      // Удалённое здесь навсегда копия возвращает, а его пустая строка на
      // сервере новее строки из копии и стёрла бы её опять. Поэтому время — сразу
      // за удалением: не «сейчас», иначе копия затёрла бы правку, которую с тех
      // пор сделали на другом устройстве.
      const gone = new Map<string, string>();
      if (!CHUNK_TABLES.has(name)) await table.filter(isPurged).each((r: BaseEntity) => void gone.set(r.id, r.updatedAt));
      if (gone.size) {
        rows = (rows as BaseEntity[]).map((r) => {
          const at = gone.get(r.id);
          return at && !isPurged(r) && r.updatedAt < at ? { ...r, updatedAt: later(at) } : r;
        });
      }
      await table.clear();
      // bulkPut идемпотентен по первичному ключу id — переносит дубли id
      // из файла, не роняя всю транзакцию (в отличие от bulkAdd). Строки
      // старых копий без новых полей задачи добивает хук чтения (db.ts).
      if (rows.length) await table.bulkPut(rows);
    }
  }).finally(() => void connectAllFamilies());

  // Синхронизация должна перечитать всё заново.
  //
  // Восстановление стирает таблицы и кладёт строки из снапшота с их
  // ИСХОДНЫМИ updatedAt. Курсоры при этом остаются на «сейчас», а сервер
  // отдаёт только то, что новее курсора, — значит всё, что появилось после
  // снятия копии, на это устройство уже не вернётся никогда, хотя на сервере
  // и на втором устройстве оно цело. В обратную сторону так же: восстановленные
  // строки старше lastPushAt и никуда не уедут, то есть второе устройство не
  // узнает о восстановлении.
  //
  // Сброс безопасен по той же причине, что и в rewindIfTablesGrew: запись
  // применяется, только если она свежее локальной. Цена — один полный обмен.
  //
  // Вместе с курсорами меняется и имя устройства: сервер не отдаёт устройству
  // его же записи, а после восстановления старой копии их-то и нет —
  // см. requestFullResync.
  try {
    const { requestFullResync } = await import('../lib/sync');
    await requestFullResync();
  } catch {
    /* синхронизация не настроена — сбрасывать нечего */
  }

  // Кэш циклов в файле не лежит — восстанавливаем его из дневных записей.
  // Отдельной транзакцией, после основной: db.cycles в её область не входит.
  // Ошибку глушим: не пересчитались циклы — данные всё равно на месте, и
  // следующая правка любого дня всё исправит.
  if (b.data.cycleDays !== undefined) {
    try {
      const { rebuildCycles } = await import('../lib/cycle/cycleRepo');
      await rebuildCycles();
    } catch {
      /* пересчитается при следующей правке */
    }
  }
}
