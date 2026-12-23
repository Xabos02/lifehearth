import { format } from 'date-fns';
import { Sheet } from '../../components/ui/Sheet';
import { t } from '../../lib/i18n';
import { dateLocale, fromKey, todayKey } from '../../lib/dates';
import type { Workout, WorkoutExercise } from '../../db/types';
import { formatAmount } from './exercises';
import { exerciseHistory } from './sessions';

/** «4×6–8, +12,5 кг» — что сделано; одно имя без чисел — ''. */
export function amountAndWeight(e: WorkoutExercise): string {
  return [formatAmount(e), e.weight].filter(Boolean).join(', ');
}

/** «19 дек»; прошлый год — с годом: история длиннее двенадцати месяцев
 *  иначе показывала бы два одинаковых «19 дек». */
export function shortDay(date: string): string {
  return format(fromKey(date), date.slice(0, 4) === todayKey().slice(0, 4) ? 'd MMM' : 'd MMM yyyy', { locale: dateLocale() });
}

/** Как упражнение делали раньше: день — подходы, повторы, вес. Отсюда видно,
 *  растёт ли вес (аудит 1.64.0, H5). `name` null — шторка закрыта. */
export function ExerciseHistorySheet({ name, workouts, onClose }: { name: string | null; workouts: Workout[]; onClose: () => void }) {
  const rows = name ? exerciseHistory(workouts, name) : [];
  return (
    <Sheet open={name !== null} onClose={onClose} title={name ?? ''} subtitle={t('Как было раньше')}>
      <div className="divide-y divide-lh-border pb-2" data-testid="exercise-history">
        {rows.length === 0 && <p className="py-3 text-sm text-lh-text-secondary">{t('Пока ни одной записи.')}</p>}
        {/* ponytail: последние 60 занятий — больше года через день; длиннее — постранично. */}
        {rows.slice(0, 60).map((r, i) => (
          <div key={`${r.id}-${i}`} className="flex min-h-11 items-baseline justify-between gap-3 py-2.5">
            <span className="shrink-0 text-sm tabular-nums text-lh-text-secondary">{shortDay(r.date)}</span>
            <span className="min-w-0 text-right text-base tabular-nums break-words">{amountAndWeight(r.exercise) || t('сделано')}</span>
          </div>
        ))}
      </div>
    </Sheet>
  );
}
