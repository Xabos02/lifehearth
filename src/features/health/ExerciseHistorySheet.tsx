import { Sheet } from '../../components/ui/Sheet';
import { t } from '../../lib/i18n';
import type { Workout, WorkoutExercise } from '../../db/types';
import { amountAndWeight, formatAmount } from './exercises';
import { exerciseHistory } from './sessions';
import { shortDay } from './workoutText';

/** «по плану» под числами: диапазон из шаблона, который никто не подтвердил. */
function PlanMark({ e }: { e: WorkoutExercise }) {
  return e.plan ? <span className="block text-xs text-lh-text-secondary">{t('по плану')}</span> : null;
}

/** Имя и «4×6–8, +10 кг» строкой — в занятии и на итоге живой тренировки. */
export function ExerciseFacts({ e }: { e: WorkoutExercise }) {
  const amount = formatAmount(e);
  return (
    // Сначала переносится название — по словам, до самого длинного, и только
    // потом «4×6–8, +12,5 кг». Без min-w-0: на 320 слово рвалось посередине
    // («Подтягивани|я»). Вес — отдельным куском и с единицей при числе: иначе
    // он рвался по тире («+10–|15 кг»), а «кг» уезжало на свою строку.
    <span className="flex items-baseline justify-between gap-3">
      <span className="max-w-[65%] shrink-[999] leading-snug break-words">{e.name}</span>
      <span className="min-w-0 max-w-[60%] text-right text-sm tabular-nums break-words">
        <span className="whitespace-nowrap">{amount && e.weight ? `${amount},` : amount}</span>
        {e.weight && (
          <>
            {' '}
            <span className="inline-block max-w-full">{String(e.weight).replace(/ (?=\S+$)/, '\u00A0')}</span>
          </>
        )}
        <PlanMark e={e} />
      </span>
    </span>
  );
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
            <span className="min-w-0 text-right text-base tabular-nums break-words">
              {amountAndWeight(r.exercise) || t('сделано')}
              <PlanMark e={r.exercise} />
            </span>
          </div>
        ))}
      </div>
    </Sheet>
  );
}
