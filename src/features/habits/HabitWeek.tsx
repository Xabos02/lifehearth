import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { format } from 'date-fns';
import { Haptic } from '../../components/ui/Haptic';
import { GFaCheck, GFaSnowflake, GFaXmark } from '../../components/ui/glyphs';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { ICON } from '../../components/ui/icons';
import type { Habit } from '../../db/types';
import { addDaysKey, formatDueDate, fromKey, isoWeekday, WEEKDAY_LABELS } from '../../lib/dates';
import { canMark, dayState, habitSince, isDueOn } from '../../lib/habits';
import { t } from '../../lib/i18n';
import { dayCircle, dayLabel, shortValue, type Marks } from './dayCircle';

/** Последние семь дней, сегодня — последним. */
const week = (today: string) => Array.from({ length: 7 }, (_, i) => addDaysKey(today, i - 6));

/** Доля цели — дугой по краю кружка. */
export function Arc({ part, width = 3 }: { part: number; width?: number }) {
  const r = 18 - width / 2;
  const length = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 36 36" className="absolute -inset-px -rotate-90" aria-hidden>
      <circle cx={18} cy={18} r={r} fill="none" stroke="var(--tone)" strokeWidth={width} strokeLinecap="round" strokeDasharray={length} strokeDashoffset={length * (1 - Math.min(1, part))} />
    </svg>
  );
}

/** Дни недели над кружками. Прилипает под шапкой: у нижних привычек иначе не
 *  понять, какой кружок какой день. Высота шапки — замером: у раздела в нижнем
 *  меню нет «Назад», а строка заголовка на узких ниже. */
export function HabitWeekHead({ today }: { today: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    const header = ref.current?.closest('#app-scroll')?.querySelector('header');
    if (!header) return;
    // Пиксель внахлёст: в щель проезжали бы строки списка.
    const measure = () => setTop(header.offsetHeight - 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header, { box: 'border-box' }); // вырез экрана — это отступ шапки
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} aria-hidden style={{ top }} className="sticky z-10 grid grid-cols-7 bg-lh-surface px-2 py-2" data-testid="habit-days">
      {week(today).map((key) => (
        <span key={key} className={`flex justify-center text-2xs whitespace-nowrap tabular-nums max-[359px]:tracking-tighter ${key === today ? 'font-semibold text-lh-accent' : 'text-lh-text-secondary'}`}>
          {t(WEEKDAY_LABELS[isoWeekday(key) - 1])} {format(fromKey(key), 'd')}
        </span>
      ))}
    </div>
  );
}

/** Семь последних дней привычки: нажатие ставит и снимает отметку, у счётчика
 *  открывает ввод за этот день. */
export function HabitWeek({ habit, marks, done, today, onMark }: { habit: Habit; marks: Marks; done: Set<string>; today: string; onMark: (date: string) => void }) {
  const since = habitSince(habit, done);
  const due = isDueOn(habit, today, done);
  return (
    <div className="grid grid-cols-7">
      {week(today).map((key) => {
        const value = marks.get(key);
        const state = dayState(habit, key, value, since, today, due);
        const can = canMark(habit, key, since, today);
        const label = [habit.name, formatDueDate(key), dayLabel(habit, state, value ?? 0, can)].join(', ');
        // Число влезает в кружок до трёх знаков; длиннее — целиком в месяце.
        const number = habit.target != null && value ? shortValue(value) : '';
        const text = number.length <= 3 ? number : '';
        const { className, style } = dayCircle(habit, state);
        const size = `text-xs font-semibold ${key === today ? 'size-9' : 'size-7.5'}`;
        let face: ReactNode = text;
        if (state === 'done' && !text) face = <GFaCheck size={key === today ? ICON.action : ICON.inline} />;
        else if (state === 'part') face = <><Arc part={value! / habit.target!} /><span>{text}</span></>;
        else if (state === 'slip') face = <GFaXmark size={ICON.inline} />;
        else if (state === 'frozen') face = <GFaSnowflake size={ICON.base} className="text-frost" />;
        else if (state === 'off' || state === 'before') face = <span className="size-1.5 rounded-full bg-lh-text-secondary" />;
        return (
          <div key={key} className="flex h-11 items-center justify-center">
            {can ? (
              <button type="button" aria-label={label} onClick={() => onMark(key)} className={`${className} ${size} active:scale-90 ${HIT_SLOP_44}`} style={style}>
                {face}
                {/* Счётчик открывает окно — молчит (PROTOCOL §6.4). */}
                {habit.target == null && <Haptic />}
              </button>
            ) : (
              <span role="img" aria-label={label} className={`relative ${className} ${size}`} style={style}>
                {face}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
