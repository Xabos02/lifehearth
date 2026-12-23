import { format } from 'date-fns';
import { t } from '../../lib/i18n';
import type { EnergyLevel, WorkoutLive } from '../../db/types';
import { formatDuration } from '../../lib/duration';
import { ENERGY_LABEL } from '../../lib/energy';
import { formatElapsed, formatWater } from './live/liveProgram';

/** «Как шла тренировка» у записи, сохранённой из живого режима — только
 *  чтение. Общая для формы вида и занятия целиком (SessionSheet). */
export function LiveSummary({ live }: { live: WorkoutLive }) {
  const from = new Date(live.startedAt);
  const to = new Date(live.endedAt);
  const min = Math.max(0, Math.round((to.getTime() - from.getTime()) / 60_000));
  const feel = (v?: number) => (v && v >= 1 && v <= 5 ? t(ENERGY_LABEL[v as EnergyLevel]) : '—');
  const lines = [
    `${format(from, 'HH:mm')}–${format(to, 'HH:mm')} · ${formatDuration(min)}`,
    live.feelBefore || live.feelAfter ? t('Самочувствие: {v}', { v: `${feel(live.feelBefore)} → ${feel(live.feelAfter)}` }) : '',
    live.waterMl === 0 ? t('Без воды') : live.waterMl != null ? t('Воды с собой: {v}', { v: formatWater(live.waterMl) }) : '',
    t('Подходов: {done} из {total}', { done: live.setsDone, total: live.setsTotal }),
  ].filter(Boolean);
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium text-lh-text-secondary">{t('Как шла тренировка')}</p>
      <div className="rounded-lh-card border border-lh-border bg-lh-surface-2 px-4 py-3 text-sm">
        {lines.map((l, i) => (
          <p key={i} className="tabular-nums">
            {l}
          </p>
        ))}
        {(live.notes ?? []).map((n, i) => (
          <p key={`n${i}`} className="mt-2 break-words">
            <span className="text-xs tabular-nums text-lh-text-secondary">{[formatElapsed(n.at), n.where].filter(Boolean).join(' · ')}</span>
            <br />
            {n.text}
          </p>
        ))}
      </div>
    </div>
  );
}
