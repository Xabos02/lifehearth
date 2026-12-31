import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { GFaChevronRight, GFaPlus } from '../../components/ui/glyphs';
import { TaskCheck } from '../../components/ui/Checkbox';
import { ICON } from '../../components/ui/icons';
import { db } from '../../db/db';
import type { FamilyMember, FamilyTask } from '../../db/types';
import { formatDueDate, todayKey } from '../../lib/dates';
import { openFamilyTasks, toggleFamilyTask } from '../../lib/family/familyRepo';
import { t } from '../../lib/i18n';

/** Открытые задачи чата — тонкой полосой под именем (канва
 *  design/family-chat-tasks, вариант А). Касание раскрывает их поверх ленты:
 *  сама лента при этом не двигается. Нет открытых — нет и полосы. */
export function TaskStrip({
  familyId,
  members,
  onEdit,
  onAll,
}: {
  familyId: string;
  members: FamilyMember[];
  /** Открыть задачу; null — новая. */
  onEdit: (task: FamilyTask | null) => void;
  onAll: () => void;
}) {
  const rows = useLiveQuery(() => db.familyTasks.where('familyId').equals(familyId).toArray(), [familyId]);
  const [open, setOpen] = useState(false);
  // Отмеченное здесь остаётся в раскрытом списке, пока его не свернут:
  // промахнулся — снял тут же, а последняя отметка не обрывает список.
  const [doneHere, setDoneHere] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    setDoneHere([]);
  };

  // Ушли с полосы (касание поля ввода, Tab дальше, Escape) — она сворачивается.
  // Пока поверх шторка задачи, всё это её: закроют — и список на месте.
  // Слушаем документ: Safari не даёт нажатой кнопке фокус.
  useEffect(() => {
    if (!open) return;
    const covered = () => document.querySelector('[role="dialog"]') !== null;
    const away = (e: Event) => {
      if (!covered() && !ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || covered()) return;
      ref.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus();
      close();
    };
    document.addEventListener('focusin', away);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('focusin', away);
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!rows) return null;
  const active = openFamilyTasks(rows);
  const shown = open ? openFamilyTasks(rows, doneHere) : active;
  if (shown.length === 0) {
    // Последнюю закрыл другой участник: следующая придёт на свёрнутую полосу.
    if (open) close();
    return null;
  }

  const meta = (task: FamilyTask) => {
    const late = !task.completedAt && task.dueDate !== null && task.dueDate < todayKey();
    return (
      // Обрезается имя, а не срок.
      <span className="flex text-xs text-lh-text-secondary">
        <span className="truncate">→ {members.find((m) => m.id === task.assigneeId)?.displayName ?? t('всем')}</span>
        {task.dueDate && (
          <span className={`shrink-0 whitespace-pre ${late ? 'font-medium text-danger' : ''}`}> · {formatDueDate(task.dueDate)}</span>
        )}
      </span>
    );
  };
  const top = shown[0];

  return (
    <div
      ref={ref}
      data-testid="task-strip"
      // Поля и отступ экрана полоса съедает: она во всю ширину, вплотную к шапке.
      className="relative z-20 -mx-4 -mt-4 mb-2 shrink-0"
    >
      {/* Касание ленты сворачивает, а не открывает меню сообщения под пальцем. */}
      {open && <div aria-hidden className="fixed inset-0" onClick={close} />}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        className="relative flex min-h-13 w-full items-center gap-3 border-b border-lh-border bg-lh-surface px-4 text-left active:bg-lh-surface-2"
      >
        <span aria-hidden className="h-8 w-1 shrink-0 rounded-full bg-lh-accent" />
        {open ? (
          <span className="flex-1 font-semibold">
            {active.length > 0 ? t('Задачи · {n}', { n: active.length }) : t('Всё выполнено')}
          </span>
        ) : (
          <span className="min-w-0 flex-1">
            <span className="sr-only">{t('Задача')}: </span>
            <span className="block truncate text-sm leading-snug font-medium">{top.title}</span>
            {meta(top)}
          </span>
        )}
        {!open && active.length > 1 && (
          <span className="shrink-0 rounded-full bg-lh-accent-dim px-2 py-0.5 text-xs font-semibold text-lh-accent tabular-nums">
            {t('ещё {n}', { n: active.length - 1 })}
          </span>
        )}
        <GFaChevronRight
          size={ICON.inline}
          className={`shrink-0 text-lh-text-secondary transition-transform ${open ? '-rotate-90' : 'rotate-90'}`}
        />
      </button>
      {open && (
        // Половина экрана — потолок: ниже остаются лента и поле ввода, а
        // «Новая задача» на виду и при длинном списке.
        <div className="absolute inset-x-0 top-full flex max-h-[min(26rem,50dvh)] animate-fade-in flex-col overflow-hidden rounded-b-2xl border-b border-lh-border bg-lh-surface shadow-[var(--shadow-pop)]">
          <ul className="min-h-0 divide-y divide-lh-border overflow-y-auto overscroll-contain">
            {shown.map((task) => (
              <li key={task.id} className="flex items-start gap-3 pl-4">
                <span className="pt-3.5">
                  <TaskCheck
                    checked={Boolean(task.completedAt)}
                    onChange={() => {
                      setDoneHere((ids) => [...ids, task.id]);
                      void toggleFamilyTask(familyId, task);
                    }}
                    color={task.color ?? members.find((m) => m.id === task.assigneeId)?.color}
                  />
                </span>
                <button
                  type="button"
                  onClick={() => onEdit(task)}
                  className="flex min-w-0 flex-1 items-start gap-3 py-3 pr-4 text-left active:bg-lh-surface-2"
                >
                  <span className="min-w-0 flex-1">
                    <span className={`block leading-snug break-words ${task.completedAt ? 'text-lh-text-secondary line-through' : ''}`}>
                      {task.title}
                    </span>
                    <span className="mt-0.5 block">{meta(task)}</span>
                    {task.notes && (
                      <span className="mt-1.5 block text-sm leading-snug break-words whitespace-pre-line text-lh-text-secondary">
                        {task.notes}
                      </span>
                    )}
                  </span>
                  <GFaChevronRight size={ICON.inline} className="mt-1 shrink-0 text-lh-text-secondary" />
                </button>
              </li>
            ))}
          </ul>
          <div className="flex shrink-0 border-t border-lh-border">
            <button
              type="button"
              onClick={() => onEdit(null)}
              className="flex min-h-13 flex-1 items-center gap-2 px-4 font-semibold text-lh-accent active:bg-lh-surface-2"
            >
              <GFaPlus size={ICON.inline} />
              {t('Новая задача')}
            </button>
            <button type="button" onClick={onAll} className="min-h-13 px-4 text-sm text-lh-text-secondary active:bg-lh-surface-2">
              {t('Все задачи')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
