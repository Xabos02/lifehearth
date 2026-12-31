import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { GFaCalendar, GFaCheck, GFaClipboard, GFaPen } from '../../components/ui/glyphs';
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
import { create, now, updateMany } from '../../db/repo';
import type { Task } from '../../db/types';
import { useDayRollover } from '../../hooks/useDayRollover';
import { TaskEditSheet } from '../tasks/TaskEditSheet';
import { newTaskSortOrder } from '../tasks/taskActions';
import { captureMany, captureOne, captureRows, looksLikeList, type CaptureItem, type Due } from '../../lib/captureSplit';
import { loadDraft, saveDraft } from '../../lib/family/draft';
import { describeParsed } from '../../lib/nlDate';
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

function firstLine(text: string): string {
  return (text.split('\n').map((s) => s.trim()).find(Boolean) ?? '').slice(0, 300);
}

/** Текст и правки человека к разобранному — всё, что возвращает «Вернуть». */
interface Capture {
  text: string;
  /** Поправленные сроки: ключ дела → что поменяли. */
  fix: Record<string, Partial<Due>>;
  /** Дела с переставленной галочкой: у обычных она стоит, у заголовка — нет. */
  flipped: Record<string, boolean>;
  /** «Одно дело» или «N отдельных», если выбрал человек; null — решаем сами. */
  many: boolean | null;
}
const EMPTY: Capture = { text: '', fix: {}, flipped: {}, many: null };

/** Возвращённый список встаёт над тем, что успели набрать после сохранения. */
const putBack = (was: Capture, cur: Capture): Capture => ({
  text: cur.text.trim() ? `${was.text}\n${cur.text}` : was.text,
  fix: { ...was.fix, ...cur.fix },
  flipped: { ...was.flipped, ...cur.flipped },
  many: true,
});

/** Открытый сейчас «Захват». Плашка живёт дольше экрана: «Вернуть» и «Открыть»
 *  жмут и после ухода с него, и после возврата — уже на новый его экземпляр. */
let live: { restore: (was: Capture) => void; open: (task: Task) => void } | null = null;

/** Дела — одной транзакцией: все или ни одного. С конца, потому что новая
 *  задача встаёт над прежними, а порядок должен остаться как в списке; доля
 *  миллисекунды — чтобы созданные в одну и ту же не перемешались. */
async function createTasks(items: CaptureItem[]): Promise<Task[]> {
  const made: Task[] = [];
  await db.transaction('rw', db.tasks, db.projects, db.settings, async () => {
    for (const { title, notes, priority, tags, dueDate, startDate, dueTime, recurrence } of [...items].reverse()) {
      made.push(
        await create(db.tasks, {
          title,
          notes,
          projectId: null,
          goalId: null,
          priority,
          dueDate,
          startDate,
          dueTime,
          duration: null,
          remindBefore: null,
          completedAt: null,
          checklist: [],
          recurrence,
          tags,
          sortOrder: (await newTaskSortOrder(null, priority)) - made.length / 1000,
        }),
      );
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
  // Недописанное переживает перезагрузку и уход с экрана; присланное из
  // другого приложения важнее старого черновика.
  const [capture, setCapture] = useState<Capture>(() => ({
    ...EMPTY,
    text: initial || (loadDraft('capture')?.text ?? ''),
  }));
  const { text: value, fix, flipped } = capture;
  useEffect(() => {
    saveDraft('capture', { text: value });
  }, [value]);
  const [busy, setBusy] = useState(false);
  /** Набирают текст: у списка вместо строк с галочками — поле. */
  const [typing, setTyping] = useState(() => !initial && !looksLikeList(value));
  /** Ключ дела, чей срок открыт в шторке. */
  const [dueOf, setDueOf] = useState<string | null>(null);
  const [opened, setOpened] = useState<Task | null>(null);
  useEffect(() => {
    live = {
      restore: (was) => {
        setCapture((cur) => putBack(was, cur));
        setTyping(false);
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
  const { n, one, rows, listed } = useMemo(
    () => ({ n: captureRows(value).length, one: captureOne(value), rows: captureMany(value), listed: looksLikeList(value) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- today: см. выше
    [value, today],
  );
  const many = n > 1 && (capture.many ?? listed);
  const items = (many ? rows : [one]).map((it) => ({ ...it, ...fix[it.key] }));
  const isOn = (it: CaptureItem) => !many || Boolean(flipped[it.key]) === it.heading;
  const chosen = items.filter(isOn);
  const inList = many && !typing;

  function edit(text: string) {
    // Поле опустело — дальше другой текст, прежние правки не про него.
    setCapture((c) => (text.trim() ? { ...c, text } : { ...EMPTY, text }));
    // Вставили несколько строк — показываем, что получится. Набирают руками —
    // поле остаётся: строки прибавляются по одной.
    setTyping(captureRows(text).filter((row) => !value.includes(row)).length < 2);
  }

  const fixDue = (key: string, patch: Partial<Due>) =>
    setCapture((c) => ({ ...c, fix: { ...c.fix, [key]: { ...c.fix[key], ...patch } } }));
  const flip = (key: string) =>
    setCapture((c) => ({ ...c, flipped: { ...c.flipped, [key]: !c.flipped[key] } }));

  // Последние три записи — задачи и заметки вместе, по времени создания.
  // Отдельного признака «пришло через захват» у записей нет, поэтому честно
  // «Недавно добавлено», а не «сохранено отсюда».
  const recent = useLiveQuery(async () => {
    const [tasks, notes] = await Promise.all([
      db.tasks.filter((x) => !x.deletedAt).toArray(),
      db.notes.filter((x) => !x.deletedAt).toArray(),
    ]);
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
      setCapture((c) => ({ ...c, text: c.text.trim() ? `${c.text}\n${text}` : text }));
      setTyping(false);
    } catch {
      toast(t('Не удалось прочитать буфер обмена. Вставьте текст вручную'));
    }
  }

  async function save() {
    if (!canCreate || busy || chosen.length === 0) return;
    setBusy(true);
    try {
      const made = await createTasks(chosen);
      setCapture(EMPTY);
      setTyping(false);
      saveDraft('capture', { text: '' });
      // Присланный текст лежит и в адресе: без этого перезагрузка вернула бы его
      // в поле, и дело создали бы второй раз.
      if (initial) setSp({}, { replace: true });
      if (many) {
        toast(t('Создано {tasks}', { tasks: tPlur(made.length, ['дело', 'дела', 'дел']) }), {
          tone: 'success',
          action: { label: t('Вернуть'), onClick: () => undo(made, capture) },
        });
      } else {
        toast(t('Создано'), {
          tone: 'success',
          action: { label: t('Открыть'), onClick: () => (live ? live.open(made[0]) : navigate('/tasks')) },
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function createNote() {
    const raw = value.trim();
    if (!raw || busy) return;
    setBusy(true);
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

        <section className="card transition-[border-color,box-shadow] focus-within:border-lh-accent-border focus-within:ring-2 focus-within:ring-lh-accent-dim">
          {n > 1 && (
            <div className="border-b border-lh-border p-3">
              <SegmentedControl
                options={[
                  { value: 'one', label: t('Одно дело') },
                  { value: 'many', label: tPlur(n, ['отдельное', 'отдельных', 'отдельных']) },
                ]}
                value={many ? 'many' : 'one'}
                onChange={(v) => {
                  setCapture((c) => ({ ...c, many: v === 'many' }));
                  setTyping(false);
                }}
              />
            </div>
          )}
          {inList ? (
            <ul className="divide-y divide-lh-border">
              {items.map((it) => (
                <CaptureRow
                  key={it.key}
                  item={it}
                  on={isOn(it)}
                  onToggle={() => flip(it.key)}
                  onDue={() => setDueOf(it.key)}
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
              onClick={() => setDueOf(one.key)}
              className="mt-3 flex min-h-14 w-full items-center gap-3 border-t border-lh-border px-4 py-3 text-left active:opacity-60"
            >
              <ItemText item={items[0]} title={n > 1 || describeParsed(items[0]) !== null} />
              <GFaCalendar size={ICON.action} className="shrink-0 text-lh-text-secondary" />
            </button>
          )}
          <div
            className={`flex items-center justify-between gap-3 border-t border-lh-border px-4 py-1.5 ${
              inList || (!many && canCreate) ? '' : 'mt-3'
            }`}
          >
            <button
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
                  {tPlur(n, ['строка', 'строки', 'строк'])}
                </span>
              )
            )}
          </div>
        </section>

        {/* Длинный текст уводил кнопки за край — пока есть что сохранять, они
            прилипают к низу ленты. */}
        <div className={canCreate ? 'sticky bottom-0 z-10 -mx-4 -my-3 bg-lh-bg px-4 py-3' : 'flex flex-col gap-2'}>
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
        item={items.find((it) => it.key === dueOf)}
        onChange={(patch) => fixDue(dueOf!, patch)}
        onClose={() => setDueOf(null)}
      />
      <TaskEditSheet open={opened !== null} onClose={() => setOpened(null)} task={opened} />
    </Screen>
  );
}

/** «Вернуть»: созданные дела — в «Корзину», текст с правками — обратно в поле. */
function undo(made: Task[], was: Capture) {
  const deletedAt = now();
  void updateMany(db.tasks, made.map(({ id }) => ({ id, changes: { deletedAt } })));
  if (live) live.restore(was);
  else saveDraft('capture', { text: putBack(was, { ...EMPTY, text: loadDraft('capture')?.text ?? '' }).text });
}

/** Что получится: название, срок и сколько строк уйдёт в заметки дела. */
function ItemText({ item, title = true, muted = false }: { item: CaptureItem; title?: boolean; muted?: boolean }) {
  const when = describeParsed(item);
  const rest = item.notes.split('\n').filter((l) => l.trim()).length;
  return (
    <span className="min-w-0 flex-1">
      {title && (
        <span className={`block text-base wrap-anywhere ${muted ? 'text-lh-text-secondary' : ''}`}>{item.title}</span>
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
  onToggle,
  onDue,
}: {
  item: CaptureItem;
  on: boolean;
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
        <ItemText item={item} muted={!on} />
        <GFaCalendar size={ICON.action} className="shrink-0 text-lh-text-secondary" />
      </button>
    </li>
  );
}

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
    <Sheet open={item !== undefined} onClose={onClose} title={t('Срок')} subtitle={item?.title}>
      <div className="flex flex-col gap-4">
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
