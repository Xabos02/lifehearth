import { Fragment, memo, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { Project, Task } from '../../db/types';
import { HIT_SLOP_44, TaskCheck } from '../../components/ui/Checkbox';
import { Haptic } from '../../components/ui/Haptic';
import { PhotoViewer } from '../../components/ui/PhotoViewer';
import { useToast } from '../../components/ui/toastContext';
import { useDayRollover } from '../../hooks/useDayRollover';
import { db } from '../../db/db';
import { remove, restore, update } from '../../db/repo';
import { cancelReminder, scheduleReminder } from '../../lib/push';
import { addDaysKey, formatDueDate, formatRu, toKey, todayKey } from '../../lib/dates';
import { addMinutesToTime, formatDueRange } from '../../lib/taskDates';
import { describeRecurrence, nextOccurrence } from '../../lib/recurrence';
import { getLang, t, tPlur } from '../../lib/i18n';
import { isSleeping, launchTasks, skipTask, toggleTask } from './taskActions';
import { taskText } from './taskText';
import { ICON } from '../../components/ui/icons';
import { buzz } from '../../lib/feedback';
import {
  GFaBell,
  GFaCopy,
  GFaForwardStep,
  GFaImageSolid,
  GFaRepeat,
  GFaSnowflake,
  GFaSquareCheck,
} from '../../components/ui/glyphs';

const PRIORITY_BAR: Record<number, string> = {
  3: 'bg-danger',
  2: 'bg-warning',
  1: 'bg-lh-text-secondary/75',
  0: 'bg-transparent',
};

/** «сегодня» / «вчера» / «20 октября» — день отметки в середине фразы. */
function doneOn(iso: string): string {
  return midPhraseDay(toKey(new Date(iso)));
}

/** «Сегодня»/«Завтра»/«Вчера» приходят с заглавной — в середине фразы строчная.
 *  short — «14 дек.» для узкой строки меты (макет 02: «Повторится 14 дек.»). */
function midPhraseDay(key: string, short = false): string {
  const d = formatDueDate(key);
  if (d !== formatRu(key)) return d.toLowerCase();
  if (!short) return d;
  // Год — когда он другой: «Завтра · Повторится 14 дек.» читалось как тот же день.
  const year = key.slice(0, 4) === todayKey().slice(0, 4) ? '' : getLang() === 'ru' ? ' yyyy' : ', yyyy';
  return formatRu(key, (getLang() === 'ru' ? 'd MMM' : 'MMM d') + year);
}

const ACTIONS_WIDTH = 152; // ширина блока действий слева (две кнопки)
const SWIPE_THRESHOLD = 40; // меньше — считается тапом
const SWIPE_ACTIVATE = 14; // порог распознавания жеста: меньше — ничего не двигаем
const LONG_PRESS_MS = 400; // удержание без движения → старт drag-режима
const DRAG_CANCEL_MOVE = 8; // горизонт/вертикаль сдвиг, отменяющий long-press

/** Строка задачи: чекбокс, заголовок, метаданные. Тап — редактирование,
 *  свайп влево — действия (Завтра/Удалить), свайп вправо — выполнить.
 *  Удержание ~400мс без движения (когда передан onDragStart) — старт
 *  drag-режима переноса между проектами (логику переноса ведёт TasksPage). */
/** Строка задачи. memo: при переносе перерисовывается вся страница на каждое
 *  смещение линии вставки, а строкам, чьи задача и проект не менялись,
 *  перерисовываться незачем. Пропсы стабильны: task/project — те же объекты
 *  из ответа базы, обработчики — useCallback у родителя. */
export const TaskItem = memo(function TaskItem({
  task,
  project,
  onEdit,
  onDragStart,
  isDragSource = false,
  dropEdge = null,
  hideProject = false,
  launchable = false,
  inDay = false,
}: {
  task: Task;
  project?: Project | null;
  onEdit?: (t: Task) => void;
  /** Опциональный: вызывается при long-press со стартовыми координатами пальца.
   *  Места без него (Today/Calendar/GoalDetail) просто не получают drag. */
  onDragStart?: (t: Task, at: { x: number; y: number; pointerId: number }) => void;
  /** Управляемый родителем визуальный сигнал «эта задача сейчас тащится». */
  isDragSource?: boolean;
  /** Линия вставки при переносе — у верхнего края строки или (последний зазор
   *  списка) у нижнего. Рисуется поверх строки и не занимает высоты: линия в
   *  потоке (было: отдельный блок 17px между строками) сдвигала на 17px всё
   *  ниже себя на каждом переезде — строку под пальцем, на автопрокрутке
   *  каждую проезжающую строку, при смене цели весь хвост списка. Владелец:
   *  «когда я перемещаю задачи, мой экран начинает дёргаться». */
  dropEdge?: 'top' | 'bottom' | null;
  /** Скрыть метку проекта — на TasksPage задача уже под заголовком проекта. */
  hideProject?: boolean;
  /** ↻ у спящей задачи ручного повтора — только в живом списке «Задач»: там
   *  она стоит на своём месте. В «Сделано» на «Сегодня» её нет: запуск —
   *  дело проекта. */
  launchable?: boolean;
  /** Список одного дня («Сегодня», день «Календаря»): день и так назван над
   *  списком — в мете только время, без «Сегодня» золотом в каждой строке
   *  (макет Abacus 01). Просрочка и срок-период пишутся как везде. */
  inDay?: boolean;
}) {
  const toast = useToast();
  // Строка в memo: перерисовка списка её не задевает, поэтому на смену суток
  // она подписана сама — иначе вчерашний срок после полуночи оставался «Сегодня».
  const today = useDayRollover();
  const done = Boolean(task.completedAt);
  // Спит: ручной повтор отмечен и ждёт, когда его запустят снова.
  const sleeping = launchable && isSleeping(task);
  // Где включён drag — глушим нативное выделение/лупу/callout iOS, иначе
  // удержание шлёт строке pointercancel и перенос срывается.
  const draggable = Boolean(onDragStart);
  const showProject = Boolean(project) && !hideProject;
  const frozen = task.frozenAt != null;
  const overdue = !done && !frozen && task.dueDate !== null && task.dueDate < today;
  const checklistDone = task.checklist.filter((i) => i.done).length;
  const photoCount = task.photos?.length ?? 0;

  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  // moved — был ли горизонтальный свайп; longPressed — сработал ли long-press
  // (тогда дальнейшие move/up в этой строке игнорируются: жест ведёт TasksPage).
  const drag = useRef({
    x: 0,
    y: 0,
    dx: 0,
    moved: false,
    longPressed: false,
    pointerId: 0,
    axis: 'none' as 'none' | 'x' | 'y', // directional lock: ось жеста, пока не определена — не свайпим
  });
  // Порог «выполнить» уже отозвался вибрацией в этом жесте — второй раз не надо.
  const swipeBuzzed = useRef(false);
  const [viewerAt, setViewerAt] = useState<number | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rowRef = useRef<HTMLDivElement>(null);

  // Снять «drag-режим» строки: вернуть touch-action и отпустить захват указателя.
  const endRowDrag = () => {
    const el = rowRef.current;
    if (!el) return;
    el.style.touchAction = '';
    try {
      el.releasePointerCapture(drag.current.pointerId);
    } catch {
      /* указатель уже отпущен */
    }
  };

  // Снятие взведённого удержания живёт в ref: им же вешается и снимается
  // сторож окна, а removeEventListener сверяет функции по идентичности —
  // пересоздай её на рендере, и сторож остался бы висеть.
  const cancelRef = useRef<() => void>(() => {});
  useEffect(() => {
    cancelRef.current = () => {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = undefined;
      window.removeEventListener('pointerup', cancelRef.current);
      window.removeEventListener('pointercancel', cancelRef.current);
    };
    // Подстраховка: снять висящий таймер при размонтировании строки.
    return () => cancelRef.current();
  }, []);
  const clearLongPress = () => cancelRef.current();

  // Отпускание пальца ловим на ОКНЕ, а не только на самой строке.
  //
  // Ровно тот же провал, что уже починен у заголовков проектов: обработчик
  // строки видит отпускание, лишь когда оно пришло в неё. Палец соскользнул на
  // соседнюю строку, список перерисовало, экран сменился — события нет, таймер
  // остаётся взведённым и срабатывает уже ПОСЛЕ конца касания. Перенос задачи
  // начинается без пальца, плашка приклеивается к экрану, и убрать её нечем:
  // pointerup больше не придёт. Окно видит конец касания всегда.
  const armReleaseGuard = () => {
    window.addEventListener('pointerup', cancelRef.current);
    window.addEventListener('pointercancel', cancelRef.current);
  };

  const handleToggle = async () => {
    setDx(0);
    const next = await toggleTask(task);
    if (!done && task.recurrence?.type === 'manual') toast(t('Сделано · запустите снова, когда пора'));
    // «Завтра» и «Сегодня» приходят с заглавной — в середине фразы строчная.
    if (next) {
      const d = formatDueDate(next);
      toast(t('Повторится {date}', { date: d === formatRu(next) ? d : d.toLowerCase() }));
    }
  };

  const handleTomorrow = () => {
    setDx(0);
    const dueDate = addDaysKey(todayKey(), 1);
    // Начало окна не может оказаться позже нового дедлайна: окно из будущего
    // схлопывается в завтрашний день.
    const startDate = task.startDate && task.startDate > dueDate ? dueDate : (task.startDate ?? null);
    void update(db.tasks, task.id, { dueDate, startDate });
    // Переносим и пуш-напоминание (иначе оно осталось бы на сегодня, а завтра
    // не сработало бы). scheduleReminder сам снимет пуш, если времени нет.
    // Отмеченной — никакого: спящая ручная задача стоит в живом списке, и
    // свайп по ней иначе ставил бы пуш о сделанном.
    if (!done) void scheduleReminder({ ...task, dueDate });
    toast(t('Перенесено на завтра'));
  };

  const handleSkip = async () => {
    setDx(0);
    await skipTask(task);
    toast(
      // Ручной повтор пропускается как разовая задача (skipTask).
      task.recurrence && task.recurrence.type !== 'manual'
        ? t('Пропущено · к следующему повтору')
        : t('Пропущено · перенесено на сегодня'),
    );
  };

  const handleDelete = () => {
    // Без вопроса: удаление мягкое, и плашка «Вернуть» отменяет его одним
    // касанием (макет: «Удалено · Вернуть» вместо системного confirm).
    void cancelReminder(task.id, task.remindBefore != null);
    void remove(db.tasks, task.id);
    toast(t('Задача удалена'), { action: { label: t('Вернуть'), onClick: () => void restore(db.tasks, task.id) } });
  };

  const handleCopy = async () => {
    setDx(0);
    // Запись — прямо в обработчике нажатия, без await перед ней: iPhone
    // пускает в буфер только из самого касания.
    try {
      await navigator.clipboard.writeText(taskText(task));
      toast(t('Скопировано'));
    } catch {
      toast(t('Не удалось скопировать. Откройте задачу и выделите текст'));
    }
  };

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      dx,
      moved: false,
      longPressed: false,
      pointerId: e.pointerId,
      axis: 'none',
    };
    swipeBuzzed.current = false;
    setDragging(true);
    // Long-press → drag-режим. Армируем только там, где перенос поддержан, и
    // не под «Скопировать»: неспешный тап по ней иначе поднимал бы строку в
    // перенос вместо копии. Свайп с этого места работает — от правого края
    // его и начинают.
    // Прежний таймер снимаем всегда: второй палец на иконке иначе оставил бы
    // удержание первого взведённым.
    clearLongPress();
    if (onDragStart && !(e.target as Element).closest('[data-copy-task]')) {
      longPressTimer.current = setTimeout(() => {
        drag.current.longPressed = true;
        setDragging(false); // прекращаем визуальный свайп: жест ушёл в drag
        setDx(0);
        // Палец ещё неподвижен — самое время заблокировать нативный скролл для
        // этого касания (иначе вертикальный перенос iOS заберёт под скролл и
        // оборвёт pointercancel) и удержать события на строке через захват.
        const el = rowRef.current;
        if (el) {
          el.style.touchAction = 'none';
          try {
            el.setPointerCapture(drag.current.pointerId);
          } catch {
            /* указатель уже неактивен */
          }
        }
        // Палец, которым начат жест: без него любое чужое отпускание —
        // ладонь, второй большой палец — прилетало в общий обработчик окна и
        // коммитило перенос там, где задача в этот момент оказалась.
        onDragStart(task, {
          x: drag.current.x,
          y: drag.current.y,
          pointerId: drag.current.pointerId,
        });
      }, LONG_PRESS_MS);
      armReleaseGuard();
    }
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current.longPressed) return; // жест ведёт TasksPage
    if (e.buttons === 0) return;
    const d = e.clientX - drag.current.x;
    const dy = e.clientY - drag.current.y;
    // Любое заметное движение (по X — свайп, по Y — скролл) отменяет long-press.
    if (Math.abs(d) > DRAG_CANCEL_MOVE || Math.abs(dy) > DRAG_CANCEL_MOVE) {
      clearLongPress();
    }
    // Directional lock: пока движение мало — ничего не двигаем (убирает выезд
    // плашки от лёгкого касания). Как только ось определилась — фиксируем её:
    // вертикаль = скролл (свайп заблокирован), горизонталь = свайп действий.
    if (drag.current.axis === 'none') {
      if (Math.abs(d) < SWIPE_ACTIVATE && Math.abs(dy) < SWIPE_ACTIVATE) return;
      drag.current.axis = Math.abs(d) > Math.abs(dy) ? 'x' : 'y';
      drag.current.moved = true; // определившееся движение — это не тап
    }
    if (drag.current.axis === 'y') return; // вертикальный скролл — не свайпим
    // Свайп вправо перешёл порог: отпустишь — задача выполнится. Только Android,
    // на iPhone сигнал — сама плашка (PROTOCOL §6.4). Влево — без отклика.
    if (!swipeBuzzed.current && drag.current.dx + d > SWIPE_THRESHOLD) {
      swipeBuzzed.current = true;
      buzz();
    }
    setDx(Math.max(-ACTIONS_WIDTH, Math.min(ACTIONS_WIDTH, drag.current.dx + d)));
  };
  const onUp = () => {
    endRowDrag(); // вернуть touch-action и отпустить захват (касание завершено)
    clearLongPress();
    if (drag.current.longPressed) return; // перенос завершит TasksPage
    setDragging(false);
    // Решение принимаем снаружи setState-апдейтера: побочный эффект внутри
    // апдейтера в StrictMode вызывался бы дважды → дубль toggleTask.
    if (dx > SWIPE_THRESHOLD) {
      void handleToggle(); // свайп вправо — выполнить (handleToggle сам сбросит dx)
    } else if (dx < -SWIPE_THRESHOLD) {
      setDx(-ACTIONS_WIDTH);
    } else {
      setDx(0);
    }
  };
  const onClick = () => {
    if (drag.current.longPressed) return; // это был старт переноса, не тап
    if (drag.current.moved) return; // это был свайп, не тап
    if (dx !== 0) {
      setDx(0); // открыты действия — закрываем
      return;
    }
    onEdit?.(task);
  };

  // Части меты по порядку макета 02. Срок: сегодня — золотом, просрочено —
  // предупреждением «Просрочено · вчера»; у отмеченной цвета нет.
  const meta: ReactNode[] = [];
  const bell = task.remindBefore != null && Boolean(task.dueDate);
  if (frozen)
    meta.push(
      <span className="flex items-center gap-1 text-frost">
        <GFaSnowflake size={ICON.inline} />
        {t('заморожено')}
      </span>,
    );
  if (task.dueDate && !(inDay && !overdue && !task.startDate && !task.dueTime)) {
    const time = task.dueTime
      ? `, ${task.dueTime}${task.duration ? `–${addMinutesToTime(task.dueTime, task.duration)}` : ''}`
      : '';
    const when = task.startDate ? formatDueRange(task.startDate, task.dueDate) : formatDueDate(task.dueDate);
    meta.push(
      overdue ? (
        <span className="text-warning">
          {t('Просрочено')} · {task.startDate ? when : midPhraseDay(task.dueDate)}
          {time}
        </span>
      ) : inDay && !task.startDate ? (
        <span className="tabular-nums">{time.slice(2)}</span>
      ) : (
        <span className={!done && task.dueDate === today ? 'text-lh-accent' : ''}>
          {when}
          {time}
        </span>
      ),
    );
  }
  if (sleeping && task.completedAt) meta.push(<span>{t('сделано {date}', { date: doneOn(task.completedAt) })}</span>);
  if (task.skippedCount)
    meta.push(
      <span className="text-warning">
        {t('пропущено')}
        {task.skippedCount > 1 ? ` ×${task.skippedCount}` : ''}
      </span>,
    );
  if (task.recurrence)
    // Ручной повтор даты не знает — его запускают сами: значок и «Вручную».
    meta.push(
      task.recurrence.type === 'manual' ? (
        <span className="flex items-center gap-1">
          <GFaRepeat size={ICON.inline} />
          {describeRecurrence(task.recurrence)}
        </span>
      ) : (
        <span>{t('Повторится {date}', { date: midPhraseDay(nextOccurrence(task.recurrence, task.dueDate), true) })}</span>
      ),
    );
  if (showProject && project) meta.push(<span className="truncate">{project.name}</span>);
  if (task.checklist.length > 0)
    meta.push(
      <span className="flex items-center gap-1 tabular-nums">
        <GFaSquareCheck size={ICON.inline} />
        {t('{a} из {b}', { a: checklistDone, b: task.checklist.length })}
      </span>,
    );
  // Золотая капсула сама отделена от соседей — точки вокруг неё не нужны.
  const capsuleAt = photoCount > 0 && !done ? meta.length : -1;
  if (photoCount > 0)
    meta.push(
      // Снимки — подписью «2 фото», а не миниатюрами (макет 02). Подпись —
      // кнопка: тап открывает просмотр, а не форму задачи — прикрепляют фото
      // именно чтобы его рассмотреть. Капсулой — чтобы отметка не терялась
      // среди серых соседей (канва design/visible-details, выбор владельца
      // 23.12.2026); у сделанной задачи она гаснет вместе со строкой, как срок.
      <button
        type="button"
        aria-label={t('Открыть фото')}
        onClick={(e) => {
          e.stopPropagation();
          // Удержание и свайп заканчиваются кликом тоже — но это не
          // тап по фото, и просмотрщик им открывать нельзя.
          if (drag.current.longPressed || drag.current.moved) return;
          setViewerAt(0);
        }}
        className={`inline-flex items-center gap-1 active:opacity-70 ${HIT_SLOP_44} ${
          done ? '' : 'rounded-full bg-lh-accent-dim px-2 py-0.5 font-medium text-lh-accent'
        }`}
      >
        <GFaImageSolid size={ICON.inline} />
        {tPlur(photoCount, ['фото', 'фото', 'фото'])}
      </button>,
    );
  for (const tag of task.tags) meta.push(<span>#{tag}</span>);

  return (
    <div className="relative -mx-4 overflow-hidden">
      {/* inset-x-4 — ширина прежней линии (по контенту карточки, а не от края
          до края); z-[1] — над фоном строки, внутри своего контекста .card. */}
      {dropEdge && (
        <span
          aria-hidden
          data-testid="task-drop-line"
          className={`pointer-events-none absolute inset-x-4 z-[1] h-1 rounded-full bg-lh-accent ${
            dropEdge === 'top' ? 'top-0' : 'bottom-0'
          }`}
        />
      )}
      {/* Действия рендерим ТОЛЬКО при свайпе влево. В покое (dx=0) красной
          кнопки нет в DOM — иначе на iOS она торчала квадратным углом за
          скругление родительской .card (translateX у строки ломает обрезку). */}
      {dx < 0 && (
        <div className="absolute inset-y-0 right-0 flex">
          <button
            type="button"
            onClick={handleTomorrow}
            className="flex w-[76px] items-center justify-center bg-lh-surface-2 text-sm font-medium text-lh-accent"
          >
            {t('Завтра')}
          </button>
          <button
            type="button"
            onClick={handleDelete}
            className="flex w-[76px] items-center justify-center bg-danger-fill text-sm font-medium text-white"
          >
            {t('Удалить')}
          </button>
        </div>
      )}
      {/* role/tabIndex/onKeyDown: строка открывается и с клавиатуры, и
          скринридером — раньше тап был единственным путём. Именно role, а не
          <button>: внутри уже лежат кнопки (чекбокс, фото, «пропустить»),
          вложенные button невалидны. Клавиша зовёт onEdit напрямую, минуя
          флаги свайпа в onClick. */}
      <div
        ref={rowRef}
        data-task-id={task.id}
        role="button"
        tabIndex={0}
        aria-label={task.title}
        onKeyDown={(e) => {
          // Enter на галочке, фото или «пропустить» всплывает сюда, и
          // preventDefault погасил бы их собственный клик.
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onEdit?.(task);
          }
        }}
        // gap-3, а не gap-2.5: зона касания чекбокса выходит за него на 11px,
        // и при зазоре 10px ложилась на соседнюю кнопку (тогда — миниатюру
        // фото, теперь — «2 фото» в начале меты; сторож перекрытий считает
        // честно). Отступы строки — макет 02: pl-4 pr-3 py-3.5.
        className={`relative flex touch-pan-y items-start gap-3 bg-lh-surface py-3.5 pr-3 pl-4 ${
          draggable ? 'select-none [-webkit-user-select:none] [-webkit-touch-callout:none]' : ''
        } ${isDragSource ? 'scale-[0.97] opacity-40' : ''}`}
        style={{
          // transform только во время свайпа: translateX(0px) в покое сам по
          // себе ломал обрезку строки по скруглению .card на WebKit.
          transform: isDragSource ? undefined : dx !== 0 ? `translateX(${dx}px)` : undefined,
          transition: dragging ? 'none' : 'transform 0.2s, opacity 0.15s',
        }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onClick={onClick}
      >
        {/* Макет: приоритет — полоса у самого левого края карточки, а не
            отдельная колонка внутри строки. */}
        <span aria-hidden className={`absolute inset-y-3 left-0 w-1 rounded-r ${PRIORITY_BAR[task.priority]}`} />
        {/* mt-0.5 — квадрат 22 по центру первой строки названия (17/leading-snug). */}
        <span className="mt-0.5 flex shrink-0">
          <TaskCheck checked={done} onChange={handleToggle} color={project?.color} />
        </span>
        <div className="min-w-0 flex-1">
          {!done && (
            // Иконки — float'ом в первой строке названия, а не колонкой: место
            // они берут только у неё, вторая и дальше, заметки и мета идут во
            // всю ширину (канва design/task-copy, вариант Б). Высота 23px
            // меньше строки названия (23,4) — иначе float съел бы и вторую.
            //
            // «Скопировать» — крайняя в каждой строке, «пропустить» — левее:
            // стой у края она, палец, привыкший к копии, помечал бы
            // просроченную задачу пропущенной. gap 22 — между центрами 44.
            // «Пропустить» не слева от чекбокса: там она сдвигала строку
            // вправо и её зона ложилась на зону чекбокса.
            <span className="float-right mt-px ml-1 flex gap-[22px]">
              {overdue && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleSkip();
                  }}
                  aria-label={t('Пропущено — не выполнено')}
                  className={`top-px flex size-[22px] shrink-0 items-center justify-center rounded-[6px] active:scale-90 ${HIT_SLOP_44}`}
                  style={{ color: 'var(--app-warning)' }}
                >
                  <GFaForwardStep size={ICON.base} />
                </button>
              )}
              <button
                type="button"
                data-copy-task
                onClick={(e) => {
                  e.stopPropagation();
                  // Свайп с иконки тоже кончается кликом — это не копия, и
                  // щелчка быть не должно (PROTOCOL §6.4).
                  if (drag.current.moved) {
                    e.preventDefault();
                    return;
                  }
                  void handleCopy();
                }}
                aria-label={t('Скопировать текст задачи')}
                className={`top-px flex size-[22px] shrink-0 items-center justify-center text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44}`}
              >
                <GFaCopy size={ICON.action} />
                <Haptic />
              </button>
            </span>
          )}
          {/* text-pretty + hyphens-auto: длинные слова переносятся по слогам с
              дефисом, а не прыгают целиком на новую строку, оставляя дыры. */}
          <p
            lang="ru"
            className={`break-words text-pretty hyphens-auto leading-snug ${done ? 'text-lh-text-secondary line-through decoration-lh-text-tertiary' : ''}`}
          >
            {task.title}
          </p>
          {task.notes && (
            <p className="mt-1 whitespace-pre-line break-words text-xs leading-relaxed text-lh-text-secondary">
              {task.notes}
            </p>
          )}
          {(meta.length > 0 || bell) && (
            // Мета одной строкой через « · » (макет 02): срок, повтор, чек-лист,
            // теги текстом, фото капсулой; колокольчик — в конце без точки. Строка нужна
            // и одному колокольчику: на «Сегодня» у задачи без времени срок не
            // пишется (inDay), а напоминание есть.
            //
            // Отступ справа — только при фото: «2 фото» — кнопка, и под
            // иконками первой строки её зона 44 легла бы на их зоны.
            <div
              className={`mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-lh-text-secondary ${
                photoCount > 0 && !done ? (overdue ? 'pr-20' : 'pr-9') : ''
              }`}
            >
              {meta.map((part, i) => (
                <Fragment key={i}>
                  {i > 0 && i !== capsuleAt && i - 1 !== capsuleAt && <span aria-hidden>·</span>}
                  {part}
                </Fragment>
              ))}
              {/* Без условия на dueTime: напоминание у задачи без времени
                  приходит утром, и колокольчик обязан это показывать. */}
              {bell && (
                <span className="flex items-center" aria-label={t('Напоминание включено')}>
                  <GFaBell size={ICON.inline} />
                </span>
              )}
            </div>
          )}
        </div>
        {sleeping && (
          // Запуск — круглая кнопка справа, как «Разморозить» у замороженных:
          // строка спящей задачи той же высоты, что обычная (канва
          // design/manual-repeat, вариант А).
          <button
            onClick={(e) => {
              e.stopPropagation();
              // Свайп и удержание тоже кончаются кликом — это не тап по ↻.
              if (drag.current.longPressed || drag.current.moved) return;
              void launchTasks([task]).then(() => toast(t('Задача запущена')));
            }}
            aria-label={t('Запустить снова')}
            className={`flex size-9 shrink-0 items-center justify-center self-center rounded-full bg-lh-accent-dim text-lh-accent active:opacity-70 ${HIT_SLOP_44}`}
          >
            <GFaRepeat size={ICON.action} />
          </button>
        )}
      </div>
      {viewerAt != null && task.photos && (
        <PhotoViewer
          photos={task.photos}
          index={viewerAt}
          onClose={() => setViewerAt(null)}
        />
      )}
    </div>
  );
});
