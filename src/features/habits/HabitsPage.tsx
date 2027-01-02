import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLoaded } from '../../hooks/useLoaded';
import { useDayRollover } from '../../hooks/useDayRollover';
import { Fab } from '../../components/layout/Fab';
import { Screen } from '../../components/layout/Screen';
import { EmptyState } from '../../components/ui/EmptyState';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import type { Habit } from '../../db/types';
import { formatRu } from '../../lib/dates';
import { habitStats, isFrozenNow, isLogDone, isPlannedOn, isQuit, planLabel, quitView, weekMarks } from '../../lib/habits';
import { t, tPlur } from '../../lib/i18n';
import { decimal } from '../health/workoutText';
import { setSlip, toggleHabitDone } from './habitRepo';
import { WEEKS, weekText, type Marks } from './dayCircle';
import { HabitPage } from './HabitPage';
import { HabitSheet } from './HabitSheet';
import { HabitLogSheet } from './HabitLogSheet';
import { HabitWeek, HabitWeekHead } from './HabitWeek';
import { GFaChevronRight, GFaFire, GFaLightbulb } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { SECTION_BY_ID } from '../../lib/sections';

const HabitsIcon = SECTION_BY_ID.get('habits')!.icon;

type Filter = 'active' | 'archived';

export function HabitsPage() {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Habit | null>(null);
  // Окно значения пишет в день, в который его открыли: смена суток не
  // пересоздаёт форму с набранным числом.
  const [log, setLog] = useState<{ habit: Habit; date: string } | null>(null);
  const [filter, setFilter] = useState<Filter>('active');
  // Экран, открытый с вечера, утром отмечает уже новый день, а не вчерашний.
  const today = useDayRollover();

  const habitsRaw = useLiveQuery(() => db.habits.toArray(), []);
  const logsRaw = useLiveQuery(() => db.habitLogs.toArray(), []);
  const loaded = useLoaded(habitsRaw, logsRaw);
  // habitId → привычка с отметками: дата и значение, и отдельно сделанные дни.
  // «Бросаю» — уже в виде для показа (quitView), правка берёт запись из базы.
  const byHabit = useMemo(() => {
    const m = new Map<string, { habit: Habit; marks: Marks; done: Set<string> }>();
    for (const habit of alive(habitsRaw ?? [])) m.set(habit.id, { habit, marks: new Map(), done: new Set() });
    for (const l of alive(logsRaw ?? [])) {
      const own = m.get(l.habitId);
      if (!own) continue;
      own.marks.set(l.date, l.value);
      if (isLogDone(own.habit, l.value)) own.done.add(l.date);
    }
    for (const own of m.values()) {
      if (isQuit(own.habit)) Object.assign(own, quitView(own.habit, own.marks, today));
      else own.habit = { ...own.habit, quitSince: undefined };
    }
    return m;
  }, [habitsRaw, logsRaw, today]);
  // До прихода отметок дни показались бы пропусками.
  const habits = loaded ? [...byHabit.values()].map((own) => own.habit) : [];

  const activeHabits = habits.filter((h) => !h.archivedAt);
  const archivedHabits = habits.filter((h) => h.archivedAt);
  // Если архив опустел, а фильтр стоял на «Архив» — не застреваем на пустом
  // экране без переключателя: показываем активные.
  const effFilter: Filter =
    filter === 'archived' && archivedHabits.length === 0 ? 'active' : filter;
  const list = (effFilter === 'active' ? activeHabits : archivedHabits)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const openCreate = () => {
    setEditing(null);
    setSheetOpen(true);
  };
  const openEdit = (h: Habit) => {
    setEditing(habitsRaw!.find((raw) => raw.id === h.id)!);
    setSheetOpen(true);
  };

  /** Галочка и срыв ставятся и снимаются сразу, счётчик спрашивает число за этот день. */
  const mark = (habit: Habit, date: string) => {
    if (habit.quitSince) void setSlip(habit.id, date, byHabit.get(habit.id)!.marks.get(date) !== 0);
    else if (habit.target != null) setLog({ habit, date });
    else void toggleHabitDone(habit.id, date, !byHabit.get(habit.id)!.done.has(date));
  };

  // Экран привычки — тот же раздел с ?id=: «Назад» и жест от края ведут в список.
  const [params] = useSearchParams();
  const id = params.get('id');
  const opened = habits.find((h) => h.id === id);
  // Системное «Назад» меняет экран под окном: окно уходит вместе с ним.
  const [shown, setShown] = useState(id);
  if (shown !== id) {
    setShown(id);
    setSheetOpen(false);
    setLog(null);
  }
  // ScrollReset следит только за путём, а здесь меняется ?id=.
  useLayoutEffect(() => {
    document.getElementById('app-scroll')?.scrollTo({ top: 0 });
  }, [id]);

  return (
    <>
      {opened ? (
        <HabitPage
          key={opened.id}
          {...byHabit.get(opened.id)!}
          today={today}
          onMark={(date) => mark(opened, date)}
          onEdit={() => openEdit(opened)}
        />
      ) : id && !loaded ? null : (
        <Screen title={t('Привычки')} backTo="/home">
          <div className="space-y-3">
            {archivedHabits.length > 0 && (
              <SegmentedControl<Filter>
                options={[
                  { value: 'active', label: t('Активные ({n})', { n: activeHabits.length }) },
                  { value: 'archived', label: t('Архив ({n})', { n: archivedHabits.length }) },
                ]}
                value={effFilter}
                onChange={setFilter}
              />
            )}

            {list.length === 0 ? (
              loaded && (
                <EmptyState
                  icon={HabitsIcon}
                  title={effFilter === 'archived' ? t('Архив пуст') : t('Пока нет привычек')}
                  hint={
                    effFilter === 'archived'
                      ? t('Сюда попадают привычки, убранные в архив.')
                      : t('Нажмите +, чтобы добавить привычку и вести серию.')
                  }
                />
              )
            ) : (
              // overflow: clip вместо hidden карточки: внутри hidden строка дней не прилипает.
              <div className="card divide-y divide-lh-border" style={{ overflow: 'clip' }}>
                {effFilter === 'active' && <HabitWeekHead today={today} />}
                {list.map((habit) => (
                  <div key={habit.id} className="px-2 pt-3 pb-1" data-testid="habit-row">
                    <Link to={`/more/habits?id=${habit.id}`} className="flex min-h-11 items-center gap-3 px-2 active:opacity-70">
                      <span
                        className={`flex size-10 shrink-0 items-center justify-center rounded-xl bg-lh-surface-2 text-xl leading-none ${
                          habit.archivedAt || isFrozenNow(habit) ? 'grayscale' : ''
                        }`}
                        aria-hidden
                      >
                        {habit.emoji}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className={`break-words leading-snug ${habit.archivedAt || isFrozenNow(habit) ? 'text-lh-text-secondary' : ''}`}>
                          {habit.name}
                        </p>
                        <HabitMeta {...byHabit.get(habit.id)!} today={today} />
                      </div>
                      <GFaChevronRight size={ICON.inline} aria-hidden className="shrink-0 text-lh-text-secondary" />
                    </Link>
                    {!habit.archivedAt && (
                      <HabitWeek {...byHabit.get(habit.id)!} today={today} onMark={(date) => mark(habit, date)} />
                    )}
                  </div>
                ))}
              </div>
            )}

            {effFilter === 'active' && list.length > 0 && (
              <p className="flex gap-2 px-1 text-xs text-lh-text-secondary">
                <GFaLightbulb size={ICON.inline} aria-hidden className="mt-0.5 shrink-0 text-lh-accent" />
                {t('Забыли отметить — нажмите на кружок того дня. Нажмите на название — откроется месяц.')}
              </p>
            )}
          </div>
          <Fab onClick={openCreate} />
        </Screen>
      )}
      {/* Удалили из правки или открыли старый адрес — обратно в список. */}
      {id && loaded && !opened && <Navigate to="/more/habits" replace />}
      <HabitSheet open={sheetOpen} onClose={() => setSheetOpen(false)} item={editing} />
      <HabitLogSheet
        open={log != null}
        onClose={() => setLog(null)}
        habit={log?.habit ?? null}
        date={log?.date ?? today}
        currentValue={(log && byHabit.get(log.habit.id)?.marks.get(log.date)) ?? 0}
      />
    </>
  );
}

/** Строка под названием: сколько сегодня, серия, рекорд. */
function HabitMeta({ habit, marks, done, today }: { habit: Habit; marks: Marks; done: Set<string>; today: string }) {
  const text = 'mt-0.5 text-xs text-lh-text-secondary tabular-nums';
  // Статистика серии спрятана за этой честной строкой: отметка на
  // замороженный день недоступна.
  const frozen = habit.frozenRanges?.find((r) => r.to === undefined);
  if (frozen) return <p className={text}>{t('Заморожена с {date}', { date: formatRu(frozen.from) })}</p>;
  const { current, best } = habitStats(habit, done, today, marks.get(today));
  const weekly = habit.schedule.type === 'timesPerWeek' ? habit.schedule.times : 0;
  const parts: ReactNode[] = [];
  if (habit.archivedAt) parts.push(planLabel(habit));
  else if (weekly) parts.push(weekText(weekMarks(done, today, today).length, weekly));
  if (habit.target != null) {
    const goal = `${decimal(habit.target, 3)} ${habit.unit}`.trim();
    parts.push(!habit.archivedAt && isPlannedOn(habit.schedule, today) ? t('{a} из {b}', { a: decimal(marks.get(today) ?? 0, 3), b: goal }) : goal);
  }
  if (habit.quitSince && !habit.archivedAt) parts.push(t('{days} без срыва', { days: tPlur(current, ['день', 'дня', 'дней']) }));
  // Архивную «бросаю» дальше не считают: остаётся рекорд.
  else if (current > 0 && !habit.quitSince) {
    parts.push(
      <span className="whitespace-nowrap">
        <GFaFire size={ICON.inline} className="inline-block align-[-2px] text-lh-accent" /> {weekly ? tPlur(current, WEEKS) : current}
      </span>,
    );
  }
  if (best > 1) parts.push(<span className="whitespace-nowrap">{t('рекорд {n}', { n: weekly && !current ? tPlur(best, WEEKS) : best })}</span>);
  if (parts.length === 0) return null;
  return (
    <p className={text}>
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && ' · '}
          {part}
        </span>
      ))}
    </p>
  );
}
