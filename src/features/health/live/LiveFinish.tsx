import { useRef, useState } from 'react';
import { format } from 'date-fns';
import { Button } from '../../../components/ui/Button';
import { Chip } from '../../../components/ui/Chip';
import { GFaChevronLeft, GFaPen } from '../../../components/ui/glyphs';
import { ICON } from '../../../components/ui/icons';
import { confirmAction } from '../../../components/ui/confirmStore';
import { useToast } from '../../../components/ui/toastContext';
import { useSettings } from '../../../hooks/useSettings';
import { toneVars } from '../../../lib/colors';
import { t, tPlural } from '../../../lib/i18n';
import { formatRu, todayKey } from '../../../lib/dates';
import { ENERGY_LABEL } from '../../../lib/energy';
import { ExerciseFacts } from '../ExerciseHistorySheet';
import { kindOfItem } from '../workoutItem';
import { EFFORT_LABELS, workoutColor } from '../workouts';
import { decimal } from '../workoutText';
import { doneExercises, finishTimes, formatElapsed, formatWater, kmFromText } from './liveProgram';
import { useLiveWorkout } from './liveWorkout';
import { LiveEditSheet } from './LiveEditSheet';
import { FeelPicker } from './LiveStartSheet';
import { LiveNoteRow, LiveNoteSheet } from './LiveNoteSheet';

const SETS_FORMS = ['подхода', 'подходов', 'подходов'] as const;

/** Число итога на месте — минуты или километры вида. Набранное живёт в поле,
 *  пока в нём курсор: иначе «2,» сразу становилось бы «2», а стёртые минуты —
 *  снова посчитанными, и вписать другое было бы некуда. */
function FactField({
  label,
  unit,
  mode,
  value,
  placeholder = '—',
  clean,
  onText,
}: {
  label: string;
  unit: string;
  mode: 'numeric' | 'decimal';
  value: string;
  placeholder?: string;
  /** Набранное → что оставить в поле; null — не принимать. */
  clean: (v: string) => string | null;
  onText: (v: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="flex shrink-0 items-center gap-2 text-sm text-lh-text-secondary">
      <input
        inputMode={mode}
        value={draft ?? value}
        onChange={(e) => {
          const text = clean(e.target.value);
          if (text === null) return;
          setDraft(text);
          onText(text);
        }}
        onBlur={() => setDraft(null)}
        placeholder={placeholder}
        aria-label={label}
        className="h-11 w-14 rounded-lh-btn border border-lh-border bg-lh-surface-2 text-center tabular-nums text-lh-text-primary outline-none transition-[border-color,box-shadow] placeholder:text-lh-text-secondary focus:border-lh-accent-border focus:ring-2 focus:ring-lh-accent-dim"
      />
      {unit}
    </label>
  );
}

/** Итог: время, подходы, вода, минуты по видам, сделанные упражнения,
 *  самочувствие после и «как прошло». Минуты, км и упражнения правятся здесь же:
 *  после «Сохранить» это уже журнал. В базу тренировка уходит только здесь — «Сохранить тренировку».
 *  Часы итога стоят: конец — метка «Закончить», тик сюда не подписан. */
export function LiveFinish() {
  const { live, sets, setView, setFinish, save, discard } = useLiveWorkout();
  const settings = useSettings();
  const toast = useToast();
  const saving = useRef(false);
  const [edit, setEdit] = useState<{ ki: number; ei: number } | null>(null);
  /** Номер заметки на правке. */
  const [note, setNote] = useState<number | null>(null);
  if (!live) return null;

  const done = (pick: (ki: number) => boolean) => sets.filter((x) => pick(x.ki) && live.done[x.key] != null).length;
  const doneAll = done(() => true);
  const { keep, counted, minutes, km, forgot, endedAt: end } = finishTimes(live, sets);
  const made = live.items.flatMap((it, ki) => (keep[ki] ? doneExercises(it, ki, sets, live.done).map((x) => ({ ki, ...x })) : []));
  // Не отмечено вообще ничего — в запись идёт вся программа (keptKinds), и
  // строка «только отмеченные» была бы неправдой.
  const partial = doneAll > 0 && sets.some((x) => keep[x.ki] && live.done[x.key] == null);
  const color = workoutColor(settings.workoutColor);
  const day = live.date === todayKey() ? t('Сегодня') : formatRu(live.date);
  // Диапазон чисел — «–» без пробелов (§7.5), как время задачи «10:00–11:00».
  const span = `${format(live.startedAt, 'HH:mm')}–${format(end, 'HH:mm')}`;
  const effort = live.effort;

  const onSave = async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      await save();
    } catch {
      // Состояние стирается только после записи в базу — отметки на месте.
      toast(t('Не удалось сохранить тренировку. Данные целы — попробуйте ещё раз'));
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
              const label = sets.find((x) => x.ki === k)?.kindLabel ?? '';
              // Километры и без плана: в форме их не вписывали, а пробежал — знает.
              const hasKm = kindOfItem(it).hasDistance || !!it.distanceKm;
              const marks = n > 1 || d < n ? t('{done} из {total}', { done: d, total: n }) : '';
              return (
                // Два поля рядом с длинным названием или на 320 не встают —
                // уходят второй строкой; минуты и там под минутами соседей.
                <div key={k} className={`flex min-h-12 flex-wrap items-center gap-x-3 px-4 py-1 ${k > 0 ? 'border-t border-lh-border' : ''}`}>
                  <span className={`flex min-w-0 items-center gap-3 ${hasKm ? 'flex-auto' : 'flex-1'}`}>
                    <span
                      className={`user-tone size-2.5 shrink-0 rounded-full ${keep[k] ? '' : 'ring-1 ring-inset ring-lh-text-secondary'}`}
                      style={keep[k] ? { ...toneVars(color), background: 'var(--tone)' } : undefined}
                      aria-hidden
                    />
                    <span className={`min-w-0 flex-1 ${keep[k] ? '' : 'py-1'}`}>
                      <span className="block text-base break-words">{label}</span>
                      {(!keep[k] || marks) && (
                        <span className="block text-xs tabular-nums text-lh-text-secondary">
                          {keep[k] ? marks : t('не отмечено — в запись не войдёт')}
                        </span>
                      )}
                    </span>
                  </span>
                  {keep[k] && (
                    <span className="ml-auto flex shrink-0 gap-3">
                      {hasKm && (
                        <FactField
                          label={`${t('Дистанция, км')}: ${label}`}
                          unit={t('км')}
                          mode="decimal"
                          value={km[k] ? decimal(km[k]) : ''}
                          clean={(v) => (/^\d{0,4}([.,]\d{0,2})?$/.test(v) ? v : null)}
                          onText={(v) => setFinish({ km: { ...live.km, [k]: kmFromText(it, v) } })}
                        />
                      )}
                      <FactField
                        label={t('Минуты: {name}', { name: label })}
                        unit={t('мин')}
                        mode="numeric"
                        value={minutes[k] > 0 ? String(minutes[k]) : ''}
                        placeholder={counted[k] > 0 ? String(counted[k]) : undefined}
                        clean={(v) => v.replace(/[.,].*$/, '').replace(/\D/g, '').slice(0, 4)}
                        onText={(v) => {
                          // Пусто — снова посчитанные.
                          const own = { ...live.minutes };
                          if (Number(v) > 0) own[k] = Math.min(Number(v), 1440);
                          else delete own[k];
                          setFinish({ minutes: own });
                        }}
                      />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {forgot && <p className="mt-2 px-1 text-xs text-warning">{t('Похоже, тренировку забыли закончить. Проверьте минуты.')}</p>}
          {partial && <p className="mt-2 px-1 text-xs text-lh-text-secondary">{t('В запись пойдут только отмеченные подходы.')}</p>}
        </div>

        {made.length > 0 && (
          <div>
            <p className="lh-section px-1 pb-2">{t('Упражнения')}</p>
            <div className="card" data-testid="live-made">
              {made.map(({ ki, ei, ex }, i) => (
                <button
                  key={`${ki}.${ei}`}
                  type="button"
                  onClick={() => setEdit({ ki, ei })}
                  className={`flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left active:opacity-70 ${i > 0 ? 'border-t border-lh-border' : ''}`}
                >
                  <span className="min-w-0 flex-1">
                    <ExerciseFacts e={ex} />
                  </span>
                  <GFaPen size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
                </button>
              ))}
            </div>
            {made.some((x) => x.ex.plan) && (
              <p className="mt-2 px-1 text-xs text-lh-text-secondary">{t('Нажмите, чтобы записать, сколько вышло на самом деле.')}</p>
            )}
          </div>
        )}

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
                <LiveNoteRow key={i} note={n} first={i === 0} onClick={() => setNote(i)} />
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
      <LiveEditSheet at={edit} onClose={() => setEdit(null)} />
      <LiveNoteSheet open={note !== null} note={note} onClose={() => setNote(null)} openedAt={end} />
    </div>
  );
}
