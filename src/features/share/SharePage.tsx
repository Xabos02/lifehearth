import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { GFaCalendar, GFaCheck, GFaCircleNotch, GFaClipboard, GFaPen, GFaRotateLeft } from '../../components/ui/glyphs';
import { Screen } from '../../components/layout/Screen';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { Haptic } from '../../components/ui/Haptic';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { AutoGrowTextarea, Field, Input } from '../../components/ui/Input';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Sheet } from '../../components/ui/Sheet';
import { useToast } from '../../components/ui/toastContext';
import { db } from '../../db/db';
import { create, remove } from '../../db/repo';
import type { Task } from '../../db/types';
import { PushOff } from '../../components/PushOff';
import { useDayRollover } from '../../hooks/useDayRollover';
import { useKeyboardInset } from '../../hooks/useKeyboardInset';
import { usePush } from '../../hooks/usePush';
import { TaskEditSheet } from '../tasks/TaskEditSheet';
import { newTaskSortOrder, tasksOf } from '../tasks/taskActions';
import { aiErrorText } from '../../lib/ai/aiClient';
import { captureParse, MAX_LENGTH } from '../../lib/ai/captureParse';
import {
  captureLines,
  captureMany,
  captureOne,
  captureRows,
  follow,
  headings,
  looksLikeList,
  MARK,
  type CaptureItem,
  type Due,
  type Mark,
} from '../../lib/captureSplit';
import { askConsent } from '../../lib/consent';
import { loadDraft, saveDraft } from '../../lib/family/draft';
import { describeParsed } from '../../lib/nlDate';
import { autoRemind, cancelReminders, remindNote, remindsAhead, scheduleReminders } from '../../lib/push';
// Тот же разбор, что у вставки в редакторе заметок: своя копия здесь не знала
// про переносы Windows (\r\n), табуляцию между колонками и отступы — текст,
// пойманный на iPhone «Вставить из буфера», приезжал слипшимся.
import { plainTextToNoteHtml } from '../notes/pasteHtml';
import { t, tPlur } from '../../lib/i18n';
import { addDaysKey, formatDueDate, todayKey, toKey } from '../../lib/dates';
import { ICON } from '../../components/ui/icons';
import { SECTION_BY_ID } from '../../lib/sections';

// Знаки разделов «Задачи» и «Заметки» — из реестра (PROTOCOL §20): «в задачу» и
// «в заметку» рисуются тем же значком, что раздел в меню. На золотой кнопке
// «В задачи» знак залит (activeIcon), как в макете Abacus.
const TasksIcon = SECTION_BY_ID.get('tasks')!.icon;
const TasksActiveIcon = SECTION_BY_ID.get('tasks')!.activeIcon!;
const NotesIcon = SECTION_BY_ID.get('notes')!.icon;
const AiIcon = SECTION_BY_ID.get('ai')!.icon;

function firstLine(text: string): string {
  return (text.split('\n').map((s) => s.trim()).find(Boolean) ?? '').slice(0, 300);
}

/** Текст и правки человека к разобранному — всё, что лежит в черновике и что
 *  возвращает «Вернуть». */
interface Capture {
  text: string;
  /** Правки по строкам, в их порядке; null — строку не трогали. */
  marks: (Mark | null)[];
  /** Правка «одного дела»; null — действует правка первой строки. */
  one: Mark | null;
  /** «Одно дело» или «N отдельных», если выбрал человек; null — решаем сами. */
  many: boolean | null;
  /** Набирают текст: у списка вместо строк с галочками — поле. */
  typing: boolean;
  /** Каким всё было до «Разобрать точнее» — для «Вернуть мой текст». */
  before?: Capture;
}
const EMPTY: Capture = { text: '', marks: [], one: null, many: null, typing: false };
const draft = (): Capture => ({ ...EMPTY, ...loadDraft('capture') });

/** Что получится из захваченного: дела с правками человека. */
function read({ text, marks, one, many: chosen }: Capture) {
  const rows = captureRows(text);
  const many = rows.length > 1 && (chosen ?? looksLikeList(text));
  // Единственная строка — уже строка списка: допишут вторую, и её срок при ней.
  const byRow = many || rows.length === 1;
  const items = (byRow ? captureMany(text) : [captureOne(text)]).map((item, i) => {
    const mark = byRow ? marks[i] : (one ?? marks[0]);
    const due = { ...item, ...(mark?.said === item.said && mark.due) };
    return {
      ...due,
      dueTime: due.dueDate && due.dueTime, // дня не стало — не нужен и час
      // Строке назначили день — это дело, даже если она стоит над пунктами.
      on: !many || (mark?.on ?? (!item.heading || Boolean(mark?.due?.dueDate))),
    };
  });
  return { n: rows.length, parts: headings(rows).filter((h) => !h).length, many, byRow, items };
}

/** Возвращённый список встаёт над тем, что успели набрать после сохранения.
 *  Соседство меняет разбор (заголовок перестаёт быть первым), поэтому сроки и
 *  галочки закрепляются такими, какими были на экране. */
function putBack(was: Capture, cur: Capture): Capture {
  if (!cur.text.trim()) return { ...was, typing: false };
  const shown = (c: Capture) =>
    read({ ...c, many: true }).items.map(
      ({ row, said, on, dueDate, startDate, dueTime, recurrence }): Mark => ({
        row,
        said,
        on,
        due: { dueDate, startDate, dueTime, recurrence },
      }),
    );
  const before = was.before && { ...was.before, text: `${was.before.text}\n${cur.text}` };
  return { ...EMPTY, text: `${was.text}\n${cur.text}`, marks: [...shown(was), ...shown(cur)], many: true, before };
}

/** Открытый сейчас «Захват». Плашка живёт дольше экрана: «Вернуть» и «Открыть»
 *  жмут и после ухода с него, и после возврата — уже на новый его экземпляр. */
let live: { change: (fn: (c: Capture) => Capture) => void; open: (task: Task) => void } | null = null;

/** Правка захваченного, где бы оно сейчас ни было. В черновик — всегда: экран,
 *  с которого как раз уходят, нового состояния уже не запишет. */
function change(fn: (c: Capture) => Capture) {
  saveDraft('capture', fn(draft()));
  live?.change(fn);
}

/** Экран перестраивается после каждой кнопки, и второе касание в то же место
 *  попадало в чужую: «Вернуть» — в «В заметки», «Править текст» — в «Вставить».
 *  Такое касание не считается; в другом месте, по той же кнопке, после прокрутки
 *  и спустя полсекунды — считается: это уже нажали нарочно. */
function useStrayTapGuard() {
  useEffect(() => {
    let last: { at: number; x: number; y: number; on: Element | null } = { at: -Infinity, x: 0, y: 0, on: null };
    let stray = false;
    const down = (e: PointerEvent) => {
      // Кнопка раньше метки: метка внутри неё — только щелчок (Haptic).
      const el = e.target as Element;
      const on = el.closest('button, a') ?? el.closest('label, input, textarea');
      const again = e.timeStamp - last.at < 500 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30;
      stray = again && last.on !== null && on !== last.on;
      last = { at: e.timeStamp, x: e.clientX, y: e.clientY, on: stray ? last.on : on };
    };
    const click = (e: MouseEvent) => {
      if (stray && e.timeStamp - last.at < 500) {
        e.preventDefault();
        e.stopPropagation();
      }
      stray = false;
    };
    const scroll = () => {
      last.on = null;
      stray = false;
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('click', click, true);
    document.addEventListener('pointercancel', scroll, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('pointercancel', scroll, true);
    };
  }, []);
}

/** Дела — одной транзакцией: все или ни одного. С конца, потому что новая
 *  задача встаёт над прежними, а порядок должен остаться как в списке. */
async function createTasks(items: CaptureItem[]): Promise<Task[]> {
  const made: Task[] = [];
  await db.transaction('rw', db.tasks, db.projects, db.settings, async () => {
    const list = await tasksOf(null);
    for (const { title, notes, priority, tags, dueDate, startDate, dueTime, recurrence } of [...items].reverse()) {
      const task = await create(db.tasks, {
        title,
        notes,
        projectId: null,
        goalId: null,
        priority,
        dueDate,
        startDate,
        dueTime,
        duration: null,
        remindBefore: autoRemind(dueTime),
        completedAt: null,
        checklist: [],
        recurrence,
        tags,
        sortOrder: await newTaskSortOrder(null, priority, false, list),
      });
      made.push(task);
      list.push(task);
    }
  });
  return made;
}

/**
 * Экран быстрого захвата. Два входа в одну точку:
 *  — Android/десктоп: системное «Поделиться» → share_target (GET) с текстом;
 *  — вручную: кнопка «Вставить из буфера» (единственный путь на iPhone:
 *    системного «поделиться» в PWA там нет, а ссылка /share?text=… из «Команд»
 *    открывается в Safari — у него своё хранилище, и запись осталась бы там).
 *
 * Что получится, видно до сохранения (канва design/capture-preview, А): под
 * текстом — название и срок дела; от двух строк — «Одно дело | N отдельных», и
 * список показан прямо в поле строками, у каждой галочка и свой срок. Правка
 * текста и список — по очереди: рядом они не умещались на экране с клавиатурой.
 */
export function SharePage() {
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();

  const initial = Array.from(
    new Set([sp.get('title'), sp.get('text'), sp.get('url')].filter(Boolean) as string[]),
  ).join('\n');
  // Недописанное переживает перезагрузку и уход с экрана вместе с правками;
  // присланное из другого приложения важнее старого черновика.
  const [capture, setCapture] = useState<Capture>(() => {
    if (initial) return { ...EMPTY, text: initial };
    const was = draft();
    return { ...was, typing: !(was.many ?? looksLikeList(was.text)) };
  });
  const { text: value, typing } = capture;
  useEffect(() => {
    saveDraft('capture', capture);
  }, [capture]);
  // Присланный текст лежит и в адресе. Он уже в поле и в черновике, а адрес
  // вернул бы его при перезагрузке — поверх исправленного или уже сохранённого.
  useEffect(() => {
    if (initial) setSp({}, { replace: true });
  }, [initial, setSp]);
  const [busy, setBusy] = useState(false);
  /** Номер дела, чей срок открыт в шторке. */
  const [dueOf, setDueOf] = useState<number | null>(null);
  const [opened, setOpened] = useState<Task | null>(null);
  useStrayTapGuard();
  useEffect(() => {
    live = {
      change: (fn) => {
        setCapture(fn);
        setDueOf(null); // строки сдвинулись — шторка осталась бы у чужой
      },
      open: setOpened,
    };
    return () => {
      live = null;
    };
  }, []);

  const canCreate = value.trim().length > 0;
  // «Завтра» считается от сегодня: экран, открытый с вечера, после полуночи
  // разбирает текст заново.
  const today = useDayRollover();
  const { n, parts, many, byRow, items } = useMemo(
    () => read(capture),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- today: см. выше
    [capture, today],
  );
  const chosen = items.filter((it) => it.on);
  const inList = many && !typing;
  const push = usePush();
  const silent = !push.on && (inList || !many) && chosen.some((it) => remindsAhead({ ...it, remindBefore: autoRemind(it.dueTime) }));
  // Срок письма прилипает над кнопками: у длинного он уходил под них. С клавиатурой
  // и на лежачем телефоне остаётся на месте: он закрыл бы сам текст.
  const pinned = useKeyboardInset() === 0;
  // Кнопки прилипают к низу ленты — курсор в длинном тексте не должен уходить под
  // них: 104 кнопки, по 12 сверху и снизу, и просвет; над ними — «Уведомления выключены»
  // (до 48) и срок (до 128).
  const covered = canCreate && (many || !pinned ? (silent ? '180px' : '132px') : 'min(260px, 50vh)');
  useEffect(() => {
    const feed = document.querySelector<HTMLElement>('[data-app-scroll]');
    if (!feed || !covered) return;
    feed.style.scrollPaddingBottom = covered;
    return () => {
      feed.style.scrollPaddingBottom = '';
    };
  }, [covered]);
  const dueItem = dueOf === null ? undefined : items[dueOf];

  /** «Вернуть мой текст». Список от ИИ могли дописать — его тоже можно вернуть. */
  function restore() {
    const [list, mine] = [capture, { ...capture.before!, typing: false }];
    setCapture(mine);
    toast(t('Список от ИИ убран'), {
      action: { label: t('Вернуть'), onClick: () => change((c) => (c.text === mine.text ? list : putBack(list, c))) },
    });
  }

  // Список, с которого начали «Править текст»: посреди слова фраза на миг склеивается
  // в одно дело, и правки, перенесённые по букве, пропадали.
  const from = useRef<Capture | null>(null);
  useEffect(() => {
    if (!typing) from.current = null;
  }, [typing]);

  // «Разобрать точнее»: запрос, который сейчас идёт.
  const asking = useRef<AbortController | null>(null);
  const [asked, setAsked] = useState(false);
  const stopAi = () => {
    asking.current?.abort();
    setAsked(false);
  };
  useEffect(() => () => asking.current?.abort(), []);
  // Короткую мысль и готовый список телефон разбирает и сам.
  const lines = captureLines(value);
  const canAsk = value.length <= MAX_LENGTH && value.trim().split(/\s+/).length > 5 && lines.some((l) => !MARK.test(l));

  async function askAi() {
    if (asked) return;
    const ctrl = new AbortController();
    asking.current = ctrl;
    // Ушли с экрана при открытом окне согласия — текст уже не отправляем.
    if (!(await askConsent('ai')) || ctrl.signal.aborted) return;
    setAsked(true);
    try {
      const text = await captureParse(value, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setDueOf(null);
      from.current = null; // правим уже другой список
      setCapture((c) => (c.text === value ? { ...EMPTY, text, many: text.includes('\n') || (captureRows(text).length > 1 ? false : null), before: c } : c));
    } catch (e) {
      if (!ctrl.signal.aborted) toast(`${aiErrorText(e).replace(/\.$/, '')}. ${t('Остался разбор на телефоне')}`);
    } finally {
      if (asking.current === ctrl) setAsked(false);
    }
  }

  function edit(text: string) {
    stopAi();
    // Сколько дел вышло из фраз: стало меньше — склеилась, и список до этого ещё нужен.
    const cut = (s: string) => captureRows(s).length - captureLines(s).length;
    const base = from.current ?? capture;
    from.current = text.trim().length > 1 && cut(text) < cut(base.text) ? base : null;
    setCapture((c) => {
      const moved = follow(base.text, text, base.marks);
      const single = captureRows(text).length === 1;
      return {
        text,
        // Осталась одна строка от письма — его срок при ней.
        marks: single && moved && !byRow ? [c.one ?? moved[0]] : (moved ?? []),
        one: single ? null : moved && c.one,
        many: moved && c.many,
        before: moved ? c.before : undefined,
        // Вставили несколько строк — показываем, что получится. Набирают руками и
        // диктуют — поле остаётся: строки прибавляются по одной.
        typing: captureLines(text).filter((row) => !c.text.includes(row)).length < 2,
      };
    });
  }
  const setTyping = (on: boolean) => setCapture((c) => ({ ...c, typing: on }));

  function mark(i: number, patch: Pick<Mark, 'due' | 'on'>) {
    from.current = null;
    const { row, said } = items[i];
    setCapture((c) => {
      const was = byRow ? c.marks[i] : (c.one ?? c.marks[0]);
      const next: Mark = { on: was?.on, ...patch, row, said, due: { ...(was?.said === said && was.due), ...patch.due } };
      if (!byRow) return { ...c, one: next };
      return { ...c, marks: Array.from({ length: n }, (_, k) => (k === i ? next : (c.marks[k] ?? null))) };
    });
  }

  // Последние три записи — задачи и заметки вместе, по времени создания.
  // Отдельного признака «пришло через захват» у записей нет, поэтому честно
  // «Недавно добавлено», а не «сохранено отсюда».
  const recent = useLiveQuery(async () => {
    const [tasks, notes] = await Promise.all([
      db.tasks.filter((x) => !x.deletedAt).toArray(),
      db.notes.filter((x) => !x.deletedAt).toArray(),
    ]);
    // Список создан в одну миллисекунду — его дела в том порядке, что в «Задачах».
    tasks.sort((a, b) => a.sortOrder - b.sortOrder);
    return [
      ...tasks.map((x) => ({ id: x.id, kind: 'task' as const, title: x.title, createdAt: x.createdAt, to: '/tasks' })),
      ...notes.map((x) => ({ id: x.id, kind: 'note' as const, title: x.title, createdAt: x.createdAt, to: `/notes/${x.id}` })),
    ]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 3);
  }, []) ?? [];

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        toast(t('Буфер обмена пуст'));
        return;
      }
      stopAi();
      setCapture((c) => ({ ...c, before: c.before && { ...c.before, text: `${c.before.text}\n${text}` }, text: c.text.trim() ? `${c.text}\n${text}` : text, typing: false }));
    } catch {
      toast(t('Не удалось прочитать буфер обмена. Вставьте текст вручную'));
    }
  }

  async function save() {
    if (!canCreate || busy || chosen.length === 0) return;
    setBusy(true);
    try {
      stopAi();
      const made = await createTasks(chosen);
      const sent = scheduleReminders(made);
      // Набранное, пока дела записывались, не стираем.
      change((c) => (c.text === value ? EMPTY : c));
      if (many) {
        toast(t('Создано {tasks}', { tasks: tPlur(made.length, ['дело', 'дела', 'дел']) }), {
          tone: 'success',
          action: { label: t('Вернуть'), onClick: () => void undo(made, capture, sent) },
        });
      } else {
        toast(t('Создано'), {
          tone: 'success',
          action: { label: t('Открыть'), onClick: () => (live ? live.open(made[0]) : navigate('/tasks')) },
        });
      }
    } catch {
      toast(t('Не удалось сохранить. Текст на экране цел — попробуйте ещё раз'));
    } finally {
      setBusy(false);
    }
  }

  async function createNote() {
    const raw = value.trim();
    if (!raw || busy) return;
    setBusy(true);
    stopAi();
    try {
      const note = await create(db.notes, {
        title: firstLine(raw),
        content: plainTextToNoteHtml(raw),
        tags: [],
        pinned: false,
      });
      saveDraft('capture', { text: '' });
      toast(t('Заметка создана'));
      navigate(`/notes/${note.id}`);
    } finally {
      setBusy(false);
    }
  }

  /** «Вернуть»: созданные дела — в «Корзину», текст с правками — обратно. */
  async function undo(made: Task[], was: Capture, sent: Promise<void>) {
    try {
      await db.transaction('rw', db.tasks, async () => {
        for (const { id } of made) await remove(db.tasks, id);
      });
      void cancelReminders(made, sent);
      change((cur) => putBack(was, cur));
    } catch {
      toast(t('Не удалось вернуть. Попробуйте ещё раз'), {
        action: { label: t('Вернуть'), onClick: () => void undo(made, was, sent) },
      });
    }
  }

  return (
    <Screen
      title={t('Захват')}
      right={
        <button
          type="button"
          onClick={() => navigate('/')}
          className="flex h-11 items-center px-3 text-base font-medium text-lh-accent active:opacity-60"
        >
          {t('Закрыть')}
        </button>
      }
    >
      <div className="flex flex-col gap-6">
        {n < 2 && (
          <p className="-mt-2 text-sm text-lh-text-secondary">
            {t('Быстро сохраните мысль, ссылку или текст из другого приложения — разложите по полкам потом.')}
          </p>
        )}

        {/* clip, а не hidden: внутри hidden срок прилипал бы к самой карточке. */}
        <section className="card !overflow-clip transition-[border-color,box-shadow] focus-within:border-lh-accent-border focus-within:ring-2 focus-within:ring-lh-accent-dim">
          {n > 1 && (
            <div className="border-b border-lh-border p-3">
              <SegmentedControl
                options={[
                  { value: 'one', label: t('Одно дело') },
                  { value: 'many', label: tPlur(parts, ['отдельное', 'отдельных', 'отдельных']) },
                ]}
                value={many ? 'many' : 'one'}
                onChange={(v) => setCapture((c) => ({ ...c, many: v === 'many', typing: false }))}
              />
            </div>
          )}
          {inList ? (
            <ul className="divide-y divide-lh-border">
              {items.map((it, i) => (
                <CaptureRow
                  key={i}
                  item={it}
                  on={it.on}
                  reminds={push.on}
                  onToggle={() => mark(i, { on: !it.on })}
                  onDue={() => setDueOf(i)}
                />
              ))}
            </ul>
          ) : (
            <div className={n > 1 ? 'px-4 pt-3' : 'px-4 pt-4'}>
              <AutoGrowTextarea
                value={value}
                onChange={(e) => edit(e.target.value)}
                placeholder={t('Что сохранить?')}
                aria-label={t('Что сохранить?')}
                className="block min-h-[9rem] !border-0 !bg-transparent !p-0 text-base leading-relaxed focus:!ring-0"
                autoFocus={typing}
              />
            </div>
          )}
          {!many && canCreate && (
            <button
              type="button"
              onClick={() => setDueOf(0)}
              className={`mt-3 flex min-h-14 w-full items-center gap-3 border-t border-lh-border bg-lh-surface px-4 py-3 text-left active:bg-lh-surface-2 ${
                !pinned
                  ? ''
                  : silent
                    ? 'bottom-44 [@media(min-height:500px)]:sticky [body:has([role=status]_button)_&]:bottom-[calc(env(safe-area-inset-bottom)+238px)]'
                    : 'bottom-32 [@media(min-height:500px)]:sticky [body:has([role=status]_button)_&]:bottom-[calc(env(safe-area-inset-bottom)+190px)]'
              }`}
            >
              {/* У письма первая строка и так перед глазами — здесь её одной строкой. */}
              <ItemText item={items[0]} reminds={push.on} title={n > 1 || describeParsed(items[0]) !== null} clamp={n > 1 ? 'line-clamp-1' : undefined} />
              <GFaCalendar size={ICON.action} className="shrink-0 text-lh-text-secondary" />
            </button>
          )}
          <div
            className={`flex items-center justify-between gap-3 border-t border-lh-border px-4 py-1.5 ${
              inList || (!many && canCreate) ? '' : 'mt-3'
            }`}
          >
            <button
              key={String(inList)} // другая кнопка на том же месте — см. useStrayTapGuard
              type="button"
              onClick={inList ? () => setTyping(true) : () => void pasteFromClipboard()}
              className="flex h-11 items-center gap-2 px-1 text-sm text-lh-accent active:opacity-60"
            >
              {inList ? <GFaPen size={ICON.inline} /> : <GFaClipboard size={ICON.inline} />}
              {inList ? t('Править текст') : t('Вставить из буфера')}
            </button>
            {many && typing ? (
              <button
                type="button"
                onClick={() => setTyping(false)}
                className="flex h-11 items-center px-1 text-sm font-semibold text-lh-accent active:opacity-60"
              >
                {t('Готово')}
              </button>
            ) : (
              n > 0 && (
                <span className="shrink-0 text-2xs tabular-nums text-lh-text-secondary">
                  {tPlur(inList ? n : lines.length, ['строка', 'строки', 'строк'])}
                </span>
              )
            )}
          </div>
          {(canAsk || capture.before) && (
            <div className="flex items-center justify-between gap-3 border-t border-lh-border px-4 py-1.5">
              {/* key: второе касание «Вернуть мой текст» не должно снова отправить текст. */}
              <button
                key={capture.before ? 'back' : 'ask'}
                type="button"
                disabled={asked}
                onClick={capture.before ? restore : () => void askAi()}
                className="flex h-11 shrink-0 items-center gap-2 px-1 text-sm text-lh-accent active:opacity-60"
              >
                {asked ? (
                  <GFaCircleNotch size={ICON.inline} className="animate-spin motion-reduce:animate-none" />
                ) : capture.before ? (
                  <GFaRotateLeft size={ICON.inline} />
                ) : (
                  <AiIcon size={ICON.inline} />
                )}
                {asked ? t('Разбираю…') : capture.before ? t('Вернуть мой текст') : t('Разобрать точнее')}
              </button>
              {/* Рядом, а не под кнопкой: там подпись уходила под «В задачи». */}
              <span role="status" className="text-right text-2xs text-lh-text-secondary">
                {capture.before ? t('Список от ИИ — проверьте') : t('Текст уйдёт ИИ в Cloudflare')}
              </span>
            </div>
          )}
        </section>

        {/* Длинный текст уводил кнопки за край — пока есть что сохранять, они
            прилипают к низу ленты. Пока висит плашка с кнопкой — над ней: иначе
            палец, целясь в «В заметки», попадал в «Вернуть». */}
        <div
          className={
            canCreate
              ? 'sticky bottom-0 z-10 -mx-4 -my-3 bg-lh-bg px-4 py-3 [body:has([role=status]_button)_&]:bottom-[calc(env(safe-area-inset-bottom)+62px)]'
              : 'flex flex-col gap-2'
          }
        >
          {/* Здесь, а не под списком: там строка уходила под кнопки, и сохраняли, не узнав. */}
          {silent && <PushOff onEnable={push.enable} className="px-1" />}
          <section className="grid grid-cols-2 gap-3">
            <button
              type="button"
              disabled={!canCreate || busy || chosen.length === 0}
              onClick={() => void save()}
              className="flex h-[104px] flex-col items-center justify-center gap-2.5 rounded-[16px] bg-lh-accent text-lh-bg active:opacity-80 disabled:opacity-40"
            >
              <TasksActiveIcon size={ICON.accent} />
              <span className="text-base font-semibold">
                {t('В задачи')}
                {many && ` · ${chosen.length}`}
              </span>
            </button>
            <button
              type="button"
              disabled={!canCreate || busy}
              onClick={() => void createNote()}
              className="card flex h-[104px] flex-col items-center justify-center gap-2.5 text-lh-text-primary active:opacity-80 disabled:opacity-40"
            >
              <NotesIcon size={ICON.accent} className="text-lh-accent" />
              <span className="text-base font-semibold">{t('В заметки')}</span>
            </button>
          </section>
          {!canCreate && (
            <p className="px-6 text-center text-xs text-lh-text-secondary">
              {t('Дата и время из текста подставятся в задачу сами — например «завтра в 10 позвонить маме».')}
            </p>
          )}
        </div>

        {recent.length > 0 && (
          <section aria-labelledby="share-recent">
            <h2 id="share-recent" className="mb-2.5 px-1 lh-section">
              {t('Недавно добавлено')}
            </h2>
            <ul className="card divide-y divide-lh-border overflow-hidden">
              {recent.map((r) => {
                const Icon = r.kind === 'task' ? TasksIcon : NotesIcon;
                return (
                  <li key={r.id}>
                    <Link
                      to={r.to}
                      className="flex min-h-11 items-center gap-3 px-4 py-3 active:bg-lh-surface-2"
                    >
                      <Icon size={ICON.base} className="shrink-0 text-lh-text-secondary" />
                      <span className="min-w-0 flex-1 truncate text-sm">{r.title || t('Без названия')}</span>
                      <span className="shrink-0 text-2xs tabular-nums text-lh-text-secondary">
                        {formatDueDate(toKey(new Date(r.createdAt)))}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
      <DueSheet
        item={dueItem}
        onChange={(due) => mark(dueOf!, { due })}
        onClose={() => setDueOf(null)}
      />
      <TaskEditSheet open={opened !== null} onClose={() => setOpened(null)} task={opened} />
    </Screen>
  );
}

/** Что получится: название, срок и сколько строк уйдёт в заметки дела. */
function ItemText({
  item,
  reminds,
  title = true,
  muted = false,
  clamp = 'line-clamp-3',
}: {
  item: CaptureItem;
  /** Уведомления включены: дело с часом напомнит само. */
  reminds: boolean;
  title?: boolean;
  muted?: boolean;
  clamp?: string;
}) {
  const when = describeParsed(item, remindNote(item, reminds));
  const rest = captureLines(item.notes).length;
  return (
    <span className="min-w-0 flex-1">
      {title && (
        <span className={`${clamp} text-base wrap-anywhere ${muted ? 'text-lh-text-secondary' : ''}`}>{item.title}</span>
      )}
      <span className={`block text-xs ${when && !muted ? 'text-lh-accent' : 'text-lh-text-secondary'}`}>
        {when ?? t('без срока')}
      </span>
      {rest > 0 && (
        <span className="block text-xs text-lh-text-secondary">
          {/* «Остальные 1 строка» и «21 строка» не согласуются — там без числа. */}
          {rest % 10 === 1 && rest % 100 !== 11
            ? t('Остальное — в заметки дела')
            : t('Остальные {lines} — в заметки дела', { lines: tPlur(rest, ['строка', 'строки', 'строк']) })}
        </span>
      )}
    </span>
  );
}

/** Строка списка: галочка — создавать ли дело, тап по остальному — срок. */
function CaptureRow({
  item,
  on,
  reminds,
  onToggle,
  onDue,
}: {
  item: CaptureItem;
  on: boolean;
  reminds: boolean;
  onToggle: () => void;
  onDue: () => void;
}) {
  return (
    <li className="flex min-h-14 items-center gap-3 px-4 py-2">
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        aria-label={item.title}
        onClick={onToggle}
        className={`flex size-6 shrink-0 items-center justify-center rounded-full border-2 active:scale-90 ${HIT_SLOP_44} ${
          on ? 'border-lh-accent bg-lh-accent text-lh-bg' : 'border-lh-text-secondary'
        }`}
      >
        {on && <GFaCheck size={ICON.inline} />}
        <Haptic />
      </button>
      <button
        type="button"
        onClick={onDue}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left active:opacity-60"
      >
        <ItemText item={item} reminds={reminds && on} muted={!on} />
        <GFaCalendar size={ICON.action} className="shrink-0 text-lh-text-secondary" />
      </button>
    </li>
  );
}

/** Абзац целиком в шапке шторки не оставлял на экране места кнопкам. */
const shorten = (title: string) => (title.length > 80 ? `${title.slice(0, 80).trimEnd()}…` : title);

/** Срок дела до сохранения. Чипы — те же, что «Когда» в форме задачи. */
function DueSheet({
  item,
  onChange,
  onClose,
}: {
  item: CaptureItem | undefined;
  onChange: (patch: Partial<Due>) => void;
  onClose: () => void;
}) {
  const today = todayKey();
  const tomorrow = addDaysKey(today, 1);
  const dueDate = item?.dueDate ?? null;
  const custom = dueDate !== null && dueDate !== today && dueDate !== tomorrow;
  // Другой день отменяет период: его начало могло оказаться позже нового срока.
  // Повтор остаётся — первый раз бывает и не в свой день. Без дня нет ни часа, ни повтора.
  const setDay = (day: string | null) =>
    onChange(day ? { dueDate: day, startDate: null } : { dueDate: null, startDate: null, dueTime: null, recurrence: null });
  return (
    <Sheet open={item !== undefined} onClose={onClose} title={t('Срок')} subtitle={item && shorten(item.title)}>
      <div data-over-toast="earlier" className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-x-2 gap-y-3">
          <Chip active={dueDate === today} hapticOff={dueDate === today} onClick={() => setDay(today)}>
            {t('Сегодня')}
          </Chip>
          <Chip active={dueDate === tomorrow} hapticOff={dueDate === tomorrow} onClick={() => setDay(tomorrow)}>
            {t('Завтра')}
          </Chip>
          <label
            className={`relative flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors active:scale-95 ${HIT_SLOP_44} ${
              custom ? 'border-lh-accent bg-lh-accent text-lh-bg' : 'border-lh-border bg-lh-surface text-lh-text-secondary'
            }`}
          >
            <GFaCalendar size={ICON.inline} className="shrink-0" />
            {custom && formatDueDate(dueDate)}
            <input
              type="date"
              aria-label={t('Срок')}
              value={dueDate ?? ''}
              onChange={(e) => setDay(e.target.value || null)}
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
          {dueDate && <Chip onClick={() => setDay(null)}>{t('Убрать')}</Chip>}
        </div>
        {dueDate && (
          <Field label={t('Время начала')}>
            <Input
              type="time"
              value={item?.dueTime ?? ''}
              onChange={(e: ChangeEvent<HTMLInputElement>) => onChange({ dueTime: e.target.value || null })}
            />
          </Field>
        )}
        {item?.recurrence && (
          <div className="flex min-h-11 items-center justify-between gap-3 rounded-lh-btn border border-lh-border bg-lh-surface-2 py-1 pr-1 pl-3.5">
            <span className="text-sm">
              {t('Повтор: {when}', { when: describeParsed({ ...item, dueDate: null, priority: 0, tags: [] }) ?? '' })}
            </span>
            <button
              type="button"
              onClick={() => onChange({ recurrence: null })}
              className="min-h-11 shrink-0 px-3 text-sm font-semibold text-lh-accent active:opacity-60"
            >
              {t('Убрать')}
            </button>
          </div>
        )}
        <Button className="w-full" onClick={onClose}>
          {t('Готово')}
        </Button>
      </div>
    </Sheet>
  );
}
