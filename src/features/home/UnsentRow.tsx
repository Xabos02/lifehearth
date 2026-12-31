import { useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { GFaArrowsRotate } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { Sheet } from '../../components/ui/Sheet';
import { useToast } from '../../components/ui/toastContext';
import { db } from '../../db/db';
import type { Task } from '../../db/types';
import { formatRu, toKey } from '../../lib/dates';
import { connectAllFamilies } from '../../lib/family/familyChat';
import { t } from '../../lib/i18n';
import { SECTION_BY_ID, type SectionId } from '../../lib/sections';
import { runSync, type Unsent } from '../../lib/sync';

/** Чей это раздел: значок, подпись под названием и куда вести. */
const SECTION_OF: Record<string, SectionId> = {
  tasks: 'tasks', projects: 'tasks', goals: 'goals', habits: 'habits', habitLogs: 'habits', notes: 'notes', noteFolders: 'notes',
  learningItems: 'learning', learningLogs: 'learning', learningParts: 'learning',
  expenseItems: 'finance', savingsGoals: 'finance', savingsDeposits: 'finance', energyItems: 'energy', energyLogs: 'energy',
  placeItems: 'places', metrics: 'health', metricLogs: 'health', workouts: 'health', exerciseDefs: 'health', workoutTemplates: 'health',
  reminderSections: 'today', reminderItems: 'today', familyMessages: 'family', familyTasks: 'family',
};
/** У отметки своего названия нет — зовём её именем того, что отмечали. */
const PARENT: Record<string, [table: string, key: string]> = {
  habitLogs: ['habits', 'habitId'], learningLogs: ['learningItems', 'itemId'],
  savingsDeposits: ['savingsGoals', 'goalId'], metricLogs: ['metrics', 'metricId'],
};
/** Записи со своей страницей; остальные ведут в раздел. */
const PAGE: Record<string, (row: { id: string; familyId: string }) => string> = {
  notes: (r) => `/notes/${r.id}`,
  goals: (r) => `/goals/${r.id}`,
  learningItems: (r) => `/more/learning/${r.id}`,
  familyMessages: (r) => `/more/family?g=${r.familyId}`,
  familyTasks: (r) => `/more/family?g=${r.familyId}`,
};
/** ponytail: дальше полусотни — числом; названия всей базы («Перечитать всё
 *  заново» без связи) списком никто не читает. */
const SHOWN = 50;

interface Item {
  key: string;
  icon: LucideIcon;
  title: string;
  where: string;
  to?: string;
  task?: Task;
}

async function describe({ table, id }: Unsent): Promise<Item | null> {
  const row = await db.table(table).get(id);
  if (!row) return null;
  const section = SECTION_BY_ID.get(SECTION_OF[table])!;
  const [of, key] = PARENT[table] ?? [];
  const from = of ? await db.table(of).get(row[key]) : row;
  const name =
    from?.title || from?.name || from?.text || from?.label || from?.file?.name ||
    (from?.image ? t('Фото') : from?.audio ? t('Голосовое сообщение') : table === 'notes' ? t('Без названия') : '');
  return {
    key: `${table}:${id}`,
    icon: section.icon,
    title: name || t(section.label),
    where: [name && t(section.label), row.deletedAt && t('удалено {date}', { date: formatRu(toKey(new Date(row.deletedAt))) })]
      .filter(Boolean)
      .join(' · '),
    // Удалённое открывать негде.
    ...(row.deletedAt ? {} : table === 'tasks' ? { task: row as Task } : { to: PAGE[table]?.(row) ?? section.to }),
  };
}

function ItemRow({ item, onTask }: { item: Item; onTask: (task: Task) => void }) {
  const { icon: Icon, task, to } = item;
  const body = (
    <>
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-lh-surface-2 text-lh-accent">
        <Icon size={ICON.action} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-base leading-snug break-words">{item.title}</span>
        {item.where && <span className="mt-0.5 block text-sm leading-snug text-lh-text-secondary">{item.where}</span>}
      </span>
    </>
  );
  const cls = 'flex w-full items-start gap-3 py-3 text-left';
  if (task)
    return (
      <button type="button" className={`${cls} active:opacity-60`} onClick={() => onTask(task)}>
        {body}
      </button>
    );
  return to ? (
    <Link to={to} className={`${cls} active:opacity-60`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function Items({ of, onTask }: { of: Unsent[]; onTask: (task: Task) => void }) {
  const items = useLiveQuery(
    () => Promise.all([...of].sort((a, b) => b.at.localeCompare(a.at)).slice(0, SHOWN).map(describe)),
    [of],
  );
  return (
    <ul className="divide-y divide-lh-border">
      {items?.map((item) => item && (
        <li key={item.key}>
          <ItemRow item={item} onTask={onTask} />
        </li>
      ))}
      {of.length > SHOWN && (
        <li className="py-3 text-sm text-lh-text-secondary">{t('и ещё {n}', { n: of.length - SHOWN })}</li>
      )}
    </ul>
  );
}

/** Записи тяжелее, чем принимает сервер: какие и что сделать. Совет — по тому,
 *  что застряло: «положите снимки в заметку» заметке не поможет. */
export function HeavyRecords({ of, onTask }: { of: Unsent[]; onTask: (task: Task) => void }) {
  return (
    <div>
      <p className="text-sm leading-snug text-warning">
        {t('Не уезжает записей: {n} — слишком тяжёлые. Они есть только на этом устройстве.', { n: of.length })}
      </p>
      {of.some((m) => m.table === 'notes') && (
        <p className="mt-1 text-sm leading-snug text-lh-text-secondary">
          {t('В заметке слишком много фото: перенесите часть в другую заметку.')}
        </p>
      )}
      {of.some((m) => m.table === 'tasks') && (
        <p className="mt-1 text-sm leading-snug text-lh-text-secondary">
          {t('В задаче слишком много фото: переложите часть в заметку.')}
        </p>
      )}
      <Items of={of} onTask={onTask} />
    </div>
  );
}

/** Строка обмена на «Главной», пока на сервер ушло не всё: нажатие открывает
 *  список с названиями. Стоит только вместе с неотправленным — ушло последнее,
 *  и список закрывается сам. Поэтому форму задачи (onTask) держит не она: форма
 *  с набранным закрылась бы вместе со строкой. */
export function UnsentRow({
  waiting,
  heavy,
  status,
  onTask,
  className,
  children,
}: {
  waiting: Unsent[];
  heavy: Unsent[];
  /** Что с обменом — под заголовком списка. */
  status: string;
  onTask: (task: Task) => void;
  className: string;
  children: ReactNode;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function send() {
    if (busy) return;
    setBusy(true);
    void connectAllFamilies(); // сообщения уходят своим путём
    try {
      const r = await runSync();
      if (r) toast(t('Синхронизировано · получено {pulled}, отправлено {pushed}', { pulled: r.pulled, pushed: r.pushed }));
    } catch {
      toast(t('Не удалось синхронизировать. Проверьте связь и попробуйте ещё раз'));
    } finally {
      setBusy(false);
    }
  }

  const openTask = (task: Task) => {
    setOpen(false);
    onTask(task);
  };

  return (
    <>
      <button type="button" data-testid="data-status" className={className} onClick={() => setOpen(true)}>
        {children}
      </button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={t('Не отправлено')}
        subtitle={status}
        footer={
          waiting.length > 0 && (
            <Button className="w-full" disabled={busy} onClick={() => void send()}>
              <GFaArrowsRotate size={ICON.action} className={busy ? 'animate-spin' : ''} />
              {t('Отправить сейчас')}
            </Button>
          )
        }
      >
        <div className="space-y-4">
          {waiting.length > 0 && <Items of={waiting} onTask={openTask} />}
          {heavy.length > 0 && <HeavyRecords of={heavy} onTask={openTask} />}
        </div>
      </Sheet>
    </>
  );
}
