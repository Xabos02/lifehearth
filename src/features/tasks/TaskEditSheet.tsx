import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
} from 'react';
import { useNavigate } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  GFaBell,
  GFaCalendar,
  GFaCheck,
  GFaChevronDown,
  GFaChevronRight,
  GFaCircleXmarkSolid,
  GFaClock,
  GFaCopy,
  GFaFlag,
  GFaFolder,
  GFaHourglass,
  GFaImage,
  GFaListOl,
  GFaPaperclip,
  GFaPlus,
  GFaRepeat,
  GFaSliders,
  GFaTrashCan,
  GFaXmark,
} from '../../components/ui/glyphs';
import type { LucideIcon } from 'lucide-react';
import { db } from '../../db/db';
import { alive, create, remove, restore, uid, update } from '../../db/repo';
import type { ChecklistItem, Priority, Project, Recurrence, Task } from '../../db/types';
import { MAX_DEPTH } from './dragTuning';
import { Sheet } from '../../components/ui/Sheet';
import { PhotoViewer } from '../../components/ui/PhotoViewer';
import { Button } from '../../components/ui/Button';
import { Field, Input, Select } from '../../components/ui/Input';
import { Hint } from '../../components/ui/Hint';
import { useToast } from '../../components/ui/toastContext';
import { Chip } from '../../components/ui/Chip';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Switch } from '../../components/ui/Switch';
import { TaskCheck } from '../../components/ui/Checkbox';
import { ColorSwatches } from '../../components/ui/ColorSwatches';
import { MicButton } from '../../components/ui/MicButton';
import { addDaysKey, formatDueDate, formatRu, todayKey, WEEKDAY_LABELS } from '../../lib/dates';
import { describeRecurrence } from '../../lib/recurrence';
import { PRESET_COLORS, toneFill } from '../../lib/colors';
import { ALLDAY_REMIND_TIME, cancelReminder, scheduleReminder } from '../../lib/push';
import { compressImage } from '../../lib/image';
import { syncTaskPhotos } from '../../lib/taskPhotos';
import { MAX_FILE_BYTES, formatFileSize, groupTaskAttachments, planTaskFileChunks } from '../../lib/taskFiles';
import { NoteAttachments } from '../notes/NoteAttachments';
import { HIT_SLOP_44, HIT_SLOP_44_POSITIONED } from '../../components/ui/hitSlop';
import { formatDuration } from '../../lib/duration';
import { addMinutesToTime, withMove } from '../../lib/taskDates';
import { splitNoteLink, withNoteLink } from '../../lib/noteLink';
import { SECTION_BY_ID } from '../../lib/sections';
import { t } from '../../lib/i18n';
import { useAutoCapitalizeTextarea } from '../../lib/useAutoCapitalizeTextarea';
import { usePomodoroActions } from '../focus/pomodoro';
import { ICON } from '../../components/ui/icons';
import { isSleeping, newSortOrder, newTaskSortOrder, remindAgain, scheduleNext, toggleTask } from './taskActions';
import { confirmAction } from '../../components/ui/confirmStore';
import { useUnsaved } from '../../components/ui/unsaved';
import { Haptic } from '../../components/ui/Haptic';

const NotesIcon = SECTION_BY_ID.get('notes')!.icon;

type RecType = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'manual';
type PriorityStr = '0' | '1' | '2' | '3';

// Облик Abacus, макет 03 (решение Влада 20.11.2026): форма — ряды, как в
// настройках iPhone. Подпись слева, значение справа, тап открывает выбор.
//
// Группа рядов: подложка surface-2, тонкая рамка, разделители. Радиус макета
// 14px — ближе всего ступень карточки 16 (и концентрично треку приоритета 12).
const GROUP = 'divide-y divide-lh-border rounded-lh-card border border-lh-border bg-lh-surface-2';
// Ряд 52px, значок в колонке 20px — по макету.
const ROW = 'flex min-h-13 w-full items-center gap-3 px-3.5 text-left';
// Невидимый нативный выбор поверх ряда: тап по ряду открывает системный список
// (колесо iOS). Своё колесо писать незачем, а подпись и значение рисует ряд.
const OVERLAY_SELECT = 'absolute inset-0 size-full cursor-pointer opacity-0';
// Сам выбор невидим — фокус с клавиатуры показывает ряд.
const FOCUS_RING = 'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-lh-accent-border';
// Поле внутри группы — на холсте, как трек приоритета в макете: на той же
// подложке, что и группа, его выдавала бы одна тонкая рамка.
const ON_CANVAS = 'bg-lh-canvas!';
// «Фото» и «Файл» под текстом задачи: ряд той же высоты и подложки, что группы.
const ATTACH =
  'flex min-h-13 items-center justify-center gap-2.5 rounded-lh-card border border-lh-border bg-lh-surface-2 text-sm font-medium text-lh-accent active:opacity-60';
// Название и заметки — текст без рамки поверх шторки (макет 03).
const BARE =
  'min-w-0 flex-1 resize-none overflow-hidden bg-transparent p-0 text-lh-text-primary placeholder:text-lh-text-secondary outline-none';
// Пункт «+ Новый проект» в списке проектов — действие, а не значение.
const NEW_PROJECT = '__new__';

const PRIORITY_OPTIONS: { value: PriorityStr; label: string }[] = [
  { value: '0', label: 'Нет' },
  { value: '1', label: 'Низкий' },
  { value: '2', label: 'Средний' },
  { value: '3', label: 'Высокий' },
];

const REC_OPTIONS: { value: RecType; label: string }[] = [
  { value: 'none', label: 'Нет' },
  { value: 'daily', label: 'День' },
  { value: 'weekly', label: 'Неделя' },
  { value: 'monthly', label: 'Месяц' },
  { value: 'yearly', label: 'Год' },
  { value: 'manual', label: 'Вручную' },
];

const REC_INTERVAL_LABELS: Record<Exclude<RecType, 'none' | 'manual'>, string> = {
  daily: 'Интервал (дней)',
  weekly: 'Интервал (недель)',
  monthly: 'Интервал (месяцев)',
  yearly: 'Интервал (лет)',
};

// Длительность — от 5 минут до 24 часов (мелкий шаг в начале, крупный дальше).
const DURATION_PRESETS = [
  5, 10, 15, 20, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480, 600, 720, 900, 1080, 1440,
];
// Напоминание — за сколько до начала. Дни нужны не для красоты: подготовиться
// к чему-то за пару суток нельзя, если самый дальний вариант — двадцать четыре
// часа. Ровно этого не хватало владельцу.
const REMIND_PRESETS = [5, 10, 15, 30, 45, 60, 120, 180, 360, 720, 1440, 2880, 4320, 10080];
// У задачи без времени («завтра сдать отчёт») минуты и часы бессмысленны: «за
// 15 минут» до чего? Остаются дни, и приходит напоминание утром.
const REMIND_PRESETS_ALLDAY = [1440, 2880, 4320, 10080];

/** Подпись варианта напоминания. Дни словами: «за 24 ч» вместо «за день» —
 *  это подпись для машины, человек так о сроках не думает. */
function formatRemind(min: number): string {
  if (min === 10080) return t('неделю');
  if (min === 4320) return t('3 дня');
  if (min === 2880) return t('2 дня');
  if (min === 1440) return t('1 день');
  return formatDuration(min);
}

type TaskEditProps = {
  onClose: () => void;
  /** Создана новая задача (не правка) — родитель может прокрутить к ней. */
  onCreated?: (id: string) => void;
  task?: Task | null;
  defaults?: { projectId?: string | null; goalId?: string | null; dueDate?: string | null };
};

/** Шит создания/редактирования задачи. task=null → создание с defaults. */
// Потолок суммарного веса снимков одной задачи (в символах dataURL).
//
// Снимки лежат в строке задачи, а строку целиком забирает синхронизация: на
// сервере шифротекст ложится в колонку с лимитом 2 МБ. Задача тяжелее этого не
// уедет на второе устройство никогда. Держим с запасом на шифрование и на
// остальные поля задачи.
const PHOTOS_MAX_CHARS = 1_200_000;

/** Теги из набранного: «#работа, дом» → «работа», «дом». Решётку набирают по
 *  привычке — в базе её нет; повтор уже стоящего тега не добавляется. */
function addTags(list: string[], text: string): string[] {
  const out = [...list];
  for (const raw of text.split(',')) {
    const tag = raw.trim().replace(/^#+/, '').trim();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/** Ряд группы: значок, подпись слева, значение справа (макет 03). Значение —
 *  выбранное, поэтому переносится, а не режется (PROTOCOL §2.3). */
function RowBody({
  icon: Icon,
  size = ICON.action,
  label,
  value,
  accent = false,
}: {
  icon: LucideIcon;
  size?: number;
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <>
      <span className="flex w-5 shrink-0 justify-center text-lh-text-secondary">
        <Icon size={size} />
      </span>
      <span className="shrink-0 text-sm">{label}</span>
      <span
        className={`ml-auto min-w-0 py-2 text-right text-sm break-words tabular-nums ${accent ? 'text-lh-accent' : 'text-lh-text-secondary'}`}
      >
        {value}
      </span>
    </>
  );
}

export function TaskEditSheet({ open, ...rest }: TaskEditProps & { open: boolean }) {
  // Форма монтируется заново на каждое открытие: состояние инициализируется
  // из props, поэтому сброс через эффект не нужен.
  if (!open) return null;
  return <TaskEditForm {...rest} />;
}

function TaskEditForm({ onClose, onCreated, task, defaults }: TaskEditProps) {
  const projectsRaw = useLiveQuery(
    async () =>
      alive(await db.projects.toArray())
        .filter((p) => !p.archivedAt)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [],
  );
  // Стабильная ссылка для useMemo ниже: «?? []» на каждый рендер давал бы
  // новую идентичность и пересчёт orderedProjects впустую.
  const projects = useMemo(() => projectsRaw ?? [], [projectsRaw]);
  const goals =
    useLiveQuery(
      async () => alive(await db.goals.toArray()).filter((g) => g.status === 'active'),
      [],
    ) ?? [];

  const toast = useToast();
  const navigate = useNavigate();
  // Без тикающего времени: форме нужен только запуск фокуса по задаче, а подписка на
  // время перерисовывала бы форму дважды в секунду весь сеанс.
  const pomodoro = usePomodoroActions();
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  // Заглавная в начале строки и после «2. » — как в заметках. Клавиатура iOS
  // сама этого не делает: она смотрит на пунктуацию, а в списке точек нет.
  useAutoCapitalizeTextarea(titleRef);
  useAutoCapitalizeTextarea(notesRef);

  const handleFocus = () => {
    if (!task) return;
    pomodoro.start(task.id, title.trim() || task.title);
    onClose();
    navigate('/more/focus');
  };

  const rec = task?.recurrence;
  const [title, setTitle] = useState(task?.title ?? '');
  // Ссылка на заметку, из которой вышло дело, лежит в его заметках строкой
  // (lib/noteLink). В поле её нет: адрес человеку ни к чему, вместо него — ряд.
  const [{ text: ownNotes, link: savedLink }] = useState(() => splitNoteLink(task?.notes ?? ''));
  const [notes, setNotes] = useState(ownNotes);
  const [fromNote, setFromNote] = useState(savedLink);
  // undefined — ещё читаем, null — на этом устройстве такой заметки нет.
  const source = useLiveQuery(async () => fromNote && ((await db.notes.get(fromNote.id)) ?? null), [fromNote]);
  const [tags, setTags] = useState<string[]>(task ? [...task.tags] : []);
  // Набираемый тег: null — поле свёрнуто в «+ тег».
  const [tagDraft, setTagDraft] = useState<string | null>(null);
  // Отметка выполнения в шапке формы (только у существующей задачи).
  const [done, setDone] = useState(Boolean(task?.completedAt));
  // Какое из двух полей текста в фокусе — у него справа появляется кнопка.
  const [focused, setFocused] = useState<'title' | 'notes' | null>(null);
  // Поле, у которого стоит микрофон: последнее, где был фокус (в покое —
  // название). Одно на двоих: два микрофона друг под другом налезают зонами
  // касания. С фокусом не пропадает — окно согласия на диктовку снимает фокус
  // и иначе уносило бы кнопку «Остановить» посреди записи.
  const [micField, setMicField] = useState<'title' | 'notes'>('title');
  // Раскрытый составной ряд «Когда»: время и длительность или повторение.
  const [expanded, setExpanded] = useState<'time' | 'repeat' | null>(null);
  // Ряд «Ещё»: временная, копирование.
  const [more, setMore] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(
    task ? task.projectId : (defaults?.projectId ?? null),
  );
  const [goalId, setGoalId] = useState<string | null>(
    task ? task.goalId : (defaults?.goalId ?? null),
  );
  const [priority, setPriority] = useState<Priority>(task?.priority ?? 0);
  const [temporary, setTemporary] = useState(Boolean(task?.temporary));
  const [dueDate, setDueDate] = useState<string | null>(
    task ? task.dueDate : (defaults?.dueDate ?? null),
  );
  // Начало окна для срока-периода («с 10 по 25»). null — обычный срок.
  const [startDate, setStartDate] = useState<string | null>(task?.startDate ?? null);
  const [dueTime, setDueTime] = useState<string | null>(task?.dueTime ?? null);
  const [duration, setDuration] = useState<number | null>(task?.duration ?? null);
  const [remindBefore, setRemindBefore] = useState<number | null>(task?.remindBefore ?? null);
  const [recType, setRecType] = useState<RecType>(rec?.type ?? 'none');
  const [recInterval, setRecInterval] = useState(String(rec && 'interval' in rec ? rec.interval : 1));
  const [recWeekdays, setRecWeekdays] = useState<number[]>(
    rec?.type === 'weekly' ? [...rec.weekdays] : [],
  );
  const dayFromDue = dueDate ? parseInt(dueDate.split('-')[2], 10) : 1;
  const [recDayOfMonth, setRecDayOfMonth] = useState(
    String(rec?.type === 'monthly' ? rec.dayOfMonth : dayFromDue),
  );
  const [checklist, setChecklist] = useState<ChecklistItem[]>(
    task ? task.checklist.map((i) => ({ ...i })) : [],
  );
  const [newItem, setNewItem] = useState('');
  const [photos, setPhotos] = useState<string[]>(task?.photos ? [...task.photos] : []);
  // Номер фото, открытого на весь экран (null — закрыто).
  const [viewerAt, setViewerAt] = useState<number | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Файлы любого формата — чанками в taskFiles (lib/taskFiles). Прикреплённые
  // в этой форме копятся здесь и записываются при сохранении, вместе с
  // фотографиями; уже записанные читаются живым запросом ниже.
  const [pendingFiles, setPendingFiles] = useState<
    { name: string; mime: string; size: number; dataUrl: string }[]
  >([]);
  const savedFiles = useLiveQuery(
    async () => (task ? groupTaskAttachments(await db.taskFiles.where('taskId').equals(task.id).toArray()) : []),
    [task?.id],
  ) ?? [];

  // Проекты в порядке иерархии: верхний уровень, под ним дети с отступом, под
  // ними внуки. Обход рекурсивный: когда папки стали трёхуровневыми, форма
  // задачи осталась двухуровневой — задача из папки третьего уровня
  // показывала «Без проекта», и перенести в такую папку через форму было
  // нельзя.
  const orderedProjects = useMemo(() => {
    const ids = new Set(projects.map((p) => p.id));
    const byParent = new Map<string | null, Project[]>();
    for (const p of projects) {
      const key = p.parentId && ids.has(p.parentId) ? p.parentId : null;
      byParent.set(key, [...(byParent.get(key) ?? []), p]);
    }
    const out: { p: Project; depth: number }[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const p of byParent.get(parent) ?? []) {
        out.push({ p, depth });
        if (depth < MAX_DEPTH - 1) walk(p.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [projects]);

  // Инлайн-создание проекта прямо из шита задачи (#1).
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectColor, setNewProjectColor] = useState(PRESET_COLORS[0]);
  const [newProjectEmoji, setNewProjectEmoji] = useState('📁');


  // Авто-подгон высоты поля названия под содержимое (#7). Реагирует на
  // программные изменения title (mic/инициализация) и на открытие шита.
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  // Авто-подгон высоты поля заметок — поле растёт за текстом (без внутреннего
  // скролла), а лента шита держит курсор в зоне видимости: текст больше не
  // уходит в невидимый край, и при создании, и при просмотре виден целиком.
  useEffect(() => {
    const el = notesRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [notes]);

  // При переключении на monthly или смене dueDate подставляем день месяца из
  // срока, чтобы «10-е число» не превращалось в «1-е» из-за дефолта.
  // Для уже существующей monthly-задачи не затираем сохранённый dayOfMonth.
  useEffect(() => {
    if (recType !== 'monthly') return;
    if (rec?.type === 'monthly') return;
    const day = dueDate ? parseInt(dueDate.split('-')[2], 10) : 1;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- подстановка дня месяца из срока при переключении на monthly
    setRecDayOfMonth(String(day));
  }, [recType, dueDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const buildRecurrence = (): Recurrence | null => {
    const interval = Math.max(1, parseInt(recInterval, 10) || 1);
    switch (recType) {
      case 'none':
        return null;
      case 'daily':
        return { type: 'daily', interval };
      case 'weekly':
        return { type: 'weekly', interval, weekdays: [...recWeekdays].sort((a, b) => a - b) };
      case 'monthly':
        return {
          type: 'monthly',
          interval,
          dayOfMonth: Math.min(31, Math.max(1, parseInt(recDayOfMonth, 10) || 1)),
        };
      case 'yearly':
        return { type: 'yearly', interval };
      case 'manual':
        return { type: 'manual' };
    }
  };

  const savingRef = useRef(false);
  // Запись формы в базу. withReminder — ставить ли пуш-напоминание:
  // выполненной задаче он не нужен, а при отметке из шапки его снимает
  // toggleTask, и два неожидаемых запроса «поставить» и «снять» могли бы
  // прийти не по порядку.
  const persist = async (withReminder: boolean): Promise<string> => {
    // Перепутанные концы периода не ошибка, а лишний вопрос — меняем местами.
    const range =
      dueDate && startDate
        ? startDate <= dueDate
          ? { startDate, dueDate }
          : { startDate: dueDate, dueDate: startDate }
        : { startDate: null, dueDate };
    // Пункт, набранный в поле чеклиста без Enter, — тоже пункт: на телефоне
    // «Сохранить» жмут чаще, чем Return, и текст молча пропадал.
    const pending = newItem.trim();
    const fullChecklist = pending ? [...checklist, { id: uid(), text: pending, done: false }] : checklist;
    // Напоминание в минутах/часах без времени задачи не имеет смысла —
    // после «Убрать» у времени оно оставалось в базе (пуш приходил в
    // 08:30), а форма показывала «Выкл».
    const remind =
      remindBefore != null && !dueTime && !REMIND_PRESETS_ALLDAY.includes(remindBefore) ? null : remindBefore;
    const data = {
      title: title.trim(),
      // Не правили — пишем как было: на прежней версии могли дописать и после ссылки.
      notes: notes === ownNotes && fromNote === savedLink ? (task?.notes ?? '').trim() : withNoteLink(notes.trim(), fromNote),
      projectId,
      goalId,
      priority,
      temporary,
      dueDate: range.dueDate,
      startDate: range.startDate,
      dueTime: dueDate ? dueTime : null,
      duration: dueDate ? duration : null,
      remindBefore: dueDate ? remind : null,
      checklist: fullChecklist,
      photos,
      recurrence: buildRecurrence(),
      // Тег, набранный без Enter, — тоже тег (как пункт чеклиста выше).
      tags: tagDraft ? addTags(tags, tagDraft) : tags,
    };
    let savedId: string;
    if (task) {
      // Отметку могли поставить прямо в форме — берём строку из базы, а не
      // снимок, с которым форма открылась.
      const current = (await db.tasks.get(task.id)) ?? task;
      // Высокий приоритет выбрали только что — задача встаёт наверх списка.
      const changes =
        priority === 3 && task.priority !== 3 ? { ...data, sortOrder: newSortOrder() } : data;
      await update(db.tasks, task.id, withMove(current, changes));
      savedId = task.id;
      // Спящую ручную задачу перевели на расписание: она уже сделана —
      // следующий круг заводим сразу, как сделала бы отметка. Копия берёт
      // и поднятое место: иначе наверх встала бы выполненная, а не она.
      const rec = data.recurrence;
      if (isSleeping(current) && rec && rec.type !== 'manual') await scheduleNext({ ...current, ...changes }, rec);
    } else {
      const created = await create(db.tasks, {
        ...data,
        completedAt: null,
        sortOrder: await newTaskSortOrder(projectId, priority, temporary),
      });
      savedId = created.id;
    }
    // Снимки раскладываем кусками в свою таблицу — параллельно тому, что они
    // остались в строке задачи. Пока второе устройство может быть на старой
    // версии, поле photos убирать нельзя: применяя такую задачу, оно затёрло
    // бы ею свои фотографии. Строку эта запись не трогает.
    void syncTaskPhotos(savedId, photos);
    // Каждый файл — одной транзакцией: место, кончившееся на середине,
    // оставляло в задаче обрывок, который не открыть (как было в «Заметках»).
    try {
      for (const f of pendingFiles) {
        const chunks = planTaskFileChunks(savedId, uid(), { name: f.name, mime: f.mime, size: f.size }, f.dataUrl);
        await db.transaction('rw', db.taskFiles, async () => {
          for (const chunk of chunks) await create(db.taskFiles, chunk);
        });
      }
    } catch {
      toast(t('Не удалось сохранить файл: похоже, на устройстве кончилось место.'));
    }
    // Поставить/обновить пуш-напоминание (внутри само снимет, если срок/время убраны).
    if (withReminder)
      void scheduleReminder({
        id: savedId,
        title: data.title,
        dueDate: range.dueDate,
        dueTime: data.dueTime,
        remindBefore: data.remindBefore,
      });
    return savedId;
  };

  const handleSave = async () => {
    if (savingRef.current) return; // защита от дабл-тапа: не плодим дубликаты
    savingRef.current = true;
    try {
      // Задачу могли отметить или удалить, пока форма открыта (в списке, на другом
      // устройстве), — такой напоминание не ставим. И замороженной: разморозят — встанет.
      const current = task ? await db.tasks.get(task.id) : undefined;
      const savedId = await persist(!current?.completedAt && !current?.deletedAt && !current?.frozenAt);
      onClose();
      if (!task) onCreated?.(savedId);
    } finally {
      savingRef.current = false;
    }
  };

  const handleDelete = async () => {
    if (!task) return;
    const gone = cancelReminder(task.id, task.remindBefore != null);
    await remove(db.tasks, task.id);
    onClose();
    toast(t('Задача удалена'), { action: { label: t('Вернуть'), onClick: () => void restore(db.tasks, task.id).then(() => remindAgain(task.id, gone)) } });
  };

  const handleCreateProject = async () => {
    const name = newProjectName.trim();
    if (!name) return;
    const project = await create(db.projects, {
      name,
      color: newProjectColor,
      emoji: newProjectEmoji.trim() || '📁',
      sortOrder: newSortOrder(),
      archivedAt: null,
    });
    setProjectId(project.id);
    setShowNewProject(false);
    setNewProjectName('');
    setNewProjectColor(PRESET_COLORS[0]);
    setNewProjectEmoji('📁');
  };

  const addChecklistItem = () => {
    const text = newItem.trim();
    if (!text) return;
    setChecklist((items) => [...items, { id: uid(), text, done: false }]);
    setNewItem('');
  };

  // Добавление фото: сжимаем в JPEG dataURL (как в «Местах»/чате), чтобы не
  // раздувать IndexedDB и полезную нагрузку синка.
  /** Файл — вложение задачи. Предел тот же, что у заметок и чата: 8 МиБ. */
  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_BYTES) {
        toast(t('Файл больше {size} — выберите поменьше', { size: formatFileSize(MAX_FILE_BYTES) }));
        continue;
      }
      const dataUrl = await new Promise<string>((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(String(fr.result));
        fr.onerror = () => rej(new Error('read'));
        fr.readAsDataURL(file);
      }).catch(() => null);
      if (dataUrl === null) {
        toast(t('Не удалось прочитать файл. Попробуйте другой'));
        continue;
      }
      setPendingFiles((prev) => [...prev, { name: file.name || t('файл'), mime: file.type, size: file.size, dataUrl }]);
    }
  };

  /** Удалить записанное вложение: мягко, каждый чанк — синк разнесёт. */
  const deleteSavedFile = async (fileId: string) => {
    if (!(await confirmAction(t('Удалить файл из задачи?')))) return;
    const rows = await db.taskFiles.where('fileId').equals(fileId).toArray();
    for (const r of rows) await remove(db.taskFiles, r.id);
  };

  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    const added: string[] = [];
    // Считаем суммарный вес прямо здесь: снимки лежат в строке самой задачи, а
    // строку целиком забирает синхронизация. Перерасти лимит сервера — значит
    // получить задачу, которая не уедет на второе устройство никогда. Лучше
    // сказать об этом сразу, чем сохранить и молчать.
    let weight = photos.reduce((n, p) => n + p.length, 0);
    let refused = 0;
    for (const f of Array.from(files).slice(0, 10)) {
      try {
        const photo = await compressImage(f, 1280, 0.72);
        if (weight + photo.length > PHOTOS_MAX_CHARS) {
          refused++;
          continue;
        }
        weight += photo.length;
        added.push(photo);
      } catch {
        /* нечитаемый файл — пропускаем */
      }
    }
    if (added.length) setPhotos((prev) => [...prev, ...added]);
    if (refused > 0) {
      toast(
        t('Не добавлено фото: {n}. Задача не влезет в синхронизацию — часть снимков лучше положить в заметку', {
          n: refused,
        }),
      );
    }
  };

  const handleNewItemKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addChecklistItem();
    }
  };

  // Enter в поле названия не сабмитит — даём перенос строки (#7).
  const handleTitleKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) e.stopPropagation();
  };

  // Автонумерация в заметках: Enter после строки «N. текст» добавляет «(N+1). »;
  // Enter на пустом пункте «N. » — выходит из списка (убирает маркер).
  const handleNotesKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    const ta = e.currentTarget;
    const { selectionStart, selectionEnd, value } = ta;
    if (selectionStart !== selectionEnd) return; // есть выделение — обычный Enter
    const lineStart = value.lastIndexOf('\n', selectionStart - 1) + 1;
    const line = value.slice(lineStart, selectionStart);
    const m = /^(\s*)(\d+)\.\s(.*)$/.exec(line);
    if (!m) return; // строка не вида «N. …» — обычный перенос
    e.preventDefault();
    const [, indent, numStr, rest] = m;
    if (rest.trim() === '') {
      const next = value.slice(0, lineStart) + value.slice(selectionStart);
      setNotes(next);
      requestAnimationFrame(() => ta.setSelectionRange(lineStart, lineStart));
      return;
    }
    const insert = `\n${indent}${Number(numStr) + 1}. `;
    const next = value.slice(0, selectionStart) + insert + value.slice(selectionEnd);
    setNotes(next);
    const pos = selectionStart + insert.length;
    requestAnimationFrame(() => ta.setSelectionRange(pos, pos));
  };

  const copyText = (text: string) => {
    if (!text) return;
    void navigator.clipboard.writeText(text);
    toast(t('Скопировано'));
  };

  const today = todayKey();
  const tomorrow = addDaysKey(today, 1);

  // Отметка в шапке формы: сначала правки формы, потом отметка тем же путём,
  // что галочка строки списка (TaskItem.handleToggle) — повтор заводит
  // следующий круг уже с новым названием и временем, ручной засыпает,
  // напоминание снимается, — и форма закрывается. Пока форма после отметки
  // оставалась открытой, «Сохранить» писал правки в выполненный экземпляр
  // (до следующего круга они не доходили) и снова ставил ему напоминание.
  // Пустое название не записываем — «Сохранить» тогда тоже заблокирован.
  const toggleDone = async () => {
    if (!task || savingRef.current) return;
    savingRef.current = true;
    try {
      if (title.trim()) await persist(false);
      const fresh = await db.tasks.get(task.id);
      if (!fresh) return;
      setDone(!fresh.completedAt);
      const next = await toggleTask(fresh);
      if (!fresh.completedAt && fresh.recurrence?.type === 'manual') toast(t('Сделано · запустите снова, когда пора'));
      if (next) {
        const d = formatDueDate(next);
        toast(t('Повторится {date}', { date: d === formatRu(next) ? d : d.toLowerCase() }));
      }
      onClose();
    } finally {
      savingRef.current = false;
    }
  };

  const commitTagDraft = () => {
    if (tagDraft) setTags((list) => addTags(list, tagDraft));
    setTagDraft(null);
  };

  const toggleExpanded = (key: 'time' | 'repeat') => setExpanded((cur) => (cur === key ? null : key));

  // Справа от названия и заметок: микрофон — у поля micField (виден и без
  // фокуса, диктовка дописывает к набранному), крестик «стереть всё» — у поля
  // в фокусе с текстом. Место под обе кнопки держим всегда: иначе поле
  // сужалось бы с первой буквой, и текст перескакивал бы на другую строку
  // прямо под пальцем.
  // Зазор gap-3: у микрофона (IconButton) поля -mx-1, и центры кнопок встают
  // ровно в 44 друг от друга — зоны касания не налезают (PROTOCOL §5.1).
  // Нажатие не забирает фокус у поля — иначе крестик исчез бы раньше, чем
  // сработает.
  const fieldTail = (field: 'title' | 'notes', value: string, set: Dispatch<SetStateAction<string>>) => (
    <span
      className={`flex h-9 w-20 shrink-0 justify-end gap-3 ${field === 'title' ? '-mb-2.5' : '-mb-3'}`}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
    >
      {focused === field && value && (
        <button
          type="button"
          aria-label={t('Очистить поле')}
          onClick={() => set('')}
          className={`flex size-9 items-center justify-center rounded-full text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44}`}
        >
          <GFaCircleXmarkSolid size={ICON.action} />
        </button>
      )}
      {micField === field && <MicButton onText={(spoken) => set((prev) => (prev ? `${prev} ${spoken}` : spoken))} />}
    </span>
  );

  // Закрыть свайпом или тапом мимо можно было молча — набранное название,
  // заметки и вложения пропадали. Теперь, если в форме есть несохранённое,
  // закрытие спрашивает. Поля — все: отметка пункта, повтор и «Временная»
  // сюда не входили и пропадали молча. Фото — длинами: снимок весит до мегабайта.
  const dirty = useUnsaved([
    title.trim(), notes.trim(), checklist, newItem.trim(), photos.map((p) => p.length), pendingFiles.length,
    projectId, goalId, priority, temporary, startDate, dueDate, dueTime, duration, remindBefore,
    recType, recInterval, recWeekdays, recDayOfMonth, tags, (tagDraft ?? '').trim(), fromNote?.id,
  ]);
  const requestClose = async () => {
    if (dirty && !(await confirmAction({ title: t('Закрыть без сохранения?'), confirmLabel: t('Закрыть без сохранения') }))) return false;
    onClose();
    return true;
  };
  const openNote = async () => {
    if (fromNote && (await requestClose())) navigate(`/notes/${fromNote.id}`);
  };
  const noteGone = source === null || Boolean(source?.deletedAt);
  // Название — первая строка заметки, бывает абзацем: ряд из него занял бы весь экран.
  const noteName = [...((!noteGone && source?.title) || fromNote?.title || '')];
  const shortName = noteName.length > 40 ? `${noteName.slice(0, 40).join('').trimEnd()}…` : noteName.join('');

  const projectPath = (() => {
    const byId = new Map(projects.map((p) => [p.id, p]));
    const path: Project[] = [];
    let p = projectId ? byId.get(projectId) : undefined;
    while (p && path.length < MAX_DEPTH) {
      path.unshift(p);
      p = p.parentId ? byId.get(p.parentId) : undefined;
    }
    return path;
  })();
  const project = projectPath.at(-1);
  const goal = goals.find((g) => g.id === goalId);

  // Значения рядов «Когда» — словами, как в настройках iPhone. Время с
  // длительностью — интервалом «11:00–12:30», как в строке задачи списка:
  // «11:00 · 1 ч 30 мин» на 393 px уходил на вторую строку.
  const timeLabel =
    dueTime && duration
      ? `${dueTime}–${addMinutesToTime(dueTime, duration)}`
      : (dueTime ?? (duration ? formatDuration(duration) : t('Не задано')));
  const remindLabel =
    remindBefore == null
      ? t('Нет')
      : remindBefore === 0
        ? dueTime
          ? t('Вовремя')
          : t('В день задачи')
        : t('За {d}', { d: formatRemind(remindBefore) });
  const recurrence = buildRecurrence();
  const repeatLabel = recurrence ? describeRecurrence(recurrence) : t('Не повторять');
  // Свой срок (не «сегодня» и не «завтра») показывает чип календаря — иначе
  // выбранную дату не было бы видно нигде в форме.
  const customDue = dueDate !== null && dueDate !== today && dueDate !== tomorrow;

  // Шапка — крошки вместо слова «Задача» (макет 03): точка цвета папки и путь
  // к ней. Заголовок для читалки остаётся: «Задача: Работа › Раунд A».
  const crumbs = (
    <h2 className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-lh-text-secondary">
      {!task ? (
        t('Новая задача')
      ) : (
        <>
          <span className="sr-only">{`${t('Задача')}: `}</span>
          {project ? (
            <>
              <span aria-hidden="true" className="user-tone size-2 shrink-0 rounded-full" style={toneFill(project.color)} />
              {projectPath.map((p, i) => (
                <Fragment key={p.id}>
                  {i > 0 && <GFaChevronRight size={ICON.inline} className="shrink-0" />}
                  <span className="min-w-0 break-words">{p.name}</span>
                </Fragment>
              ))}
            </>
          ) : (
            t('Без проекта')
          )}
        </>
      )}
    </h2>
  );

  // Подвал прибит к низу шторки: «Сохранить» видно при любой прокрутке,
  // поэтому отдельная «Создать» под заметками больше не нужна.
  const footer = (
    <div className="flex gap-3">
      {task && (
        <Button variant="danger" className="h-13 text-sm" onClick={handleDelete}>
          <GFaTrashCan size={ICON.action} />
          {t('Удалить')}
        </Button>
      )}
      <Button className="h-13 flex-1 text-base" disabled={!title.trim()} onClick={handleSave}>
        {t('Сохранить')}
      </Button>
    </div>
  );

  return (
    <Sheet open onClose={() => void requestClose()} label={t('Задача')} header={crumbs} footer={footer}>
      <div className="flex flex-col gap-5 pb-4">
        {/* Верх: отметка, название, заметки, теги — без рамок, как в макете. */}
        <div className="flex items-start gap-3">
          {/* У новой задачи отметки нет: отмечать ещё нечего, а пустой
              квадрат, который ничего не делает, обещал бы действие. */}
          {task && (
            <div className="mt-0.5 flex shrink-0">
              <TaskCheck checked={done} onChange={toggleDone} />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <textarea
                ref={titleRef}
                rows={1}
                value={title}
                aria-label={t('Название')}
                placeholder={t('Название')}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={handleTitleKey}
                onFocus={() => {
                  setFocused('title');
                  setMicField('title');
                }}
                onBlur={() => setFocused(null)}
                // text-lg! — поля держат 16px правилом вне слоёв (index.css),
                // крупному названию нужен важный кегль.
                className={`${BARE} text-lg! font-semibold`}
              />
              {fieldTail('title', title, setTitle)}
            </div>
            <div className="mt-2 flex items-start gap-2">
              {/* Заметки 16px, а не 15 из макета: мельче iOS зумит страницу
                  при фокусе (PROTOCOL §2.2). */}
              <textarea
                ref={notesRef}
                rows={1}
                value={notes}
                aria-label={t('Заметки')}
                placeholder={t('Заметки')}
                onChange={(e) => setNotes(e.target.value)}
                onKeyDown={handleNotesKey}
                onFocus={() => {
                  setFocused('notes');
                  setMicField('notes');
                }}
                onBlur={() => setFocused(null)}
                className={`${BARE} whitespace-pre-wrap text-lh-text-secondary`}
              />
              {fieldTail('notes', notes, setNotes)}
            </div>
            <Hint
              id="task-notes-tricks"
              title={t('Удобный ввод')}
              className="mt-3"
              items={[
                { icon: GFaListOl, text: <>{t('Начните строку с «1. » — Enter продолжит нумерацию сам')}</> },
                { icon: GFaCircleXmarkSolid, text: <>{t('Пока печатаете, крестик справа стирает всё поле')}</> },
              ]}
            />
            {/* Теги чипами. Тап по чипу снимает тег; «+ тег» раскрывается в
                поле (Enter или тап мимо — тег добавлен, запятая — несколько).
                gap-y-3: зоны 44 у чипов 32px выступают на 6px вверх и вниз,
                при зазоре 8px соседние ряды налезали бы. */}
            <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-3">
              {tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  aria-label={t('Убрать тег «{tag}»', { tag })}
                  onClick={() => setTags((list) => list.filter((x) => x !== tag))}
                  className={`flex h-8 items-center gap-1.5 rounded-full bg-lh-surface-2 px-3 text-xs active:opacity-60 ${HIT_SLOP_44}`}
                >
                  <span>
                    <span className="mr-0.5 text-lh-text-secondary">#</span>
                    {tag}
                  </span>
                  <GFaXmark size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
                </button>
              ))}
              {tagDraft === null ? (
                <button
                  type="button"
                  onClick={() => setTagDraft('')}
                  className={`flex h-8 items-center rounded-full border border-dashed border-lh-border-strong px-3 text-xs text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44}`}
                >
                  {t('+ тег')}
                </button>
              ) : (
                <input
                  autoFocus
                  value={tagDraft}
                  aria-label={t('Новый тег')}
                  placeholder={t('тег')}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    setTags((list) => addTags(list, tagDraft));
                    setTagDraft('');
                  }}
                  onBlur={commitTagDraft}
                  className="h-8 w-36 rounded-full border border-lh-accent-border bg-lh-surface-2 px-3 text-lh-text-primary outline-none placeholder:text-lh-text-secondary"
                />
              )}
            </div>
          </div>
        </div>

        {/* Заметка, из которой вышло дело. Удалили её — название остаётся, а
            открывать нечего; вернут из «Корзины» — ряд оживёт сам. */}
        {fromNote && (
          <div className="flex items-center rounded-lh-card border border-lh-border bg-lh-surface-2">
            <button type="button" disabled={noteGone} onClick={() => void openNote()} className={`${ROW} min-w-0 flex-1 enabled:active:opacity-60`}>
              <RowBody
                icon={NotesIcon}
                label={t('Из заметки')}
                value={noteGone ? `${shortName} · ${source ? t('удалена') : t('не найдена')}` : shortName}
                accent={!noteGone}
              />
            </button>
            <button
              type="button"
              aria-label={t('Убрать ссылку на заметку')}
              onClick={() => setFromNote(null)}
              className="flex size-11 shrink-0 items-center justify-center text-lh-text-secondary active:opacity-60"
            >
              <GFaXmark size={ICON.inline} />
            </button>
          </div>
        )}

        {/* Фото и файлы — сразу под текстом задачи, двумя крупными кнопками
            (канва design/task-attach, Б). Раньше они лежали в «Ещё» в самом низу
            формы: при открытии их не было видно ни кнопок, ни приложенного. */}
        <div>
          {/* gap-4: крестик сидит на углу миниатюры и выходит за неё на 6px,
              зона касания 44 — ещё на 10px дальше. При зазоре 8px она
              ложилась на соседнюю миниатюру, 16px убирают перекрытие. pt-1.5 —
              по той же причине: зазор до ряда тегов. */}
          {photos.length > 0 && (
            <div className="flex flex-wrap gap-4 pt-1.5">
              {photos.map((src, i) => (
                <div key={i} className="relative">
                  <button type="button" onClick={() => setViewerAt(i)} aria-label={t('Открыть фото')}>
                    <img src={src} alt="" className="size-20 rounded-xl border border-lh-border object-cover" />
                  </button>
                  <button
                    type="button"
                    aria-label={t('Удалить фото')}
                    onClick={() => setPhotos((prev) => prev.filter((_, j) => j !== i))}
                    className={`absolute -right-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full border border-lh-border-strong bg-lh-surface text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44_POSITIONED}`}
                  >
                    <GFaXmark size={ICON.inline} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {/* Записанные — общей карточкой с заметками: тап скачивает, крестик
              удаляет. Только что прикреплённые — отдельным списком, они ещё не
              в базе и уйдут туда при сохранении; плашка та же, что у
              записанных (макет 05), чтобы два вида файла не спорили. */}
          <NoteAttachments files={savedFiles} onDelete={(id) => void deleteSavedFile(id)} />
          {pendingFiles.length > 0 && (
            <div className="mt-2 space-y-2 first:mt-0" data-testid="task-pending-files">
              {pendingFiles.map((f, i) => (
                <div
                  key={i}
                  className="flex h-14 items-center gap-3 rounded-xl border border-lh-border bg-lh-surface px-3.5"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lh-sm bg-lh-surface-2 text-lh-text-secondary">
                    <GFaPaperclip size={ICON.action} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{f.name}</span>
                    <span className="block text-xs text-lh-text-secondary">
                      {formatFileSize(f.size)} · {t('добавится при сохранении')}
                    </span>
                  </span>
                  <button
                    type="button"
                    aria-label={t('Убрать файл')}
                    onClick={() => setPendingFiles((prev) => prev.filter((_, j) => j !== i))}
                    className={`-mr-1.5 flex size-8 shrink-0 items-center justify-center rounded-full text-lh-text-secondary active:bg-lh-surface-2 ${HIT_SLOP_44}`}
                  >
                    <GFaXmark size={ICON.inline} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {/* Нажатие не забирает фокус: пустое поле тега над кнопками иначе
              сворачивалось, ряд тегов терял строку, кнопка уезжала из-под
              пальца — и первое нажатие пропадало. */}
          <div className="mt-3 grid grid-cols-2 gap-2.5 first:mt-0" onMouseDown={(e) => e.preventDefault()}>
            <button type="button" aria-label={t('Добавить фото')} onClick={() => photoInputRef.current?.click()} className={ATTACH}>
              <GFaImage size={ICON.base} />
              {t('Фото')}
            </button>
            <button type="button" aria-label={t('Прикрепить файл')} onClick={() => fileInputRef.current?.click()} className={ATTACH}>
              <GFaPaperclip size={ICON.base} />
              {t('Файл')}
            </button>
          </div>
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void addPhotos(e.target.files);
              e.target.value = ''; // позволяет выбрать те же файлы повторно
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        <section>
          <h3 className="lh-section mb-2 px-1">{t('Когда')}</h3>
          {/* Перенос, а не прокрутка: пятый чип «Убрать» не влезает в строку
              на 393px, а скрытую полосу прокрутки не угадать. «Убрать» — только
              когда есть что убирать: пустой срок и так пуст. gap-y-3: зоны 44
              у чипов 36px выступают на 4px, и ряды не должны их сводить. */}
          <div className="mb-2.5 flex flex-wrap gap-x-2 gap-y-3">
            <Chip active={dueDate === today} hapticOff={dueDate === today} onClick={() => setDueDate(today)}>
              {t('Сегодня')}
            </Chip>
            <Chip active={dueDate === tomorrow} hapticOff={dueDate === tomorrow} onClick={() => setDueDate(tomorrow)}>
              {t('Завтра')}
            </Chip>
            <Chip
              active={startDate !== null}
              onClick={() => {
                if (startDate !== null) {
                  setStartDate(null);
                  return;
                }
                // Типовой период начинается сегодня; без дедлайна период не
                // имеет смысла — ставим и его, человек поправит оба поля.
                if (!dueDate) setDueDate(today);
                setStartDate(today);
              }}
            >
              {t('Период')}
            </Chip>
            {/* Свой срок — нативный выбор даты поверх чипа: колесо iOS,
                календарь браузера. Пустое поле даты WebKit рисовал бы
                сегодняшним числом — здесь его не видно вовсе. */}
            <label
              className={`relative flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors active:scale-95 ${HIT_SLOP_44} ${
                customDue ? 'border-lh-accent bg-lh-accent text-lh-bg' : 'border-lh-border bg-lh-surface text-lh-text-secondary'
              }`}
            >
              <GFaCalendar size={ICON.inline} className="shrink-0" />
              {customDue && formatDueDate(dueDate)}
              <input
                type="date"
                aria-label={t('Срок')}
                value={dueDate ?? ''}
                onChange={(e) => setDueDate(e.target.value || null)}
                onClick={(e) => {
                  // На компьютере поле даты открывает календарь только по своему
                  // значку, а значок здесь невидим.
                  try {
                    e.currentTarget.showPicker?.();
                  } catch {
                    /* старый браузер — остаётся обычный ввод */
                  }
                }}
                className="absolute inset-0 size-full cursor-pointer opacity-0"
              />
            </label>
            {(dueDate || startDate || dueTime) && (
              <Chip
                onClick={() => {
                  setDueDate(null);
                  setDueTime(null);
                  setStartDate(null);
                }}
              >
                {t('Убрать')}
              </Chip>
            )}
          </div>
          {/* Период: «сдать с 10 по 25». Срок остаётся дедлайном (просрочка и
              напоминание — по нему), начало — отдельным полем. */}
          {startDate !== null && (
            <div className="mb-2.5 flex flex-col gap-3">
              <Field label={t('Начало')}>
                <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value || null)} />
              </Field>
              <Field label={t('Сдать до')}>
                <Input type="date" value={dueDate ?? ''} onChange={(e) => setDueDate(e.target.value || null)} />
              </Field>
            </div>
          )}
          <div className={GROUP}>
            {/* Время, длительность и напоминание — только при сроке: «за 15
                минут» до чего, если дня нет. Напоминание при этом доступно и
                задаче без времени: «завтра сдать отчёт» пишут без часа, и
                именно ей оно нужнее всего. */}
            {dueDate && (
              <>
                <div>
                  <button
                    type="button"
                    aria-expanded={expanded === 'time'}
                    onClick={() => toggleExpanded('time')}
                    className={ROW}
                  >
                    <RowBody icon={GFaClock} label={t('Время и длительность')} value={timeLabel} />
                  </button>
                  {expanded === 'time' && (
                    <div className="flex flex-col gap-3 px-3.5 pb-3.5">
                      <Field label={t('Время начала')}>
                        <div className="flex items-center gap-2">
                          <Input
                            type="time"
                            className={`flex-1 ${ON_CANVAS}`}
                            value={dueTime ?? ''}
                            onChange={(e) => setDueTime(e.target.value || null)}
                          />
                          {dueTime && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.preventDefault();
                                setDueTime(null);
                                // «за 30 мин» без времени невозможно — сбрасываем, чтобы
                                // ряд не показывал напоминание, которого не будет.
                                if (remindBefore != null && !REMIND_PRESETS_ALLDAY.includes(remindBefore)) setRemindBefore(null);
                              }}
                              className="shrink-0 rounded-lh-btn border border-lh-border-strong px-3.5 py-3 text-sm text-lh-text-secondary active:opacity-60"
                            >
                              {t('Убрать')}
                            </button>
                          )}
                        </div>
                      </Field>
                      <Field label={t('Длительность')}>
                        <Select
                          className={ON_CANVAS}
                          value={duration ?? ''}
                          onChange={(e) => setDuration(e.target.value ? Number(e.target.value) : null)}
                        >
                          <option value="">{t('Нет')}</option>
                          {DURATION_PRESETS.map((m) => (
                            <option key={m} value={m}>
                              {formatDuration(m)}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    </div>
                  )}
                </div>
                <div className={`relative ${ROW} ${FOCUS_RING}`}>
                  <RowBody icon={GFaBell} label={t('Напомнить')} value={remindLabel} accent={remindBefore != null} />
                  <select
                    aria-label={t('Напоминание')}
                    value={remindBefore ?? ''}
                    onChange={(e) => setRemindBefore(e.target.value === '' ? null : Number(e.target.value))}
                    className={OVERLAY_SELECT}
                  >
                    <option value="">{t('Нет')}</option>
                    {/* Порядок — по ходу времени: от самого дальнего «за неделю» к
                        самому близкому «за 5 минут», и в конце — момент задачи.
                        Так человек и думает о напоминании: издалека к сроку.
                        Массивы не перевёрнуты намеренно — их порядок читают и
                        другие места; меняется только вывод. «Нет» первым: это не
                        точка на шкале, а «напоминания нет». */}
                    {[...(dueTime ? REMIND_PRESETS : REMIND_PRESETS_ALLDAY)].reverse().map((m) => (
                      <option key={m} value={m}>
                        {t('за {d}', { d: formatRemind(m) })}
                      </option>
                    ))}
                    <option value="0">{dueTime ? t('Вовремя') : t('В день задачи')}</option>
                  </select>
                </div>
              </>
            )}
            <div>
              <button
                type="button"
                aria-expanded={expanded === 'repeat'}
                onClick={() => toggleExpanded('repeat')}
                className={ROW}
              >
                <RowBody icon={GFaRepeat} size={ICON.inline} label={t('Повторение')} value={repeatLabel} />
              </button>
              {expanded === 'repeat' && (
                <div className="flex flex-col gap-3 px-3.5 pb-3.5">
                  <SegmentedControl
                    options={REC_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))}
                    // Шесть сегментов в строку на 320px не влезают (315 из 288) —
                    // две строки по три, слова целиком (канва design/manual-repeat).
                    columns={3}
                    value={recType}
                    onChange={setRecType}
                  />
                  {recType === 'manual' && (
                    <p className="text-xs leading-snug text-lh-text-secondary">
                      {t('Отмеченная задача останется на месте в списке. Когда снова пора — запустите её кнопкой справа.')}
                    </p>
                  )}
                  {recType !== 'none' && recType !== 'manual' && (
                    <Field label={t(REC_INTERVAL_LABELS[recType])}>
                      <Input
                        type="number"
                        min={1}
                        inputMode="numeric"
                        className={ON_CANVAS}
                        value={recInterval}
                        onChange={(e) => setRecInterval(e.target.value)}
                      />
                    </Field>
                  )}
                  {/* Дни недели — переносом, а не прокруткой: полоса во всю
                      ширину экрана вылезла бы за края группы. gap-y-3 — зоны
                      44 у чипов 36px не налезают между рядами. */}
                  {recType === 'weekly' && (
                    <div className="flex flex-wrap gap-x-2 gap-y-3">
                      {WEEKDAY_LABELS.map((label, i) => {
                        const day = i + 1;
                        const on = recWeekdays.includes(day);
                        return (
                          <Chip
                            key={day}
                            active={on}
                            onClick={() => setRecWeekdays(on ? recWeekdays.filter((d) => d !== day) : [...recWeekdays, day])}
                          >
                            {t(label)}
                          </Chip>
                        );
                      })}
                    </div>
                  )}
                  {recType === 'monthly' && (
                    <Field label={t('День месяца')}>
                      <Input
                        type="number"
                        min={1}
                        max={31}
                        inputMode="numeric"
                        className={ON_CANVAS}
                        value={recDayOfMonth}
                        onChange={(e) => setRecDayOfMonth(e.target.value)}
                      />
                    </Field>
                  )}
                </div>
              )}
            </div>
          </div>
          {dueDate && !dueTime && remindBefore != null && (
            <p className="mt-2 px-1 text-xs leading-snug text-lh-text-secondary">
              {t('У задачи без времени напоминание приходит утром, в {time}', { time: ALLDAY_REMIND_TIME })}
            </p>
          )}
        </section>

        <section>
          <h3 className="lh-section mb-2 px-1">{t('Основное')}</h3>
          <div className={GROUP}>
            <div className={`relative ${ROW} ${FOCUS_RING}`}>
              <RowBody icon={GFaFolder} label={t('Проект')} value={project?.name ?? t('Нет')} />
              {/* Новый проект заводится пунктом списка (#1): отдельной кнопки
                  в облике макета нет, а список проектов — то место, где его
                  и ищут. */}
              <select
                aria-label={t('Проект')}
                value={projectId ?? ''}
                onChange={(e) => {
                  if (e.target.value === NEW_PROJECT) setShowNewProject(true);
                  else setProjectId(e.target.value || null);
                }}
                className={OVERLAY_SELECT}
              >
                <option value="">{t('Без проекта')}</option>
                {orderedProjects.map(({ p, depth }) => (
                  <option key={p.id} value={p.id}>
                    {/* Отступ по глубине, nbsp: обычные пробелы в iOS-пикере схлопываются. */}
                    {depth > 0 ? '\u00A0\u00A0\u00A0'.repeat(depth) + '↳ ' : ''}
                    {p.emoji} {p.name}
                  </option>
                ))}
                <option value={NEW_PROJECT}>{t('+ Новый проект')}</option>
              </select>
            </div>
            <div className={`relative ${ROW} ${FOCUS_RING}`}>
              <RowBody icon={GFaFlag} label={t('Цель')} value={goal?.title ?? t('Нет')} />
              <select
                aria-label={t('Цель')}
                value={goalId ?? ''}
                onChange={(e) => setGoalId(e.target.value || null)}
                className={OVERLAY_SELECT}
              >
                <option value="">{t('Без цели')}</option>
                {goals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            </div>
            {/* Приоритет — свой трек на холсте, как в макете: сегменты 36px и
                13px. Зону 44 добирает HIT_SLOP_44 (выступ 4px уходит в отступ
                трека), сегменты шире 44 — соседние зоны не налезают. */}
            <div className="px-3.5 py-3">
              <p className="mb-2 text-xs text-lh-text-secondary">{t('Приоритет')}</p>
              <div className="grid grid-cols-4 rounded-lh-btn bg-lh-canvas p-1">
                {PRIORITY_OPTIONS.map((o) => {
                  const on = String(priority) === o.value;
                  return (
                    <button
                      key={o.value}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setPriority(Number(o.value) as Priority)}
                      className={`h-9 rounded-lg text-xs transition-colors ${HIT_SLOP_44} ${
                        on ? 'bg-lh-accent font-semibold text-lh-bg' : 'text-lh-text-secondary active:text-lh-text-primary'
                      }`}
                    >
                      {t(o.label)}
                      {/* Смена выбора щёлкает (§6.4), тап по выбранному — нет. */}
                      <Haptic off={on} />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          {showNewProject && (
            <div className="mt-2.5 flex flex-col gap-3 rounded-lh-card border border-lh-border bg-lh-surface-2 p-3">
              <div className="flex items-center gap-2">
                <Input
                  value={newProjectEmoji}
                  placeholder="📁"
                  onChange={(e) => setNewProjectEmoji(e.target.value)}
                  className={`w-14! shrink-0 text-center ${ON_CANVAS}`}
                />
                <Input
                  value={newProjectName}
                  placeholder={t('Название проекта')}
                  autoFocus
                  onChange={(e) => setNewProjectName(e.target.value)}
                  onClear={() => setNewProjectName('')}
                  className={`min-w-0 flex-1 ${ON_CANVAS}`}
                />
              </div>
              <ColorSwatches value={newProjectColor} onChange={setNewProjectColor} />
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  className="flex-1"
                  onClick={() => {
                    setShowNewProject(false);
                    setNewProjectName('');
                  }}
                >
                  {t('Отмена')}
                </Button>
                <Button className="flex-1" disabled={!newProjectName.trim()} onClick={handleCreateProject}>
                  {t('Создать')}
                </Button>
              </div>
            </div>
          )}
        </section>

        <section>
          <div className="mb-2 flex items-center justify-between px-1">
            <h3 className="lh-section">{t('Чеклист')}</h3>
            {checklist.length > 0 && (
              <span className="text-xs tabular-nums text-lh-text-secondary">
                {t('{done} из {n}', { done: String(checklist.filter((i) => i.done).length), n: String(checklist.length) })}
              </span>
            )}
          </div>
          <div className={GROUP}>
            {/* Квадрат пункта — свой, не TaskCheck: пустой обведён серым
                (рамка цвета папки читалась бы как ещё одна задача), заливка
                у выполненного — золото. Серый — secondary, а не #4A4945 из
                макета: тот не держит 3:1 для графики (PROTOCOL §1.2). */}
            {checklist.map((item) => (
              <div key={item.id} className={ROW}>
                <button
                  type="button"
                  // Своё имя у каждого пункта: «Выполнить» уже носит галочка
                  // самой задачи в шапке, и диктор не отличил бы их.
                  aria-label={t(item.done ? 'Снять отметку с пункта «{text}»' : 'Отметить пункт «{text}»', {
                    text: item.text,
                  })}
                  onClick={() =>
                    setChecklist((arr) => arr.map((i) => (i.id === item.id ? { ...i, done: !i.done } : i)))
                  }
                  className={`flex size-5 shrink-0 items-center justify-center rounded-md transition-transform active:scale-90 ${HIT_SLOP_44} ${
                    item.done ? 'bg-lh-accent text-lh-bg' : 'border-2 border-lh-text-secondary'
                  }`}
                >
                  {item.done && <GFaCheck size={ICON.inline} />}
                  <Haptic />
                </button>
                <span
                  className={`min-w-0 flex-1 py-2 text-sm break-words ${item.done ? 'text-lh-text-secondary line-through' : ''}`}
                >
                  {item.text}
                </span>
                <button
                  type="button"
                  aria-label={t('Удалить пункт')}
                  className={`-mr-1 shrink-0 p-1 text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44}`}
                  onClick={() => setChecklist((arr) => arr.filter((i) => i.id !== item.id))}
                >
                  <GFaXmark size={ICON.inline} />
                </button>
              </div>
            ))}
            {/* «+ Добавить пункт» — сразу поле: тап ставит курсор, Enter
                добавляет, лишнего шага «раскрыть поле» нет. */}
            <label className={`${ROW} cursor-text text-lh-accent`}>
              <span className="flex w-5 shrink-0 justify-center">
                <GFaPlus size={ICON.inline} />
              </span>
              <input
                value={newItem}
                placeholder={t('Добавить пункт')}
                onChange={(e) => setNewItem(e.target.value)}
                onKeyDown={handleNewItemKey}
                className="min-w-0 flex-1 bg-transparent text-lh-text-primary outline-none placeholder:text-lh-accent"
              />
            </label>
          </div>
        </section>

        <div className={GROUP}>
          <div>
            <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className={`${ROW} py-2`}>
              <span className="flex w-5 shrink-0 justify-center text-lh-text-secondary">
                <GFaSliders size={ICON.inline} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{t('Ещё')}</span>
                <span className="block text-xs text-lh-text-secondary">
                  {t('Временная задача, копирование')}
                </span>
              </span>
              {temporary && <span className="shrink-0 text-xs text-lh-text-secondary">{t('временная')}</span>}
              <GFaChevronDown
                size={ICON.inline}
                className={`shrink-0 text-lh-text-secondary transition-transform ${more ? 'rotate-180' : ''}`}
              />
            </button>
            {more && (
              <div className="flex flex-col gap-4 px-3.5 pt-1 pb-3.5">
                {/* Разовое поручение. Пометка ставится руками, а не угадывается по
                    сроку: дедлайн у постоянной задачи бывает не реже, чем у разовой,
                    и догадка врала бы ровно на них. */}
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block text-sm">{t('Временная')}</span>
                    <span className="block text-xs leading-snug text-lh-text-secondary">
                      {t('Соберётся отдельной группой внизу проекта')}
                    </span>
                  </span>
                  <Switch checked={temporary} onChange={setTemporary} label={t('Временная')} />
                </div>

                {/* Копирование — здесь, а не у полей: у поля в фокусе справа уже
                    микрофон или крестик, вторая кнопка рядом отняла бы у
                    названия ещё 44px ширины. */}
                <div className="flex flex-col">
                  {(
                    [
                      [t('Скопировать название'), title],
                      [t('Скопировать заметки'), notes],
                    ] as const
                  ).map(([label, text]) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => copyText(text)}
                      className="flex min-h-11 items-center gap-3 text-left text-sm active:opacity-60"
                    >
                      <span className="flex w-5 shrink-0 justify-center text-lh-text-secondary">
                        <GFaCopy size={ICON.inline} />
                      </span>
                      {label}
                      {/* Копировать нечего — и щелчка нет. */}
                      {text.length > 0 && <Haptic />}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          {task && (
            <button type="button" onClick={handleFocus} className={`${ROW} text-lh-accent`}>
              <span className="flex w-5 shrink-0 justify-center">
                <GFaHourglass size={ICON.inline} />
              </span>
              <span className="flex-1 text-sm">{t('Запустить фокус по этой задаче')}</span>
              <GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
            </button>
          )}
        </div>
      </div>

      {viewerAt !== null && <PhotoViewer photos={photos} index={viewerAt} onClose={() => setViewerAt(null)} />}
    </Sheet>
  );
}
