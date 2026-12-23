import { useRef, useState } from 'react';
import { Sheet } from '../../../components/ui/Sheet';
import { Button } from '../../../components/ui/Button';
import { Field, Input } from '../../../components/ui/Input';
import { confirmAction } from '../../../components/ui/confirmStore';
import type { WorkoutExercise } from '../../../db/types';
import { t } from '../../../lib/i18n';
import { pastText, UNIT_OPTIONS } from '../exercises';
import type { PastExercise } from '../sessions';
import { exerciseRow } from '../workoutItem';
import type { ExercisePatch } from './liveProgram';
import { useLastTime, useLiveWorkout } from './liveWorkout';

/** «Вес и повторы» — по ходу, из «Вся программа» и с итога: в программе стоит
 *  план («+10–15 кг»), а записать нужно взятое. Правка — на все подходы
 *  упражнения, шаблон не меняется. `at` — вид и упражнение по номерам, а не
 *  «текущее»: пока шторка открыта, другая вкладка может отметить подход и
 *  сдвинуть текущее. null — шторка закрыта. */
export function LiveEditSheet({ at, onClose }: { at: { ki: number; ei: number } | null; onClose: () => void }) {
  const { live, editExercise } = useLiveWorkout();
  const ex = (at && live?.items[at.ki]?.exercises?.[at.ei]) || null;
  const { last } = useLastTime(ex?.name ?? null);
  // Набранное не пропадает молча (PROTOCOL §5.5) — как в «Заметке».
  const dirty = useRef(false);
  const leave = () => {
    dirty.current = false;
    onClose();
  };
  const close = async () => {
    if (dirty.current && !(await confirmAction({ title: t('Закрыть без сохранения?'), confirmLabel: t('Закрыть без сохранения') }))) return;
    leave();
  };
  return (
    <Sheet open={ex !== null} onClose={() => void close()} title={ex?.name ?? ''}>
      {ex && (
        <EditForm
          ex={ex}
          last={last}
          onDirty={(d) => {
            dirty.current = d;
          }}
          onDone={(patch) => {
            if (at) editExercise(at.ki, at.ei, patch);
            leave();
          }}
        />
      )}
    </Sheet>
  );
}

// «12,5» с десктопа — 12, а не 125; как в форме упражнения (ItemFields).
const digits = (v: string) => v.replace(/[.,].*$/, '').replace(/\D/g, '').slice(0, 4);

function EditForm({
  ex,
  last,
  onDirty,
  onDone,
}: {
  ex: WorkoutExercise;
  last: PastExercise | null;
  onDirty: (d: boolean) => void;
  onDone: (patch: ExercisePatch) => void;
}) {
  const [from] = useState(() => {
    const { reps, repsTo, weight } = exerciseRow(ex);
    return { reps, repsTo, weight };
  });
  const [v, setV] = useState(from);
  const set = (patch: Partial<typeof from>) => {
    const next = { ...v, ...patch };
    setV(next);
    onDirty(next.reps !== from.reps || next.repsTo !== from.repsTo || next.weight.trim() !== from.weight.trim());
  };
  const unit = t((UNIT_OPTIONS.find((u) => u.value === (ex.unit ?? null)) ?? UNIT_OPTIONS[0]).field);
  return (
    <div className="flex flex-col gap-4 pb-2">
      <div className="flex gap-2">
        <Field label={unit} className="min-w-0 flex-1">
          <Input inputMode="numeric" value={v.reps} onChange={(e) => set({ reps: digits(e.target.value) })} placeholder="—" />
        </Field>
        <Field label={t('до')} className="min-w-0 flex-1">
          {/* Одно «до» читалке ничего не говорит — имя полное: «Повторы, до». */}
          <Input
            inputMode="numeric"
            value={v.repsTo}
            onChange={(e) => set({ repsTo: digits(e.target.value) })}
            placeholder="—"
            aria-label={`${unit}, ${t('до')}`}
          />
        </Field>
      </div>
      <div>
        <Field label={t('Вес')}>
          <Input value={v.weight} onChange={(e) => set({ weight: e.target.value })} placeholder={t('например, +12,5 кг')} maxLength={40} />
        </Field>
        {last && (
          <p className="mt-2 px-1 text-xs tabular-nums break-words text-lh-text-secondary">
            {t('В прошлый раз: {what}', { what: pastText(last.exercise) })}
          </p>
        )}
      </div>
      <p className="px-1 text-xs text-balance text-lh-text-secondary">{t('Запишется в эту тренировку. Шаблон не изменится.')}</p>
      <Button
        className="w-full"
        onClick={() => onDone({ reps: Number(v.reps) || null, repsTo: Number(v.repsTo) || undefined, weight: v.weight })}
      >
        {t('Готово')}
      </Button>
    </div>
  );
}
