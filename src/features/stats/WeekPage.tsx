import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { Screen } from '../../components/layout/Screen';
import { GFaChevronLeft, GFaChevronRight } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { db } from '../../db/db';
import type { Project, Task } from '../../db/types';
import { useClock, useDayRollover } from '../../hooks/useDayRollover';
import { updateSettings } from '../../hooks/useSettings';
import { addDaysKey, formatDayRange, isDateKey, weekStartKey, WEEKDAY_LABELS } from '../../lib/dates';
import { formatDuration } from '../../lib/duration';
import { formatAvg } from '../../lib/energy';
import { wrapRub } from '../../lib/finance';
import { t, tPlural } from '../../lib/i18n';
import { dueWeek, leftOpen, loadWeek, movedOn, reviewWeek, weekEmpty, weekFacts, type WeekData, type WeekFacts } from '../../lib/weekSummary';
import { MoveAllButton } from '../tasks/MoveAllButton';
import { TaskEditSheet } from '../tasks/TaskEditSheet';
import { TaskItem } from '../tasks/TaskItem';
import { repeatsByRule } from '../tasks/taskActions';
import { useMoveAll } from '../tasks/useMoveAll';
import { SectionTile, WeekBars } from './StatsPage';

/** «Итог недели» (канва design/week-review, вариант Б): плитка на каждую сферу,
 *  где за эту или прошлую неделю что-то есть, а ниже — что не закрыто и что
 *  переехало. Числа без оценок: прошлая неделя стоит рядом, вывод за человеком. */
export function WeekPage() {
  const [params, setParams] = useSearchParams();
  // Пришли строкой с «Сегодня» — туда и назад.
  const { state } = useLocation();
  const today = useDayRollover();
  const now = weekStartKey(today);
  // Неделя — в адресе: вернулся из раздела по плитке — на той же неделе.
  // Запоминается и открытая сама: в полночь понедельника её не подменяем.
  const [first] = useState(() => reviewWeek(today));
  const asked = params.get('week') ?? '';
  const start = isDateKey(asked) && asked <= today ? weekStartKey(asked) : first;
  const end = addDaysKey(start, 6);
  const go = (week: string) =>
    setParams((p) => {
      p.set('week', week);
      return p;
    }, { replace: true, state });

  // Открыли — строка на «Сегодня» своё дело сделала. И тот, у кого итог стоял
  // открытым, когда подошло её время, тоже уже всё видел.
  const due = useClock(dueWeek);
  useEffect(() => {
    if (due === start) void updateSettings({ weekSeen: start });
  }, [due, start]);

  const data = useLiveQuery(loadWeek, []);
  const projects = useLiveQuery(() => db.projects.toArray(), []);

  return (
    <Screen title={t('Итог недели')} backTo={state?.from === '/' ? '/' : '/stats'}>
      <div className="-mt-2 mb-1 flex items-center justify-between">
        <button
          type="button"
          aria-label={t('Неделей раньше')}
          onClick={() => go(addDaysKey(start, -7))}
          className="-ml-3 flex size-11 items-center justify-center text-lh-text-secondary active:opacity-60"
        >
          <GFaChevronLeft size={ICON.inline} />
        </button>
        <div className="text-center" aria-live="polite">
          <h2 className="font-semibold">{formatDayRange(start, end, { year: end < today.slice(0, 4) })}</h2>
          {today < end && start === now && <p className="text-xs text-lh-text-secondary">{t('неделя ещё идёт')}</p>}
        </div>
        <button
          type="button"
          aria-label={t('Неделей позже')}
          disabled={start >= now}
          onClick={() => go(addDaysKey(start, 7))}
          className="-mr-3 flex size-11 items-center justify-center text-lh-text-secondary active:opacity-60 disabled:opacity-30"
        >
          <GFaChevronRight size={ICON.inline} />
        </button>
      </div>
      {data && projects && <Week data={data} projects={projects} start={start} today={today} />}
    </Screen>
  );
}

function Week({ data, projects, start, today }: { data: WeekData; projects: Project[]; start: string; today: string }) {
  const week = weekFacts(data, start, today);
  const before = weekFacts(data, addDaysKey(start, -7), today);
  // Незакрытое — когда неделя кончилась или кончается: до воскресенья ещё успеется.
  const left = today >= addDaysKey(start, 6) ? leftOpen(data.tasks, start) : [];
  const moved = movedOn(data.tasks, start);
  if (weekEmpty(week) && weekEmpty(before) && !week.goals.length && !left.length && !moved.length) {
    return <p className="py-10 text-center text-sm text-lh-text-secondary">{t('За эту неделю записей нет')}</p>;
  }
  return (
    <div className="flex flex-col gap-5">
      <Tiles week={week} before={before} today={today} />
      <Leftovers left={left} moved={moved} projects={projects} today={today} monday={addDaysKey(start, 7)} />
    </div>
  );
}

/** «19 из 22» не рвётся. */
const ratio = (done: number, total: number) => t('{done} из {total}', { done, total }).replace(/ /g, '\u00A0');

/** Время занятий; отмечали только страницы или уроки — число дней. */
const studied = ({ minutes, days }: WeekFacts['learning']) =>
  minutes || !days ? formatDuration(minutes) : `${days}\u00A0${tPlural(days, ['день', 'дня', 'дней'])}`;

function Tiles({ week: a, before: b, today }: { week: WeekFacts; before: WeekFacts; today: string }) {
  const sum = (days: number[]) => days.reduce((s, n) => s + n, 0);
  const fresh = weekEmpty(b); // прошлой недели нет совсем: «было 0» говорило бы о том, чего не записывали
  const tile = (to: string, title: string, has: number, value: string, was: string | false, unit?: string) =>
    has > 0 && (
      <SectionTile
        key={title}
        to={to}
        title={title}
        value={
          <span className={value.length > 8 ? 'text-lg' : 'max-[359px]:text-lg'}>
            {value}
            {unit && <span className="text-sm text-lh-text-secondary"> {unit}</span>}
          </span>
        }
        hint={was && !fresh ? t('было {value}', { value: was }).replace(' ', '\u00A0') : ''}
      />
    );
  const done = sum(a.tasks);
  const doneBefore = sum(b.tasks);

  return (
    <section className="grid grid-cols-2 gap-3">
      {done + doneBefore > 0 && (
        <Link to="/tasks" className="card col-span-2 p-4 active:opacity-70">
          <div className="flex items-end justify-between gap-3">
            <span>
              <span className="lh-section block">{t('Задачи')}</span>
              <span className="mt-2 block text-3xl font-light leading-none tabular-nums">{done}</span>
            </span>
            {!fresh && (
              <span className="text-xs text-lh-text-secondary">{t('неделей раньше\u00A0—\u00A0{n}', { n: doneBefore })}</span>
            )}
          </div>
          <WeekBars
            className="mt-3 h-22"
            days={a.tasks.map((value, i) => ({ label: WEEKDAY_LABELS[i], value, isToday: a.days[i] === today }))}
            max={Math.max(1, ...a.tasks)}
            format={(v) => (v > 0 ? String(v) : '')}
          />
        </Link>
      )}
      {tile('/more/family', t('Общие задачи'), a.family + b.family, String(a.family), String(b.family))}
      {tile(
        '/more/habits', t('Привычки'), a.habits.done + b.habits.done,
        a.habits.planned ? ratio(a.habits.done, a.habits.planned) : '—', b.habits.planned > 0 && ratio(b.habits.done, b.habits.planned),
      )}
      {tile(
        '/more/health', t('Спорт'), a.sport.done + b.sport.done,
        ratio(a.sport.done, a.sport.goal), ratio(b.sport.done, b.sport.goal),
      )}
      {tile(
        '/more/energy', t('Энергия'), a.energy.n + b.energy.n,
        formatAvg(a.energy.avg), b.energy.n > 0 && formatAvg(b.energy.avg), a.energy.n ? t('из 5') : undefined,
      )}
      {tile(
        '/more/learning', t('Обучение'), a.learning.days + b.learning.days,
        studied(a.learning), b.learning.days > 0 && studied(b.learning),
      )}
      {tile(
        '/more/finance', t('Отложено'), a.saved.n + b.saved.n,
        wrapRub(a.saved.sum), b.saved.n > 0 && wrapRub(b.saved.sum),
      )}
      {a.goals.length > 0 && (
        <Link to="/goals" className="card col-span-2 p-4 active:opacity-70">
          <span className="lh-section block">{t('Цели сдвинулись')}</span>
          {a.goals.map((g) => (
            <span key={g.id} className="mt-2 flex items-baseline justify-between gap-3">
              <span className="min-w-0 break-words">{g.title}</span>
              <span className="shrink-0 text-sm font-semibold tabular-nums">{`${g.from}\u00A0→\u00A0${g.to}%`}</span>
            </span>
          ))}
        </Link>
      )}
    </section>
  );
}

/** «Не закрыто» с переносом разом и «Переехало». */
function Leftovers({
  left,
  moved,
  projects,
  today,
  monday,
}: {
  left: Task[];
  moved: Task[];
  projects: Project[];
  today: string;
  /** Понедельник после этой недели: туда и переносим, а наступил — на сегодня. */
  monday: string;
}) {
  const { still, moveAll } = useMoveAll();
  const [editing, setEditing] = useState<Task | null>(null);
  const movable = left.filter((task) => !repeatsByRule(task)).length;
  const day = monday > today ? monday : today;
  const list = (title: string, tasks: Task[], head?: ReactNode) =>
    tasks.length > 0 && (
      <section>
        <h2 className="mb-2.5 px-1 lh-section">
          {title} · {tasks.length}
        </h2>
        <div className="card divide-y divide-lh-border px-4">
          {head && <div className="-mx-4">{head}</div>}
          {tasks.map((task) => (
            <TaskItem
              key={task.id}
              task={task}
              project={projects.find((p) => p.id === task.projectId)}
              onEdit={setEditing}
              skippable={false}
            />
          ))}
        </div>
      </section>
    );

  return (
    <>
      <div className={`flex flex-col gap-5 ${still ? 'pointer-events-none' : ''}`}>
        {list(
          t('Не закрыто'),
          left,
          movable > 0 && (
            <MoveAllButton
              label={day === today ? t('Перенести всё на сегодня') : t('Перенести всё на понедельник')}
              exceptRepeating={movable < left.length}
              onClick={() => void moveAll(left, day)}
            />
          ),
        )}
        {list(t('Переехало'), moved)}
      </div>
      <TaskEditSheet open={editing !== null} onClose={() => setEditing(null)} task={editing} />
    </>
  );
}
