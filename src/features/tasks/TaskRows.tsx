import { Fragment } from 'react';
import {
  GFaChevronDown,
  GFaChevronRight,
  GFaFolderPlus,
  GFaPen,
  GFaPlus,
  GFaRepeat,
  GFaSnowflake,
  GFaSun,
} from '../../components/ui/glyphs';
import type { Project, Task } from '../../db/types';
import { t } from '../../lib/i18n';
import { describeRecurrence } from '../../lib/recurrence';
import { TaskItem } from './TaskItem';
import { ICON } from '../../components/ui/icons';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { useToast } from '../../components/ui/toastContext';
import { toneVars } from '../../lib/colors';
import { formatDueDate, formatRu, toKey } from '../../lib/dates';
import { unfreezeAll, unfreezeTask } from './taskActions';

// Строки и мелкие блоки раздела «Задачи»: точка проекта, строки задач, линии
// вставки при переносе, строка «+ Добавить задачу», свёрнутые группы
// выполненных и замороженных.
//
// Вынесено из TasksPage.tsx перемещением, без изменения логики: файл экрана
// дорос до 1777 строк, и правки владельца приходятся в том числе сюда.
// Комментарии сохранены целиком — в них причины, по которым эти блоки
// выглядят именно так.

/** Цветная точка проекта — вместо эмодзи в заголовке и на плашке переноса
 *  (облик Abacus, макет 02, решение Влада 20.11.2026). Эмодзи проекта в базе
 *  остаётся: это выбор человека, просто список его больше не рисует. */
export function ProjectDot({ color }: { color: string }) {
  return <span aria-hidden className="user-tone size-2.5 shrink-0 rounded-full" style={{ ...toneVars(color), background: 'var(--tone)' }} />;
}

/** Строки задач — без своей карточки: карточкой служит секция проекта, где
 *  под задачами стоят подпроекты и «+ Добавить задачу» (макет 02). Родитель
 *  обязан быть divide-y с px-4: строка TaskItem сама выходит на -mx-4. */
export function TaskRowList({
  tasks,
  projectById,
  onEdit,
  muted,
  onDragStart,
  draggingId,
  dropIndex,
  dividerAt,
}: {
  tasks: Task[];
  projectById: Map<string, Project>;
  onEdit: (task: Task) => void;
  muted?: boolean;
  /** Передаётся только в активных секциях — включает drag переноса. */
  onDragStart?: (task: Task, at: { x: number; y: number; pointerId: number }) => void;
  /** id перетаскиваемой задачи для визуального сигнала источника. */
  draggingId?: string | null;
  /** Зазор вставки перетаскиваемой задачи (0..N) — рисуем линию. null — нет. */
  dropIndex?: number | null;
  /** С какого места начинаются временные задачи — там подпись. null — нет. */
  dividerAt?: number | null;
}) {
  return (
    <>
      {tasks.map((task, i) => (
        <Fragment key={task.id}>
          {dividerAt === i && (
            // Подпись, а не вторая карточка: разрыв на два блока сломал бы
            // счёт зазора вставки при переносе, а глазу хватает и строки.
            <p className="lh-section px-0 pt-3 pb-1">
              {t('Временные')}
            </p>
          )}
          <TaskItem
            task={task}
            project={task.projectId ? (projectById.get(task.projectId) ?? null) : null}
            onEdit={onEdit}
            onDragStart={onDragStart}
            isDragSource={draggingId === task.id}
            dropEdge={
              dropIndex === i ? 'top' : dropIndex === tasks.length && i === tasks.length - 1 ? 'bottom' : null
            }
            hideProject
            launchable={!muted}
          />
        </Fragment>
      ))}
    </>
  );
}

/** Свёрнутая по умолчанию под-секция выполненных задач внутри группы (#13). */
export function CompletedSubsection({
  tasks,
  projectById,
  onEdit,
  expanded,
  onToggle,
  progress = null,
  color,
  inCard = false,
}: {
  tasks: Task[];
  projectById: Map<string, Project>;
  onEdit: (task: Task) => void;
  expanded: boolean;
  onToggle: () => void;
  /** Доля сделанных разовых задач проекта (projectProgress); null — без полоски. */
  progress?: number | null;
  /** Цвет заливки полоски — цвет проекта. */
  color?: string;
  /** Внутри карточки родителя (подпроект): строкой с разделителем, а
   *  раскрытый список — строками той же карточки, не второй карточкой в первой. */
  inCard?: boolean;
}) {
  return (
    <div className={inCard ? '-mx-4' : 'mt-2'}>
      <button
        onClick={onToggle}
        aria-expanded={expanded}
        // min-h-11: без него строка 41.8px — 44 держались только на кегле 17px,
        // который text-sm до 11.10.2026 не мог перебить (index.css).
        className={`flex min-h-11 w-full items-center gap-1.5 py-2.5 text-left text-sm text-lh-text-secondary active:opacity-60 ${
          inCard ? 'pr-3 pl-4' : 'px-1'
        }`}
      >
        <GFaChevronRight
          size={ICON.inline}
          className={`shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
        />
        <span>{t('Выполненные')}</span>
        <span className="text-xs">{tasks.length}</span>
        {/* Полоска выполнения — в этой же строке, а не своей: экран не растёт
            ни на пиксель (вариант Б канвы design/project-progress, выбор
            владельца 16.11.2026). Цифра несёт значение, полоска — образ:
            заливка цветом проекта, в светлой теме он темнее (user-tone).
            Дорожка — border-strong: surface-2 в светлой давал 1.06 к фону,
            пустой части полоски на экране не было. */}
        {progress !== null && (
          <span className="ml-3 flex min-w-0 flex-1 items-center gap-2.5">
            <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-lh-border-strong" aria-hidden>
              <span
                className="user-tone block h-1 rounded-full transition-[width] duration-300 motion-reduce:transition-none"
                style={{ ...toneVars(color || 'var(--lh-accent)'), width: `${progress}%`, background: 'var(--tone)' }}
              />
            </span>
            {/* Диктору — со смыслом, а не «Выполненные 7 70%» двумя числами подряд. */}
            <span className="shrink-0 text-xs tabular-nums" aria-hidden>{progress}%</span>
            <span className="sr-only">{t('Пройдено {v}%', { v: progress })}</span>
          </span>
        )}
      </button>
      {/* Раскрывается прямо в поток, без своей прокрутки.
          
          Была коробка max-h-72 с overflow-y-auto: 288 пикселей со вторым
          скроллом ВНУТРИ страничного. Палец, крутящий список, попадал в неё и
          вместо страницы прокручивал коробку — список под пальцем застревал
          без всякой причины. Длинный список выполненных лучше листать вместе
          со всей страницей: он всё равно свёрнут по умолчанию. */}
      {expanded && (
        <div
          className={
            inCard
              ? 'divide-y divide-lh-border border-t border-lh-border px-4'
              : 'card mt-1 divide-y divide-lh-border px-4'
          }
        >
          <TaskRowList tasks={tasks} projectById={projectById} onEdit={onEdit} muted />
        </div>
      )}
    </div>
  );
}

/** Секция «Заморожено» — задачи на паузе. Каждую можно разморозить, либо все разом.
 *
 *  Место и поведение — наши (внизу списка, сворачивается, «Разморозить всё»),
 *  облик — строки групп Abacus (макет 02): плитка 32 со снежинкой на морозной
 *  подложке, подпись «Время для них остановлено с …», число цветом мороза. */
export function FrozenSection({
  tasks,
  projectById,
  collapsed,
  onToggle,
  onEdit,
}: {
  tasks: Task[];
  projectById: Map<string, Project>;
  collapsed: boolean;
  onToggle: () => void;
  onEdit: (task: Task) => void;
}) {
  const toast = useToast();
  // С какого дня стоит время: самая ранняя заморозка среди лежащих здесь.
  const since = tasks.reduce<string | null>(
    (min, task) => (task.frozenAt && (!min || task.frozenAt < min) ? task.frozenAt : min),
    null,
  );
  return (
    <section>
      {/* Подпись — под строкой с «Разморозить всё», на всю ширину: внутри
          кнопки сворачивания она ужималась до трёх строк. */}
      <div className="mb-2 flex items-center gap-3 px-1">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lh-sm bg-frost/15 text-frost">
          <GFaSnowflake size={ICON.inline} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3">
            <button
              onClick={onToggle}
              aria-expanded={!collapsed}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left"
            >
              <h2 className="text-sm">{t('Заморожено')}</h2>
              <span className="text-xs text-frost tabular-nums">{tasks.length}</span>
              <GFaChevronDown
                size={ICON.inline}
                className={`shrink-0 text-lh-text-secondary transition-transform ${collapsed ? '-rotate-90' : ''}`}
              />
            </button>
            <button
              onClick={() => void unfreezeAll().then(() => toast(t('Все задачи разморожены')))}
              className={`shrink-0 px-2 py-1 text-sm font-medium text-frost active:opacity-60 ${HIT_SLOP_44}`}
            >
              {t('Разморозить всё')}
            </button>
          </div>
          {/* -mt-2 заводит подпись на нижние 8px кнопки сворачивания (min-h-11
              держит зону 44): без pointer-events-none тап по этой полосе
              попадал бы в текст, а не в кнопку. */}
          {since && (
            <p className="pointer-events-none -mt-2 text-xs text-lh-text-secondary">
              {t('Время для них остановлено с {date}', { date: formatRu(toKey(new Date(since))) })}
            </p>
          )}
        </div>
      </div>
      {!collapsed && (
        <div className="card divide-y divide-lh-border px-4">
          {tasks.map((task) => {
            const project = task.projectId ? projectById.get(task.projectId) : null;
            return (
              <div key={task.id} className="-mx-4 flex items-center gap-3 py-3.5 pr-3 pl-4">
                {/* min-h-11: название 17/leading-snug и строка меты дают 43px —
                    на пиксель меньше нормы зоны касания. */}
                <button onClick={() => onEdit(task)} className="min-h-11 min-w-0 flex-1 text-left active:opacity-70">
                  <p lang="ru" className="break-words text-pretty hyphens-auto leading-snug">{task.title}</p>
                  {/* Мета через « · », как у строки задачи (макет 02). */}
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-lh-text-secondary">
                    {[
                      task.dueDate && (
                        <span key="d">
                          {formatDueDate(task.dueDate)}
                          {task.dueTime ? `, ${task.dueTime}` : ''}
                        </span>
                      ),
                      task.recurrence && (
                        <span key="r" className="flex items-center gap-1">
                          <GFaRepeat size={ICON.inline} />
                          {describeRecurrence(task.recurrence)}
                        </span>
                      ),
                      project && <span key="p" className="truncate">{project.name}</span>,
                    ]
                      .filter(Boolean)
                      .flatMap((part, i) => (i ? [<span key={`s${i}`} aria-hidden>·</span>, part] : [part]))}
                  </div>
                </button>
                <button
                  onClick={() => void unfreezeTask(task).then(() => toast(t('Разморожено')))}
                  aria-label={t('Разморозить задачу')}
                  // Тёплое солнце-«разморозка» — контраст к голубой теме секции.
                  className={`flex size-9 shrink-0 items-center justify-center rounded-full bg-warning/15 text-warning active:opacity-70 ${HIT_SLOP_44}`}
                >
                  <GFaSun size={ICON.action} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Линия-индикатор вставки при перетаскивании проекта — показывает, куда он встанет.
 *  inCard — между подпроектами внутри карточки родителя: на всю её ширину. */
export function DropLine({ inCard = false }: { inCard?: boolean }) {
  return (
    <div
      className={`flex items-center gap-2 ${inCard ? '-mx-4 px-4 py-1.5' : 'mx-1 mb-4'}`}
      aria-hidden
      data-testid="project-drop-line"
    >
      <span className="size-3 shrink-0 rounded-full bg-lh-accent" />
      <span className="h-1.5 flex-1 rounded-full bg-lh-accent" />
    </div>
  );
}

/** «+ Добавить задачу» — последняя строка карточки проекта (макет 02): плюс в
 *  колонке чекбокса, текст серым. «Подпроект» — тихой второй кнопкой справа
 *  в той же строке: в макете его нет, а заводить подпроект отсюда привыкли.
 *
 *  С subproject это строка раскрытого подпроекта: сюда ушли папка, карандаш и
 *  «+» из его заголовка (Влад, 21.12.2026). Здесь папка — одним значком: с
 *  подписью и карандашом «Добавить задачу» не помещалось бы уже на 375px. Имя
 *  подпроекта — в подписях для читалки: внизу вложенных подпроектов такие
 *  строки идут подряд, и на слух они были бы одинаковыми. */
export function AddTaskRow({
  onClick,
  onAddSubproject,
  subproject,
}: {
  onClick: () => void;
  onAddSubproject?: () => void;
  subproject?: { name: string; onEdit: () => void };
}) {
  const label = (text: string) => (subproject ? `${text}: ${subproject.name}` : text);
  return (
    <div className="-mx-4 flex items-center">
      <button
        onClick={onClick}
        aria-label={label(subproject ? t('Добавить задачу в подпроект') : t('Добавить задачу'))}
        className="flex h-12 min-w-0 flex-1 items-center gap-3 px-4 text-left text-sm text-lh-text-secondary active:opacity-60"
      >
        <span className="flex w-[22px] shrink-0 justify-center">
          <GFaPlus size={ICON.inline} />
        </span>
        {/* Без truncate: на 320px подпись встаёт в две строки и видна целиком. */}
        <span className="min-w-0">{t('Добавить задачу')}</span>
      </button>
      {onAddSubproject && (
        <button
          onClick={onAddSubproject}
          aria-label={label(t('Добавить подпроект'))}
          className={`flex h-12 shrink-0 items-center text-sm text-lh-text-secondary active:opacity-60 ${
            subproject ? 'w-12 justify-center' : 'gap-1.5 px-4'
          }`}
        >
          <GFaFolderPlus size={ICON.inline} /> {!subproject && t('Подпроект')}
        </button>
      )}
      {subproject && (
        <button
          onClick={subproject.onEdit}
          aria-label={label(t('Редактировать подпроект'))}
          className="flex size-12 shrink-0 items-center justify-center text-lh-text-secondary active:opacity-60"
        >
          <GFaPen size={ICON.inline} />
        </button>
      )}
    </div>
  );
}
