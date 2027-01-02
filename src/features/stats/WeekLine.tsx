import { Link } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { GFaChevronRight } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { useClock } from '../../hooks/useDayRollover';
import { useSettings } from '../../hooks/useSettings';
import { addDaysKey, formatDayRange, todayKey } from '../../lib/dates';
import { t } from '../../lib/i18n';
import { SECTION_BY_ID } from '../../lib/sections';
import { dueWeek, leftOpen, loadWeek, weekEmpty, weekFacts } from '../../lib/weekSummary';

const StatsIcon = SECTION_BY_ID.get('stats')!.icon;

/** Вход в «Итог недели» — одной строкой: на «Статистике» всегда, на «Сегодня» по часам. */
export function WeekLine({ from, hint, className = '' }: { from?: '/'; hint: string; className?: string }) {
  return (
    <Link to="/stats/week" state={{ from }} className={`card flex items-center gap-3 px-4 py-2.5 active:opacity-70 ${className}`}>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl tile-lh text-lh-accent">
        <StatsIcon size={ICON.base} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block leading-snug">{t('Итог недели')}</span>
        <span className="block text-xs text-lh-text-secondary">{hint}</span>
      </span>
      <GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
    </Link>
  );
}

/** Неделя, за которую записей не нашлось: возврат на «Сегодня» строкой не мигает. */
let empty: string | null = null;

/** Строка на «Сегодня»: с 18:00 воскресенья до конца понедельника, пока итог
 *  не открыли (Settings.weekSeen). За пустую неделю не зовёт. */
export function WeekTodayLine() {
  const week = useClock(dueWeek);
  const { weekSeen } = useSettings();
  const due = week !== weekSeen ? week : null;
  const something = useLiveQuery(async () => {
    if (!due) return false;
    const data = await loadWeek();
    const some = !weekEmpty(weekFacts(data, due, todayKey())) || leftOpen(data.tasks, due).length > 0;
    empty = some ? null : due;
    return some;
  }, [due]);
  // Пока база не ответила — показываем: иначе строка вставала бы кадром позже
  // дел и сдвигала их под пальцем.
  if (!due || !(something ?? empty !== due)) return null;
  return <WeekLine from="/" hint={formatDayRange(due, addDaysKey(due, 6))} className="mb-5" />;
}
