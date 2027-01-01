import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLoaded } from '../../hooks/useLoaded';
import { updateSettings, useSettings } from '../../hooks/useSettings';
import {
  GFaCheck,
  GFaChevronDown,
  GFaChevronLeft,
  GFaChevronRight,
  GFaCircleCheck,
  GFaEllipsis,
  GFaFolder,
  GFaFolderOpen,
  GFaFolderPlus,
  GFaMagnifyingGlass,
  GFaPen,
  GFaBars,
  GFaSquare,
  GFaSquareCheck,
  GFaSquareCheckSolid,
  GFaThumbtack,
  GFaTrashCan,
} from '../../components/ui/glyphs';
import { useNavigate } from 'react-router';
import { Fab } from '../../components/layout/Fab';
import { Screen } from '../../components/layout/Screen';
import { EmptyState } from '../../components/ui/EmptyState';
import { IconButton } from '../../components/ui/IconButton';
import { Sheet } from '../../components/ui/Sheet';
import { SearchField } from '../../components/ui/Input';
import { db } from '../../db/db';
import { alive, remove, restore, update } from '../../db/repo';
import type { Note, NoteFolder } from '../../db/types';
import { toneOnDark } from '../../lib/colors';
import { toKey, todayKey } from '../../lib/dates';
import { getLang, t, tPlur } from '../../lib/i18n';
import { findMatches, searchDoc, searchQuery, snippet } from '../../lib/searchText';
import { previewWhen } from '../family/chats';
import { Highlight } from '../search/Highlight';
import { SimilarHeading } from '../search/SimilarHeading';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { FolderSheet } from './FolderSheet';
import { folderIcon } from './folderIcon';
import { checklistProgress } from './checklist';
import { recoverUnsaved } from './unsavedNote';
import { countNotesDeep, flattenTree, folderMoveTargets, notesAt, reorderWithin } from './folderTree';
import { useHoldToReorder } from '../tasks/useHoldToReorder';
import { buzz } from '../../lib/feedback';
import { ICON } from '../../components/ui/icons';
import { useToast } from '../../components/ui/toastContext';
import { SECTION_BY_ID } from '../../lib/sections';
import { noteSearch } from './noteSearch';

// Знак раздела «Заметки» — из реестра (PROTOCOL §20): тот же значок, что у вкладки.
const NotesIcon = SECTION_BY_ID.get('notes')!.icon;

/** HTML заметки → плоский текст для превью/поиска (с переносами на блоках).
 *
 *  Пустой аргумент — законный случай, а не небрежность: запись может приехать
 *  синком с устройства другой версии или из восстановленной копии, где поля
 *  content не оказалось. Без этой строки первая же такая заметка роняла ВЕСЬ
 *  экран («Что-то пошло не так»), потому что рендер списка падал на
 *  undefined.replace — из-за одной битой записи человек терял доступ ко всем
 *  своим заметкам сразу. */
function htmlToText(html: string | null | undefined): string {
  const withBreaks = (html ?? '')
    .replace(/<\/?(?:div|p|li|h1|h2|ul|ol|blockquote)[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  // Все HTML-сущности декодируем корректно через textarea (а не вручную).
  const ta = document.createElement('textarea');
  ta.innerHTML = withBreaks;
  return ta.value
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Порядок «По названию»: А→Я по языку интерфейса, «Без названия» — в конец
 *  (пустая строка иначе встала бы первой). */
function byTitle(a: Note, b: Note): number {
  const x = (a.title || '').trim();
  const y = (b.title || '').trim();
  return Number(!x) - Number(!y) || x.localeCompare(y, getLang());
}

/** Строка заметки со свайпом влево для удаления (pointer events — тач и мышь). */
const EMPTY_SET: ReadonlySet<string> = new Set();

/** Плитка папки: значок Font Awesome на подложке цвета папки 14% (облик
 *  Abacus, макет 04, решение Влада 20.11.2026: значок вместо эмодзи; в базе
 *  эмодзи остаётся, значок выводится из него — folderIcon).
 *
 *  Цвет значка — правило пользовательского цвета на тексте (PROTOCOL §1.8),
 *  класс .project-count: в тёмной теме цвет папки, в светлой серый. Замер по
 *  всему набору: в тёмной худший — «Каменный», 3.21 на своей подложке (порог
 *  иконки 3), чёрный светлеет до серого; в светлой цвет папки проваливает 3
 *  почти весь (белый — 1.0). У открытой папки под строкой ещё и золото: там
 *  одиннадцать цветов темнее 3, и значок светлеет. Страж — тест «папки
 *  заметок» в contrast.spec. */
function FolderTile({ folder, current = false }: { folder: NoteFolder; current?: boolean }) {
  const Icon = folderIcon(folder.emoji);
  // Цвет — на плитке, а не на svg: style значка перебил бы overflow:visible,
  // который fa() ставит широким значкам (дом, самолёт), и их края срезались бы.
  return (
    <span
      className="project-count flex size-8 shrink-0 items-center justify-center rounded-lh-sm"
      style={{ background: `${folder.color}24`, '--project-color': toneOnDark(folder.color, current ? 4.2 : undefined) } as CSSProperties}
    >
      {/* eslint-disable-next-line react-hooks/static-components -- folderIcon отдаёт постоянный значок из реестра модуля: тип между рендерами не меняется */}
      <Icon size={ICON.inline} className="shrink-0" aria-hidden />
    </span>
  );
}

/** Строка папки: тап открывает, удержание — берёт для перестановки.
 *
 *  Та же машина удержания, что у проектов в «Задачах» (400 мс без движения,
 *  сжатие как отклик). Перестановка — только внутри уровня, как в Apple
 *  Notes; «бросить папку на папку = вложить» не делаем: на тачскрине в вебе
 *  «между» и «на» ловятся плохо, а вложение уже есть через «Переместить
 *  папку» в шите. Удержание без движения ничего не меняет. */
function FolderRow({
  folder,
  count,
  onOpen,
  onReorderStart,
  dimmed,
  depth,
  current,
}: {
  folder: NoteFolder;
  count: number;
  onOpen: () => void;
  onReorderStart: (at: { x: number; y: number; pointerId: number }) => void;
  dimmed: boolean;
  /** Уровень в дереве шторки: подпапка — с отступом, как в «Куда перенести?». */
  depth: number;
  /** Папка открыта сейчас — строка подсвечена. */
  current: boolean;
}) {
  const { headerProps } = useHoldToReorder(onReorderStart, onOpen);
  return (
    <button
      {...headerProps}
      // Узел строки для замера при переносе ищется по этому атрибуту:
      // второй ref на кнопку не повесить — ref уже принадлежит хуку.
      data-folder-id={folder.id}
      aria-current={current ? 'page' : undefined}
      style={depth > 0 ? { paddingLeft: `${16 + depth * 24}px` } : undefined}
      // min-h, а не h-14 макета: длинное имя переносится, а не режется.
      className={`flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left select-none active:opacity-80 [-webkit-touch-callout:none] [-webkit-user-select:none] ${
        dimmed ? 'opacity-40' : ''
      } ${current ? 'bg-lh-accent-dim' : ''}`}
    >
      <FolderTile folder={folder} current={current} />
      <span className="min-w-0 flex-1 break-words">{folder.name}</span>
      {/* Серого на золотой подложке нет (PROTOCOL §1.2): у открытой папки счётчик
          давал 3.96 при 4.5 в тёмной — на подсветке он основным цветом. */}
      <span className={`shrink-0 text-sm tabular-nums ${current ? 'text-lh-text-primary' : 'text-lh-text-secondary'}`}>{count}</span>
      <GFaChevronRight
        size={ICON.inline}
        className={`shrink-0 ${current ? 'text-lh-text-primary' : 'text-lh-text-secondary'}`}
        aria-hidden
      />
    </button>
  );
}

/** Линия «встанет сюда» между строками папок. */
function FolderDropLine() {
  return <div className="mx-4 my-0.5 h-0.5 rounded-full bg-lh-accent" aria-hidden />;
}

function NoteRow({
  note,
  onOpen,
  onDelete,
  onMoveToFolder,
  selecting = false,
  selected = false,
  onToggle,
  tile = false,
  q = '',
  folder,
}: {
  /** Плитка закреплённой заметки (макет: две в ряд, превью в несколько строк). */
  tile?: boolean;
  note: Note;
  onOpen: () => void;
  onDelete: () => void;
  /** Долгое нажатие — перенос в папку. Свайп по строке уже занят удалением, а
   *  перетаскивать строку пальцем через весь список к нужной папке на телефоне
   *  мучительно. */
  onMoveToFolder: () => void;
  /** Режим выбора нескольких: тап — отметка вместо открытия, свайп и
   *  удержание выключены, слева кружок. Как в Apple Notes после «Выбрать заметки». */
  selecting?: boolean;
  selected?: boolean;
  onToggle?: () => void;
  /** Идёт поиск: вместо начала текста — место совпадения, ниже — папка. */
  q?: string;
  folder?: string;
}) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const drag = useRef({ x: 0, dx: 0, moved: false });

  const text = useMemo(() => htmlToText(note.content), [note.content]);
  // Без заголовка — «Без названия» серым, а текст целиком уходит в превью
  // (облик Abacus, макет 04, решение Влада 20.11.2026). Раньше заголовком
  // становилась первая строка текста.
  const title = (note.title || '').trim();
  const progress = useMemo(() => checklistProgress(note.content), [note.content]);
  // Первую строку текста режем, только когда она и есть заголовок (редактор
  // выводит note.title из первой строки — deriveTitle). Если контент
  // начинается с собственного текста, прежняя безусловная обрезка оставляла
  // карточку без превью вовсе.
  const lines = text.split('\n');
  // startsWith, а не равенство: заголовок режется на 300 символов, и у
  // длинной первой строки (например, строки вставленной таблицы) он никогда
  // не совпадал целиком — в карточке под заголовком шло его же начало.
  const body = (title && lines[0]?.trim().startsWith(title) ? lines.slice(1).join(' ') : text).trim();
  // Пробелы схлопнуты, как в запросе: колонки таблицы разделяют два неразрывных.
  // 24 знака до совпадения: дальше слово ушло бы за вторую строку.
  const preview = q ? snippet(body.replace(/\s+/g, ' '), q, 24) : body;
  // Миниатюра — первая картинка заметки. Только встроенная (data:): чужой
  // адрес в старой или синкнутой записи потянул бы сеть прямо из списка.
  const thumb = useMemo(() => /<img[^>]+src="(data:image\/[^"]+)"/i.exec(note.content ?? '')?.[1], [note.content]);
  // Даты относительные, как у Abacus: в строке сегодня — время, вчера —
  // «Вчера», раньше — «12 нояб.»; на плитке сегодня — «сегодня».
  const locale = getLang() === 'ru' ? 'ru-RU' : 'en-US';
  const when = tile
    ? toKey(new Date(note.updatedAt)) === todayKey()
      ? t('сегодня')
      : previewWhen(note.updatedAt, new Date(), locale, t('вчера'))
    : previewWhen(note.updatedAt, new Date(), locale, t('Вчера'));

  const holdRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const heldRef = useRef(false);

  const cancelHold = () => {
    clearTimeout(holdRef.current);
    holdRef.current = undefined;
  };

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (selecting) return; // в режиме выбора строка — просто кнопка-отметка
    drag.current = { x: e.clientX, dx, moved: false };
    setDragging(true);
    heldRef.current = false;
    // 500 мс — обычный порог долгого нажатия в iOS. Меньше — срабатывает при
    // обычном тапе, больше — человек успевает решить, что ничего не работает.
    holdRef.current = setTimeout(() => {
      if (drag.current.moved) return; // это свайп, а не удержание
      heldRef.current = true;
      // Отклик обязателен: без него неясно, что удержание засчиталось.
      buzz(12); // только Android, PROTOCOL §6.4
      onMoveToFolder();
    }, 500);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (selecting || e.buttons === 0) return;
    const d = e.clientX - drag.current.x;
    if (Math.abs(d) > 6) {
      drag.current.moved = true;
      cancelHold(); // палец поехал — это свайп
    }
    setDx(Math.max(-88, Math.min(0, drag.current.dx + d)));
  };
  const onUp = () => {
    cancelHold();
    setDragging(false);
    setDx((cur) => (cur < -44 ? -88 : 0));
  };
  const onClick = () => {
    if (selecting) {
      onToggle?.();
      return;
    }
    if (drag.current.moved || heldRef.current) return; // свайп или удержание, не тап
    if (dx !== 0) {
      setDx(0); // открыт — закрываем
      return;
    }
    onOpen();
  };

  const titleEl = (cls: string) => (
    <p className={`break-words leading-snug ${cls} ${title ? '' : 'text-lh-text-secondary'}`}>
      {title ? <Highlight text={title} q={q} /> : t('Без названия')}
    </p>
  );
  const folderEl = folder && (
    <p className="mt-1 flex items-center gap-1.5 text-xs text-lh-text-secondary">
      <GFaFolder size={ICON.inline} className="shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{folder}</span>
    </p>
  );
  const count = progress && t('{done} из {total}', { done: progress.done, total: progress.total });

  return (
    // Плитка — своя карточка; строка списка — ряд внутри общей карточки
    // (облик Abacus, макет 04): углы ей обрезает карточка-список.
    <div className={`relative overflow-hidden ${tile ? 'h-full rounded-lh-card' : ''}`}>
      {/* Кнопку рендерим ТОЛЬКО при свайпе. В покое (dx=0) её нет в DOM —
          значит ничему просвечивать в скруглённых углах карточки (на iOS
          overflow:hidden не клипает строку с transform, и красный угол торчал
          постоянно). */}
      {dx < 0 && (
        <button
          type="button"
          onClick={onDelete}
          className={`absolute inset-y-0 right-0 flex w-[88px] items-center justify-center bg-danger-fill text-sm font-medium text-white ${
            tile ? 'rounded-r-lh-card' : ''
          }`}
        >
          {t('Удалить')}
        </button>
      )}
      <div
        // Выделение текста здесь запрещено намеренно. Строка списка — кнопка,
        // а не текст для копирования: удержание на ней открывает выбор папки,
        // и по дороге iOS успевала выделить заголовок синим и показать своё
        // меню «Скопировать / Найти». Два действия на один жест, и оба видны
        // одновременно. [-webkit-touch-callout:none] убирает системное меню,
        // select-none — саму подсветку.
        role={selecting ? 'checkbox' : undefined}
        aria-checked={selecting ? selected : undefined}
        // Фон у строки свой: под ней во время свайпа лежит красная кнопка.
        className={`relative flex touch-pan-y items-start select-none [-webkit-touch-callout:none] [-webkit-user-select:none] ${
          tile ? 'card h-full gap-2 p-4' : 'gap-3 bg-lh-surface px-4 py-3.5'
        }`}
        style={{
          // transform только во время свайпа: translateX(0px) в покое сам по
          // себе ломал обрезку по скруглению на WebKit.
          transform: dx !== 0 ? `translateX(${dx}px)` : undefined,
          transition: dragging ? 'none' : 'transform 0.2s',
        }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onClick={onClick}
      >
        {selecting && (
          <span
            aria-hidden
            className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${
              selected ? 'bg-lh-accent text-lh-bg' : 'border-2 border-lh-text-secondary'
            }`}
          >
            {selected && <GFaCheck size={ICON.inline} />}
          </span>
        )}
        {note.pinned && !tile && <GFaThumbtack size={ICON.inline} className="mt-1 shrink-0 text-lh-accent" />}
        {tile ? (
          <div className="min-w-0 flex-1">
            {titleEl('line-clamp-3 text-sm font-semibold')}
            {progress && !q ? (
              // Первые три пункта — как в макете: сделанный зачёркнут серым
              // с золотой галочкой.
              <ul className="mt-2.5 space-y-1.5 text-xs">
                {progress.first.map((it, i) => (
                  <li
                    key={i}
                    className={`flex items-center gap-2 ${it.done ? 'text-lh-text-secondary line-through' : ''}`}
                  >
                    {it.done ? (
                      <GFaSquareCheckSolid size={ICON.inline} className="shrink-0 text-lh-accent" aria-hidden />
                    ) : (
                      <GFaSquare size={ICON.inline} className="shrink-0 text-lh-text-secondary" aria-hidden />
                    )}
                    <span className="min-w-0 truncate">{it.text}</span>
                  </li>
                ))}
              </ul>
            ) : (
              preview && (
                <p className="mt-2.5 line-clamp-4 break-words text-xs leading-snug text-lh-text-secondary">
                  <Highlight text={preview} q={q} />
                </p>
              )
            )}
            {folderEl}
            <p className="mt-3 text-2xs tabular-nums text-lh-text-secondary">
              {count ? `${count} · ${when}` : when}
            </p>
          </div>
        ) : (
          <>
            <div className="min-w-0 flex-1">
              {titleEl('line-clamp-2')}
              {/* У списка задач важно не начало текста, а сколько осталось —
                  ради этого в него и заглядывают из общего списка. */}
              {count && !q ? (
                <p className="mt-1 flex items-center gap-1.5 text-xs text-lh-text-secondary">
                  <span className="tabular-nums">{when} ·</span>
                  <GFaSquareCheck size={ICON.inline} className="shrink-0" aria-hidden />
                  <span className="tabular-nums">{count}</span>
                </p>
              ) : (
                <p className="mt-1 line-clamp-2 break-words text-xs leading-snug text-lh-text-secondary">
                  <span className="tabular-nums">{when}</span>
                  {preview && (
                    <>
                      {' · '}
                      <Highlight text={preview} q={q} />
                    </>
                  )}
                </p>
              )}
              {folderEl}
            </div>
            {thumb && (
              <img
                src={thumb}
                alt=""
                loading="lazy"
                decoding="async"
                className="size-14 shrink-0 rounded-lh-sm object-cover"
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

// Открытая папка живёт в модуле: маршрут /notes/:id размонтирует экран списка
// целиком, и state внутри компонента терял папку — возврат из заметки всегда
// выкидывал в корень (вопреки прежнему комментарию, который это обещал).
// С вложенными папками терялась бы вся глубина. Отдельный маршрут на папку —
// лишняя сущность: адрес заметки важен (шарится, восстанавливается), адрес
// папки — нет.
let lastOpenFolder: string | null = null;

export function NotesPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [query, setQuery] = useState(noteSearch.query);
  useEffect(() => {
    noteSearch.query = '';
  }, []);
  // Открытая папка. null — корень, «Все заметки».
  const [openFolder, setOpenFolderState] = useState<string | null>(lastOpenFolder);
  const setOpenFolder = (id: string | null) => {
    lastOpenFolder = id;
    setOpenFolderState(id);
  };
  const [folderSheet, setFolderSheet] = useState<NoteFolder | 'new' | null>(null);
  // Режим переноса: выбрана заметка или папка, дальше человек тыкает в цель.
  // Один экран на обоих — «Куда перенести?» не должен выглядеть по-разному
  // в зависимости от того, что именно несут.
  const [moving, setMoving] = useState<
    | { kind: 'note'; note: Note }
    | { kind: 'notes'; ids: string[] }
    | { kind: 'folder'; folder: NoteFolder }
    | null
  >(null);
  // Режим выбора нескольких (11.09.2026, по просьбе владельца). Вход —
  // пунктом «Выбрать заметки» в меню «⋯» шапки, как в Apple Notes («More →
  // Select Notes»): удержание в этом списке уже занято переносом одной
  // заметки, и жест менять нельзя. Выход — «Готово», а также сам собой при смене уровня
  // или вводе в поиск: иначе «Выбрать все» стало бы неоднозначным.
  //
  // Выбор привязан к уровню и строке поиска, на которых его включили: сменился
  // уровень или начали искать — он перестаёт быть актуальным сам, без
  // эффекта и без сброса. Набор «все» на новом экране уже другой, и держать
  // старые отметки значило бы врать.
  const selectKey = `${openFolder ?? ''}|${query}`;
  const [sel, setSel] = useState<{ key: string; ids: Set<string> } | null>(null);
  const selecting = sel !== null && sel.key === selectKey;
  const selected = selecting ? sel.ids : EMPTY_SET;
  const setSelecting = (on: boolean) => setSel(on ? { key: selectKey, ids: new Set() } : null);
  const setSelected = (upd: (prev: Set<string>) => Set<string>) =>
    setSel((prev) => (prev && prev.key === selectKey ? { key: prev.key, ids: upd(prev.ids) } : prev));
  const exitSelect = () => setSel(null);
  // Меню «⋯» шапки: «Выбрать заметки», новая папка, правка открытой папки.
  const [menuOpen, setMenuOpen] = useState(false);
  // Папки — в шторке слева, по значку в шапке (решение Влада 07.12.2026: «папки
  // были спрятаны шторкой, которая бы открывалась нажатием сверху слева»).
  // Списком на экране двенадцать папок занимали больше экрана, и до заметок
  // приходилось листать.
  const [foldersOpen, setFoldersOpen] = useState(false);

  // Перестановка папок удержанием — внутри текущего уровня.
  const [reorderFolder, setReorderFolder] = useState<NoteFolder | null>(null);
  const [folderInsertIndex, setFolderInsertIndex] = useState<number | null>(null);
  const insertRef = useRef<number | null>(null);

  // Окно закрыли сразу после набора — заметка ждёт здесь (unsavedNote).
  useEffect(() => void recoverUnsaved(), []);

  const rows = useLiveQuery(() => db.notes.toArray(), []);
  const folderRows = useLiveQuery(() => db.noteFolders.toArray(), []);
  const loaded = useLoaded(rows, folderRows);
  const allNotes = useMemo(() => alive(rows ?? []), [rows]);
  const folders = useMemo(
    () => alive(folderRows ?? []).sort((a, b) => a.sortOrder - b.sortOrder),
    [folderRows],
  );
  const current = folders.find((f) => f.id === openFolder) ?? null;
  // Запомненная папка могла исчезнуть (удалена с другого устройства, пока мы
  // были в редакторе) — тогда работаем от корня, а не от призрака: иначе
  // экран показывал бы вечное «пусто» без кнопки назад.
  const level = current ? openFolder : null;
  // Что показывать списком: в папке — её заметки, в корне — те, что НЕ
  // разложены. Иначе заметка видна и в папке, и в общем списке, и человек не
  // понимает, перенеслась она или скопировалась.
  const notes = useMemo(
    // До загрузки папок любая разложенная заметка выглядела бы осиротевшей.
    () => (loaded ? notesAt(allNotes, folders, level) : []),
    [allNotes, folders, level, loaded],
  );
  const countIn = (id: string) => countNotesDeep(allNotes, folders, id);
  // Дерево папок шторки: подпапки сразу под родителем, с отступом.
  const tree = useMemo(() => flattenTree(folders), [folders]);
  // Папки ТЕКУЩЕГО уровня: подпапки открытой папки, в корне — корневые.
  // Вложенность как в Apple Notes: каждый экран показывает один уровень.
  const levelFolders = useMemo(
    () => (level ? folders.filter((f) => f.parentId === level) : tree.filter((x) => x.depth === 0).map((x) => x.folder)),
    [folders, tree, level],
  );
  const parent = current ? (folders.find((f) => f.id === current.parentId) ?? null) : null;
  // Другой уровень — другой экран, и открывается он с начала, как новый маршрут
  // у ScrollReset (App.tsx). Адрес при этом не меняется, а шторка папок меняет
  // уровень с любой глубины ленты: папка открывалась на прокрутке прошлого
  // уровня (ревью 07.12.2026). Эффект, а не setOpenFolder: прокрутку, бывшую до
  // шторки, Sheet возвращает в очистке при закрытии, и она идёт раньше эффектов
  // того же коммита — сброс из обработчика она бы затёрла.
  const shownLevel = useRef(level);
  useEffect(() => {
    if (shownLevel.current === level) return;
    shownLevel.current = level;
    document.getElementById('app-scroll')?.scrollTo({ top: 0 });
  }, [level]);

  // Индекс поиска считаем один раз на изменение заметок, а не на каждый ввод.
  // Индекс — по ВСЕМ заметкам, а не по текущему списку: искать надо везде.
  // Результат, молча ограниченный открытой папкой, читается как «заметка
  // пропала», и это худшее, что может сделать раздел заметок.
  const index = useMemo(
    () =>
      allNotes.map((n) => ({
        note: n,
        doc: searchDoc(`${n.title}\n${htmlToText(n.content)}`.replace(/\s+/g, ' ')),
      })),
    [allNotes],
  );

  // Порядок «По дате» / «По названию» — переключатель над списком (облик
  // Abacus, макет 04). Хранится в settings, как свёрнутость проектов.
  const sort = useSettings().notesSort ?? 'date';
  const [sortOpen, setSortOpen] = useState(false);

  const q = searchQuery(query);
  const visibleIds = useMemo(() => new Set(notes.map((n) => n.id)), [notes]);
  const { exact: filtered, similar } = useMemo(() => {
    const sorted = index
      .filter((x) => q || visibleIds.has(x.note.id))
      .sort(
        ({ note: a }, { note: b }) =>
          Number(b.pinned) - Number(a.pinned) ||
          (sort === 'title' ? byTitle(a, b) : 0) ||
          b.updatedAt.localeCompare(a.updatedAt),
      );
    const { exact, similar } = findMatches(sorted, (x) => x.doc, q);
    return { exact: exact.map((x) => x.note), similar: similar.map((x) => x.note) };
  }, [index, q, visibleIds, sort]);

  const pinned = filtered.filter((n) => n.pinned);
  const rest = filtered.filter((n) => !n.pinned);

  const siblingsOf = (f: NoteFolder) => folders.filter((s) => (s.parentId ?? null) === (f.parentId ?? null));

  // Линия «встанет сюда» в шторке: перед соседом с этим индексом, а в конец
  // уровня — после всей ветки последнего соседа (его подпапки едут с ним).
  let dropBeforeId: string | null = null;
  let dropAfterIdx = -1;
  if (reorderFolder && folderInsertIndex !== null) {
    const sibs = siblingsOf(reorderFolder);
    if (folderInsertIndex < sibs.length) dropBeforeId = sibs[folderInsertIndex].id;
    else {
      const li = tree.findIndex((x) => x.folder.id === sibs[sibs.length - 1].id);
      dropAfterIdx = li;
      while (dropAfterIdx + 1 < tree.length && tree[dropAfterIdx + 1].depth > tree[li].depth) dropAfterIdx++;
    }
  }

  const onFolderReorderStart = (f: NoteFolder, at: { pointerId: number }) => {
    buzz(); // «взял» — только Android, PROTOCOL §6.4
    setReorderFolder(f);
    // Переставляем среди соседей по уровню: в дереве шторки между ними могут
    // стоять чужие подпапки, но индекс считается только по соседям.
    const level = siblingsOf(f);
    const indexAt = (y: number) => {
      let idx = 0;
      for (const sib of level) {
        const el = document.querySelector<HTMLElement>(`[data-folder-id="${sib.id}"]`);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (y > r.top + r.height / 2) idx++;
      }
      return idx;
    };
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== at.pointerId) return; // чужой палец не ведёт чужой жест
      e.preventDefault();
      const idx = indexAt(e.clientY);
      if (idx !== insertRef.current) {
        insertRef.current = idx;
        setFolderInsertIndex(idx);
      }
    };
    const finish = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== at.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      const idx = insertRef.current;
      insertRef.current = null;
      setReorderFolder(null);
      setFolderInsertIndex(null);
      if (idx == null) return; // удержание без движения — ничего
      const changes = reorderWithin(level, f.id, idx);
      if (changes.length === 0) return;
      // «Положил» — только Android и только от пальца: этот же finish ловит
      // pointercancel, а системный обрыв жеста отклика не получает (PROTOCOL §6.4).
      if (e.type === 'pointerup') buzz();
      void (async () => {
        for (const c of changes) await update(db.noteFolders, c.id, { sortOrder: c.sortOrder });
        toast(t('Порядок папок обновлён'));
      })();
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  function del(note: Note) {
    void remove(db.notes, note.id);
    toast(t('Заметка удалена'), { action: { label: t('Вернуть'), onClick: () => void restore(db.notes, note.id) } });
  }

  // Список — одна карточка с разделителями, а не карточка на заметку (облик
  // Abacus, макет 04, решение Влада 20.11.2026).
  const renderList = (items: Note[], tile = false) => (
    <div className={tile ? 'grid grid-cols-2 gap-3' : 'card divide-y divide-lh-border'}>
      {items.map((n) => (
        <NoteRow
          key={n.id}
          tile={tile}
          note={n}
          q={q}
          folder={q ? folders.find((f) => f.id === n.folderId)?.name : undefined}
          onOpen={() => {
            noteSearch.query = query;
            navigate(`/notes/${n.id}`);
          }}
          onDelete={() => del(n)}
          onMoveToFolder={() => setMoving({ kind: 'note', note: n })}
          selecting={selecting}
          selected={selected.has(n.id)}
          onToggle={() =>
            setSelected((prev) => {
              const next = new Set(prev);
              if (next.has(n.id)) next.delete(n.id);
              else next.add(n.id);
              return next;
            })
          }
        />
      ))}
    </div>
  );

  /** Список заметок: сначала закреплённые, потом остальные.
   *
   *  Заголовок «Вне папок» появляется только в корне и только когда папки
   *  вообще есть, — иначе он объясняет разделение, которого человек не видит.
   *  При поиске его нет: найденное лежит где угодно, и делить результат на
   *  «вне папок» и остальное значило бы врать о том, где оно. Похожие при
   *  поиске, закреплённые тоже, — ниже всех точных, под своей чертой. */
  //  Справа над списком — порядок («По дате ⌄»), когда есть что упорядочивать;
  //  без заголовка слева он стоит один.
  const showHeading = pinned.length > 0 || levelFolders.length > 0;
  const canSort = rest.length > 1 || pinned.length > 1;
  const sortButton = canSort && (
    <button
      type="button"
      onClick={() => setSortOpen(true)}
      className={`flex shrink-0 items-center gap-1 text-xs text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44}`}
    >
      {sort === 'title' ? t('По названию') : t('По дате')}
      <GFaChevronDown size={ICON.inline} className="shrink-0" aria-hidden />
    </button>
  );
  const renderFound = () => (
    <>
      {pinned.length > 0 && (
        <div className="mb-6">
          <div className="mb-2.5 flex items-center justify-between gap-3 px-1">
            <h2 className="lh-section flex items-center gap-2">
              <GFaThumbtack size={ICON.inline} className="shrink-0 text-lh-accent" aria-hidden />
              {t('Закреплённые')}
            </h2>
            {/* Одни закреплённые — порядок переключается здесь: строки
                «Вне папок», где он стоит обычно, тогда нет. */}
            {!q && rest.length === 0 && sortButton}
          </div>
          {renderList(pinned, !selecting)}
        </div>
      )}
      {rest.length > 0 && (
        <div className="mb-6">
          {!q && (showHeading || canSort) && (
            <div className="mb-2.5 flex items-center justify-between gap-3 px-1">
              {showHeading ? (
                <h2 className="lh-section">{!current && levelFolders.length > 0 ? t('Вне папок') : t('Заметки')}</h2>
              ) : (
                <span />
              )}
              {sortButton}
            </div>
          )}
          {renderList(rest)}
        </div>
      )}
      {similar.length > 0 && (
        <div className="mb-6 space-y-4">
          <SimilarHeading />
          {renderList(similar)}
        </div>
      )}
    </>
  );

  // Перенос заметки или папки. Отдельный режим, а не перетаскивание: тащить
  // строку пальцем через весь список к нужной папке на телефоне мучительно,
  // а свайп по строке уже занят удалением.
  async function moveTo(folderId: string | null) {
    if (!moving) return;
    if (moving.kind === 'note') await update(db.notes, moving.note.id, { folderId });
    else if (moving.kind === 'notes') {
      // Циклом update(), а не bulkUpdate мимо repo: repo — единственная точка
      // записи, она ставит updatedAt и будит синк; синк дебаунсится и уедет
      // одним кругом.
      for (const id of moving.ids) await update(db.notes, id, { folderId });
      toast(t('Перенесено: {n}', { n: moving.ids.length }));
      exitSelect();
    } else await update(db.noteFolders, moving.folder.id, { parentId: folderId });
    setMoving(null);
  }

  /** Удалить выбранные — мягко, в Корзину, одним подтверждением на всех. */
  async function deleteSelected() {
    const ids = [...selected];
    if (ids.length === 0) return;
    for (const id of ids) await remove(db.notes, id);
    toast(t('Удалено: {n}. Вернуть можно из Корзины', { n: ids.length }), {
      action: {
        label: t('Вернуть'),
        onClick: () => void Promise.all(ids.map((id) => restore(db.notes, id))),
      },
    });
    exitSelect();
  }

  if (moving) {
    // Куда сейчас положено то, что несут, — у этой цели рисуем галочку.
    const movingParent =
      moving.kind === 'note'
        ? moving.note.folderId
        : moving.kind === 'notes'
          ? // Галочка у общей папки — только если все выбранные лежат в одной.
            (() => {
              const set = new Set(moving.ids.map((id) => allNotes.find((n) => n.id === id)?.folderId ?? null));
              return set.size === 1 ? [...set][0] : undefined;
            })()
          : (moving.folder.parentId ?? null);
    // Папку нельзя положить в себя или своего потомка — таких целей в списке
    // просто нет; для заметки годится любая папка.
    const targets =
      moving.kind === 'folder' ? folderMoveTargets(folders, moving.folder.id) : flattenTree(folders);
    return (
      <Screen title={t('Куда перенести?')} onBack={() => setMoving(null)}>
        <p className="mb-3 px-1 text-sm leading-snug text-lh-text-secondary">
          {moving.kind === 'note'
            ? t('Заметка «{title}» — выберите папку.', {
                title: moving.note.title || t('Без названия'),
              })
            : moving.kind === 'notes'
              ? t('{n} — выберите папку.', { n: tPlur(moving.ids.length, ['заметка', 'заметки', 'заметок']) })
              : t('Папка «{name}» — выберите, куда её вложить.', { name: moving.folder.name })}
        </p>
        <div className="card divide-y divide-lh-border">
          <button
            onClick={() => void moveTo(null)}
            className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-80"
          >
            {/* Знак раздела вместо эмодзи 📄 — рядом со значками папок (облик
                Abacus, решение Влада 20.11.2026). */}
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lh-sm bg-lh-surface-2 text-lh-text-secondary">
              <NotesIcon size={ICON.inline} className="shrink-0" aria-hidden />
            </span>
            <span className="min-w-0 flex-1 font-medium">{t('Все заметки')}</span>
            {movingParent === null && <GFaCheck size={ICON.inline} className="shrink-0 text-lh-accent" />}
          </button>
          {/* Всё дерево одним списком: вложенность показана отступом, как в
              «Куда перенести?» Apple Notes, — переносить можно на любой
              уровень, не проваливаясь по папкам. */}
          {targets.map(({ folder: f, depth }) => (
            <button
              key={f.id}
              onClick={() => void moveTo(f.id)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-80"
              style={depth > 0 ? { paddingLeft: `${16 + depth * 24}px` } : undefined}
            >
              <FolderTile folder={f} />
              <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
              {movingParent === f.id && <GFaCheck size={ICON.inline} className="shrink-0 text-lh-accent" />}
            </button>
          ))}
        </div>
        <button
          onClick={() => setMoving(null)}
          className="mt-4 min-h-11 w-full py-2 text-sm text-lh-text-secondary active:opacity-60"
        >
          {t('Отмена')}
        </button>
      </Screen>
    );
  }

  const allSelected = selected.size === filtered.length && filtered.length > 0;
  return (
    <Screen
      title={
        selecting
          ? t('Выбрано: {n}', { n: selected.size })
          : // Имя папки без эмодзи: значок папки живёт в её строке (облик
            // Abacus, решение Влада 20.11.2026).
            current
            ? current.name
            : t('Заметки')
      }
      subtitle={
        // В режиме выбора подпись остаётся: без неё шапка становилась ниже
        // и лента прыгала при входе в выбор.
        !current && allNotes.length > 0
          ? [
              tPlur(allNotes.length, ['заметка', 'заметки', 'заметок']),
              folders.length > 0 ? tPlur(folders.length, ['папка', 'папки', 'папок']) : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : undefined
      }
      right={
        selecting ? (
          // h-9 — высота IconButton «⋯» обычного режима: без неё строку
          // шапки держал заголовок, и при входе в выбор лента прыгала на 4–8px.
          <div className="flex h-9 items-center gap-3">
            {/* «Выбрать все» берёт заметки ТЕКУЩЕГО уровня (закреплённые и
                остальные), а не все заметки приложения: человек стоит в папке
                и ждёт, что «все» — это то, что перед ним.
                Видимая подпись короткая — «Все»: с «Выбрать все» заголовок
                «Выбрано: 0» на 320px переносился на две строки (ему
                оставалось 104px, design/notes-header). Полное имя — в
                aria-label, видимое слово в нём содержится. Граница: «Снять все»
                шире, и «Выбрано: N» уходит на вторую строку (не режется): при
                10–99 отмеченных на 320–335…344px, при 100 — на 320–368px (замер
                14.10, вес 300, до 360px — 7.5vw) — лечится только другой компоновкой. */}
            <button
              onClick={() => setSelected(() => (allSelected ? new Set() : new Set(filtered.map((n) => n.id))))}
              aria-label={allSelected ? undefined : t('Выбрать все')}
              className={`text-base font-medium text-lh-accent active:opacity-60 ${HIT_SLOP_44}`}
            >
              {allSelected ? t('Снять все') : t('Все')}
            </button>
            <button onClick={exitSelect} className={`text-base font-semibold text-lh-accent active:opacity-60 ${HIT_SLOP_44}`}>
              {t('Готово')}
            </button>
          </div>
        ) : (
          // Одна «⋯» вместо «Выбрать», «Новая папка» и «Изменить» (выбор
          // владельца 12.10.2026, вариант Б канвы design/notes-header). Три
          // действия по 17px занимали 208px, и имени папки оставалось 72px на
          // 320 и 145px на 393: «Документы и счета» резалось до «🏠 / Док…».
          // Как в Apple Notes: «Выбрать заметки» там тоже в меню «Ещё».
          // Серая, а не золотая — облик Abacus, макет 04 (решение Влада 20.11.2026).
          <IconButton icon={GFaEllipsis} size={ICON.base} tone="muted" label={t('Ещё')} onClick={() => setMenuOpen(true)} />
        )
      }
      // Три полоски слева от заголовка — по рисунку Влада 07.12.2026 («иконка
      // для открывания шторки папок»; «просто полоски»). Серый, как «⋯». В режиме
      // выбора его нет: «Выбрано: N» рядом с «Все» и «Готово» и так впритык на 320px.
      left={selecting ? undefined : <IconButton icon={GFaBars} size={ICON.base} tone="muted" label={t('Папки')} onClick={() => setFoldersOpen(true)} />}
    >
      {current && (
        <button
          onClick={() => setOpenFolder(current.parentId ?? null)}
          className="mb-3 -ml-1 inline-flex min-h-11 max-w-full items-center gap-1 text-sm font-medium text-lh-accent active:opacity-60"
        >
          {/* Назад — на уровень выше, а не всегда в корень: внутри вложенной
              папки «Все заметки» перепрыгивал бы родителя. */}
          <GFaChevronLeft size={ICON.action} className="shrink-0" />
          <span className="truncate">{parent ? parent.name : t('Все заметки')}</span>
        </button>
      )}

      {/* Поле 44px, как в макете 04: py-3 общего поля давал 48. */}
      <SearchField
        value={query}
        onChange={setQuery}
        placeholder={t('Поиск по заметкам')}
        className="mb-4 [&_input]:h-11 [&_input]:py-0"
      />

      {/* Поиск проверяется ПЕРВЫМ, и это не вкусовщина.
          Раньше первой стояла ветка «notes.length === 0», а notes — срез только
          текущего уровня: в корне это заметки БЕЗ папки. Стоило разложить всё
          по папкам, и корневой срез становился пуст — поиск по любому слову
          рисовал «Пока нет заметок», хотя найденное лежало в filtered (он
          считается по ВСЕМ заметкам). То же внутри пустой папки: «В папке
          пусто» вместо результата. Ровно то поведение, которое комментарий у
          индекса объявляет худшим, что может сделать раздел заметок. */}
      {q ? (
        filtered.length + similar.length === 0 ? (
          <EmptyState icon={GFaMagnifyingGlass} title={t('Ничего не найдено')} hint={t('Попробуйте другой запрос')} />
        ) : (
          renderFound()
        )
      ) : notes.length === 0 ? (
        // Пустой уровень — это когда заметок нет ни на нём, ни в его подпапках.
        // Папки с заметками внутри — другое дело: экран не пуст, заметки в
        // шторке, и это надо сказать. Пустые папки ничего не меняют: «разложены
        // по папкам» при пустом дереве — враньё о содержимом (ревью 07.12.2026).
        loaded &&
        (levelFolders.every((f) => countIn(f.id) === 0) ? (
          <EmptyState
            icon={NotesIcon}
            title={current ? t('В папке пусто') : t('Пока нет заметок')}
            hint={
              current
                ? t('Перенесите сюда заметку долгим нажатием на неё в общем списке')
                : t('Нажмите +, чтобы создать первую')
            }
          />
        ) : (
          // Заметок на уровне нет, а папки есть — они в шторке, и экран не
          // должен выглядеть пустым без объяснения.
          <EmptyState
            icon={GFaFolder}
            title={current ? t('Заметки — во вложенных папках') : t('Все заметки разложены по папкам')}
            hint={t('Папки — за значком слева вверху')}
          />
        ))
      ) : (
        renderFound()
      )}

      {/* Панель действий фиксирована и накрыла бы последнюю карточку —
          распорка отдаёт ей место в конце ленты, как «+» через --fab-strip. */}
      {selecting && <div aria-hidden style={{ height: 76 }} />}
      {selecting ? (
        // Панель действий над выбранными — на месте кнопки «+»: Fab при
        // размонтировании сам отдаёт ленте полосу обратно. Неактивные при
        // пустом выборе, а не спрятанные: человек видит, что делать дальше.
        <div
          data-testid="notes-select-bar"
          // Ровно над таб-баром: у кнопки «+» клиренс 61px от низа (таб-бар и
          // 4px воздуха), панель встаёт на те же 57 без воздуха — вплотную.
          style={{ bottom: 'calc(env(safe-area-inset-bottom) + 57px)' }}
          className="fixed inset-x-0 z-30 mx-auto flex max-w-lg gap-2.5 border-t border-lh-border bg-lh-surface-2 px-4 py-3"
        >
          <button
            disabled={selected.size === 0}
            onClick={() => setMoving({ kind: 'notes', ids: [...selected] })}
            className="flex flex-1 items-center justify-center gap-2 rounded-lh-btn bg-lh-surface-2 py-3 text-base font-semibold disabled:opacity-40 active:opacity-80"
          >
            <GFaFolderOpen size={ICON.action} />
            {t('Переместить ({n})', { n: selected.size })}
          </button>
          <button
            disabled={selected.size === 0}
            onClick={() => void deleteSelected()}
            className="flex flex-1 items-center justify-center gap-2 rounded-lh-btn bg-lh-surface-2 py-3 text-base font-semibold text-danger disabled:opacity-40 light:disabled:text-lh-text-secondary active:opacity-80"
          >
            <GFaTrashCan size={ICON.action} />
            {t('Удалить ({n})', { n: selected.size })}
          </button>
        </div>
      ) : (
        <Fab
          onClick={() => navigate(current ? `/notes/new?folder=${current.id}` : '/notes/new')}
          icon={<GFaPen size={ICON.header} className="pointer-events-none" />}
        />
      )}
      <Sheet side="left" open={foldersOpen} onClose={() => setFoldersOpen(false)} title={t('Папки')}>
        <div className="card divide-y divide-lh-border">
          {/* Корень — первой строкой, как «Все заметки» в «Куда перенести?». */}
          <button
            onClick={() => {
              setOpenFolder(null);
              setFoldersOpen(false);
            }}
            aria-current={level === null ? 'page' : undefined}
            className={`flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left active:opacity-80 ${
              level === null ? 'bg-lh-accent-dim' : ''
            }`}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lh-sm bg-lh-surface-2 text-lh-text-secondary">
              <NotesIcon size={ICON.inline} className="shrink-0" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">{t('Все заметки')}</span>
          </button>
          {tree.map(({ folder: f, depth }, i) => {
            const before = f.id === dropBeforeId;
            const after = i === dropAfterIdx;
            return (
              <Fragment key={f.id}>
                {before && <FolderDropLine />}
                <FolderRow
                  folder={f}
                  count={countIn(f.id)}
                  depth={depth}
                  current={f.id === level}
                  onOpen={() => {
                    setOpenFolder(f.id);
                    setFoldersOpen(false);
                  }}
                  onReorderStart={(at) => onFolderReorderStart(f, at)}
                  dimmed={reorderFolder?.id === f.id}
                />
                {after && <FolderDropLine />}
              </Fragment>
            );
          })}
        </div>
        {/* Новая папка — на ТЕКУЩЕМ уровне, как одноимённый пункт «⋯». */}
        <button
          onClick={() => {
            setFoldersOpen(false);
            setFolderSheet('new');
          }}
          className="mt-3 flex min-h-11 w-full items-center gap-2 px-1 text-sm font-medium text-lh-accent active:opacity-60"
        >
          <GFaFolderPlus size={ICON.action} className="shrink-0" aria-hidden />
          {current ? t('Новая вложенная папка') : t('Новая папка')}
        </button>
      </Sheet>
      <Sheet open={menuOpen} onClose={() => setMenuOpen(false)} label={t('Меню')}>
        <div className="card divide-y divide-lh-border">
          {/* «Выбрать» — только когда есть что выбирать и поле поиска пустое. */}
          {filtered.length > 0 && !q && (
            <button
              onClick={() => {
                setMenuOpen(false);
                setSelecting(true);
              }}
              className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-80"
            >
              <GFaCircleCheck size={ICON.inline} className="shrink-0 text-lh-accent" />
              <span className="min-w-0 flex-1 font-medium">{t('Выбрать заметки')}</span>
            </button>
          )}
          {/* Новая папка создаётся на ТЕКУЩЕМ уровне: в корне — корневая,
              внутри папки — вложенная, как в Apple Notes. */}
          <button
            onClick={() => {
              setMenuOpen(false);
              setFolderSheet('new');
            }}
            className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-80"
          >
            <GFaFolder size={ICON.inline} className="shrink-0 text-lh-accent" />
            <span className="min-w-0 flex-1 font-medium">
              {current ? t('Новая вложенная папка') : t('Новая папка')}
            </span>
          </button>
          {current && (
            <button
              onClick={() => {
                setMenuOpen(false);
                setFolderSheet(current);
              }}
              className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-80"
            >
              <GFaPen size={ICON.inline} className="shrink-0 text-lh-accent" />
              <span className="min-w-0 flex-1 font-medium">{t('Изменить папку')}</span>
            </button>
          )}
        </div>
      </Sheet>
      {/* Порядок списка — шторкой, как меню «⋯»: шеврон у «По дате ⌄» обещает
          выбор, а не молчаливое переключение. */}
      <Sheet open={sortOpen} onClose={() => setSortOpen(false)} title={t('Сортировка')}>
        <div className="card divide-y divide-lh-border">
          {(['date', 'title'] as const).map((k) => (
            <button
              key={k}
              aria-pressed={sort === k}
              onClick={() => {
                setSortOpen(false);
                void updateSettings({ notesSort: k });
              }}
              className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-80"
            >
              <span className="min-w-0 flex-1 font-medium">{k === 'date' ? t('По дате') : t('По названию')}</span>
              {sort === k && <GFaCheck size={ICON.inline} className="shrink-0 text-lh-accent" aria-hidden />}
            </button>
          ))}
        </div>
      </Sheet>
      <FolderSheet
        key={folderSheet === 'new' ? 'new' : (folderSheet?.id ?? 'closed')}
        open={folderSheet !== null}
        folder={folderSheet === 'new' ? null : folderSheet}
        parentId={level}
        onClose={() => setFolderSheet(null)}
        onDeleted={() => {
          // С удалённой папки уходим к её родителю — там теперь лежит её
          // содержимое. Обычное закрытие шита (правка имени) не дёргает
          // навигацию вовсе: раньше любой выход из «Изменить» выкидывал в
          // корень.
          setOpenFolder(current?.parentId ?? null);
        }}
        onMove={(f) => {
          setFolderSheet(null);
          setMoving({ kind: 'folder', folder: f });
        }}
      />
    </Screen>
  );
}
