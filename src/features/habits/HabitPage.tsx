import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { addMonths, format, startOfMonth } from 'date-fns';
import { Screen } from '../../components/layout/Screen';
import { Button } from '../../components/ui/Button';
import { Haptic } from '../../components/ui/Haptic';
import { GFaChevronLeft, GFaChevronRight, GFaFire, GFaSnowflake, GFaXmark } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import type { Habit } from '../../db/types';
import { useSettings } from '../../hooks/useSettings';
import { toneVars } from '../../lib/colors';
import { addDaysKey, dateLocale, formatHeaderDate, formatRu, fromKey, monthGridKeys, toKey, WEEKDAY_LABELS } from '../../lib/dates';
import { canMark, countDays, dayState, habitSince, habitStats, isFrozenNow, planLabel, streakDays } from '../../lib/habits';
import { t, tPlur, tPlural } from '../../lib/i18n';
import { useTapGuard } from '../health/live/liveWorkout';
import { decimal } from '../health/workoutText';
import { bandClass, dayCircle, dayLabel, doneFill, shortValue, WEEKS, type Marks } from './dayCircle';
import { Arc } from './HabitWeek';

interface Props {
  habit: Habit;
  marks: Marks;
  done: Set<string>;
  today: string;
  onMark: (date: string) => void;
  onEdit: () => void;
}

/** Экран привычки: серия, рекорд и месяц по дням. Нажатие на день ставит и
 *  снимает отметку; правка — в шапке. Канва design/habit-month (А). */
export function HabitPage({ habit, marks, done, today, onMark, onEdit }: Props) {
  // У архивной месяцы кончаются днём архива: дальше её не ведут, это не пропуски.
  const end = habit.archivedAt ? toKey(new Date(habit.archivedAt)) : today;
  // И счётчик «бросаю»: «0 дней без срыва» говорил бы о срыве, которого не было.
  const last = habit.quitSince ? end : today;
  const stats = habitStats(habit, done, last, marks.get(last));
  const pass = useTapGuard(String(marks.get(today) === 0));
  const female = useSettings().gender === 'female';
  const frozenSince = isFrozenNow(habit) ? habit.frozenRanges!.find((r) => r.to === undefined)!.from : null;
  const plan = [
    habit.archivedAt && t('В архиве'),
    frozenSince && t('Заморожена с {date}', { date: formatRu(frozenSince) }),
    habit.target != null && `${decimal(habit.target, 3)} ${habit.unit}`.trim(),
    planLabel(habit),
  ].filter(Boolean);
  return (
    <Screen
      title={habit.name}
      subtitle={plan.join(' · ')}
      backTo="/more/habits"
      backLabel={t('Привычки')}
      right={
        <button type="button" onClick={onEdit} className="min-h-11 min-w-11 px-1 font-medium text-lh-accent active:opacity-60">
          {t('Изменить')}
        </button>
      }
    >
      <div className="card flex divide-x divide-lh-border py-3">
        <Stat
          label={
            <>
              {t(habit.quitSince ? '{days} без срыва' : '{days} подряд', { days: tPlural(stats.current, habit.schedule.type === 'timesPerWeek' ? WEEKS : ['день', 'дня', 'дней']) })}
              {stats.frozenInCurrent > 0 && (
                <span className="block text-2xs">
                  {t('в серии заморозка')} {tPlur(stats.frozenInCurrent, ['день', 'дня', 'дней'])}
                </span>
              )}
            </>
          }
        >
          <GFaFire size={ICON.base} className={`mr-1 inline-block align-[-1px] ${stats.current > 0 ? 'text-lh-accent' : 'text-lh-text-secondary'}`} />
          {stats.current}
        </Stat>
        <Stat label={t('рекорд')}>{stats.best}</Stat>
      </div>
      {habit.quitSince && !habit.archivedAt && (
        <Button variant="secondary" className="mt-3 w-full" onClick={() => pass() && onMark(today)}>
          {marks.get(today) === 0 ? t('Убрать сегодняшний срыв') : female ? t('Сорвалась') : t('Сорвался')}
          <Haptic />
        </Button>
      )}
      <Month habit={habit} marks={marks} done={done} today={end} onMark={onMark} />
    </Screen>
  );
}

function Stat({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0 flex-1 text-center">
      <p className="text-2xl font-light tabular-nums">{children}</p>
      <p className="mt-1 text-xs text-lh-text-secondary">{label}</p>
    </div>
  );
}

function Month({ habit, marks, done, today, onMark }: Omit<Props, 'onEdit'>) {
  const [anchor, setAnchor] = useState(today);
  const since = habitSince(habit, done);
  const band = useMemo(() => streakDays(habit, done, since, today), [habit, done, since, today]);
  const days = monthGridKeys(anchor);
  const own = days.filter((d) => d.inMonth).map((d) => d.key);
  const count = countDays(habit, done, own, today, marks.get(today));
  const weekly = habit.schedule.type === 'timesPerWeek';
  // Норма закрыта: строка недели — лентой, и отметки больше никто не просит.
  const closed = weekly && band.has(today);
  const title = format(fromKey(anchor), 'LLLL yyyy', { locale: dateLocale() });
  const shift = (dir: -1 | 1) => setAnchor(toKey(addMonths(startOfMonth(fromKey(anchor)), dir)));
  const arrow = 'flex size-11 shrink-0 items-center justify-center rounded-lg text-lh-text-secondary active:opacity-60 disabled:invisible';
  const counted = habit.target != null;
  return (
    <div className="card mt-3 px-2 py-3" data-testid="habit-month">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" aria-label={t('Предыдущий месяц')} disabled={anchor.slice(0, 7) <= since.slice(0, 7)} onClick={() => shift(-1)} className={arrow}>
          <GFaChevronLeft size={ICON.inline} />
        </button>
        <div className="min-w-0 text-center">
          <h2 className="font-semibold">{title.charAt(0).toUpperCase() + title.slice(1)}</h2>
          <p className="text-xs text-lh-text-secondary tabular-nums">
            {/* Неделя на стыке месяцев ничья, поэтому у «N раз в неделю» — просто сколько раз. */}
            {weekly && tPlur(own.filter((d) => d <= today && done.has(d)).length, ['раз', 'раза', 'раз'])}
            {!weekly && (count.planned > 0
              ? t(habit.quitSince ? '{done} из {n} {days} без срыва' : '{done} из {n} {days}', { done: count.done, n: count.planned, days: tPlural(count.planned, ['дня', 'дней', 'дней']) })
              : t('считать пока нечего'))}
          </p>
        </div>
        <button type="button" aria-label={t('Следующий месяц')} disabled={anchor.slice(0, 7) >= today.slice(0, 7)} onClick={() => shift(1)} className={arrow}>
          <GFaChevronRight size={ICON.inline} />
        </button>
      </div>
      <div className="user-tone grid grid-cols-7 gap-y-1" style={toneVars(habit.color) as CSSProperties}>
        {WEEKDAY_LABELS.map((label) => (
          <div key={label} className="pb-1.5 text-center text-2xs tracking-[0.06em] text-lh-text-secondary uppercase">
            {t(label)}
          </div>
        ))}
        {days.map(({ key, inMonth }) => {
          if (!inMonth) return <span key={key} />;
          const value = marks.get(key) ?? 0;
          const state = dayState(habit, key, marks.get(key), since, today, !closed);
          const can = canMark(habit, key, since, today);
          const now = key === today && !habit.archivedAt;
          // В закрытой неделе день без отметки — просто число: серое кольцо на ленте сливается.
          // Дуга «меньше цели» — тоже: своим цветом на своей ленте ей не хватает контраста, значение есть под днём.
          const bare = weekly && band.has(key) && state !== 'done';
          const { className, style } = dayCircle(habit, bare ? 'off' : state);
          const left = band.has(key) && (weekly || band.has(addDaysKey(key, -1)));
          const right = band.has(key) && (weekly || band.has(addDaysKey(key, 1)));
          const plain = state === 'off' || state === 'before' || state === 'future';
          const label = [now && t('Сегодня'), formatHeaderDate(fromKey(key)), dayLabel(habit, state, value, can)].filter(Boolean).join(', ');
          const number = format(fromKey(key), 'd');
          const cell = 'relative flex min-h-11 flex-col items-center pt-1';
          const face = (
            <>
              {(left || right) && <span className={`absolute top-1 h-9 ${bandClass(habit.color)} ${left ? 'left-0' : 'left-1/2'} ${right ? 'right-0' : 'right-1/2'}`} />}
              <span className={`relative size-9 ${className} ${state === 'frozen' || state === 'slip' ? 'flex-col text-2xs' : 'text-sm'} ${plain && !left && !right ? 'text-lh-text-secondary' : ''}`} style={style}>
                {state === 'part' && !bare && <Arc part={value / habit.target!} />}
                <span className={state === 'frozen' || state === 'slip' ? 'leading-none' : now && (counted || closed) && state !== 'done' ? `font-semibold ${closed ? '' : 'text-lh-accent'}` : ''}>{number}</span>
                {state === 'slip' && <GFaXmark size={ICON.inline} className="mt-0.5" />}
                {state === 'frozen' && <GFaSnowflake size={ICON.inline} className="mt-0.5 text-frost" />}
              </span>
              {counted && <span className="relative mt-0.5 h-4 text-xs text-lh-text-secondary tabular-nums max-[359px]:text-2xs">{shortValue(value)}</span>}
            </>
          );
          return can ? (
            <button key={key} type="button" aria-label={label} onClick={() => onMark(key)} className={`${cell} active:opacity-60`}>
              {face}
              {/* fit: на 320 ячейка уже 44 — выступ отметил бы соседний день. */}
              {!counted && <Haptic fit />}
            </button>
          ) : (
            <span key={key} role="img" aria-label={label} className={cell}>
              {face}
            </span>
          );
        })}
      </div>
      <Legend habit={habit} />
    </div>
  );
}

function Legend({ habit }: { habit: Habit }) {
  const dot = 'relative size-3 rounded-full';
  const items: [string, ReactNode][] = [
    [habit.quitSince ? t('Без срыва') : t('Сделано'), <span className={dot} style={doneFill(habit.color)} />],
    habit.quitSince ? [t('Срыв'), <GFaXmark size={ICON.inline} />] : [t('Нет отметки'), <span className={`${dot} border border-lh-text-secondary`} />],
  ];
  if (habit.target != null) items.splice(1, 0, [t('Меньше цели'), <span className={`${dot} border border-lh-text-secondary`}><Arc part={0.6} width={6} /></span>]);
  if (habit.frozenRanges?.length) items.push([t('Заморозка'), <GFaSnowflake size={ICON.inline} className="text-frost" />]);
  items.push([habit.schedule.type === 'timesPerWeek' ? t('Неделя закрыта') : t('Серия'), <span className={`h-3 w-5 ${bandClass(habit.color)}`} />]);
  return (
    <div className="user-tone mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-lh-border px-2 pt-3 text-2xs text-lh-text-secondary" style={toneVars(habit.color) as CSSProperties}>
      {items.map(([label, mark]) => (
        <span key={label} className="flex items-center gap-1.5">
          <span aria-hidden className="flex">{mark}</span>
          {label}
        </span>
      ))}
      {habit.schedule.type === 'weekdays' && habit.schedule.weekdays.length < 7 && <span>{t('Без кружка — не по плану')}</span>}
    </div>
  );
}
