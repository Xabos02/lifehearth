import { useMemo, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLoaded } from '../../hooks/useLoaded';
import { useDayRollover } from '../../hooks/useDayRollover';
import { GFaCalendar, GFaChevronRight, GFaMagnifyingGlass } from '../../components/ui/glyphs';
import { useToast } from '../../components/ui/toastContext';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import type { Project, Task } from '../../db/types';
import { formatHeaderDate, toKey, todayKey } from '../../lib/dates';
import { taskOnDay } from '../../lib/taskDates';
import { DragBlock } from '../../components/layout/DragBlock';
import { Fab } from '../../components/layout/Fab';
import { Screen } from '../../components/layout/Screen';
import { EmptyState } from '../../components/ui/EmptyState';
import { QuickAddBar } from '../tasks/QuickAddBar';
import { CycleTodayLine } from '../cycle/CycleTodayLine';
import { DRAG_CANCEL_MOVE } from '../tasks/dragTuning';
import { TaskItem } from '../tasks/TaskItem';
import { TaskEditSheet } from '../tasks/TaskEditSheet';
import { moveToToday, repeatsByRule } from '../tasks/taskActions';
import { DayBand } from './DayBand';
import { HiddenPlatesRow, TodayPlate } from './TodayPlate';
import { useDayOpenSnapshot } from './useDayOpenSnapshot';
import { RemindersBlock } from './RemindersBlock';
import { HabitsToday } from '../habits/HabitsToday';
import { EnergyTodayLine } from '../energy/EnergyTodayLine';
import { SportTodayLine } from '../health/SportTodayLine';
import { ProtectDataCard } from './ProtectDataCard';
import { IconButton } from '../../components/ui/IconButton';
import { ICON } from '../../components/ui/icons';
import { t } from '../../lib/i18n';
import { useBlockOrder, useMoveWeather } from '../../hooks/useBlockOrder';
import { useDragOrder } from '../../hooks/useDragOrder';
import { useSettings } from '../../hooks/useSettings';
import { SECTION_BY_ID } from '../../lib/sections';

// Знак раздела «Сегодня» — из реестра (PROTOCOL §20): тот же значок, что у вкладки.
const TodayIcon = SECTION_BY_ID.get('today')!.icon;

// ПОРЯДОК ЭКРАНА: сначала день, потом всё про день.
// Замер до этой правки: лента 1773px при экране 668px, и блок «Задачи
// на сегодня» начинался на 1400-м пикселе — два экрана прокрутки от
// верха. Место занимало служебное: промо защиты данных 237px, пустой
// блок напоминаний 155px, подсказка быстрого ввода 243px. Экран, на
// который приложение открывается, показывал что угодно, кроме того,
// ради чего на него заходят.
// Погода осталась первой намеренно: это одна строка про сегодняшний
// день, а не служебная просьба, и с неё день и начинают смотреть.
// Поля новой задачи и «Энергии» здесь нет: они стоят двумя тонкими строками под
// всеми блоками у всех (Влад, 24.12.2026) — и у того, кто раньше поднял энергию
// выше: незнакомое id из сохранённого порядка orderBlocks отбрасывает.
const BLOCKS = ['weather', 'tasks', 'cycle', 'sport', 'habits', 'reminders'] as const;
type BlockId = (typeof BLOCKS)[number];

/** Название блока у пальца при переносе. */
const BLOCK_LABEL: Record<BlockId, string> = {
  weather: 'Погода',
  tasks: 'Задачи на сегодня',
  cycle: 'Женские дни',
  sport: 'Спорт',
  habits: 'Привычки',
  reminders: 'Напоминания',
};

const blockEl = (id: BlockId) => document.querySelector<HTMLElement>(`[data-block="${id}"]`);

/** Приветствие по времени суток (макет «Сегодня»: крупно — приветствие,
 *  мелко над ним — дата). */
function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h >= 5 && h < 12) return t('Доброе утро');
  if (h >= 12 && h < 18) return t('Добрый день');
  if (h >= 18 && h < 23) return t('Добрый вечер');
  return t('Доброй ночи');
}

/** Список задач в карточке — как в TasksPage. */
function TaskList({
  overdue,
  tasks,
  projectById,
  onEdit,
}: {
  overdue: Task[];
  tasks: Task[];
  projectById: Map<string, Project>;
  onEdit: (t: Task) => void;
}) {
  const toast = useToast();
  const movable = overdue.filter((task) => !repeatsByRule(task)).length;
  // Больше трёх просроченных — одной строкой (канва design/today-overdue, А):
  // шестнадцать старых дел уводили сегодняшние под экран. Свернулись — строка
  // держится, пока экран открыт: иначе третья отметка подряд распускала бы
  // список под пальцем.
  const [fold, setFold] = useState<'none' | 'closed' | 'open'>('none');
  if (fold === 'none' && overdue.length > 3) setFold('closed');
  // Пока переносим и ещё 0,6 с карточка нажатий не берёт: под пальцем вместо
  // кнопки встаёт чужое дело, и второй тап двойного касания его отмечал.
  const [still, setStill] = useState(false);
  // Перенесли — сворачиваем, чтобы было видно, куда дела встали. В той же
  // отрисовке, где они уехали: раньше — карточка на кадр схлопывалась.
  if (still && fold === 'open' && movable === 0) setFold('closed');

  async function moveAll() {
    setStill(true);
    try {
      const undo = await moveToToday(overdue);
      toast(t('Перенесено на сегодня: {n}', { n: movable }), {
        action: { label: t('Вернуть'), onClick: () => void undo() },
      });
    } finally {
      setTimeout(() => setStill(false), 600);
    }
  }

  // Макет: все задачи дня — в ОДНОЙ карточке через разделители; просроченные
  // сверху (их выделяет красная полоса и подпись срока в самой строке),
  // выполненные — внизу, зачёркнутые.
  return (
    <div className={`card divide-y divide-lh-border px-4 ${still ? 'pointer-events-none' : ''}`}>
      {fold !== 'none' && overdue.length > 0 && (
        <OverdueHead
          total={overdue.length}
          movable={movable}
          open={fold === 'open'}
          onToggle={() => setFold(fold === 'open' ? 'closed' : 'open')}
          onMove={() => void moveAll()}
        />
      )}
      {[...(fold === 'closed' ? [] : overdue), ...tasks].map((t) => (
        <TaskItem
          key={t.id}
          inDay
          task={t}
          project={t.projectId ? projectById.get(t.projectId) : null}
          onEdit={onEdit}
        />
      ))}
    </div>
  );
}

/** «Просрочено · N», а в раскрытом — «Перенести всё на сегодня» над списком. */
function OverdueHead({
  total,
  movable,
  open,
  onToggle,
  onMove,
}: {
  total: number;
  /** Сколько из них уедет: все, кроме повторяющихся по расписанию. */
  movable: number;
  open: boolean;
  onToggle: () => void;
  onMove: () => void;
}) {
  return (
    <>
      <div className="-mx-4">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex w-full items-center gap-3 py-3.5 pr-3 pl-4 text-left leading-snug active:opacity-70"
        >
          <span className="flex w-[22px] shrink-0 justify-center text-lh-text-secondary">
            <GFaChevronRight size={ICON.inline} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
          </span>
          <span className="flex-1 whitespace-nowrap tabular-nums text-warning">
            {t('Просрочено')} · {total}
          </span>
          {/* На 320 рядом со счётом не помещается. */}
          {movable === 0 && (
            <span className="hidden truncate text-xs text-lh-text-secondary min-[360px]:inline">{t('повторяющиеся')}</span>
          )}
        </button>
      </div>
      {open && (
        <div className="-mx-4">
          {movable > 0 ? (
            <button
              type="button"
              onClick={onMove}
              className="flex w-full items-start gap-3 py-3 pr-3 pl-4 text-left leading-snug active:opacity-70"
            >
              <span className="mt-0.5 flex w-[22px] shrink-0 justify-center text-lh-accent">
                <GFaCalendar size={ICON.action} />
              </span>
              <span>
                <span className="block font-medium text-lh-accent">{t('Перенести всё на сегодня')}</span>
                {movable < total && (
                  <span className="mt-0.5 block text-xs text-lh-text-secondary">{t('Кроме повторяющихся')}</span>
                )}
              </span>
            </button>
          ) : (
            <p className="py-3 pr-3 pl-12.5 text-xs text-lh-text-secondary">{t('Отметьте или пропустите каждую')}</p>
          )}
        </div>
      )}
    </>
  );
}

/** Главный экран — погода, напоминания (далее) и задачи на сегодня. */
export function TodayPage() {
  // Что было сделано на момент открытия экрана — по этому снимку сворачиваются
  // привычки. Одно решение на полосу и на блоки: иначе они расходятся, и
  // значение показывается дважды.
  const day = useDayOpenSnapshot();
  // Раскрытие свёрнутых блоков по тапу на ячейку полосы дня. Живёт здесь, а не
  // внутри блоков: полоса и блок — разные поддеревья, общего родителя ближе нет.
  const [habitsOpen, setHabitsOpen] = useState(false);
  const habitsCollapsed = day.ready && day.habitsClosed && !habitsOpen;
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  // Открытая с вечера «Сегодня» утром перерисовывается сама: иначе совет
  // спорта оставался вчерашним, а быстрый ввод ставил задачу на вчера, и она
  // сразу была просрочена (аудит 1.64.0, H15, NEW-H-1).
  useDayRollover();
  const today = todayKey();
  // Срок новой задачи — на день, когда открыли форму: перерисовка в полночь
  // иначе меняла бы его под открытой формой, и закрытие без правок
  // спрашивало «Закрыть без сохранения?».
  const [sheetDate, setSheetDate] = useState(today);

  // Сырые значения держим отдельно: undefined значит «Dexie ещё не ответил»,
  // и это не то же самое, что «задач нет». Склей их — и на первом кадре
  // самого посещаемого экрана вспыхивает «На сегодня задач нет».
  const tasksRaw = useLiveQuery(() => db.tasks.toArray(), []);
  const projectsRaw = useLiveQuery(() => db.projects.toArray(), []);
  const loaded = useLoaded(tasksRaw, projectsRaw);
  const tasks = alive(tasksRaw ?? []);
  const projects = alive(projectsRaw ?? []);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const byPriorityThenOrder = (a: Task, b: Task) =>
    b.priority - a.priority || a.sortOrder - b.sortOrder;
  // Внутри сегодняшнего дня — по времени (утренние выше), затем приоритет.
  const byTimeThenPriority = (a: Task, b: Task) =>
    (a.dueTime ?? '99:99').localeCompare(b.dueTime ?? '99:99') || byPriorityThenOrder(a, b);

  const overdue = tasks
    .filter((t) => !t.completedAt && !t.frozenAt && t.dueDate !== null && t.dueDate < today)
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || byPriorityThenOrder(a, b));

  const todayOpen = tasks
    .filter((t) => !t.completedAt && !t.frozenAt && taskOnDay(t, today))
    .sort(byTimeThenPriority);
  // Просроченная, закрытая сегодня, остаётся зачёркнутой и идёт в счёт:
  // иначе «0 из 2» после отметки превращалось в «0 из 1».
  const todayDone = tasks
    .filter(
      (t) =>
        t.completedAt &&
        (taskOnDay(t, today) ||
          (t.dueDate !== null && t.dueDate < today && toKey(new Date(t.completedAt)) === today)),
    )
    .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));

  function openEdit(t: Task) {
    setEditing(t);
    setSheetDate(todayKey());
    setSheetOpen(true);
  }

  const settings = useSettings();
  const name = settings.profile?.name?.trim();
  const hello = name ? `${greeting()}, ${name}` : greeting();
  const totalToday = overdue.length + todayOpen.length + todayDone.length;

  const noTasks = overdue.length === 0 && todayOpen.length === 0 && todayDone.length === 0;

  // Порядок по умолчанию и почему он такой — в BLOCKS; человек переставляет
  // блоки удержанием (канва design/move-blocks, выбран А).
  const { order, move } = useBlockOrder('today', BLOCKS);
  const moveWeather = useMoveWeather();
  // Плашка, за которую взяли блок: у неё своё меню, а погоду примет «Задачи».
  const [plate, setPlate] = useState<string | null>(null);
  const { drag, start, lineAt, ghost } = useDragOrder<BlockId>({
    rowEl: blockEl,
    // Полоса дня, взятая не за погоду, — ячейки сил и привычек.
    label: (id) => t(id === 'weather' && plate !== 'weather' ? 'Сегодня коротко' : BLOCK_LABEL[id]),
    onDrop: move,
    onTab: () => moveWeather('tasks'),
    // Удержание здесь ещё и открывает меню плашки: дрожь пальца его не гасит.
    slop: DRAG_CANCEL_MOVE,
  });
  // Взяли за плашку — знак «взял» даёт её меню, и подпись у пальца появляется,
  // когда палец пошёл. Меню нет — показываем сразу, как на «Ещё».
  const taken = drag && (drag.moved || !plate) ? drag.id : null;
  const blocks: Record<BlockId, ReactNode> = {
    // Полоса дня: погода и закрытые привычки. Незакрытые остаются списком —
    // они отмечаются одним тапом прямо отсюда. Подробности — в DayBand.
    weather: <DayBand showHabits={habitsCollapsed} onToggleHabits={() => setHabitsOpen((v) => !v)} />,
    tasks: noTasks ? (
      loaded && <EmptyState icon={TodayIcon} title={t('На сегодня задач нет')} hint={t('Добавьте задачу кнопкой +')} />
    ) : (
      <section className="mb-5">
        <div className="mb-2.5 flex items-end justify-between gap-3 px-1">
          <h2 className="lh-section">{t('Задачи на сегодня')}</h2>
          <span className="text-xs tabular-nums text-lh-text-secondary">
            {t('{done} из {total} готово', { done: todayDone.length, total: totalToday })}
          </span>
        </div>
        {/* key — день: оставленный с вечера экран утром решает заново, иначе одно
            вчерашнее дело вставало свёрнутой строкой «Просрочено · 1». */}
        <TaskList key={today} overdue={overdue} tasks={[...todayOpen, ...todayDone]} projectById={projectById} onEdit={openEdit} />
      </section>
    ),
    // Строка раздела «Женские дни». Сама решает, показываться ли: без
    // включённого переключателя и без данных цикла ничего не рисует.
    cycle: <CycleTodayLine />,
    // Строка спорта: что сегодня по ритму и отметка одним жестом. Сама
    // решает, показываться ли: до первой тренировки и при скрытом
    // разделе — ничего.
    sport: (
      <TodayPlate id="sport">
        <SportTodayLine />
      </TodayPlate>
    ),
    habits: (
      <TodayPlate id="habits">
        <HabitsToday collapsed={habitsCollapsed} />
      </TodayPlate>
    ),
    reminders: (
      <TodayPlate id="reminders">
        <RemindersBlock />
      </TodayPlate>
    ),
  };

  return (
    <Screen
      stretch
      title={hello}
      titleHiddenPrefix={t('Сегодня')}
      eyebrow={formatHeaderDate()}
      right={
        <IconButton icon={GFaMagnifyingGlass} size={ICON.base} label={t('Поиск')} to="/search" />
      }
    >
      {/* Всё, что ниже задач, прижато к низу экрана: в день без задач «Спорт» не
          висит посередине (Влад, 31.12.2026). Держит его распорка после задач;
          экран заполнен — она пустая, и лента идёт подряд. Распорка в общем
          списке, а не две обёртки: блок, перенесённый через задачи, иначе
          пересоздавался бы и моргал. */}
      {order.flatMap((id) => [
        <DragBlock
          key={id}
          id={id}
          onGrab={(at, target) => {
            const held = target.closest<HTMLElement>('[data-plate]')?.dataset.plate ?? null;
            setPlate(held);
            start(id, at, order.filter((x) => Boolean(blockEl(x)?.offsetHeight)), held === 'weather' ? 'tasks' : null);
          }}
          dimmed={taken === id}
          line={lineAt(id)}
        >
          {blocks[id]}
        </DragBlock>,
        id === 'tasks' && <div key="gap" aria-hidden className="mt-auto" />,
      ])}
      <div>
        {/* Служебная строка — под блоками дня: единственный блок экрана, который
            просит что-то у человека, а не показывает его день. */}
        <ProtectDataCard />

        {/* Новая задача и силы — двумя тонкими строками под блоками, чтобы не
            занимать место у дня (Влад, 24.12.2026; канва design/today-bottom, А).
            Их не переносят, но убрать удержанием можно, как любую плашку. */}
        <TodayPlate id="quick-add">
          <QuickAddBar plate defaultDueDate={todayKey} />
        </TodayPlate>
        <TodayPlate id="energy">
          <EnergyTodayLine />
        </TodayPlate>

        {/* Убранные удержанием плашки — здесь же и возвращаются (канва
            «Сегодня — удаление и возврат плашек», выбран А). Последней: строка
            встаёт в полосу слева от «+». */}
        <HiddenPlatesRow />
      </div>
      {taken && ghost('block-ghost')}

      <Fab
        onClick={() => {
          setEditing(null);
          setSheetDate(todayKey());
          setSheetOpen(true);
        }}
      />
      <TaskEditSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        task={editing}
        defaults={{ dueDate: sheetDate }}
      />
    </Screen>
  );
}
