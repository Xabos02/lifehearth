import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLoaded } from '../../hooks/useLoaded';
import { useDayRollover } from '../../hooks/useDayRollover';
import {
  GFaCalendar,
  GFaChevronDown,
  GFaFolderPlus,
  GFaImage,
  GFaPen,
  GFaPlus,
  GFaRepeat,
  GFaSnowflake,
  GFaSquareCheck,
} from '../../components/ui/glyphs';
import { SECTION_BY_ID } from '../../lib/sections';
import { db } from '../../db/db';
import { isTouch } from '../../lib/platform';
import { alive, now, update, updateMany } from '../../db/repo';
import type { Project, Task } from '../../db/types';
import { Screen } from '../../components/layout/Screen';
import { Fab } from '../../components/layout/Fab';
import { Sheet } from '../../components/ui/Sheet';
import { Button } from '../../components/ui/Button';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { EmptyState } from '../../components/ui/EmptyState';
import { updateSettings } from '../../hooks/useSettings';
import { useToast } from '../../components/ui/toastContext';
import { toneOnDark } from '../../lib/colors';
import { t, tPlur } from '../../lib/i18n';
import { taskOnDay } from '../../lib/taskDates';
import { projectProgress } from '../../lib/progress';
import { ProjectEditSheet } from './ProjectEditSheet';
import { QuickAddBar } from './QuickAddBar';
import { TaskEditSheet } from './TaskEditSheet';
import { FreezeSheet } from './FreezeSheet';
import { GoalsProgress } from './GoalsProgress';
import { BoardPhotoInput, PhotoBoard } from './PhotoBoard';
import { TasksWeather } from '../today/TasksWeather';
import { ICON } from '../../components/ui/icons';
import { IconButton } from '../../components/ui/IconButton';
import { autoScrollStep } from './autoScroll';
import { buzz } from '../../lib/feedback';
import {
  NONE,
  FROZEN,
  DRAG_START_THRESHOLD,
  DROP_HYSTERESIS,
  NEST_DX,
  SECTION_GAP,
  placeGhost,
  getScrollParent,
  pruneDetachedSections,
  MAX_DEPTH,
} from './dragTuning';
import { useHoldToReorder } from './useHoldToReorder';
import { descendantsOf, nestRefusal, unlinkDeadProjects } from './projectTree';
import { isSleeping, launchTasks } from './taskActions';
import {
  AddTaskRow,
  CompletedSubsection,
  DropLine,
  FrozenSection,
  ProjectDot,
  TaskRowList,
} from './TaskRows';

/** Счётчик у заголовка — что осталось сделать: спящие задачи ручного повтора
 *  стоят в списке, но уже сделаны. */
const activeCount = (list: Task[]) => list.filter((x) => !x.completedAt).length;

/** Имя проекта в шапке: шеврон, точка, название и число сразу за ним.
 *
 *  Влад, 21.12.2026: «название проектов должно быть без ограничений, если
 *  длинное — растягиваться на всю длину рамки, не хватает — переноситься вниз
 *  и продолжаться» (канва design/project-name-wrap).
 *
 *  Шеврон и точка — по первой строке (h-[1lh]), число — в тексте: неразрывный
 *  пробел держит его у последнего слова и отделяет от имени для читалки. */
function HeaderName({
  collapsed,
  className,
  dot,
  count,
  children,
}: {
  collapsed: boolean;
  className: string;
  dot?: string;
  count: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className={`flex min-w-0 flex-1 items-start gap-2 ${className}`}>
      <span className="flex h-[1lh] shrink-0 items-center gap-2">
        <GFaChevronDown
          size={ICON.inline}
          className={`text-lh-text-secondary transition-transform ${collapsed ? '-rotate-90' : ''}`}
        />
        {dot && <ProjectDot color={dot} />}
      </span>
      <span className="min-w-0 break-words hyphens-auto">
        {children}
        {'\u00A0'}
        {count}
      </span>
    </span>
  );
}

/** ↻ «Запустить все» в шапке. null — запускать пока нечего, но задачи ручного
 *  повтора в списке есть: место держим. Иначе отметка первой из них добавляла
 *  кнопку, название перестраивалось, и список уезжал из-под пальца на 18–44px —
 *  следующий тап попадал не в ту задачу. */
function LaunchAll({ onLaunch, className = '' }: { onLaunch?: (() => void) | null; className?: string }) {
  if (onLaunch === undefined) return null;
  return (
    <button
      onClick={onLaunch ?? undefined}
      aria-label={t('Запустить все')}
      className={`flex size-11 shrink-0 items-center justify-center text-lh-text-secondary active:opacity-60 ${
        onLaunch ? '' : 'invisible'
      } ${className}`}
    >
      <GFaRepeat size={ICON.inline} />
    </button>
  );
}

function SubSection({
  project,
  count,
  collapsed,
  onToggle,
  onLaunch,
  dropRef,
  highlight = false,
  onReorderStart,
  isReorderSource = false,
  children,
}: {
  project: Project;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  /** ↻ у заголовка — запустить все спящие задачи подпроекта (см. LaunchAll). */
  onLaunch?: (() => void) | null;
  dropRef: (el: HTMLElement | null) => void;
  highlight?: boolean;
  /** Удержание заголовка — перенести подпроект. */
  onReorderStart?: (at: { x: number; y: number; pointerId: number }) => void;
  isReorderSource?: boolean;
  /** Всё, что внутри: задачи, подпроекты, «Выполненные» и последней —
   *  строка «+ Добавить задачу» с папкой и карандашом. У свёрнутого не видно. */
  children: ReactNode;
}) {
  const { reorderable, headerProps } = useHoldToReorder(onReorderStart, onToggle);
  return (
    // Подпроект — ВНУТРИ карточки родителя (облик Abacus, макет 02, решение
    // Влада 20.11.2026; заменило решение 10.09 «рельс цвета подпроекта со
    // скруглением слева»): строка «⌄ РАУНД A 3», под ней его задачи в
    // контейнере с золотой линией слева. Вложенность держат отступ и линия;
    // e2e/subproject-rail.spec.ts проверяет, что подпроект в карточке родителя
    // и линия на месте.
    //
    // -mx-4: родитель — карточка с px-4, строка подпроекта на всю её ширину.
    // Цель переноса — кольцо внутрь (ring-inset): снаружи его срезал бы
    // overflow карточки.
    <div
      ref={dropRef}
      data-drop-key={project.id}
      data-sub-of={project.parentId ?? ''}
      className={`-mx-4 py-1 transition-opacity ${highlight ? 'ring-2 ring-lh-accent ring-inset' : ''} ${
        isReorderSource ? 'opacity-40' : ''
      }`}
    >
      {/* В строке только имя: папку, карандаш и «+» Влад попросил убрать
          (21.12.2026) — они в нижней строке раскрытого подпроекта. ↻ бывает,
          лишь когда есть что запустить. */}
      <div className="flex items-start pr-4">
        <button
          {...headerProps}
          aria-expanded={!collapsed}
          className={`flex min-h-11 min-w-0 flex-1 items-center py-3 pl-4 text-left ${
            reorderable ? 'select-none [-webkit-touch-callout:none] [-webkit-user-select:none]' : ''
          }`}
        >
          <HeaderName
            collapsed={collapsed}
            className="text-xs text-lh-text-secondary"
            count={<span className="ml-1 tabular-nums">{count}</span>}
          >
            {/* Капсом, серым, с трекингом — контейнер, а не ещё одна задача. */}
            <h3 lang="ru" className="inline font-semibold tracking-[0.08em] uppercase">
              {project.name}
            </h3>
          </HeaderName>
        </button>
        {/* -mr-3: зона 44 заходит в поле карточки, глиф — у её края. */}
        <LaunchAll onLaunch={onLaunch} className="-mr-3" />
      </div>
      {!collapsed && (
        <div className="ml-5 divide-y divide-lh-border border-l-2 border-lh-accent-border px-4">{children}</div>
      )}
    </div>
  );
}

/** Сворачиваемая секция проекта: заголовок, карточка с задачами, подпроектами
 *  и «+ Добавить задачу», под карточкой — «Выполненные».
 *  dropRef/dropKey/highlight — для drag-and-drop: вся секция служит drop-зоной,
 *  ключ цели читается из data-drop-key узла. */
// Заголовок — по макету 02: шеврон, цветная точка, имя 15/600, число цветом
// проекта; справа [↻] карандаш и золотой «+» у края. Кнопки — настоящие
// 44×44 (-my-3 прячет их высоту из строки, как в макете), поэтому соседние
// не налезают друг на друга и на строку задачи под ними.
function Section({
  title,
  count,
  collapsed,
  onToggle,
  onEdit,
  onAdd,
  onLaunch,
  color,
  dropRef,
  dropKey,
  highlight = false,
  onReorderStart,
  isReorderSource = false,
  children,
  addRow,
  after,
}: {
  title: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  onEdit?: () => void;
  /** «+» у заголовка — добавить задачу в этот проект, не листая до низа. */
  onAdd?: () => void;
  /** ↻ у заголовка — запустить все спящие задачи ручного повтора секции. */
  onLaunch?: (() => void) | null;
  /** Цвет проекта — точка и счётчик (в светлой теме счётчик серый, см. index.css). */
  color?: string;
  dropRef?: (el: HTMLElement | null) => void;
  dropKey?: string;
  highlight?: boolean;
  /** Передаётся только реальным проектам — включает long-press переупорядочивания. */
  onReorderStart?: (at: { x: number; y: number; pointerId: number }) => void;
  /** Этот проект сейчас перетаскивают — приглушаем. */
  isReorderSource?: boolean;
  /** Строки задач и под ними подпроекты. Свёрнутый проект прячет всё, что
   *  внутри: Влад, 21.12.2026 — «чтобы подзадачи показывались в проекте, если
   *  они развёрнуты, а если не развёрнуты — не должны быть видны». Это
   *  отменило решение 22.10.2026 «подпроекты остаются на экране». Своя
   *  свёрнутость у каждого подпроекта при этом сохраняется. */
  children: ReactNode;
  /** «+ Добавить задачу · Подпроект» — последняя строка карточки. Видна
   *  всегда, и у свёрнутого проекта (Влад, 21.12.2026). */
  addRow: ReactNode;
  /** «Выполненные» — под карточкой (наше, не макет: прогресс проекта). */
  after?: ReactNode;
}) {
  const { reorderable, headerProps } = useHoldToReorder(onReorderStart, onToggle);

  return (
    <section
      ref={dropRef}
      data-drop-key={dropKey}
      // Без заливки, как у подпроекта: серое в шапке и под списком на золотой
      // подложке не держит AA (канва design/muted-on-gold).
      className={`mb-8 rounded-lh-card transition-opacity ${
        highlight ? 'ring-2 ring-lh-accent' : ''
      } ${isReorderSource ? 'opacity-40' : ''}`}
    >
      {/* flex-wrap и flex-auto: основа кнопки — имя в одну строку, и группа
          кнопок сама уходит ниже, когда рядом с ним не помещается (вариант Б
          канвы design/project-name-wrap); с flex-1 имя сжалось бы в столбик
          слева от кнопок. gap-y-6 = два захода -my-3: в две строки зоны имени
          и кнопок встают впритык, а не друг на друга. mb-3 — тот же заход:
          у свёрнутого проекта сразу под шапкой стоит «Добавить задачу», и при
          mb-2.5 зоны налегали на 1px. */}
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-6 px-1">
        <button
          {...headerProps}
          aria-expanded={!collapsed}
          className={`-my-3 flex min-h-11 min-w-0 flex-auto items-center py-2.5 text-left ${
            reorderable ? 'select-none [-webkit-touch-callout:none] [-webkit-user-select:none]' : ''
          }`}
        >
          <HeaderName
            collapsed={collapsed}
            className="text-sm"
            dot={color}
            count={
              <span
                className="project-count ml-1 text-xs tabular-nums"
                style={color ? ({ '--project-color': toneOnDark(color, 3.6) } as CSSProperties) : undefined}
              >
                {count}
              </span>
            }
          >
            {/* Цвет есть только у проекта; «Без проекта» — подпись приложения,
                на английском она английская. */}
            <h2 lang={color ? 'ru' : undefined} className="inline font-semibold">
              {title}
            </h2>
          </HeaderName>
        </button>
        <div className="-my-3 ml-auto flex shrink-0 gap-2">
          {/* «+» у заголовка. Владелец: «когда много задач, мне приходится
              листать в самый низ, чтобы добавить задачу в этот проект». По
              макету 02 он золотой и у самого края, карандаш — серый перед ним.
              «+ Добавить задачу» в карточке остаётся: она удобна, когда список
              дочитан до конца. */}
          <LaunchAll onLaunch={onLaunch} />
          {onEdit && (
            <button
              onClick={onEdit}
              aria-label={t('Редактировать проект')}
              className="flex size-11 shrink-0 items-center justify-center text-lh-text-secondary active:opacity-60"
            >
              <GFaPen size={ICON.inline} />
            </button>
          )}
          {onAdd && (
            <button
              onClick={onAdd}
              aria-label={t('Добавить задачу в проект')}
              // -mr-3: глиф встаёт к краю карточки, 44 зоны выходят в поле
              // экрана (до края 16px — не срезается overflow-x у #app-scroll).
              className="-mr-3 flex size-11 shrink-0 items-center justify-center text-lh-accent active:opacity-60"
            >
              <GFaPlus size={ICON.action} />
            </button>
          )}
        </div>
      </div>
      <div className="card divide-y divide-lh-border px-4">
        {!collapsed && children}
        {addRow}
      </div>
      {!collapsed && after}
    </section>
  );
}

export function TasksPage() {
  const toast = useToast();
  const [taskSheetOpen, setTaskSheetOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [taskDefaultProject, setTaskDefaultProject] = useState<string | null>(null);
  const [projectSheetOpen, setProjectSheetOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  // Родитель по умолчанию для нового проекта («+ Подпроект» внутри секции).
  const [projectDefaultParent, setProjectDefaultParent] = useState<string | null>(null);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [freezeSheetOpen, setFreezeSheetOpen] = useState(false);
  // Кнопка «+» сперва спрашивает, что заводим: задачу или проект — раньше
  // она сразу открывала задачу, и завести проект можно было только найдя
  // отдельную кнопку «Новый проект» ниже по списку. С 20.11.2026 там же
  // «Фото на доску»: кнопка фотопанели ушла из шапки (облик Abacus, макет 02).
  const [createChoiceOpen, setCreateChoiceOpen] = useState(false);
  // Выбор снимков для фотопанели живёт вне шторки «Что создать?»: шторка
  // закрывается в тот же тап, и поле внутри неё размонтировалось бы раньше,
  // чем придут выбранные файлы.
  const boardPhotoInput = useRef<HTMLInputElement>(null);

  // --- Drag-and-drop переноса задачи между секциями-проектами ---
  // Задача, которую сейчас тащим (захвачена long-press внутри TaskItem).
  const [draggingTask, setDraggingTask] = useState<Task | null>(null);
  // Координаты пальца для «призрака» у курсора.
  // Координата пальца НЕ состояние.
  //
  // Была: setPointer на каждом pointermove, то есть до 120 раз в секунду
  // перерисовывался весь экран задач — все секции, все строки. Мемоизации в
  // разделе нет ни одной, так что перерисовывалось действительно всё. Платой
  // была та самая «неточность жеста»: плашка отставала от пальца, подсветка
  // обновлялась с задержкой, человек правил прицел по устаревшей картинке.
  //
  // Теперь положение плашки пишется прямо в узел, один раз за кадр, в том же
  // цикле кадров, который и так крутится во время переноса. Событие движения
  // больше не вызывает ни одного рендера.
  const ghostRef = useRef<HTMLDivElement>(null);
  // То же в ref — читается в RAF-цикле авто-скролла без устаревшего замыкания.
  const pointerRef = useRef({ x: 0, y: 0 });
  // Ключ секции под пальцем (projectId | NONE) — для подсветки drop-зоны.
  const [dropKey, setDropKey] = useState<string | null>(null);
  // Индекс вставки задачи внутри проекта-цели (зазор) — для линии и точного дропа.
  const [taskDropIndex, setTaskDropIndex] = useState<number | null>(null);
  const taskDropIndexRef = useRef<number | null>(null);
  // Реестр DOM-узлов секций для hit-теста по Y пальца (ключ = data-drop-key).
  const sectionNodes = useRef<Map<string, HTMLElement>>(new Map());
  // Актуальный dropKey для window-обработчика pointerup (обновляется в move).
  const dropKeyRef = useRef<string | null>(null);
  // Имена проектов по id — для тоста переноса. Синкается из projects в effect.
  const projectNamesRef = useRef<Map<string, string>>(new Map());
  // Актуальные активные задачи по проектам — для finish-обработчика drag.
  const activeByProjectRef = useRef<Map<string, Task[]>>(new Map());
  /** Новый порядок, пока база его не вернула.
   *
   *  Отпускание снимало линию и «призрак» сразу, а новый порядок приходит из
   *  Dexie через несколько задач (запись → liveQuery → рендер). Между ними
   *  успевал проскочить кадр со старым порядком: линия пропала, задача ещё на
   *  прежнем месте — и только потом прыгала на новое. Теперь правки
   *  накладываются поверх ответа базы в том же рендере, что снимает линию, и
   *  действуют, пока ответ тот же (base): пришёл новый — в нём уже настоящий
   *  порядок, накладка отключается сама, без эффекта со сбросом. */
  const [pendingOrder, setPendingOrder] = useState<{
    base: Task[] | undefined;
    changes: Map<string, Partial<Task>>;
  } | null>(null);
  const tasksRawRef = useRef<Task[] | undefined>(undefined);

  // --- Переупорядочивание проектов (long-press заголовка) ---
  // projInsertIndex — «зазор» (0..N), куда встанет проект; рисуем там линию.
  const [draggingProject, setDraggingProject] = useState<Project | null>(null);
  const [projInsertIndex, setProjInsertIndex] = useState<number | null>(null);
  // Куда упадёт перетаскиваемый проект: id родителя или null — верхний уровень.
  // Уровень задаётся ГОРИЗОНТАЛЬЮ пальца, как отступ в списке файлов: тянешь
  // влево — становится отдельным проектом, вправо — вкладывается. Определять
  // уровень по вертикали было бы гаданием: между «после проекта Бизнес» и
  // «первым подпроектом внутри Бизнеса» одна и та же точка на экране.
  const [dropParent, setDropParent] = useState<string | null>(null);
  // Над кем стоит палец при сдвиге вправо, когда вложить туда нельзя, —
  // чтобы подпись на плашке назвала причину, а не молчала «Поменяет порядок».
  const [hoveredForRefusal, setHoveredForRefusal] = useState<string | null>(null);
  const refusedRef = useRef<string | null>(null);
  const dropParentRef = useRef<string | null>(null);
  const projInsertRef = useRef<number | null>(null);
  // Зазор среди СВОИХ соседей — когда подпроект остаётся внутри родителя.
  // Считается отдельно от projInsertIndex: тот меряется по проектам верхнего
  // уровня, и для соседей внутри папки он ничего не значит.
  const [subInsertIndex, setSubInsertIndex] = useState<number | null>(null);
  const subInsertRef = useRef<number | null>(null);
  const projectsRef = useRef<Project[]>([]);
  const childrenRef = useRef<Map<string, Project[]>>(new Map());
  const startXRef = useRef(0);
  /** Палец, которым начат текущий перенос.
   *
   *  Слушатели живут на ОКНЕ и до сих пор принимали события от любого пальца:
   *  ладонь легла на экран во время переноса — её pointerup прилетал в finish,
   *  и задача коммитилась туда, где оказалась, хотя первый палец ещё держал.
   *  Теперь чужие события отбрасываются по этому идентификатору. */
  const activePointerRef = useRef<number | null>(null);

  const onProjectReorderStart = useCallback((p: Project, at: { x: number; y: number; pointerId: number }) => {
    // Один жест за раз. Задачу и заголовок папки можно взять двумя пальцами
    // одновременно — состояния независимы, — и тогда оба эффекта пишут
    // body.touchAction: первый снявшийся вернёт пустое значение, второй —
    // запомненное 'none', и прокрутка всего приложения умрёт до перезагрузки.
    if (activePointerRef.current !== null) return;
    buzz(); // «взял» — только Android, PROTOCOL §6.4
    activePointerRef.current = at.pointerId;
    pointerRef.current = at; // стартовая позиция пальца — «призрак» из неё, не из угла
    startXRef.current = at.x; // от неё же считается сдвиг, решающий уровень
    const idx = projectsRef.current.findIndex((x) => x.id === p.id);
    projInsertRef.current = idx;
    setProjInsertIndex(idx);
    const parent = p.parentId ?? null;
    dropParentRef.current = parent;
    setDropParent(parent);
    setDraggingProject(p);
  }, []);

  // Единственный стабильный ref-колбэк: ключ берётся из data-drop-key самого
  // узла, поэтому идентичность колбэка постоянна и React не дёргает его лишний раз.
  const registerSection = useCallback((el: HTMLElement | null) => {
    if (!el) return; // detach: чистим по значению ниже (узлы с тем же ключом перезапишутся)
    const key = el.dataset.dropKey;
    if (key) sectionNodes.current.set(key, el);
  }, []);

  // Какая секция под точкой Y. Узлы, выпавшие из DOM, отсеиваются по rect=0.
  // Подпроект вложен в секцию родителя (прямоугольники перекрываются) —
  // побеждает самый маленький (внутренний), иначе в подпроект не попасть.
  const hitTest = useCallback((y: number): string | null => {
    let best: string | null = null;
    let bestH = Infinity;
    // Ближайшие секции сверху и снизу — на случай, если палец в зазоре.
    let above: { key: string; edge: number } | null = null;
    let below: { key: string; edge: number } | null = null;
    for (const [key, el] of sectionNodes.current) {
      if (!el.isConnected) continue;
      const r = el.getBoundingClientRect();
      if (y >= r.top && y <= r.bottom && r.height < bestH) {
        best = key;
        bestH = r.height;
      }
      if (r.bottom < y && (!above || r.bottom > above.edge)) above = { key, edge: r.bottom };
      if (r.top > y && (!below || r.top < below.edge)) below = { key, edge: r.top };
    }
    if (best) {
      // Подпроекты лежат в прямоугольнике родителя, а зазоры между ними
      // (mt-3) — нет в их собственных. Палец в таком зазоре попадал в
      // родителя: кольцо на миг вспыхивало на всей папке, линия улетала в
      // конец его списка — «дёргается» при каждом переходе между соседними
      // подпроектами. Своё у родителя — шапка и (у развёрнутого) задачи над
      // подпроектами, «+ Добавить задачу» и «Выполненные» под ними. Между
      // первым и последним подпроектом — ближайший прямой подпроект.
      // У свёрнутой папки подпроектов на экране нет — цель она сама.
      let near = best;
      let d = Infinity;
      let firstTop = Infinity;
      let lastBottom = -Infinity;
      for (const [key, sub] of sectionNodes.current) {
        if (!sub.isConnected || sub.dataset.subOf !== best) continue;
        const r = sub.getBoundingClientRect();
        firstTop = Math.min(firstTop, r.top);
        lastBottom = Math.max(lastBottom, r.bottom);
        const dist = Math.max(r.top - y, y - r.bottom, 0);
        if (dist < d) {
          near = key;
          d = dist;
        }
      }
      // С 20.11.2026 подпроекты стоят ВНУТРИ карточки родителя, и под ними
      // снова его своё — «+ Добавить задачу» и «Выполненные». Палец ниже
      // последнего подпроекта — это родитель, а не ближайший подпроект.
      return y >= firstTop && y <= lastBottom ? near : best;
    }
    // Промах в зазор между папками (SECTION_GAP) — цель та, чей край ближе.
    // Свёрнутая папка была 45px заголовка (с 21.12.2026 под ним ещё нижняя
    // строка), а полосы над и под ней уходили соседям: «нужно прям точку
    // искать». Пустота над первой секцией и под последней остаётся промахом —
    // там зазора между двумя папками нет.
    if (above && below && below.edge - above.edge <= SECTION_GAP) {
      return y - above.edge <= below.edge - y ? above.key : below.key;
    }
    return null;
  }, []);

  const onDragStart = useCallback((task: Task, at: { x: number; y: number; pointerId: number }) => {
    if (activePointerRef.current !== null) return; // один жест за раз, см. выше
    buzz(); // «взял» — только Android; второй палец отбит строкой выше (PROTOCOL §6.4)
    activePointerRef.current = at.pointerId;
    const key = task.projectId ?? NONE;
    dropKeyRef.current = key;
    pointerRef.current = at; // стартовая позиция пальца — иначе «призрак» из угла
    setDraggingTask(task);
    setDropKey(key);
  }, []);

  // Window-слушатели активны только во время drag. Перенос/тосты/авто-скролл — здесь.
  useEffect(() => {
    if (!draggingTask) return;
    const task = draggingTask; // фикс ссылки для замыкания finish
    // Точка, откуда стартовал жест — от неё меряем, началось ли реальное
    // движение (см. moved ниже). Копия, а не сам pointerRef: тот перезаписывается
    // в каждом move.
    const startPoint = { ...pointerRef.current };
    // Палец лёг и ещё НЕ двигался — а tick крутится каждый кадр сам по себе и
    // без этого флага уже прокручивал бы список и пересчитывал drop-зону, если
    // точка нажатия попала в краевую зону. Позиция задачи менялась бы без
    // единого движения пальцем. true выставляется в move при сдвиге > порога.
    let moved = false;

    // Реестр секций мог накопить detached-узлы (см. pruneDetachedSections) —
    // без чистки первым в Map мог оказаться именно такой, и getScrollParent
    // получил бы null.
    pruneDetachedSections(sectionNodes.current);
    // Прокручиваемый контейнер берём от любой секции (все внутри одного скролла).
    const anySection = sectionNodes.current.values().next().value ?? null;
    const scroller = getScrollParent(anySection);

    // Подсветка drop-зоны по Y пальца, без лишних setState на каждый кадр.
    const refreshDrop = (y: number) => {
      // Промах в пустоту раньше подменялся на dropKeyRef.current и шёл ДАЛЬШЕ
      // по коду — ключ замораживался, а idx всё равно пересчитывался по этому
      // старому ключу от актуального y, то есть от пустоты ниже секции: idx
      // получался равным длине списка, и задача уезжала в конец без спроса.
      // Теперь при промахе не трогаем вообще ничего — ни ключ, ни зазор,
      // остаётся последнее реальное наведение, там, где человек видел
      // подсветку. Отмена жеста не потеряна: старт ставит целью текущий
      // проект задачи, так что отпустить над своей же секцией — оставить как было.
      const hit = hitTest(y);
      if (!hit) return;
      // Где линия стоит сейчас — только в той же секции: зазор чужой секции
      // для этой ничего не значит.
      const cur = hit === dropKeyRef.current ? taskDropIndexRef.current : null;
      if (hit !== dropKeyRef.current) {
        dropKeyRef.current = hit;
        setDropKey(hit);
      }
      // Зазор вставки среди отображаемых активных задач проекта-цели.
      let idx = 0;
      let seen = 0;
      const sec = sectionNodes.current.get(hit);
      const list = activeByProjectRef.current.get(hit) ?? [];
      if (sec) {
        for (const at of list) {
          const el = sec.querySelector(`[data-task-id="${at.id}"]`);
          if (!el) continue;
          // Строка выше линии остаётся выше, пока палец не уйдёт за её
          // середину на DROP_HYSTERESIS вверх; строка ниже — пока не уйдёт
          // на столько же вниз (см. dragTuning.ts).
          const band = cur === null ? 0 : seen < cur ? -DROP_HYSTERESIS : DROP_HYSTERESIS;
          seen++;
          const r = el.getBoundingClientRect();
          if (y > r.top + r.height / 2 + band) idx++;
        }
      }
      // Свёрнутая секция-цель: узел с data-drop-key жив, но задачи не
      // отрисованы ({!collapsed && children}) — querySelector никого не
      // находит, idx остался бы 0, и задача падала бы в начало списка
      // невидимо для человека. «В конец» читается как «добавил в проект» —
      // предсказуемый результат, а не угадывание места среди того, чего не видно.
      if (seen === 0 && list.length > 0) idx = list.length;
      if (idx !== taskDropIndexRef.current) {
        taskDropIndexRef.current = idx;
        setTaskDropIndex(idx);
      }
    };

    const move = (e: PointerEvent) => {
      if (e.pointerId !== activePointerRef.current) return; // чужой палец
      e.preventDefault(); // блокируем скролл, пока тащим
      pointerRef.current = { x: e.clientX, y: e.clientY };
      if (!moved && Math.hypot(e.clientX - startPoint.x, e.clientY - startPoint.y) > DRAG_START_THRESHOLD) {
        moved = true;
      }
      // Пересчёт зоны — раз в кадр в tick по pointerRef: pointermove в
      // Chrome/Safari и так выровнен по кадру, а второй проход по геометрии
      // всего списка здесь удваивал цену каждого кадра переноса.
    };

    // Авто-скролл, пока палец у края: крутим контейнер и переоцениваем drop-зону
    // даже когда палец стоит на месте (move-события при этом не приходят).
    let raf = 0;
    let last = 0; // timestamp предыдущего кадра — для шага, зависящего от времени
    const tick = (now: number) => {
      // На первом кадре last ещё не установлен — считаем dt нулевым, иначе
      // между стартом raf-цикла и первым вызовом получился бы случайный
      // скачок. last выставляется каждый кадр независимо от moved: пока
      // жест стоит на месте, время всё равно идёт, и как только палец
      // сдвинется, dt не должен внезапно оказаться огромным.
      const dt = last ? Math.min(now - last, 50) : 0;
      last = now;
      placeGhost(ghostRef.current, pointerRef.current.x, pointerRef.current.y);
      if (moved) {
        const y = pointerRef.current.y;
        if (scroller) {
          const r = scroller.getBoundingClientRect();
          // Верхние SCROLL_EDGE px геометрически лежат под липкой шапкой
          // экрана (см. Screen.tsx) — палец туда физически не попадает, и
          // без поправки разгон вверх никогда не включался бы. Меряем шапку
          // каждый кадр: дешевле, чем следить за её изменениями отдельно, а
          // устареть за один тик она не успевает.
          const header = document.querySelector('header');
          const top = Math.max(r.top, header?.getBoundingClientRect().bottom ?? r.top);
          // Шаг «за кадр» был жёстко зашит в 11px — на дисплеях с другой
          // частотой обновления (90/120Гц) авто-скролл ехал бы в 1.5-2 раза
          // быстрее того же самого замера на 60Гц. Масштабируем шаг от
          // прошедшего времени, а не от факта кадра.
          const rawStep = autoScrollStep(y, top, r.bottom);
          const step = Math.round((rawStep * dt) / (1000 / 60));
          const max = scroller.scrollHeight - scroller.clientHeight;
          const next = Math.max(0, Math.min(max, scroller.scrollTop + step));
          if (next !== scroller.scrollTop) scroller.scrollTop = next;
        }
        refreshDrop(y);
      }
      raf = requestAnimationFrame(tick);
    };

    const resetDragState = () => {
      activePointerRef.current = null;
      dropKeyRef.current = null;
      taskDropIndexRef.current = null;
      setDraggingTask(null);
      setDropKey(null);
      setTaskDropIndex(null);
    };

    const finish = (e: PointerEvent) => {
      if (e.pointerId !== activePointerRef.current) return; // чужой палец
      // Последний pointermove мог прийти в том же кадре, что и pointerup, до
      // следующего tick — иначе «швырок с отпусканием» садился бы на позицию
      // предыдущего кадра.
      if (moved) refreshDrop(e.clientY);
      const target = dropKeyRef.current;
      const idx = taskDropIndexRef.current;
      // Позиция ни разу не вычислялась — значит, палец так и не сдвинулся
      // (tick заперт флагом moved) либо ни разу не оказался над секцией.
      // Раньше сюда подставлялся 0 «на всякий случай» — и неподвижное
      // удержание с отпусканием кидало задачу на ПЕРВУЮ позицию своего же
      // проекта. Жест без вычисленной позиции ничего не означает — выходим.
      if (idx === null) {
        resetDragState();
        return;
      }
      // Синк каждые 60с пишет в Dexie напрямую и мог за время жеста удалить
      // проект-цель — тогда target указывает на мёртвую запись, и без проверки
      // задача получила бы projectId, которого больше нет, и пропала бы с
      // экрана. NONE — не ссылка на проект, а «без проекта», всегда жива.
      const targetAlive = target === NONE || (target !== null && projectNamesRef.current.has(target));
      if (target && targetAlive) {
        const nextProjectId = target === NONE ? null : target;
        // Новый порядок активных задач проекта-цели с задачей на позиции idx.
        const targetTasks = activeByProjectRef.current.get(target) ?? [];
        const current = targetTasks.map((task) => task.id);
        const from = current.indexOf(task.id);
        let order: string[];
        if (from === -1) {
          order = [...current];
          order.splice(idx, 0, task.id); // из другого проекта — без сдвига
        } else {
          order = current.filter((id) => id !== task.id);
          order.splice(idx > from ? idx - 1 : idx, 0, task.id);
        }
        const changedProject = nextProjectId !== task.projectId;
        const orderChanged = changedProject || order.some((id, i) => id !== current[i]);
        // Отпустил на месте — ни проект, ни порядок не изменились. Писать в
        // Dexie тогда нечего: лишний updatedAt расходится синком на другие
        // устройства и выглядит как перестановка, которой не было.
        if (orderChanged) {
          buzz(); // «положил» на новое место — только Android, PROTOCOL §6.4
          const prevSortOrder = new Map(targetTasks.map((task) => [task.id, task.sortOrder]));
          const writes: { id: string; changes: Partial<Task> }[] = [];
          order.forEach((id, i) => {
            const sortOrder = (i + 1) * 1000;
            if (id === task.id) {
              if (changedProject || prevSortOrder.get(id) !== sortOrder) {
                writes.push({ id, changes: { projectId: nextProjectId, sortOrder } });
              }
            } else if (prevSortOrder.get(id) !== sortOrder) {
              writes.push({ id, changes: { sortOrder } });
            }
          });
          setPendingOrder({ base: tasksRawRef.current, changes: new Map(writes.map((w) => [w.id, w.changes])) });
          // Запись не легла — накладку снять, иначе экран показывал бы порядок,
          // которого в базе нет; ошибка уходит дальше, как и раньше.
          updateMany(db.tasks, writes).catch((err: unknown) => {
            setPendingOrder(null);
            throw err;
          });
          if (changedProject) {
            const name =
              nextProjectId === null ? t('Без проекта') : (projectNamesRef.current.get(target) ?? t('проект'));
            toast(t('Перенесено в {name}', { name }));
          }
        }
      }
      resetDragState();
    };

    // Системный обрыв жеста (входящий звонок, шторка уведомлений) — не то же
    // самое, что отпускание пальца над целью. pointercancel сюда раньше не
    // отличался от finish и молча коммитил перенос туда, где палец случайно
    // оказался в момент прерывания.
    const cancel = (e: PointerEvent) => {
      if (e.pointerId !== activePointerRef.current) return; // чужой палец
      resetDragState();
    };

    // passive:false — иначе preventDefault на touch не сработает.
    const preventScroll = (ev: TouchEvent) => ev.preventDefault();
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('touchmove', preventScroll, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    // На время drag глушим скролл страницы (свой авто-скролл — программный).
    const prevTouch = document.body.style.touchAction;
    document.body.style.touchAction = 'none';
    // Цикл кадров запускается ВСЕГДА, а не только когда есть куда скроллить:
    // теперь он же двигает плашку у пальца. Раньше при коротком списке
    // (scroller === null) он не стартовал вовсе — и плашка осталась бы стоять.
    raf = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('touchmove', preventScroll);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      document.body.style.touchAction = prevTouch;
      cancelAnimationFrame(raf);
    };
  }, [draggingTask, hitTest, toast]);

  // Window-слушатели переупорядочивания проектов — активны только во время drag.
  useEffect(() => {
    if (!draggingProject) return;
    const dp = draggingProject;
    const startPoint = { ...pointerRef.current };
    // См. тот же флаг в эффекте переноса задач: без него tick крутил бы
    // список и переоценивал зазор вставки ещё до того, как палец реально
    // сдвинулся — если удержание сработало у самого края экрана.
    let moved = false;

    pruneDetachedSections(sectionNodes.current);
    const anySection = sectionNodes.current.values().next().value ?? null;
    const scroller = getScrollParent(anySection);

    // Можно ли вложить в конкретную цель — решают правила дерева
    // (projectTree.ts): не в себя, не в потомка, и чтобы поддерево влезло в
    // три уровня. До 11.09.2026 проект с подпроектами не вкладывался никуда;
    // владелец попросил переносить его вместе с ними. Жестом цель — по-прежнему
    // проект верхнего уровня (hovered ищется среди них), третий уровень
    // достижим через форму проекта.
    const allProjects = [...projectsRef.current, ...[...childrenRef.current.values()].flat()];
    const canNestInto = (targetId: string) => nestRefusal(allProjects, dp.id, targetId) === null;

    const refreshDrop = (x: number, y: number) => {
      // Зазор вставки = сколько проектов верхнего уровня своей серединой выше
      // пальца. Считаем по ним даже при переносе подпроекта: подпроект едет
      // «между проектами», а внутрь какого именно — решает горизонталь.
      let idx = 0;
      let hovered: string | null = null;
      for (const proj of projectsRef.current) {
        const el = sectionNodes.current.get(proj.id);
        if (!el || !el.isConnected) continue;
        const r = el.getBoundingClientRect();
        if (y > r.top + r.height / 2) idx++;
        // Зона попадания шире самой секции на половину зазора между ними.
        //
        // Между проектами стоит mb-12 — 48px, и в прямоугольник секции они не
        // входят: там hovered был null, вложение молча не срабатывало, а
        // подсказка на плашке переключалась обратно. Мёртвая полоса была шире
        // цели: у свёрнутого проекта вся секция была заголовком ~28px. Человек
        // ведёт папку к папке, на границе всё гаснет — отсюда «нужно прям
        // точку искать».
        if (proj.id !== dp.id && y >= r.top - SECTION_GAP / 2 && y <= r.bottom + SECTION_GAP / 2)
          hovered = proj.id;
      }
      // Уровень меняется только при осознанном сдвиге вбок. Вправо — внутрь
      // того, над кем стоим; влево — наружу. Между порогами уровень остаётся
      // прежним: человек просто двигает по вертикали.
      const dx = x - startXRef.current;
      const parent =
        dx > NEST_DX && hovered && canNestInto(hovered)
          ? hovered
          : dx < -NEST_DX
            ? null
            : (dp.parentId ?? null);
      // Зазор среди соседей по папке — по их собственным секциям, а не по
      // верхнему уровню. Без него подпроект внутри родителя было НЕ переставить
      // вовсе: жест шёл, линия рисовалась, при отпускании не происходило
      // ничего.
      const was = dp.parentId ?? null;
      let subIdx = 0;
      if (was) {
        for (const sib of childrenRef.current.get(was) ?? []) {
          const el = sectionNodes.current.get(sib.id);
          if (!el || !el.isConnected) continue;
          const r = el.getBoundingClientRect();
          if (y > r.top + r.height / 2) subIdx++;
        }
      }
      if (subIdx !== subInsertRef.current) {
        subInsertRef.current = subIdx;
        setSubInsertIndex(subIdx);
      }
      if (idx !== projInsertRef.current) {
        projInsertRef.current = idx;
        setProjInsertIndex(idx);
      }
      const refused = dx > NEST_DX && hovered && !canNestInto(hovered) ? hovered : null;
      if (refused !== refusedRef.current) {
        refusedRef.current = refused;
        setHoveredForRefusal(refused);
      }
      if (parent !== dropParentRef.current) {
        dropParentRef.current = parent;
        setDropParent(parent);
      }
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== activePointerRef.current) return; // чужой палец
      e.preventDefault();
      pointerRef.current = { x: e.clientX, y: e.clientY };
      if (!moved && Math.hypot(e.clientX - startPoint.x, e.clientY - startPoint.y) > DRAG_START_THRESHOLD) {
        moved = true;
      }
      // Раз в кадр в tick — см. перенос задач выше.
    };
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      const dt = last ? Math.min(now - last, 50) : 0;
      last = now;
      placeGhost(ghostRef.current, pointerRef.current.x, pointerRef.current.y);
      if (moved) {
        const y = pointerRef.current.y;
        if (scroller) {
          const r = scroller.getBoundingClientRect();
          // Та же поправка на липкую шапку, что и в переносе задач — иначе
          // верхняя зона авто-скролла недостижима для пальца.
          const header = document.querySelector('header');
          const top = Math.max(r.top, header?.getBoundingClientRect().bottom ?? r.top);
          const rawStep = autoScrollStep(y, top, r.bottom);
          const step = Math.round((rawStep * dt) / (1000 / 60));
          const max = scroller.scrollHeight - scroller.clientHeight;
          const next = Math.max(0, Math.min(max, scroller.scrollTop + step));
          if (next !== scroller.scrollTop) scroller.scrollTop = next;
        }
        refreshDrop(pointerRef.current.x, y);
      }
      raf = requestAnimationFrame(tick);
    };
    const resetDragState = () => {
      activePointerRef.current = null;
      projInsertRef.current = null;
      subInsertRef.current = null;
      dropParentRef.current = null;
      setDraggingProject(null);
      setProjInsertIndex(null);
      setSubInsertIndex(null);
      setDropParent(null);
      refusedRef.current = null;
      setHoveredForRefusal(null);
    };
    const finish = (e: PointerEvent) => {
      if (e.pointerId !== activePointerRef.current) return; // чужой палец
      if (moved) refreshDrop(e.clientX, e.clientY);
      const insertIndex = projInsertRef.current;
      const parent = dropParentRef.current;
      const was = dp.parentId ?? null;

      if (parent !== was) {
        // Смена уровня. Порядок внутри нового дома считаем от конца: втискивать
        // подпроект в середину чужого списка по вертикальной позиции нельзя —
        // она мерилась по проектам ВЕРХНЕГО уровня, а не по его будущим
        // соседям, и получилось бы наугад.
        const siblings = parent
          ? (childrenRef.current.get(parent) ?? [])
          : projectsRef.current;
        const last = siblings.reduce((m, x) => Math.max(m, x.sortOrder), 0);
        buzz(); // «положил» — только Android, PROTOCOL §6.4
        void update(db.projects, dp.id, { parentId: parent, sortOrder: last + 1000 });
        const name = parent
          ? projectsRef.current.find((x) => x.id === parent)?.name
          : null;
        toast(
          name
            ? t('«{project}» теперь внутри «{parent}»', { project: dp.name, parent: name })
            : t('«{project}» стал отдельным проектом', { project: dp.name }),
        );
      } else if (!was) {
        // Уровень тот же и он верхний — обычное переупорядочивание.
        const ids = projectsRef.current.map((p) => p.id);
        const from = ids.indexOf(dp.id);
        if (from !== -1 && insertIndex != null) {
          const next = ids.filter((id) => id !== dp.id);
          const insertAt = insertIndex > from ? insertIndex - 1 : insertIndex;
          next.splice(insertAt, 0, dp.id);
          if (next.some((id, i) => ids[i] !== id)) {
            const writes: { id: string; changes: Partial<Project> }[] = [];
            next.forEach((id, i) => {
              const cur = projectsRef.current.find((p) => p.id === id);
              const order = (i + 1) * 1000;
              if (cur && cur.sortOrder !== order) writes.push({ id, changes: { sortOrder: order } });
            });
            buzz(); // «положил» — только Android, PROTOCOL §6.4
            void updateMany(db.projects, writes);
            toast(t('Порядок проектов обновлён'));
          }
        }
      } else {
        // Уровень тот же и он вложенный — переставляем среди СВОИХ соседей.
        // Этой ветки не было вовсе: подпроект внутри родителя проваливался
        // мимо обеих, жест выполнялся, а результата не было и объяснения тоже.
        // Порядка у подпроектов при этом не существовало в принципе: он
        // задавался моментом создания и после этого не менялся ничем.
        const sibs = childrenRef.current.get(was) ?? [];
        const ids = sibs.map((x) => x.id);
        const from = ids.indexOf(dp.id);
        const at = subInsertRef.current;
        if (from !== -1 && at != null) {
          const next = ids.filter((id) => id !== dp.id);
          next.splice(at > from ? at - 1 : at, 0, dp.id);
          if (next.some((id, i) => ids[i] !== id)) {
            const writes: { id: string; changes: Partial<Project> }[] = [];
            next.forEach((id, i) => {
              const cur = sibs.find((x) => x.id === id);
              const order = (i + 1) * 1000;
              if (cur && cur.sortOrder !== order) writes.push({ id, changes: { sortOrder: order } });
            });
            buzz(); // «положил» — только Android, PROTOCOL §6.4
            void updateMany(db.projects, writes);
            toast(t('Порядок подпроектов обновлён'));
          }
        }
      }

      resetDragState();
    };
    // Системный обрыв жеста не должен коммитить перенос — см. тот же разбор
    // в эффекте переноса задач.
    const cancel = (e: PointerEvent) => {
      if (e.pointerId !== activePointerRef.current) return; // чужой палец
      resetDragState();
    };
    const preventScroll = (ev: TouchEvent) => ev.preventDefault();
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('touchmove', preventScroll, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    const prevTouch = document.body.style.touchAction;
    document.body.style.touchAction = 'none';
    // Цикл кадров запускается ВСЕГДА, а не только когда есть куда скроллить:
    // теперь он же двигает плашку у пальца. Раньше при коротком списке
    // (scroller === null) он не стартовал вовсе — и плашка осталась бы стоять.
    raf = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('touchmove', preventScroll);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      document.body.style.touchAction = prevTouch;
      cancelAnimationFrame(raf);
    };
  }, [draggingProject, hitTest, toast]);

  // Свёрнутые группы (проекты/«Без проекта»/«Заморожено»). По умолчанию развёрнуты.
  // Храним в settings (IndexedDB): на iOS-PWA localStorage не переживал перезапуск
  // и свёрнутость слетала. settings device-local — между устройствами не синкается.
  const settingsRow = useLiveQuery(() => db.settings.get('app'), []);
  const collapsed = useMemo(
    () => new Set(settingsRow?.collapsedProjects ?? []),
    [settingsRow?.collapsedProjects],
  );
  // Группировка временных задач. По умолчанию включена и при этом невидима:
  // пока ни одна задача не помечена временной, разделять нечего и подписи нет.
  const groupTemporary = settingsRow?.groupTemporary !== false;
  /** С какого места в списке начинаются временные — там встанет подпись. */
  const dividerOf = useCallback(
    (list: Task[]) => {
      if (!groupTemporary) return null;
      const i = list.findIndex((x) => x.temporary);
      return i >= 0 ? i : null;
    },
    [groupTemporary],
  );
  // Одноразовый перенос ранее сохранённого состояния из localStorage в settings —
  // чтобы у тех, у кого оно уцелело, свёрнутость не сбросилась при обновлении.
  const collapsedMigrated = useRef(false);
  useEffect(() => {
    if (!settingsRow || collapsedMigrated.current) return;
    collapsedMigrated.current = true;
    if (settingsRow.collapsedProjects !== undefined) return; // уже в settings
    let saved: string[] = [];
    try {
      const raw = localStorage.getItem('life-hub-collapsed-projects');
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) saved = parsed.filter((x): x is string => typeof x === 'string');
    } catch {
      /* приватный режим / повреждённое значение — стартуем с пустого */
    }
    // Условие «настройки ещё нет» проверяется в самой записи, а не только по
    // снимку settingsRow: к записи он мог устареть, и перенос затирал
    // свёрнутость, сохранённую после чтения (так мигал e2e project-collapse
    // на CI 17.12.2026 — засев теста ложился между чтением и записью).
    void db.settings.where('id').equals('app').modify((s) => {
      if (s.collapsedProjects !== undefined) return;
      s.collapsedProjects = saved;
      s.updatedAt = now();
    });
  }, [settingsRow]);
  // Развёрнутые под-секции выполненных по ключу группы. По умолчанию — свёрнуты.
  const [expandedCompleted, setExpandedCompleted] = useState<Set<string>>(() => new Set());

  const tasksRaw = useLiveQuery(() => db.tasks.toArray(), []);
  const projectsRaw = useLiveQuery(() => db.projects.toArray(), []);

  // Новое встаёт наверх своего списка, а заводят его и снизу: «+ Задача» под
  // длинным проектом, «Новый проект» под всем списком, строка быстрого ввода
  // при прокрученной ленте. Без докрутки новое
  // оказывалось за краем экрана, и казалось, что ничего не сохранилось.
  // Строка (или секция проекта) появляется в DOM следующим рендером после
  // ответа liveQuery — ждём её по кадрам и докручиваем ленту. Не
  // scrollIntoView: он крутит всех предков и на iOS устраивал «войну
  // скроллов» (см. ChatTab).
  const revealNew = useCallback((id: string) => {
    let tries = 0;
    const attempt = () => {
      const el = document.querySelector<HTMLElement>(`[data-task-id="${id}"], [data-drop-key="${id}"]`);
      const sc = document.getElementById('app-scroll');
      // Шторка ещё открыта: закрываясь, она вернёт ленту на прежнее место и
      // перебьёт докрутку. Ждём, пока она снимет запрет прокрутки.
      if (!el || !sc || sc.style.overflowY === 'hidden') {
        if (tries++ < 60) requestAnimationFrame(attempt);
        return;
      }
      const r = el.getBoundingClientRect();
      const cr = sc.getBoundingClientRect();
      // Сверху ленту закрывает липкая шапка экрана — верхний край считаем по ней.
      const top = Math.max(cr.top, sc.querySelector('header')?.getBoundingClientRect().bottom ?? cr.top);
      // Проект выше экрана — по его шапке: по низу она уехала бы за край.
      if (r.bottom > cr.bottom) sc.scrollTop += Math.min(r.bottom - cr.bottom + 16, r.top - top - 16);
      else if (r.top < top) sc.scrollTop -= top - r.top + 16;
    };
    requestAnimationFrame(attempt);
  }, []);

  // Живые списки — в useMemo по СЫРОМУ ответу базы. useLiveQuery отдаёт одну и
  // ту же ссылку, пока запрос не эмитит заново; alive() же строил новый
  // массив на каждый рендер, и вся цепочка useMemo ниже (группировка по
  // проектам, дети, выполненные, заморозка) пересчитывалась при каждом
  // движении линии вставки, сворачивании папки, открытии шторки — при том,
  // что данные не менялись. Разбор 08.09, подтверждён 12.09.
  // Задача удалённого или стёртого проекта — «Без проекта» (unlinkDeadProjects).
  useEffect(() => {
    tasksRawRef.current = tasksRaw;
  }, [tasksRaw]);
  const allTasks = useMemo(() => {
    const raw = tasksRaw ?? [];
    // Накладка нового порядка после переноса — см. pendingOrder.
    const list =
      pendingOrder && pendingOrder.base === tasksRaw
        ? raw.map((task) => {
            const c = pendingOrder.changes.get(task.id);
            return c ? { ...task, ...c } : task;
          })
        : raw;
    return unlinkDeadProjects(alive(list), projectsRaw);
  }, [tasksRaw, projectsRaw, pendingOrder]);
  // Строка под заголовком (макет): «14 активных · 4 на сегодня · 1 просрочена».
  // День — из хука: открытый с вечера список пересчитывает её после полуночи.
  const today = useDayRollover();
  const headerStats = useMemo(() => {
    const open = allTasks.filter((x) => !x.completedAt && !x.frozenAt);
    if (open.length === 0) return undefined;
    const onToday = open.filter((x) => taskOnDay(x, today)).length;
    const late = open.filter((x) => x.dueDate !== null && x.dueDate < today).length;
    const parts = [tPlur(open.length, ['активная', 'активных', 'активных'])];
    if (onToday > 0) parts.push(t('{n} на сегодня', { n: onToday }));
    if (late > 0) parts.push(tPlur(late, ['просрочена', 'просрочены', 'просрочено']));
    // Перенос — только между частями: «1» на одной строке и «просрочена» на
    // другой читались как обрывок.
    return parts.map((p) => p.replace(/ /g, '\u00A0')).join('\u00A0· ');
  }, [allTasks, today]);
  // Уникальные теги из живых задач для фильтра.
  const tagOptions = useMemo(
    () => [...new Set(allTasks.flatMap((task) => task.tags))].sort((a, b) => a.localeCompare(b)),
    [allTasks],
  );
  const tasks = useMemo(
    () => (activeTag ? allTasks.filter((task) => task.tags.includes(activeTag)) : allTasks),
    [allTasks, activeTag],
  );
  // Проекты по sortOrder: новый встаёт наверх (newSortOrder), перенос задаёт место.
  const projects = useMemo(
    () =>
      alive(projectsRaw ?? [])
        .filter((p) => !p.archivedAt)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [projectsRaw],
  );

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  // Иерархия: верхний уровень + подпроекты по родителю. Подпроект с пропавшим
  // родителем (родителя удалили/архивировали) поднимается на верхний уровень.
  const topProjects = useMemo(
    () => projects.filter((p) => !p.parentId || !projectById.has(p.parentId)),
    [projects, projectById],
  );
  // Идёт вложение, а не смена порядка: сигналы на экране должны показывать
  // одно и то же, иначе жест до самого отпускания выглядит переупорядочиванием.
  const nesting = Boolean(draggingProject) && dropParent !== (draggingProject?.parentId ?? null);
  // Линия вставки рисуется РОВНО там, где перенос и правда произойдёт.
  //
  // Раньше условием было «не вложение» — и подпроект, который остаётся внутри
  // своего родителя, получал линию между чужими папками верхнего уровня: она
  // обещала переезд, которого не будет. А при выносе наружу линии не было
  // вовсе, хотя проект действительно менял место (в конец верхнего уровня,
  // позиция при этом не выбирается — значит и обещать её нечем).
  const wasParent = draggingProject?.parentId ?? null;
  const reorderingTop = Boolean(draggingProject) && dropParent === null && wasParent === null;
  const reorderingSubs =
    Boolean(draggingProject) && dropParent !== null && dropParent === wasParent;

  const dropHint = useMemo(() => {
    if (!draggingProject) return '';
    const was = draggingProject.parentId ?? null;
    // Отказ вложить перестаёт быть немым.
    //
    // У проекта, внутри которого уже лежат подпроекты, вкладывать некуда —
    // и раньше это выглядело как непопадание: человек тянул вправо, тянул
    // сильнее, а подпись оставалась «Поменяет порядок». Отличить «я не попал»
    // от «так нельзя» было нечем, и обе жалобы владельца — «тяжело
    // прикрепить» и «нельзя подпроект в подпроект» — приходят из этого
    // одного места.
    // Отказ вложить — с причиной. hoveredRef хранит, над кем стоит палец при
    // сдвиге вправо; если туда нельзя, dropParent остался прежним, и надо
    // объяснить почему, а не молчать «Поменяет порядок».
    if (dropParent === was && hoveredForRefusal) {
      const why = nestRefusal(projects, draggingProject.id, hoveredForRefusal);
      if (why === 'depth') return t('Глубже трёх уровней не поместится');
      if (why === 'cycle') return t('Нельзя вложить проект в его же подпроект');
    }
    // «Останется здесь» было честно, пока подпроект внутри родителя нельзя
    // было переставить вовсе. Теперь можно — и подпись обязана говорить то же,
    // что сделает отпускание, иначе это второе взаимоисключающее обещание
    // рядом с линией вставки.
    if (dropParent === was) return t('Поменяет порядок');
    if (!dropParent) return t('Станет отдельным проектом');
    const name = projects.find((x) => x.id === dropParent)?.name ?? '';
    // «в конец» — не украшение: finish кладёт проект последним в списке нового
    // родителя, позиция пальца при смене уровня не учитывается вовсе. Обещать
    // место рядом значило бы дать второе невыполнимое обещание.
    return t('Внутрь «{name}», в конец', { name });
  }, [draggingProject, dropParent, projects, hoveredForRefusal]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string, Project[]>();
    for (const p of projects) {
      if (!p.parentId || !projectById.has(p.parentId)) continue;
      const arr = map.get(p.parentId);
      if (arr) arr.push(p);
      else map.set(p.parentId, [p]);
    }
    return map;
  }, [projects, projectById]);

  // Синк в ref для обработчиков перетаскивания: они висят на window и читают
  // состояние в момент отпускания пальца, а не в момент подписки.
  useEffect(() => {
    projectNamesRef.current = new Map(projects.map((p) => [p.id, p.name]));
    // Вертикальный порядок считается по секциям верхнего уровня даже при
    // переносе подпроекта: он едет «между проектами», а внутрь какого именно —
    // решает горизонталь пальца.
    projectsRef.current = topProjects;
    // Дети нужны, чтобы знать, куда класть по порядку в новом родителе и
    // можно ли вкладывать вообще (у проекта с детьми — нельзя, уровней два).
    childrenRef.current = childrenByParent;
  }, [projects, topProjects, childrenByParent]);
  // «Пока нет задач» до ответа Dexie — самая заметная ложь в приложении:
  // человек с сотней задач видит её при каждом заходе. Проекты в том же
  // условии: без них список отрисовался бы без разбивки по секциям.
  // Настройки — в том же условии: пока их нет, неизвестно, собирать ли
  // временные задачи отдельно, и список отрисовался бы сгруппированным даже
  // тому, кто группировку выключил. Мелькание порядка при каждом запуске
  // выглядит как «список сам себя перекладывает».
  const loaded = useLoaded(tasksRaw, projectsRaw, settingsRow);

  const activeByProject = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      // Замороженные — в отдельной секции. Спящая задача ручного повтора хоть и
      // отмечена, стоит здесь, на своём месте: она ждёт запуска, а не ушла в архив.
      if ((task.completedAt && !isSleeping(task)) || task.frozenAt) continue;
      const key = task.projectId ?? NONE;
      const arr = map.get(key);
      if (arr) arr.push(task);
      else map.set(key, [task]);
    }
    // Ручной порядок: по sortOrder (перетаскивание задаёт позицию). Временные
    // при включённой группировке уходят в конец — и порядок НА ЭКРАНЕ должен
    // совпасть с порядком в этом массиве: по нему считается зазор вставки при
    // переносе (refreshDrop) и по нему же раздаются sortOrder при отпускании.
    // Разойдись они — задача падала бы не туда, куда человек её вёл.
    for (const arr of map.values())
      arr.sort((a, b) =>
        groupTemporary && Boolean(a.temporary) !== Boolean(b.temporary)
          ? Number(Boolean(a.temporary)) - Number(Boolean(b.temporary))
          : a.sortOrder - b.sortOrder,
      );
    return map;
  }, [tasks, groupTemporary]);
  // Актуальные активные задачи по проектам — для finish-обработчика drag.
  useEffect(() => {
    activeByProjectRef.current = activeByProject;
  }, [activeByProject]);

  // Выполненные сгруппированы по проекту (key = projectId | NONE),
  // внутри группы — по completedAt убыв.
  const completedByProject = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.completedAt || isSleeping(task)) continue;
      const key = task.projectId ?? NONE;
      const arr = map.get(key);
      if (arr) arr.push(task);
      else map.set(key, [task]);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));
    }
    return map;
  }, [tasks]);

  const noProjectTasks = activeByProject.get(NONE) ?? [];
  const noProjectCompleted = completedByProject.get(NONE) ?? [];

  // Замороженные задачи — отдельной секцией внизу (вне активного списка и статистики).
  const frozenTasks = useMemo(
    () =>
      tasks
        .filter((task) => task.frozenAt && !task.completedAt)
        .sort((a, b) => (b.frozenAt ?? '').localeCompare(a.frozenAt ?? '')),
    [tasks],
  );

  function toggle(id: string) {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    void updateSettings({ collapsedProjects: [...next] });
  }

  /** Проект и его родители, от верхнего. Из базы: новый проект в списки экрана
   *  мог ещё не попасть. Отбор — как у списков: без удалённых и архивных. */
  async function pathTo(projectId: string | null) {
    const shown = alive(await db.projects.toArray()).filter((p) => !p.archivedAt);
    const byId = new Map(shown.map((p) => [p.id, p]));
    const path: Project[] = [];
    for (let p = byId.get(projectId ?? ''); p && !path.includes(p); p = byId.get(p.parentId ?? '')) path.unshift(p);
    return path;
  }

  // Подпроект завели в свёрнутом проекте (нижняя строка видна и там) или
  // переложили в него из формы: он не виден ни строкой, ни в счётчике.
  // Раскрываем путь к нему, иначе кажется, что ничего не создалось.
  async function revealProject(id: string) {
    const above = (await pathTo(id)).slice(0, -1);
    if (above.some((p) => collapsed.has(p.id))) {
      const next = new Set(collapsed);
      for (const p of above) next.delete(p.id);
      await updateSettings({ collapsedProjects: [...next] });
    }
    revealNew(id);
  }

  // Задача свёрнутый проект НЕ раскрывает: его свернул человек, а новая видна в
  // числе у имени. К этому имени и докручиваем.
  async function revealTask(id: string) {
    const path = await pathTo((await db.tasks.get(id))?.projectId ?? null);
    const keys = path.length ? path.map((p) => p.id) : [NONE];
    revealNew(keys.find((key) => collapsed.has(key)) ?? id);
  }

  function toggleCompleted(key: string) {
    setExpandedCompleted((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function openTask(task: Task | null, projectId: string | null) {
    setEditingTask(task);
    setTaskDefaultProject(projectId);
    setTaskSheetOpen(true);
  }
  // Один стабильный обработчик на все строки: с инлайн-стрелкой memo у
  // TaskItem не работал бы — новая функция каждый рендер.
  const editTask = useCallback((task: Task) => {
    setEditingTask(task);
    setTaskDefaultProject(task.projectId);
    setTaskSheetOpen(true);
  }, []);

  function openProject(project: Project | null, defaultParentId: string | null = null) {
    setEditingProject(project);
    setProjectDefaultParent(defaultParentId);
    setProjectSheetOpen(true);
  }

  const empty = loaded && allTasks.length === 0 && projects.length === 0;

  /** Число в шапке. Раскрыт — свои задачи: у подпроектов рядом свои числа.
   *  Свёрнут — все невыполненные внутри, вместе с подпроектами: иначе проект, где
   *  задачи лежат только в подпроектах, показывал бы «0», как пустой. */
  const countOf = (p: Project) =>
    [p.id, ...(collapsed.has(p.id) ? descendantsOf(projects, p.id) : [])].reduce(
      (n, id) => n + activeCount(activeByProject.get(id) ?? []),
      0,
    );

  /** «Запустить все» для списка секции — есть только когда есть что запускать. */
  const launchOf = (list: Task[]) => {
    const sleeping = list.filter(isSleeping);
    if (!sleeping.length) return list.some((x) => x.recurrence?.type === 'manual') ? null : undefined;
    return () =>
      void launchTasks(sleeping).then(() =>
        toast(sleeping.length === 1 ? t('Задача запущена') : t('Запущено: {n}', { n: sleeping.length })),
      );
  };

  /** Подпроекты родителя, рекурсивно до MAX_DEPTH.
   *
   *  До 11.09.2026 разметка знала ровно два уровня: topProjects.map, а в
   *  нём subs.map — третьего физически не существовало. Владелец попросил
   *  прикреплять проект вместе с его подпроектами к другому проекту; после
   *  такого переноса появляется третий уровень, и без рекурсии он просто
   *  не отрисовывался бы. Глубина ограничена MAX_DEPTH: глубже телефон не
   *  вмещает. */
  const renderSubtree = (parent: Project, depth: number): ReactNode => {
    if (depth >= MAX_DEPTH + 1) return null;
    const subs = childrenByParent.get(parent.id) ?? [];
    if (!subs.length) return null;
    return (
      <>
        {subs.map((sub, si) => {
          const subList = activeByProject.get(sub.id) ?? [];
          const subDone = completedByProject.get(sub.id) ?? [];
          return (
            <Fragment key={sub.id}>
              {reorderingSubs && dropParent === parent.id && subInsertIndex === si && <DropLine inCard />}
              <SubSection
                project={sub}
                count={countOf(sub)}
                collapsed={collapsed.has(sub.id)}
                onToggle={() => toggle(sub.id)}
                onLaunch={launchOf(subList)}
                dropRef={registerSection}
                highlight={Boolean(draggingTask) && dropKey === sub.id}
                onReorderStart={(at) => onProjectReorderStart(sub, at)}
                isReorderSource={draggingProject?.id === sub.id}
              >
                {subList.length > 0 && (
                  <TaskRowList
                    tasks={subList}
                    projectById={projectById}
                    onEdit={editTask}
                    onDragStart={onDragStart}
                    draggingId={draggingTask?.id ?? null}
                    dropIndex={draggingTask && dropKey === sub.id ? taskDropIndex : null}
                    dividerAt={dividerOf(subList)}
                  />
                )}
                {renderSubtree(sub, depth + 1)}
                {subDone.length > 0 && (
                  <CompletedSubsection
                    tasks={subDone}
                    projectById={projectById}
                    onEdit={editTask}
                    expanded={expandedCompleted.has(sub.id)}
                    onToggle={() => toggleCompleted(sub.id)}
                    progress={projectProgress(subList, subDone)}
                    color={sub.color}
                    inCard
                  />
                )}
                <AddTaskRow
                  onClick={() => openTask(null, sub.id)}
                  onAddSubproject={depth < MAX_DEPTH - 1 ? () => openProject(null, sub.id) : undefined}
                  subproject={{ name: sub.name, onEdit: () => openProject(sub) }}
                />
              </SubSection>
            </Fragment>
          );
        })}
        {reorderingSubs && dropParent === parent.id && subInsertIndex === subs.length && <DropLine inCard />}
      </>
    );
  };

  // «Без проекта» — над проектами (владелец, 16.11.2026, канва
  // design/no-project-top): туда ложится задача из строки быстрого ввода, и под
  // всеми папками она оказывалась в самом низу экрана. С одними выполненными
  // блок остаётся внизу, как раньше: у того, кто всё раскладывает по папкам,
  // верх экрана не занимает свёрнутый архив.
  const noProjectOnTop = noProjectTasks.length > 0;
  const noProjectSection =
    (noProjectTasks.length > 0 || noProjectCompleted.length > 0) && (
      <Section
        title={t('Без проекта')}
        count={activeCount(noProjectTasks)}
        collapsed={collapsed.has(NONE)}
        onToggle={() => toggle(NONE)}
        onLaunch={launchOf(noProjectTasks)}
        dropRef={registerSection}
        dropKey={NONE}
        highlight={Boolean(draggingTask) && dropKey === NONE}
        addRow={<AddTaskRow onClick={() => openTask(null, null)} />}
        after={
          noProjectCompleted.length > 0 && (
            <CompletedSubsection
              tasks={noProjectCompleted}
              projectById={projectById}
              onEdit={editTask}
              expanded={expandedCompleted.has(NONE)}
              onToggle={() => toggleCompleted(NONE)}
            />
          )
        }
      >
        {noProjectTasks.length > 0 && (
          <TaskRowList
            tasks={noProjectTasks}
            projectById={projectById}
            onEdit={editTask}
            onDragStart={onDragStart}
            draggingId={draggingTask?.id ?? null}
            dropIndex={draggingTask && dropKey === NONE ? taskDropIndex : null}
            dividerAt={dividerOf(noProjectTasks)}
          />
        )}
      </Section>
    );

  return (
    <Screen
      title={t('Задачи')}
      subtitle={headerStats}
      right={
        // Шапка по макету 02: календарь и снежинка — две серые кнопки без
        // заливки (решение Влада 20.11.2026; голубой круг снежинки и кнопка
        // фотопанели ушли, «Фото на доску» — в шторке «+»).
        // gap-4: у IconButton -mx-1 и зона касания 44 — при меньшем зазоре
        // центры соседних кнопок сходятся ближе 44px (PROTOCOL §5.1).
        <div className="flex items-center gap-4">
          <IconButton icon={GFaCalendar} size={ICON.base} tone="muted" label={t('Календарь')} to="/calendar" />
          <IconButton
            icon={GFaSnowflake}
            size={ICON.base}
            tone="muted"
            label={t('Заморозить задачи')}
            onClick={() => setFreezeSheetOpen(true)}
          />
        </div>
      }
    >
      {/* Погода, если её перенесли сюда с «Сегодня», — первой (владелец, 21.12.2026). */}
      <TasksWeather />
      {/* Фото-панель — в самом верху, над строкой добавления: так попросил
          владелец (16.11.2026). Пустая она не занимает места. */}
      <PhotoBoard />
      <QuickAddBar onCreated={(id) => void revealTask(id)} />

      {tagOptions.length > 0 && (
        <div className="mb-4">
          <ChipRow>
            <Chip active={activeTag === null} hapticOff={activeTag === null} onClick={() => setActiveTag(null)}>
              {t('Все')}
            </Chip>
            {/* Макет 02: «#» серым, имя тега — основным цветом. У выбранного —
                всё цветом заливки: серое на золоте не читается. */}
            {tagOptions.map((tag) => (
              <Chip
                key={tag}
                active={activeTag === tag}
                onClick={() => setActiveTag(activeTag === tag ? null : tag)}
              >
                {activeTag === tag ? (
                  `#${tag}`
                ) : (
                  <>
                    <span className="mr-0.5 text-lh-text-secondary">#</span>
                    <span className="text-lh-text-primary">{tag}</span>
                  </>
                )}
              </Chip>
            ))}
          </ChipRow>
        </div>
      )}

      {/* Приближение к целям — под строкой добавления и фильтром тегов (как в
          макете). Выше строки не ставим: первое, зачем открывают экран задач, —
          записать задачу. Единственное исключение — фотопанель, по прямой
          просьбе владельца, и пустая она места не занимает. */}
      <GoalsProgress />

      {empty ? (
        <>
          <EmptyState
            icon={SECTION_BY_ID.get('tasks')!.icon}
            title={t('Пока нет задач')}
            hint={t('Напишите задачу в строке выше или нажмите «+». Проекты — папки для задач.')}
          />
          {/* На чистом приложении кнопка «Новый проект» жила только в ветке
              списка — тот, кто хотел сначала завести папки, находил путь лишь
              через форму задачи. Владелец спрашивал про это отдельно. */}
          <button
            onClick={() => openProject(null)}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lh-btn border border-dashed border-lh-border-strong py-3 text-sm font-medium text-lh-text-secondary active:opacity-70"
          >
            <GFaFolderPlus size={ICON.action} /> {t('Новый проект')}
          </button>
        </>
      ) : (
        <>
          {noProjectOnTop && noProjectSection}
          {topProjects.map((p, i) => {
            const list = activeByProject.get(p.id) ?? [];
            const doneList = completedByProject.get(p.id) ?? [];
            return (
              <Fragment key={p.id}>
                {/* Линия вставки — только когда порядок и правда меняется.
                    При вложении finish кладёт проект в конец списка нового
                    родителя, insertIndex не используется вовсе, — а линия всё
                    равно рисовалась и обещала «встанет сюда». Человек видел
                    два взаимоисключающих обещания разом: линию между папками и
                    подпись «Внутрь «Здоровье»». */}
                {reorderingTop && projInsertIndex === i && <DropLine />}
                <Section
                  title={p.name}
                  count={countOf(p)}
                  collapsed={collapsed.has(p.id)}
                  onToggle={() => toggle(p.id)}
                  onEdit={() => openProject(p)}
                  onAdd={() => openTask(null, p.id)}
                  onLaunch={launchOf(list)}
                  color={p.color}
                  dropRef={registerSection}
                  dropKey={p.id}
                  highlight={
                    (Boolean(draggingTask) && dropKey === p.id) ||
                    (nesting && dropParent === p.id)
                  }
                  onReorderStart={(at) => onProjectReorderStart(p, at)}
                  isReorderSource={draggingProject?.id === p.id}
                  addRow={
                    <AddTaskRow
                      onClick={() => openTask(null, p.id)}
                      onAddSubproject={() => openProject(null, p.id)}
                    />
                  }
                  after={
                    doneList.length > 0 && (
                      <CompletedSubsection
                        tasks={doneList}
                        projectById={projectById}
                        onEdit={editTask}
                        expanded={expandedCompleted.has(p.id)}
                        onToggle={() => toggleCompleted(p.id)}
                        progress={projectProgress(list, doneList)}
                        color={p.color}
                      />
                    )
                  }
                >
                  {/* Живые задачи ПЕРВЫМИ, выполненные — под карточкой.
                      
                      Было наоборот: первое, что видно под названием папки, —
                      сделанное. А рядом с ним счётчик самой папки считает
                      только активные, и в одной строке стояли два числа про
                      разное. Список открывают, чтобы увидеть, что осталось. */}
                  {list.length > 0 && (
                    <TaskRowList
                      tasks={list}
                      projectById={projectById}
                      onEdit={editTask}
                      onDragStart={onDragStart}
                      draggingId={draggingTask?.id ?? null}
                      dropIndex={draggingTask && dropKey === p.id ? taskDropIndex : null}
                      dividerAt={dividerOf(list)}
                    />
                  )}
                  {renderSubtree(p, 1)}
                </Section>
              </Fragment>
            );
          })}
          {reorderingTop && projInsertIndex === topProjects.length && <DropLine />}
          {!noProjectOnTop && noProjectSection}

          {/* В списке — тихой строкой, как «+ Добавить задачу» (облик Abacus,
              20.11.2026); пунктирная кнопка осталась только в пустом
              состоянии, где она — главный путь. */}
          <button
            onClick={() => openProject(null)}
            className="flex h-12 w-full items-center gap-3 px-4 text-left text-sm text-lh-text-secondary active:opacity-60"
          >
            <span className="flex w-[22px] shrink-0 justify-center">
              <GFaFolderPlus size={ICON.inline} />
            </span>
            {t('Новый проект')}
          </button>

          {frozenTasks.length > 0 && (
            <div className="mt-12">
              <FrozenSection
                tasks={frozenTasks}
                projectById={projectById}
                collapsed={collapsed.has(FROZEN)}
                onToggle={() => toggle(FROZEN)}
                onEdit={editTask}
              />
            </div>
          )}

          {/* Подсказка жестов — постоянной строкой внизу (макет 02) вместо
              закрываемой карточки над списком: та опускала список в зону
              автопрокрутки переноса и пряталась навсегда после закрытия. */}
          {allTasks.length > 0 && (
            <p className="mt-8 px-6 text-center text-xs leading-snug text-lh-text-secondary">
              {isTouch
                ? t('Свайп вправо — выполнить, влево — «Завтра» или «Удалить». Удерживайте задачу или заголовок папки, чтобы перенести; заголовок вправо — вложить в другую папку, влево — вынести.')
                : t('Потяните задачу мышью вправо — выполнить, влево — «Завтра» или «Удалить». Зажмите задачу или заголовок папки, чтобы перенести; заголовок вправо — вложить в другую папку, влево — вынести.')}
            </p>
          )}
        </>
      )}

      <Fab onClick={() => setCreateChoiceOpen(true)} />

      <Sheet
        open={createChoiceOpen}
        onClose={() => setCreateChoiceOpen(false)}
        title={t('Что создать?')}
      >
        <div className="flex flex-col gap-2 pb-2">
          <Button
            className="w-full"
            onClick={() => {
              setCreateChoiceOpen(false);
              openTask(null, null);
            }}
          >
            <GFaSquareCheck size={ICON.action} /> {t('Новая задача')}
          </Button>
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => {
              setCreateChoiceOpen(false);
              openProject(null);
            }}
          >
            <GFaFolderPlus size={ICON.action} /> {t('Новый проект')}
          </Button>
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => {
              // click() — в том же касании, иначе iOS не откроет выбор файлов.
              boardPhotoInput.current?.click();
              setCreateChoiceOpen(false);
            }}
          >
            <GFaImage size={ICON.action} /> {t('Фото на доску')}
          </Button>
        </div>
      </Sheet>
      <BoardPhotoInput ref={boardPhotoInput} />

      <TaskEditSheet
        open={taskSheetOpen}
        onClose={() => setTaskSheetOpen(false)}
        task={editingTask}
        defaults={{ projectId: taskDefaultProject }}
        onCreated={(id) => void revealTask(id)}
      />
      <ProjectEditSheet
        open={projectSheetOpen}
        onClose={() => setProjectSheetOpen(false)}
        project={editingProject}
        defaults={{ parentId: projectDefaultParent }}
        onPlaced={(id) => void revealProject(id)}
      />
      <FreezeSheet
        key={freezeSheetOpen ? 'freeze-open' : 'freeze-closed'}
        open={freezeSheetOpen}
        onClose={() => setFreezeSheetOpen(false)}
      />

      {/* Плашка-«призрак» у пальца. Внешний узел двигается transform'ом из
          placeGhost (без рендера), внутренний несёт смещение относительно
          пальца — иначе Tailwind-классы -translate-y-1/2 / translate-x-3 и
          позиция дрались бы за одно и то же свойство transform. */}
      {draggingTask && (
        <div
          ref={(el) => {
            // Позицию ставим в момент появления узла, до первого кадра: иначе
            // плашка мелькает из левого верхнего угла.
            ghostRef.current = el;
            placeGhost(el, pointerRef.current.x, pointerRef.current.y);
          }}
          className="pointer-events-none fixed top-0 left-0 z-[70] will-change-transform"
        >
          <div className="max-w-[70vw] -translate-y-1/2 translate-x-3 truncate rounded-xl border border-lh-border-strong bg-lh-surface-2 px-3 py-2 text-sm font-medium opacity-90 shadow-lg shadow-black/30">
            {draggingTask.title}
          </div>
        </div>
      )}
      {draggingProject && (
        <div
          ref={(el) => {
            ghostRef.current = el;
            placeGhost(el, pointerRef.current.x, pointerRef.current.y);
          }}
          className="pointer-events-none fixed top-0 left-0 z-[70] will-change-transform"
        >
          <div className="max-w-[78vw] -translate-y-1/2 translate-x-3 rounded-xl border border-lh-accent bg-lh-surface-2 px-3 py-2 opacity-95 shadow-lg shadow-black/30">
          <span className="flex items-center gap-2 text-sm font-semibold">
            <ProjectDot color={draggingProject.color} />
            <span className="truncate">{draggingProject.name}</span>
          </span>
          {/* Что произойдёт при отпускании — словами, на самой плашке.
              Уровень задаётся горизонталью пальца, а горизонталь — вещь
              неочевидная: без подписи человек отпускает и узнаёт результат
              постфактум. Строка есть всегда, даже когда ничего не меняется, —
              «останется на месте» тоже ответ, и молчание вместо него читалось
              бы как «подсказка сломалась». */}
          <span className="block truncate text-xs font-medium text-lh-accent">
            {dropHint}
          </span>
          </div>
        </div>
      )}
    </Screen>
  );
}
