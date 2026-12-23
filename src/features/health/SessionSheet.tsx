import { useState } from 'react';
import { format } from 'date-fns';
import { Sheet } from '../../components/ui/Sheet';
import { GFaChevronRight as ChevronRight, GFaPen } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { t } from '../../lib/i18n';
import { dateLocale, dayMonthFormat, fromKey } from '../../lib/dates';
import { formatDuration } from '../../lib/duration';
import type { Workout } from '../../db/types';
import { ExerciseHistorySheet } from './ExerciseHistorySheet';
import { LiveSummary } from './LiveSummary';
import { amountAndWeight } from './exercises';
import type { Session } from './sessions';
import { PACE_TYPES } from './workouts';
import { paceMinPerKm } from './workoutStats';
import { effortText, formatKm, kindLabel, sessionNotes } from './workoutText';

/** Занятие целиком — только чтение (канва design/workout-log): виды карточками,
 *  упражнения строками; тап по упражнению — как его делали раньше. Правка,
 *  перенос и удаление — в форме вида, за карандашом. */
export function SessionSheet({
  session,
  workouts,
  onClose,
  onEdit,
}: {
  session: Session | null;
  workouts: Workout[];
  onClose: () => void;
  onEdit: (w: Workout) => void;
}) {
  const [history, setHistory] = useState<string | null>(null);
  const items = session?.items ?? [];
  const live = items.find((w) => w.live)?.live;
  const notes = sessionNotes(items);
  return (
    <>
      <Sheet
        open={session !== null}
        onClose={onClose}
        title={session?.templateName ?? t('Тренировка')}
        subtitle={
          session
            ? [
                format(fromKey(session.date), `EEEE, ${dayMonthFormat()}`, { locale: dateLocale() }),
                session.minutes > 0 && formatDuration(session.minutes),
                effortText(items),
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
      >
        <div className="space-y-4 pb-2" data-testid="workout-session">
          {items.map((w) => (
            <KindCard key={w.id} w={w} onEdit={() => onEdit(w)} onExercise={setHistory} />
          ))}
          {notes.length > 0 && (
            <div>
              <p className="mb-1.5 text-sm font-medium text-lh-text-secondary">{t('Заметка')}</p>
              {notes.map((n) => (
                <p key={n} className="whitespace-pre-line wrap-anywhere">
                  {n}
                </p>
              ))}
            </div>
          )}
          {live && <LiveSummary live={live} />}
        </div>
      </Sheet>
      <ExerciseHistorySheet name={history} workouts={workouts} onClose={() => setHistory(null)} />
    </>
  );
}

/** Вид занятия: название, «12 мин · 2 км · 6:00 /км», карандаш — в форму. */
function KindCard({ w, onEdit, onExercise }: { w: Workout; onEdit: () => void; onExercise: (name: string) => void }) {
  const name = kindLabel(w);
  const pace = PACE_TYPES.has(w.type) ? paceMinPerKm(w.minutes, w.distanceKm) : null;
  const facts = [w.minutes > 0 && formatDuration(w.minutes), w.distanceKm ? formatKm(w.distanceKm) : null, pace && `${pace} /${t('км')}`]
    .filter(Boolean)
    .join(' · ');
  return (
    <section className="rounded-2xl border border-lh-border-strong px-3">
      <div className="flex items-center gap-2 py-1">
        <div className="min-w-0 flex-1 py-1">
          <h3 className="font-semibold leading-snug wrap-anywhere">{name}</h3>
          {facts && <p className="text-sm tabular-nums text-lh-text-secondary">{facts}</p>}
        </div>
        {/* В занятии карандашей несколько — читалке нужно, какой чей. */}
        <button
          type="button"
          onClick={onEdit}
          aria-label={t('Изменить: {name}', { name })}
          className="-mr-3 flex size-11 shrink-0 items-center justify-center text-lh-text-secondary active:opacity-60"
        >
          <GFaPen size={ICON.inline} />
        </button>
      </div>
      {(w.exercises ?? []).map((e, i) => (
        <button
          key={i}
          type="button"
          onClick={() => onExercise(e.name)}
          className="flex min-h-11 w-full items-center gap-2 border-t border-lh-border py-2.5 text-left active:opacity-70"
        >
          <span className="min-w-0 flex-1">
            {/* Сначала переносится название — по словам, до самого длинного, и
                только потом «4×6–8, +12,5 кг». Без min-w-0: на 320 слово
                рвалось посередине («Подтягивани|я»). Единица — всегда при
                числе, иначе «кг» уезжает на свою строку. */}
            <span className="flex items-baseline justify-between gap-3">
              <span className="max-w-[65%] shrink-[999] leading-snug break-words">{e.name}</span>
              <span className="min-w-0 max-w-[60%] text-right text-sm tabular-nums break-words">
                {amountAndWeight(e).replace(/ (?=\S+$)/, '\u00A0')}
              </span>
            </span>
            {e.note && <span className="mt-0.5 block whitespace-pre-line text-xs text-lh-text-secondary wrap-anywhere">{e.note}</span>}
          </span>
          <ChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
        </button>
      ))}
    </section>
  );
}
