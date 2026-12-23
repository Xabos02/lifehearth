import { useRef } from 'react';
import { format } from 'date-fns';
import { Button } from '../../../components/ui/Button';
import { Chip } from '../../../components/ui/Chip';
import { GFaChevronLeft } from '../../../components/ui/glyphs';
import { ICON } from '../../../components/ui/icons';
import { confirmAction } from '../../../components/ui/confirmStore';
import { useSettings } from '../../../hooks/useSettings';
import { t, tPlural } from '../../../lib/i18n';
import { formatRu, todayKey } from '../../../lib/dates';
import { ENERGY_LABEL } from '../../../lib/energy';
import { EFFORT_LABELS, workoutColor } from '../workouts';
import { distanceChip, formatElapsed, formatWater, keptKinds, kindMinutes } from './liveProgram';
import { useLiveWorkout } from './liveWorkout';
import { FeelPicker } from './LiveStartSheet';
import { LiveNoteRow } from './LiveNoteSheet';

const SETS_FORMS = ['подхода', 'подходов', 'подходов'] as const;

/** Итог: время, подходы, вода, минуты по видам, самочувствие после и «как
 *  прошло». В базу тренировка уходит только здесь — «Сохранить тренировку».
 *  Часы итога стоят: конец — метка «Закончить», тик сюда не подписан. */
export function LiveFinish() {
  const { live, sets, setView, setFinish, save, discard } = useLiveWorkout();
  const settings = useSettings();
  const saving = useRef(false);
  if (!live) return null;

  const done = (pick: (ki: number) => boolean) => sets.filter((x) => pick(x.ki) && live.done[x.key] != null).length;
  const doneAll = done(() => true);
  const minutes = kindMinutes(live.items, sets, live.done, live.startedAt, live.endedAt ?? live.startedAt);
  const keep = keptKinds(live.items, sets, live.done);
  // Не отмечено вообще ничего — в запись идёт вся программа (keptKinds), и
  // строка «только отмеченные» была бы неправдой.
  const partial = doneAll > 0 && sets.some((x) => keep[x.ki] && live.done[x.key] == null);
  const color = workoutColor(settings.workoutColor);
  const day = live.date === todayKey() ? t('Сегодня') : formatRu(live.date);
  const end = live.endedAt ?? live.startedAt;
  // Диапазон чисел — «–» без пробелов (§7.5), как время задачи «10:00–11:00».
  const span = `${format(live.startedAt, 'HH:mm')}–${format(end, 'HH:mm')}`;
  const effort = live.effort;

  const onSave = async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      await save();
    } finally {
      saving.current = false;
    }
  };
  const onDiscard = async () => {
    const ok = await confirmAction({
      title: t('Отменить тренировку?'),
      message: t('Отметки и заметки не сохранятся.'),
      confirmLabel: t('Отменить тренировку'),
    });
    if (ok) discard();
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="live-finish">
      <div className="flex h-11 items-center px-2">
        <button
          type="button"
          onClick={() => setView('live')}
          className="flex h-11 items-center gap-1.5 px-2 text-base text-lh-accent active:opacity-60"
        >
          <GFaChevronLeft size={ICON.base} /> {t('К тренировке')}
        </button>
      </div>
      <div className="flex flex-col gap-6 px-4 pt-2 pb-[calc(env(safe-area-inset-bottom)+16px)]">
        <div>
          <p className="text-xs tabular-nums text-lh-text-secondary">{`${day} · ${span}`}</p>
          <h1 className="mt-1 text-2xl font-semibold break-words">{live.title || t('Тренировка')}</h1>
          <p className="mt-3 text-5xl font-light tabular-nums">{formatElapsed(end - live.startedAt)}</p>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="card p-3">
            <p className="text-lg font-semibold tabular-nums">{t('{done} из {total}', { done: doneAll, total: sets.length })}</p>
            <p className="mt-0.5 text-xs text-lh-text-secondary">{tPlural(sets.length, SETS_FORMS)}</p>
          </div>
          <div className="card p-3">
            <p className="text-lg font-semibold tabular-nums">{live.waterMl != null ? formatWater(live.waterMl) : '—'}</p>
            <p className="mt-0.5 text-xs text-lh-text-secondary">{t('воды с собой')}</p>
          </div>
        </div>

        <div>
          <p className="lh-section px-1 pb-2">{t('По видам')}</p>
          <div className="card">
            {live.items.map((it, k) => {
              const n = sets.filter((x) => x.ki === k).length;
              const d = done((ki) => ki === k);
              const label = sets.find((x) => x.ki === k)?.kindLabel;
              const meta = [
                minutes[k] > 0 ? t('{m}\u00A0мин', { m: minutes[k] }) : '',
                distanceChip(it),
                n > 1 || d < n ? t('{done} из {total}', { done: d, total: n }) : '',
              ].filter(Boolean);
              return (
                <div key={k} className={`flex min-h-12 items-center gap-3 px-4 ${k > 0 ? 'border-t border-lh-border' : ''}`}>
                  <span
                    className={`size-2.5 shrink-0 rounded-full ${keep[k] ? '' : 'bg-lh-border-strong'}`}
                    style={keep[k] ? { background: color } : undefined}
                    aria-hidden
                  />
                  {keep[k] ? (
                    <>
                      <span className="min-w-0 flex-1 text-base">{label}</span>
                      <span className="shrink-0 text-sm tabular-nums text-lh-text-secondary">{meta.join(' · ')}</span>
                    </>
                  ) : (
                    // Пометка длиннее цифр — второй строкой: ширину с названием не делит.
                    <span className="min-w-0 flex-1 py-2">
                      <span className="block text-base break-words">{label}</span>
                      <span className="block text-xs text-lh-text-secondary">{t('не отмечено — в запись не войдёт')}</span>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {partial && <p className="mt-2 px-1 text-xs text-lh-text-secondary">{t('В запись пойдут только отмеченные подходы.')}</p>}
        </div>

        <FeelPicker
          title={t('Самочувствие после')}
          aside={
            live.feelBefore ? (
              <span className="text-xs text-lh-text-secondary">
                {t('до старта: {feel}', { feel: t(ENERGY_LABEL[live.feelBefore]) })}
              </span>
            ) : undefined
          }
          value={live.feelAfter}
          onChange={(v) => setFinish({ feelAfter: v })}
        />

        <div>
          <p className="mb-2.5 text-sm text-lh-text-secondary">{t('Как прошло')}</p>
          <div className="flex flex-wrap gap-2">
            {EFFORT_LABELS.map((e) => (
              <Chip key={e.value} active={effort === e.value} onClick={() => setFinish({ effort: effort === e.value ? null : e.value })}>
                {t(e.label)}
              </Chip>
            ))}
          </div>
        </div>

        {live.notes.length > 0 && (
          <div>
            <p className="lh-section px-1 pb-2">{t('Заметки по ходу · {n}', { n: live.notes.length })}</p>
            <div className="card px-4">
              {live.notes.map((n, i) => (
                <LiveNoteRow key={i} note={n} first={i === 0} />
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-1">
          <Button className="h-14 w-full" onClick={() => void onSave()}>
            {t('Сохранить тренировку')}
          </Button>
          <button
            type="button"
            onClick={() => void onDiscard()}
            className="min-h-11 w-full text-sm font-medium text-danger active:opacity-70"
          >
            {t('Отменить тренировку')}
          </button>
        </div>
      </div>
    </div>
  );
}
