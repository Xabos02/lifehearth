// Базовые поля каждой записи — задел под облачную синхронизацию в v2:
// uuid, метки времени и мягкое удаление (deletedAt вместо физического delete).
export interface BaseEntity {
  id: string;
  createdAt: string; // ISO 8601
  updatedAt: string; // обновляется при каждой записи
  deletedAt: string | null;
  // Удалена навсегда: содержимого больше нет, осталась пометка для остальных
  // устройств. Равна updatedAt этой строки; не равна — в неё писали позже.
  // Спрашивать только через isPurged и isHollow (db/purge.ts).
  purgedAt?: string;
  // Время строки сдвинули, а содержимого не трогали: at — новое время, was —
  // когда содержимое правили. updatedAt уже не at — строку с тех пор правили,
  // поле устарело. Спрашивать через writtenAt (db/purge.ts). files — у пустой
  // строки: куски файлов, стёртых вместе с записью.
  prior?: { at: string; was: string; files?: string[] };
}

export type Priority = 0 | 1 | 2 | 3; // нет | низкий | средний | высокий

export interface Project extends BaseEntity {
  name: string;
  color: string; // hex
  emoji: string;
  sortOrder: number;
  archivedAt: string | null;
  // Подпроект: id родительского проекта. null/undefined — верхний уровень.
  // Глубина ограничена двумя уровнями: проект → подпроекты.
  parentId?: string | null;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export type Recurrence =
  | { type: 'daily'; interval: number } // каждые N дней
  | { type: 'weekly'; interval: number; weekdays: number[] } // ISO 1=Пн..7=Вс
  | { type: 'monthly'; interval: number; dayOfMonth: number }
  | { type: 'yearly'; interval: number } // каждые N лет от исходной даты (дни рождения)
  // Без расписания: когда повторять, решает человек (гибкий график). Отмеченная
  // задача остаётся на месте в списке и «спит», пока её не запустят руками.
  | { type: 'manual' };

export interface Task extends BaseEntity {
  title: string;
  notes: string;
  projectId: string | null;
  goalId: string | null;
  priority: Priority;
  dueDate: string | null; // 'YYYY-MM-DD' (локальная дата)
  // Начало окна выполнения для срока-периода («сдать с 10 по 25»): dueDate
  // остаётся дедлайном — просрочка, напоминание и повторение считаются по
  // нему, а startDate лишь говорит, с какого дня задача актуальна: с него она
  // видна в «Сегодня» и в календаре. null/undefined — обычный срок одним
  // днём. Инвариант startDate <= dueDate держит форма (swap при сохранении).
  startDate?: string | null;
  dueTime: string | null; // 'HH:mm' время дня, опционально (имеет смысл при dueDate)
  duration: number | null; // длительность в минутах (интервал «09:30 – 10:15»)
  remindBefore: number | null; // напомнить за N минут до dueTime; 0 = вовремя, null = выкл
  completedAt: string | null;
  checklist: ChecklistItem[];
  recurrence: Recurrence | null;
  tags: string[];
  sortOrder: number;
  /** Разовое поручение, а не то, что живёт в проекте долго.
   *
   *  В один проект складывают и постоянное («вести учёт»), и разовое («снять
   *  деньги», «замерить крышку»). Вперемешку список перестаёт читаться:
   *  постоянное тонет в мелочи, а мелочь выглядит так же весомо. Пометка
   *  ставится руками, а не угадывается по сроку: дедлайн у постоянной задачи
   *  бывает не реже, чем у разовой, и догадка врала бы ровно на них.
   *
   *  undefined = обычная задача. Группировку целиком можно выключить
   *  (Settings.groupTemporary) — кто так не думает, тому она лишняя. */
  temporary?: boolean;
  // Сколько раз задачу отмечали «пропущена» (для статистики). undefined = 0.
  skippedCount?: number;
  /** Id следующего повтора, созданного при выполнении повторяющейся задачи.
   *  Нужен, чтобы снятие отметки (промах по чекбоксу — обычное дело) убирало
   *  и его: иначе оставались две задачи — исходная и «следующая». Без
   *  индекса, версию схемы не поднимает. У ручного повтора ставится при
   *  запуске (launchTasks): отмеченная без него — «спит» на месте. */
  spawnedId?: string | null;
  // Заморозка: ISO-время постановки на паузу. null/undefined = активна.
  // Замороженная задача исключена из Today/статистики/активного списка и не
  // краснеет/желтеет — «как будто для неё остановилось время».
  frozenAt?: string | null;
  // Фото задачи: сжатые JPEG dataURL (как в «Местах»/чате). undefined = нет.
  photos?: string[];
  // Кто породил задачу. undefined — человек сам. 'cycle' — раздел «Женские дни».
  // Помеченные задачи наследуют приватность породившего раздела: они не уходят
  // ни в какой обмен и исключаются из экспорта, даже если сам список задач
  // когда-нибудь научится делиться. Плюс по этому полю раздел находит свои
  // задачи, чтобы подвинуть их при сдвиге прогноза.
  origin?: 'cycle';
  // Ключ шаблона внутри раздела: по нему находим ровно ту задачу, которую
  // пора обновить, вместо того чтобы плодить дубли на каждый пересчёт.
  originKey?: string;
}

export type GoalStatus = 'active' | 'completed' | 'paused' | 'archived';
export type GoalProgressMode = 'manual' | 'tasks' | 'numeric';

export interface Goal extends BaseEntity {
  title: string;
  description: string;
  targetDate: string | null; // 'YYYY-MM-DD'
  status: GoalStatus;
  progressMode: GoalProgressMode;
  progressManual: number; // 0..100, для mode='manual'
  targetValue: number | null; // для mode='numeric'
  currentValue: number | null;
  unitLabel: string; // подпись единиц для numeric, напр. «книг»
  color: string;
  sortOrder: number;
}

export type HabitSchedule =
  | { type: 'daily' }
  | { type: 'weekdays'; weekdays: number[] } // ISO 1=Пн..7=Вс
  | { type: 'timesPerWeek'; times: number };

export interface Habit extends BaseEntity {
  name: string;
  emoji: string;
  color: string;
  schedule: HabitSchedule;
  // Количественная цель за день: null — простая привычка-галочка; > 0 — счётчик
  // (например 30 «раз», 5 «км»). unit — подпись единицы (пусто для галочки).
  target: number | null;
  unit: string;
  goalId: string | null;
  archivedAt: string | null;
  sortOrder: number;
  /** Интервалы заморозки, по возрастанию from. to отсутствует — заморозка идёт сейчас.
   *  origin: 'manual' — человек заморозил сам из шита; 'section' — выключение
   *  раздела «Привычки» заморозило все привычки разом (при включении раздела
   *  снимаются только эти, ручные остаются). */
  frozenRanges?: Array<{ from: string; to?: string; origin: 'manual' | 'section' }>;
}

export interface HabitLog extends BaseEntity {
  habitId: string;
  date: string; // 'YYYY-MM-DD'; уникальный индекс [habitId+date]
  // Значение за день для количественной привычки; null — простая отметка-галочка.
  value: number | null;
}

export interface Note extends BaseEntity {
  title: string;
  content: string; // HTML (v1-заметки — markdown, мигрируют в HTML при первом открытии)
  tags: string[];
  pinned: boolean;
  // В какой папке лежит. null/undefined — «Все заметки», корень. Один уровень
  // вложенности намеренно: папка в папке в папке — это то, из-за чего люди
  // перестают раскладывать вообще и сваливают всё в корень.
  folderId?: string | null;
}

/** Чанк файла-вложения заметки.
 *
 *  Файл целиком в одну запись не помещается: записи синкаются через D1, а там
 *  значение одной колонки ≤ 2 МБ (см. cloudBackup.ts). Поэтому dataURL режется
 *  кусками splitDataUrl (те же 400 КиБ сырых байт, что в семейном чате) и
 *  собирается assembleFile при чтении. Метаданные (имя/тип/размер/total)
 *  дублируются в каждом чанке: отдельная запись-манифест дала бы ещё одну
 *  сущность и гонку «манифест доехал, чанки нет» на ровном месте.
 *
 *  Картинки живут инлайном в Note.content (сжатый JPEG dataURL в <img>), как
 *  фото в чате и «Местах», — пока заметка лёгкая. У тяжёлой в тексте превью, а
 *  полные снимки лежат здесь же, с fileId «p-…» (lib/notePhotos.ts). */
/** Кусок фотографии задачи.
 *
 *  Снимки жили прямо в строке задачи (`photos: string[]`), и это давало сразу
 *  две беды. Списки задач читают таблицу целиком — на десятке экранов, живыми
 *  подписками, — и поднимали в память все фотографии ради заголовков. А
 *  синхронизация шифрует строку задачи одним куском: десяток снимков перерастал
 *  лимит колонки на сервере, запись не уезжала никогда.
 *
 *  Устройство — как у вложений заметок (NoteFile): нарезка на куски ~400 КиБ,
 *  сборка конкатенацией по idx. Отличие одно: id куска считается из содержимого
 *  (см. createWithId), потому что перекладывать старые задачи будут оба
 *  устройства независимо, и комплект должен получиться один. */
export interface TaskPhoto extends BaseEntity {
  taskId: string;
  /** Общий id снимка у всех его кусков: sha256 от dataURL. */
  photoId: string;
  idx: number;
  total: number;
  /** Кусок dataURL. */
  data: string;
  /** Ширина / высота снимка — только у снимков фото-панели «Задач»
   *  (lib/photoBoard.ts): по ней панель раскладывается сразу, не дожидаясь
   *  декодирования картинок. */
  aspect?: number;
}

/** Файл-вложение задачи — любого формата, чанками, как NoteFile.
 *
 *  Появился 11.09.2026: владелец попросил прикреплять к задаче «не только
 *  картинки, но и файлы любых форматов и по максимуму объём». Снимки
 *  остаются в taskPhotos (у них своя механика сжатия и просмотр), а всё
 *  остальное — здесь. Почему чанками, а не одной записью — см. NoteFile:
 *  запись тяжелее ~1,6 МБ не уезжает на сервер никогда. */
export interface TaskFile extends BaseEntity {
  taskId: string;
  /** Общий id файла у всех его чанков (uuid). */
  fileId: string;
  idx: number;
  total: number;
  name: string;
  mime: string;
  /** Размер исходного файла в байтах (не чанка). */
  size: number;
  /** Кусок dataURL. */
  data: string;
}

export interface NoteFile extends BaseEntity {
  noteId: string;
  /** Общий id файла у всех его чанков (uuid). */
  fileId: string;
  idx: number;
  total: number;
  name: string;
  mime: string;
  /** Размер исходного файла в байтах (не чанка). */
  size: number;
  /** Кусок dataURL. */
  data: string;
}

/** Папка заметок. Вложенность как в Apple Notes: parentId указывает на
 *  родителя, null/undefined — корень. Глубина моделью не ограничена (UI
 *  каждого уровня показывает только его детей, глубже — по шагу за тап). */
export interface NoteFolder extends BaseEntity {
  name: string;
  // Цвет и эмодзи — чтобы папка узнавалась с одного взгляда, а не читалась.
  emoji: string;
  color: string;
  sortOrder: number;
  parentId?: string | null;
}

export type LearningKind =
  | 'book'
  | 'course'
  | 'article'
  | 'video'
  | 'research' // научная работа / исследование
  | 'language'; // иностранный язык
export type LearningStatus = 'planned' | 'inProgress' | 'done' | 'dropped';

export interface LearningItem extends BaseEntity {
  title: string;
  author: string;
  kind: LearningKind;
  status: LearningStatus;
  goalId: string | null;
  progressUnit: 'percent' | 'pages' | 'lessons' | 'hours';
  progressTarget: number; // 100 | всего страниц | уроков | часов
  progressCurrent: number;
  notes: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Срок: до какого дня материал нужно закрыть, 'YYYY-MM-DD'.
   *  Без него материал живёт как раньше — прогресс есть, графика нет. */
  dueDate?: string | null;
}

export interface LearningLog extends BaseEntity {
  itemId: string;
  date: string; // 'YYYY-MM-DD'
  value: number; // абсолютное значение прогресса на эту дату
  /** Сколько минут человек занимался в этот день.
   *  Отдельно от value: над материалом можно сидеть, не двигая прогресс, и
   *  расхождение этих двух чисел — само по себе полезный сигнал. */
  minutes?: number;
  /** Над чем работал в этот день. Необязательно. */
  note?: string;
}

/** Часть плана материала: дисциплина курса, глава книги, урок.
 *
 *  Своей таблицей, а не массивом внутри материала. Причина в разрешении
 *  конфликтов: синхронизация сравнивает `updatedAt` целой строки и заменяет её
 *  целиком, поэтому массив из шестидесяти частей терял бы отметки соседних
 *  устройств пачкой, тогда как отдельные строки расходятся по одной. */
export interface LearningPart extends BaseEntity {
  itemId: string;
  title: string;
  /** Раздел плана: «Модуль 1», «Часть вторая». Пустая строка — без группировки. */
  section: string;
  /** Оценка трудоёмкости в тех же единицах, что и прогресс материала. */
  estimate: number;
  /** День, когда часть отметили сделанной. null — ещё не закрыта. */
  doneAt: string | null;
  sortOrder: number;
}

// === Финансы (#4) — ежемесячные траты и доходы ===
export type ExpenseKind = 'expense' | 'income';
export type ExpenseRecurrence = 'monthly' | 'weekly' | 'yearly' | 'oneoff';

export interface ExpenseItem extends BaseEntity {
  title: string;
  amount: number; // в рублях (валюта одна — ₽)
  kind: ExpenseKind;
  category: string; // Жильё, Еда, Подписки…
  recurrence: ExpenseRecurrence;
  dayOfMonth: number | null; // для monthly — день списания (опц.)
  notes: string;
  active: boolean; // учитывать в сводке
  sortOrder: number;
}

// === Накопления — трекер целей-копилок ===
export interface SavingsGoal extends BaseEntity {
  title: string;
  emoji: string;
  color: string; // hex
  targetAmount: number; // цель в рублях
  targetDate: string | null; // 'YYYY-MM-DD' — срок (опц.), для прогноза «в месяц»
  note: string;
  archivedAt: string | null; // «Забрать»: цель завершена и убрана из активных
  sortOrder: number;
}

// Пополнение цели. amount может быть отрицательным (снятие/откат). Накоплено по
// цели = сумма её вкладов; отдельным полем не храним, чтобы не рассинхронизировать.
export interface SavingsDeposit extends BaseEntity {
  goalId: string;
  amount: number; // рубли; < 0 — снятие
  date: string; // 'YYYY-MM-DD'
  note: string;
}

// === Восстановление и энергия (#3) ===
// effort — сколько сил требует способ: для сценария «совсем ничего не хочется»
// нужны low-effort варианты.
export type EnergyEffort = 'low' | 'medium' | 'high';

export interface EnergyItem extends BaseEntity {
  title: string;
  description: string;
  category: string; // Тело, Отдых, Общение, Природа, Творчество…
  effectiveness: number; // 1..5 — насколько хорошо работает для меня
  effort: EnergyEffort;
  sortOrder: number;
}

// Дневник уровня энергии: одна отметка в день, шкала с функциональными
// якорями (1 — еле держусь, 3 — рабочий режим, 5 — прёт). День без отметки
// значит «нет данных», а НЕ ноль: пропуск не должен тянуть среднюю вниз и
// изображать провал там, где человек просто не открыл приложение.
export type EnergyLevel = 1 | 2 | 3 | 4 | 5;

export interface EnergyLog extends BaseEntity {
  date: string; // 'YYYY-MM-DD'; уникальный индекс &date — одна отметка в день
  level: EnergyLevel;
}

// === Места и путешествия (#6) — советы, опыт, рекомендации ===
export type PlaceKind = 'place' | 'thing' | 'tip' | 'food' | 'travel';
export type PlaceStatus = 'idea' | 'want' | 'done';

export interface PlaceItem extends BaseEntity {
  title: string;
  kind: PlaceKind;
  description: string; // совет/опыт/рекомендация
  source: string; // от кого совет
  location: string; // город/адрес (опц.)
  link: string; // ссылка (опц.)
  photo: string | null; // dataURL сжатого фото (опц.)
  tags: string[];
  status: PlaceStatus;
  sortOrder: number;
}

// === Метрики (#5) — произвольные измеримые показатели в динамике ===
export interface Metric extends BaseEntity {
  title: string;
  unit: string; // '%', 'кг', 'км'…
  currentValue: number;
  targetValue: number | null;
  color: string;
  sortOrder: number;
}

export interface MetricLog extends BaseEntity {
  metricId: string;
  date: string; // 'YYYY-MM-DD'
  value: number;
}

/** Вид тренировки — фиксированный набор, а не свободный текст: по нему
 *  красятся точки в календаре и считается сводка «по видам». Подписи и
 *  цвета — features/health/workouts.ts. */
export type WorkoutType =
  | 'run'
  | 'strength'
  | 'boxing'
  | 'kettlebell'
  | 'stretch'
  | 'walk'
  | 'bike'
  | 'swim'
  | 'custom'
  | 'other';

/** Тренировка — одна запись на занятие. Раздел «Здоровье → Спорт».
 *
 *  Минимум обязательного: дата и вид; минуты по умолчанию из вида. Остальное
 *  — по желанию: владелец просил отмечать тренировку «после каждой» в два
 *  касания, а не заполнять анкету.
 *
 *  Несколько видов «в одно целое» (например силовая + растяжка одним
 *  занятием) хранятся отдельными записями с общим groupId — так каждый вид
 *  остаётся своей строкой для статистики по видам, а по groupId их можно
 *  собрать обратно в одну сессию. Один вид — groupId остаётся null. */
export interface Workout extends BaseEntity {
  date: string; // 'YYYY-MM-DD'
  type: WorkoutType;
  /** 0 — время не указано: с 22.10.2026 минуты по желанию (отжимания с
   *  планкой засекать незачем). Экран «0 мин» не пишет, суммы его не замечают. */
  minutes: number;
  /** Дистанция в км — только у бега, ходьбы, вело, плавания; иначе null. */
  distanceKm: number | null;
  /** Как прошло: 1 легко · 2 нормально · 3 тяжело · 4 на пределе. null — не отмечено. */
  effort: 1 | 2 | 3 | 4 | null;
  note: string;
  /** Откуда запись: руками или импортом файла (Strava/Garmin CSV). */
  source: 'manual' | 'import';
  /** Ключ строки файла, из которой пришла запись (dupKey при импорте): по нему
   *  повтор того же файла узнаёт запись и после правки. Поле с 15.11.2026 —
   *  у ручных и старых импортированных его нет. */
  importKey?: string;
  /** Общий id у записей одного занятия из нескольких видов; null — запись одна. */
  groupId: string | null;
  /** Название и цвет вида type='custom' — своё упражнение, которого нет в списке. */
  customLabel: string | null;
  customColor: string | null;
  /** Упражнения внутри вида: «Силовая» = отжимания, планка, колесо. Поле
   *  появилось 22.10.2026 — у старых записей его нет, читать через `?? []`. */
  exercises?: WorkoutExercise[];
  /** Как шла тренировка, начатая кнопкой «Начать тренировку». Только в
   *  первой записи занятия; у остальных и у старых записей поля нет. */
  live?: WorkoutLive;
  /** Имя шаблона, по которому записано занятие, — на всех его записях. Поле с
   *  23.12.2026: у старых записей и у записанных без шаблона его нет. */
  templateName?: string;
}

/** Как шла тренировка, начатая кнопкой «Начать тренировку» (канва design/workout-live,
 *  вариант Б, 13.12.2026). Лежит только в ПЕРВОЙ записи занятия и пишется один раз — при
 *  «Сохранить тренировку». Старые записи и клиенты поля не знают и читают запись как раньше. */
export interface WorkoutLive {
  startedAt: string; // ISO
  endedAt: string; // ISO
  feelBefore?: EnergyLevel; // шкала энергии 1–5 (ENERGY_LABEL)
  feelAfter?: EnergyLevel;
  /** Воды с собой, мл; 0 — «без воды»; нет поля — не отмечали. */
  waterMl?: number;
  setsDone: number;
  setsTotal: number;
  /** Заметки по ходу: at — мс от старта; where — «Подтягивания с поясом · подход 2». */
  notes?: { at: number; text: string; where: string }[];
}

/** Упражнение внутри вида — «Отжимания 3 × 15». Подходы одинаковые: так
 *  выбрано на канве design/sport-exercises (вариант А). Подходы и повторы —
 *  по желанию, имя — обязательно (без имени строка не сохраняется). */
export interface WorkoutExercise {
  name: string;
  sets: number | null;
  reps: number | null;
  // Поля ниже появились 15.11.2026 (канва design/sport-templates, вариант Б):
  // программа владельца не ложилась в «3 × 15» — диапазон «6–8», секунды и
  // метры, вес, отдых, пометка к технике. Все по желанию и в записи
  // отсутствуют, пока пусты: старые записи и клиенты читают её как раньше.
  /** Верхняя граница диапазона «6–8»; нижняя — `reps`. */
  repsTo?: number;
  /** В чём считается `reps`; нет поля — повторы. */
  unit?: ExerciseUnit;
  /** Вес словами человека: «+10–15 кг», «гантели по 22–26». */
  weight?: string;
  /** Отдых между подходами: «2 мин», «90 сек». */
  rest?: string;
  /** Пометка: техника, разминочный подход, задания раунда. */
  note?: string;
  /** Диапазон («6–8», «+10–15 кг») лёг из шаблона, и человек его не поправил и
   *  не подтвердил — в журнале «по плану» (23.12.2026). Только в записях и
   *  идущей тренировке: в шаблон поле не пишется. Нет поля — как сделано. */
  plan?: true;
}

/** Единица для `WorkoutExercise.reps`: секунды (планка), минуты (раунд), метры (сани). */
export type ExerciseUnit = 'sec' | 'min' | 'm';

/** Своё упражнение, однажды введённое руками — предлагается заново при
 *  следующей записи и в шаблонах, чтобы не набирать название дважды. */
export interface ExerciseDef extends BaseEntity {
  label: string;
  color: string;
  hasDistance: boolean;
  defaultMinutes: number;
}

/** Один вид внутри шаблона тренировки — слепок полей вида без даты,
 *  самочувствия и заметки: это то, что нужно ДО занятия, а не после. */
export interface WorkoutTemplateItem {
  type: WorkoutType;
  customLabel: string | null;
  customColor: string | null;
  /** 0 — не указано, как у Workout.minutes. */
  minutes: number;
  distanceKm: number | null;
  exercises?: WorkoutExercise[];
}

/** Шаблон тренировки — набор видов, который выбирают целиком, а потом
 *  убирают то, что сегодня не делали (WorkoutSheet). */
export interface WorkoutTemplate extends BaseEntity {
  name: string;
  items: WorkoutTemplateItem[];
  /** Общее время тренировки по плану, минуты (барабан в редакторе шаблона).
   *  Нет поля — не задано; у шаблонов до 15.11.2026 его нет. Это время
   *  ПЛАНА: в сводки часов идут минуты видов из записи тренировки. */
  totalMinutes?: number;
  /** Памятка к шаблону: правила, прогрессия. По желанию. */
  note?: string;
  /** Место в списке и в чипах карточки дня — его задаёт перенос (канва
   *  design/template-order, вариант А, 17.11.2026). У шаблонов до этого дня
   *  поля нет: они идут после пронумерованных, между собой по алфавиту. */
  sortOrder?: number;
}

/** Профиль владельца приложения.
 *
 *  Живёт внутри Settings, а не отдельной таблицей: запись ровно одна, и своя
 *  таблица ради одной строки только добавила бы миграцию. Поле не
 *  индексируется — значит и миграция Dexie не нужна.
 *
 *  Вес одним текущим значением, без истории замеров. История — это отдельная
 *  таблица, экран динамики и связка с «Энергией», то есть самостоятельная
 *  задача; здесь достаточно того, что человек написал о себе. */
export interface UserProfile {
  name?: string;
  /** Сжатый JPEG в dataURL — как фото в чате и «Местах». */
  avatar?: string | null;
  birthDate?: string | null; // 'YYYY-MM-DD'
  heightCm?: number | null;
  weightKg?: number | null;
}

export interface Settings {
  id: 'app';
  /** Группы, из которых вышли на ЭТОМ устройстве: id → время выхода.
   *  Device-local и не в конфиге синка, чтобы пережить его отключение. Синк
   *  по нему не заводит группу заново (lib/sync.ts, applyFamilyShare). */
  leftFamilies?: Record<string, string>;
  theme: 'dark' | 'light' | 'system';
  /** Язык интерфейса. undefined = как в системе (телефоны существующих
   *  пользователей русские — для них ничего не меняется). Device-local.
   *  Механика перевода — src/lib/i18n.ts. */
  language?: 'ru' | 'en';
  weekStart: 1; // понедельник
  lastBackupAt: string | null;
  schemaVersion: number;
  profile?: UserProfile;
  /** Пол — обязательный выбор при первом запуске (GenderGate). Определяет
   *  набор разделов: «Женские дни» существуют только в женском профиле.
   *  Отсутствие значения = выбор ещё не сделан, приложение закрыто гейтом.
   *  Меняется потом в профиле; данные скрытых разделов при смене не удаляются. */
  gender?: 'female' | 'male';
  /** Цель по тренировкам в неделю (раздел «Здоровье»). undefined = 3 —
   *  ритм «через день», с которого начал владелец. Device-local, как тема. */
  workoutWeeklyGoal?: number;
  /** С какой недели (понедельник) какая цель действовала: серия недель
   *  сверяет прошлые недели с тогдашней целью. Пишется на «−/+». */
  workoutGoalHistory?: { from: string; goal: number }[];
  /** Цвет отметки тренировки — значение из WORKOUT_COLORS (features/health/
   *  workouts.ts). undefined = зелёный. Device-local, как тема. */
  workoutColor?: string;
  /** Кнопки музыки на экране тренировки (Быстрые команды LHPrev/LHPlay/LHNext).
   *  undefined = выключено. Device-local. */
  workoutMusic?: boolean;
  /** Версия, список изменений которой человек уже видел. Отсутствует у тех,
   *  кто пользовался приложением до появления окна «что нового». */
  lastSeenVersion?: string;
  updatedAt: string;
  // Обучение: ISO-время завершения вводного тура. null/undefined — не пройден,
  // при первом запуске поверх приложения показывается OnboardingOverlay.
  onboardingDone?: string | null;
  // ISO-время, когда человек прошёл обязательный шаг «Приоритет разделов»
  // сразу после обучения (SectionsPriorityGate). null/undefined — шаг ещё не
  // пройден, гейт перекрывает приложение, пока он не нажмёт «Готово». Пропуска
  // нет: смысл шага — чтобы человек сразу вложился в приложение под себя.
  sectionsPriorityDone?: string | null;
  // Показанные контекстные подсказки (id из useHint) — каждая всплывает один
  // раз при первом использовании раздела и скрывается крестиком навсегда.
  seenHints?: string[];
  // Свёрнутые группы раздела «Задачи»: id проектов/подпроектов, '__none__'
  // (Без проекта), '__frozen__' (Заморожено). Device-local (settings не
  // синкается) — свёрнутость это предпочтение конкретного экрана. Раньше жило в
  // localStorage, но на iOS-PWA оно не переживало перезапуск и состояние слетало;
  // перенесено в IndexedDB, где надёжно хранится остальное UI-состояние.
  collapsedProjects?: string[];
  // Порядок списка «Заметок» (и внутри папок): 'date' — по изменению, новые
  // сверху; 'title' — по названию, А→Я. undefined = 'date'. Device-local, как
  // свёрнутость проектов: предпочтение экрана, а не данные.
  notesSort?: 'date' | 'title';
  // Положение плавающей кнопки «+» (Fab), если пользователь перетащил её под себя.
  // {x,y} — левый-верхний угол кнопки в px вьюпорта, кламп по границам при рендере.
  // null/undefined — дефолт (правый нижний угол над таб-баром). Device-local
  // (settings не синкается) — у каждого человека своё удобное место.
  fabPosition?: { x: number; y: number } | null;
  // Раскладка навигации «под себя»: разделы нижней панели (bottom, по порядку,
  // без якоря «Главной»), спрятанные (hidden) и порядок разделов внутри «Главной» (more).
  // Строки-id из lib/sections. undefined — раскладка по умолчанию. Device-local,
  // нормализуется через computeNavLayout (битый конфиг не ломает навигацию).
  navConfig?: { bottom: string[]; hidden: string[]; more?: string[] };
  // Плашки, убранные с экрана «Сегодня» удержанием (id из PLATES в
  // features/today/TodayPlate.tsx). Убирает только с экрана: раздел и записи
  // остаются. Device-local, как раскладка навигации.
  todayHidden?: string[];
  // Порядок блоков экрана, если человек переставил их удержанием: экран → id
  // блоков ('today' — BLOCKS в TodayPage.tsx, через orderBlocks; 'tasks' —
  // ['weather'], если погоду унесли в «Задачи»). Device-local, как todayHidden.
  blockOrder?: Record<string, string[]>;
  // ISO-время, когда пользователь закрыл одноразовое окно о смене имени/значка
  // (LifeHearth). Показывается только тем, кто уже пользовался приложением до
  // ребрендинга (onboardingDone стоит, а этот флаг ещё нет). Новым пользователям
  // проставляется вместе с onboardingDone — им переустановка не нужна.
  reinstallNoticeSeen?: string | null;
  // Звук нового сообщения чата при открытом приложении (lib/sounds.ts).
  // undefined = 'tritone'. Для закрытого приложения звук пуша — системный.
  messageSound?: 'tritone' | 'ding' | 'pop' | 'none';
  // Рингтон входящего звонка (lib/family/ringtone.ts). undefined = 'classic'.
  callSound?: 'classic' | 'soft' | 'bright';
  // Автоматическая резервная копия. 'cloud' — зашифрованный снапшот аккаунта
  // на сервер (нужна включённая синхронизация). undefined/'off' — выключено.
  autoBackup?: 'off' | 'cloud';
  autoBackupEvery?: 'daily' | 'weekly';
  lastCloudBackupAt?: string | null; // ISO последней успешной облачной копии
  // Когда автокопия отказалась перезаписывать облако: там лежит копия полнее
  // нашей или её не удалось прочитать. Не ошибка сети — осознанный отказ, и
  // человек должен о нём узнать, иначе автокопия молча не работает месяцами.
  cloudBackupBlocked?: string | null;
  /** ISO последней НЕУДАЧНОЙ попытки облачной копии. Нужен, чтобы после сбоя
   *  не повторять попытку каждые пять минут: каждая — это полный экспорт базы
   *  и скачивание прошлой копии, то есть батарея и трафик впустую. */
  cloudBackupFailedAt?: string | null;
  /** Когда человек подтвердил, что сохранил ключ восстановления (ISO).
   *
   *  Пустое значение — не мелочь, а состояние «данные в облаке есть, а вернуть
   *  их нечем»: ключ существует в одном экземпляре, на этом устройстве, и
   *  второй копии нет ни у кого. Отметки не было вовсе, поэтому приложение не
   *  могло ни напомнить, ни предупредить при отключении обмена — а экран, где
   *  ключ сохраняют, назывался «Код для другого устройства» и человеком с
   *  одним телефоном закрывался не читая.
   *
   *  Ставится только после того, как человек вставил сохранённое обратно и оно
   *  совпало: скачанный файл ещё не значит сохранённый — он мог уйти пустым,
   *  не туда или на тот самый телефон, который потом и потеряется. */
  recoveryKeySavedAt?: string | null;
  /** Аккаунт, чей ключ сохранён: после «Отключить → Включить» ключ новый, и
   *  прежняя отметка о нём ничего не говорит. Пусто — отметка прежней версии
   *  (читать через keySavedFor, lib/recoveryKey.ts). */
  recoveryKeySavedFor?: string;
  /** Аккаунт, от которого телефон отключили: его записи остались здесь, и чужой
   *  ключ смешал бы их со своими без вопроса (connectSync). */
  leftAccountId?: string;
  /** Когда человек нажал «Принимаю» в окне «Что уходит с телефона» (ISO).
   *  Пусто — всё внешнее выключено, локальное работает (lib/consent.ts).
   *  Согласие даёт человек на этом телефоне: settings не синхронизируется, а
   *  копия его не уносит и при восстановлении не трогает (db/backup.ts). */
  consentAt?: string | null;
  /** Когда окно согласия закрыли без «Принимаю». Само оно показывается один
   *  раз; дальше — только по попытке включить внешнее или из настроек. */
  consentAskedAt?: string | null;
  /** ISO последней НЕУДАЧНОЙ синхронизации. Фоновые ошибки нигде не всплывали:
   *  обмен мог не работать неделями, а в настройках стояла просто старая дата. */
  syncFailedAt?: string | null;
  /** Почему не удалась — человеческим языком. Одной даты мало: «не удалось»
   *  одинаково выглядит и когда нет сети, и когда сервер отказал в доступе, а
   *  чинится это по-разному. Без причины владелец видел только «данные не
   *  появляются» и не мог понять, на чьей стороне беда. */
  syncFailedReason?: string | null;
  /** Собирать ли временные задачи отдельной группой внутри проекта.
   *  undefined = да. Device-local, как и остальные настройки. */
  groupTemporary?: boolean;
  /** Отклик на касания: тактильный щелчок на iPhone, вибрация на Android,
   *  щелчок барабанов (lib/feedback.ts, PROTOCOL §6.4). undefined = да.
   *  Device-local. */
  tapFeedback?: boolean;
}

// === Семейный раздел (общие задачи + чат) ===
// Отдельное E2E-пространство: общий семейный ключ, шарится между ЛЮДЬМИ по QR.
// Источник истины — Durable Object на сервере (плотный seq), не личный D1-синк.

// Конфиг семьи (одна строка на группу). НЕ синкается, НЕ в бэкап (как
// SyncConfig — содержит ключ/токен). Первичный ключ id === familyId, поэтому
// у пользователя может быть несколько групп одновременно.
export interface FamilyConfig {
  id: string; // === familyId (первичный ключ строки)
  familyId: string;
  familyToken: string;
  familyKey: CryptoKey; // общий E2E-ключ семьи
  familyName: string;
  // Новое название, пока сервер его не подтвердил. Поле локальное: с чужим
  // familyName рядом (правила версия, не знающая поля) — уже не в счёт.
  unsentName?: string;
  selfMemberId: string; // стабильный uuid этого пользователя в семье
  lastSeq: number; // курсор: последний полученный seq из DO-комнаты
  lastReadSeq: number; // до какого seq Я прочитал чат (для бейджа непрочитанного)
  enabled: boolean;
  joinedAt: string;
  // Порядок групп в переключателе (перетаскивание в «Управлении группами»).
  // undefined — старые записи; сортируются в хвост по joinedAt.
  sortOrder?: number;
  // Штамп для репликации подключения между СВОИМИ устройствами через аккаунтный
  // E2E-синк (запись familyShare): ставится при создании/входе в группу.
  // Курсоры lastSeq/lastReadSeq не реплицируются — они на каждом устройстве свои.
  updatedAt?: string;
  // --- исключение участника и смена ключа ---
  // Номер текущей эпохи ключа. 0 (или отсутствует) — группа создана до
  // появления ротации: шифротекст без префикса эпохи, ключ один.
  keyEpoch?: number;
  // Все известные эпохи: номер → ключ. Нужен, чтобы после смены ключа
  // продолжать читать прежнюю переписку. Текущая эпоха дублируется здесь же,
  // familyKey остаётся быстрым доступом к ней.
  keyRing?: Record<string, CryptoKey>;
  // Личная пара участника (ECDH): по ней владелец адресно передаёт новый ключ
  // группы. Публичная часть уходит всем через канал 'member'.
  boxPub?: string;
  boxPriv?: string;
  // Когда сервер подтвердил, что эта пара — та, что закреплена за участником
  // (тикет выдан с привязкой). Едет синком: моё другое устройство, чья пара
  // разошлась с закреплённой (группа была на двух моих устройствах до
  // появления ключей, 26.07), перенимает подтверждённую — иначе сервер его не
  // пустит: соединений без подтверждённой личности больше нет (аудит 18.11).
  boxVerifiedAt?: string;
  // Секрет владельца группы. Есть ТОЛЬКО у того, кто группу создал: в
  // приглашение не попадает, между своими устройствами едет аккаунтным синком.
  // Сервер хранит его хеш и по нему пускает исключать участников.
  ownerSecret?: string;
  // Кто владелец. Закрепляется один раз при регистрации на сервере и больше не
  // меняется: по этому ключу проверяется, что конверт с новым ключом группы
  // прислал именно владелец, а не сервер и не другой участник.
  ownerMemberId?: string;
  // Кому последняя раздача ключа не досталась (имена; только у владельца).
  // Живёт здесь, а не в состоянии экрана: исключение уже состоялось, и
  // повтор должен пережить закрытую шторку и перезапуск приложения — иначе
  // оставшиеся сидели бы без нового ключа, а владелец об этом не знал.
  undeliveredKeys?: string[];
  // Этого участника исключили из группы. Локальные данные не стираем — прошлая
  // переписка остаётся читаемой, но соединение больше не поднимается.
  removedAt?: string;
  // Группу удалил владелец. Отличается от removedAt («исключили»): причина
  // уведомления другая, хотя поведение то же — переписка на устройстве
  // остаётся, но новые сообщения уже не придут никогда.
  groupDeletedAt?: string;
  // Сервер не признал это устройство участником: его пара ключей не та, что
  // закреплена (восстановлено из очень старой копии, а своего устройства с
  // верной парой нет). Тикета ему не будет — переподключаться незачем; выход —
  // новое приглашение (joinFamily) или подтверждённая пара синком (sync.ts).
  // Только это устройство: синком не едет.
  unverifiedAt?: string;
  // Чат заведён как личный («Новый личный чат» → «Пригласить по QR», или вход
  // по такому приглашению). Без пометки личный вид вычисляется только по
  // составу, а первая группа считается общей всегда — и личный чат человека,
  // у которого других групп нет, показывался бы «Группой» с общими задачами.
  // Третий вошедший по тому же приглашению всё равно делает чат общим.
  pair?: boolean;
}

// Участник семьи. Синкается через DO (канал 'member'). seq — серверный порядок.
export interface FamilyMember {
  id: string; // memberId (uuid)
  familyId: string; // к какой группе относится
  seq: number;
  displayName: string;
  color: string;
  joinedAt: string;
  leftAt: string | null;
  // Публичный ключ участника для адресных конвертов с новым ключом группы.
  // Едет через шифрованный канал 'member' — значит сервер его не подменит.
  // Пусто у тех, кто не обновился: таким новый ключ передать невозможно.
  boxPub?: string;
  // Когда участника исключили. Отличается от leftAt («ушёл сам»): исключённый
  // остаётся в списке зачёркнутым, чтобы прошлые сообщения было к кому отнести.
  removedAt?: string | null;
}

// Общая задача семьи. Можно ставить друг другу (assigneeId). Синк через DO ('task').
export interface FamilyTask {
  id: string;
  familyId: string; // к какой группе относится
  seq: number;
  title: string;
  notes: string;
  priority: Priority;
  dueDate: string | null; // 'YYYY-MM-DD'
  dueTime: string | null; // 'HH:mm', опционально
  remindBefore: number | null; // напомнить за N минут до срока; 0 = вовремя, null = выкл
  color: string | null; // свой цвет задачи (перебивает цвет исполнителя в списке)
  assigneeId: string | null; // кому поставлена
  createdBy: string; // кто поставил (memberId)
  completedAt: string | null;
  completedBy: string | null;
  sortOrder: number;
  deletedAt: string | null;
  // Отметку «выполнена» не удалось отправить (не было сети) — при переотправке
  // её нужно снова пометить для пуша, иначе она доедет молча и остальные не
  // узнают. Поле локальное, наружу не уходит: stripMeta его вырезает.
  pendingNotify?: 'done';
  // Что изменено здесь и ещё не подтверждено сервером: каким поле было у всех и
  // когда его правили. По этому сводится чужая правка того же дела (taskMerge).
  // own — мои же промежуточные значения с тех пор: любое могло дойти без ответа;
  // нет own — правка чужая, моя отправка её накрыла, и я её досылаю.
  // seq — номер версии, в которой поле было таким (was).
  // sent — правка уходила в сокет: могла и дойти, и пропасть.
  // Поле локальное, наружу не уходит: stripMeta его вырезает.
  unsent?: Partial<Record<string, { was: unknown; seq: number; own?: unknown[]; at: string; sent?: boolean }>>;
  // Удалил этот телефон: если дело вернёт чужая правка, сказать об этом ему, а
  // не всем. Поле локальное, наружу не уходит: stripMeta его вырезает.
  deletedHere?: true;
}

// Типизированное системное событие чата: смысл (kind + params) вместо готовой
// строки, чтобы каждый участник видел его на своём языке. Новые kind
// добавляются свободно: клиент, не знающий kind, показывает text.
export type FamilySystemEvent =
  // «{name} присоединился»; без name («имя не заполнено») подпись-заглушка
  // тоже локализуется у зрителя, а не запекается языком отправителя.
  | { kind: 'join'; name?: string }
  | { kind: 'rename'; name: string } // новое название группы
  | { kind: 'call'; sec: number } // состоявшийся аудиозвонок, длительность в секундах
  | { kind: 'callMissed' }; // пропущенный аудиозвонок

// Сообщение чата. append-only, дедуп по clientMsgId; порядок по серверному seq.
export interface FamilyMessage {
  clientMsgId: string; // uuid, первичный ключ
  familyId: string; // к какой группе относится
  seq: number | null; // null пока сервер не присвоил
  /** Версия правленого сообщения (seq правки на сервере). seq у него остаётся
   *  прежним — это место в ленте и в счёте непрочитанного. */
  verSeq?: number | null;
  senderMemberId: string;
  createdAt: string;
  text: string;
  image?: string | null; // сжатый JPEG dataURL (если это сообщение-картинка)
  audio?: string | null; // аудио dataURL (голосовое сообщение)
  audioDur?: number; // длительность голосового, сек
  system?: boolean; // системное сообщение («X присоединился») — без пузыря
  /** Типизированное системное событие: локализуется у зрителя по kind+params.
   *  text при этом заполнен строкой на языке отправителя — fallback для
   *  старых клиентов (их applyBatch отбрасывает незнакомые поля payload),
   *  для старой истории и для kind, которых этот клиент ещё не знает. */
  sys?: FamilySystemEvent | null;
  // Ответ: сниппет оригинала внутри payload (E2E). Тап по цитате скроллит к id.
  replyTo?: { id: string; name: string; text: string } | null;
  // Сообщение-реакция: не рендерится пузырём, агрегируется по targetId.
  // Последняя реакция участника на target побеждает; emoji '' — снятие.
  reaction?: { targetId: string; emoji: string } | null;
  editedAt?: string | null; // метка «изменено»
  status: 'pending' | 'sent' | 'acked'; // локальное состояние доставки (мимо синка)
  deletedAt: string | null;
  /** Сообщение-файл (манифест): описание без содержимого. Содержимое едет
   *  отдельными сообщениями-чанками и собирается по fileId. */
  file?: { fileId: string; name: string; mime: string; size: number; chunksTotal: number } | null;
  /** Собранный (или исходный у отправителя) файл целиком, dataURL. Есть только
   *  локально после сборки всех чанков; в payload манифеста НЕ входит. */
  fileData?: string | null;
  /** Кусок файла. Такие сообщения не рендерятся пузырём вовсе. */
  fileChunk?: { fileId: string; idx: number; total: number; data: string } | null;
}

// === Напоминания — закреплённые подсказки по темам (сворачиваемые разделы) ===
// Раздел (напр. «Работа») с набором напоминаний; раскрывается по ситуации.
export interface ReminderSection extends BaseEntity {
  title: string;
  collapsed: boolean;
  sortOrder: number;
}
export interface ReminderItem extends BaseEntity {
  sectionId: string;
  text: string; // может быть многострочным
  sortOrder: number;
}

// ── Раздел ИИ: чат с языковой моделью через свой Worker-прокси ──────────
//
// llmChats/llmMessages СОЗНАТЕЛЬНО не входят ни в SYNCED_TABLES, ни в TABLES
// бэкапа. Причины: pull молча пропускает записи неизвестной таблицы, поэтому
// устройство со старой сборкой навсегда потеряло бы часть переписки; push
// делает полный скан таблиц, а история чата — самая крупная из них; плюс
// раздувание облачного снапшота. Страховка от потери — экспорт диалога.
// Синхронизацию включаем отдельным шагом, когда фича приживётся.

export interface LlmChat extends BaseEntity {
  title: string; // авто-заголовок из первого вопроса, редактируемый
  model: string; // id модели, которой отвечаем в этом чате
  systemPrompt: string; // '' — без системного промпта
  lastMessageAt: string | null; // для сортировки списка чатов
  // Доступ модели к данным приложения (этап 3). undefined — ВЫКЛЮЧЕН (решение
  // 25.09, задача 33): прочитанное уходит провайдеру открытым текстом, включает
  // человек. Читать только как `=== true`.
  dataTools?: boolean;
  // Первые слова последнего сообщения — превью в списке чатов. Денормализация:
  // тянуть последнее сообщение каждого чата запросом — это N обращений на
  // открытие списка ради одной строки текста.
  lastMessageText?: string;
}

export type LlmRole = 'user' | 'assistant';

/** Статус ответа. 'streaming' появится вместе со стримингом (этап 2). */
export type LlmStatus = 'done' | 'error';

export interface LlmMessage extends BaseEntity {
  chatId: string;
  role: LlmRole;
  content: string;
  model: string | null; // чем отвечено (у сообщений пользователя null)
  tokensIn: number | null;
  tokensOut: number | null;
  // Стоимость считаем на клиенте от usage и прайса модели. Храним снимок в
  // рублях: прайс со временем меняется, а «сколько это стоило» — факт.
  costRub: number | null;
  status: LlmStatus;
  error: string | null;
  // Причина остановки провайдера: 'length' — ответ упёрся в max_tokens и
  // обрезан, 'content_filter' — модель отклонила запрос (§4.5-4.6 плана).
  // Поле не индексируется — старые записи без него читаются как undefined.
  finishReason?: string | null;
  // След вызовов инструментов (этап 3): что модель читала и сколько нашла.
  // Машинные имена — подпись локализуется при показе, а не при записи.
  toolTrace?: { tool: string; count: number }[] | null;
  // Что ассистент изменил в данных за этот ответ (запись, а не чтение) —
  // карточка «Сделано · Отменить» под ответом. Поле с 20.11.2026, не
  // индексируется: у старых сообщений его нет.
  actions?: AiAction[] | null;
}

/** Вид записи, которую трогал ассистент. Таблица выводится из вида, подпись
 *  рендерится на языке зрителя — храним машинно. */
export type AiActionKind =
  | 'task'
  | 'project'
  | 'note'
  | 'habit'
  | 'goal'
  | 'workout'
  | 'template'
  | 'expense'
  | 'income'
  | 'savings'
  | 'deposit';

/** Одно изменение данных ассистентом. */
export interface AiAction {
  op: 'create' | 'update' | 'complete' | 'delete';
  kind: AiActionKind;
  /** Затронутые записи; у тренировки из нескольких видов — несколько. */
  ids: string[];
  /** Название записи для подписи — то, что человек узнает. */
  title: string;
  /** done — сделано; undone — отменено человеком; pending — удаление ждёт
   *  кнопки (решение Влада 20.11: удаляет ассистент только после неё). */
  state: 'done' | 'undone' | 'pending';
  /** Прежние значения изменённых полей — для отмены правки. */
  before?: Record<string, unknown>;
  /** Когда изменение записано: правка записи позже — работа человека, отмена
   *  её спрашивает. */
  at?: string;
  /** Виды, заведённые этим изменением в справочнике упражнений: отмена
   *  убирает и их. */
  defIds?: string[];
}

// Конфиг E2E-синхронизации. НЕ синкается и НЕ входит в бэкап (содержит ключ
// и токен). key — extractable CryptoKey: нужно для повторного показа QR при
// подключении ещё одного устройства и резервного сохранения ключа.
export interface SyncConfig {
  id: 'config';
  accountId: string;
  authToken: string;
  key: CryptoKey;
  enabled: boolean;
  // Курсор приёма: порядковый номер последней полученной записи — номер
  // ставит СЕРВЕР в момент прихода, часы устройств тут ни при чём. Нет поля
  // (конфиг старше этой правки) — читаем с нуля, один раз. См. lib/sync.ts.
  lastPullSeq?: number;
  // Курсор приёма версии, которая знает непрозрачные таблицы (*2, задача 35).
  // Читаем с min(lastPullSeq, opaquePullSeq): бандл 1.40 во второй вкладке
  // двигает lastPullSeq, пропуская *2 как незнакомые, — этот отрезок новая
  // версия перечитает. Нет поля — с нуля, один раз.
  opaquePullSeq?: number;
  // История metrics и metricLogs один раз переотправлена под *2 с
  // выравниванием длины (задача 35).
  healthResent?: boolean;
  // Прежний курсор приёма по времени правки. Больше не используется: запись,
  // пришедшая на сервер позже более свежей, по нему терялась навсегда.
  // Поле остаётся, чтобы старые конфиги читались как есть.
  lastPullAt: string;
  // Набор таблиц, который знала версия приложения, двигавшая курсор. Нужен
  // ровно для одного: заметить, что после обновления мы умеем больше, чем
  // умели, — и переспросить сервер с нуля. См. lib/sync.ts.
  knownTables?: string[];
  // Случайное имя этого устройства для сервера. Не секрет: только чтобы сервер
  // не отдавал устройству его же записи и не будил его же сокет. Ставится при
  // первом обмене, если ещё нет.
  deviceId?: string;
  lastPushAt: string; // ISO-курсор: последний отправленный updatedAt
  // Каким lastPushAt был до «Перечитать всё заново»: курсор сброшен, но что из
  // своего сервер уже видел, помнить надо — чужое «Удалить навсегда» не должно
  // стереть неотправленное.
  sentTo?: string;
  // Записи, которые сервер не принимает: они больше, чем помещается в его
  // строку (сейчас так бывает у задачи или заметки со снимками внутри). Курсор
  // отправки их прошёл, поэтому помним поимённо; at — updatedAt непринятой.
  oversized?: { table: string; id: string; at: string }[];
  // Пустые строки на месте удалённого навсегда: время у них — от удалённой
  // версии, в окно отправки они не попадают, поэтому едут поимённо. at — их
  // updatedAt. Прежняя версия поле хранит, но не читает.
  resend?: { table: string; id: string; at: string }[];
  // Удалённая навсегда запись ожила, а её файлы здесь уже стёрты: в начале
  // следующего круга прочитать историю сервера заново. Ставится одной
  // транзакцией с ожившей записью, снимается вместе со сбросом курсоров.
  reread?: boolean;
  lastSyncedAt: string; // ISO времени последнего успешного синка ('' — ни разу)
}
