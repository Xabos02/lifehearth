import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import type { EnergyLevel } from '../../db/types';
import { useNavLayout } from '../../hooks/useNavLayout';
import { todayKey } from '../../lib/dates';
import { afterSleep, afterWorkout, aroundWorkout, formatAvg, windowDates } from '../../lib/energy';
import { t } from '../../lib/i18n';
import { measureDays, measureDef } from '../health/measures';
import { shownWorkouts } from '../health/workoutRepo';

/** Длиннее, чем 28 дней у соседних блоков: сон записывают руками, а строка ждёт
 *  по семь дней в каждой группе — за четыре недели она не появлялась бы у того,
 *  кто мало спит раз в неделю. Поэтому срок назван в подписи. */
const WINDOW_DAYS = 90;

/** Силы рядом со сном и тренировками — общий блок раздела «Энергия» и
 *  «Статистики». Только средние и сколько дней за ними: это совпадение двух
 *  дневников, а не причина, и слов «поэтому» и «помогает» здесь нет. Дни цикла
 *  сюда не входят никогда — они за кодом своего раздела (CycleHabitsCard). */
export function EnergyPairs({ byDate }: { byDate: Map<string, EnergyLevel> }) {
  const { hidden } = useNavLayout();
  const sleepRaw = useLiveQuery(() => db.metricLogs.where('metricId').equals(measureDef('sleep').id).toArray(), []);
  const workoutsRaw = useLiveQuery(() => db.workouts.toArray(), []);

  // Скрытый раздел молчит и в чужих — то же правило, что у строки спорта на «Сегодня».
  if (hidden.includes('health')) return null;

  const today = todayKey();
  const dates = windowDates(today, WINDOW_DAYS);
  const sleep = new Map(measureDays(sleepRaw ?? [], today).map((l) => [l.date, l.value]));
  const workouts = shownWorkouts(workoutsRaw ?? []);
  const rows = [
    {
      labels: [t('После сна от 7\u00A0часов'), t('После сна меньше 7\u00A0часов')],
      pair: afterSleep(byDate, sleep, dates),
    },
    {
      labels: [t('На следующий день после тренировки'), t('Без тренировки накануне')],
      pair: afterWorkout(byDate, workouts, dates),
    },
    {
      labels: [t('Самочувствие до тренировки'), t('Самочувствие после тренировки')],
      pair: aroundWorkout(workouts, dates),
    },
  ].filter((r) => r.pair !== null);
  if (rows.length === 0) return null;

  return (
    <div className="mt-4 border-t border-lh-border pt-4" data-testid="energy-pairs">
      <p className="mb-3 text-xs text-lh-text-secondary">{t('Средняя отметка за 90\u00A0дней')}</p>
      <div className="space-y-3">
        {rows.map(({ labels, pair }) => (
          <div key={labels[0]} className="space-y-1">
            {pair!.map(({ avg, n }, i) => (
              <div key={labels[i]} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 flex-1 hyphens-auto">{labels[i]}</span>
                <span className="whitespace-nowrap tabular-nums">
                  <span className="font-semibold">{formatAvg(avg)}</span>{' '}
                  <span className="text-xs text-lh-text-secondary">{t('({n} дн.)', { n })}</span>
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
