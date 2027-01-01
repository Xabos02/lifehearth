import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { GFaCheck } from '../../components/ui/glyphs';
import { Haptic } from '../../components/ui/Haptic';
import { Field, Input } from '../../components/ui/Input';
import { ICON } from '../../components/ui/icons';
import { Sheet } from '../../components/ui/Sheet';
import type { CycleEpisode, EpisodeKind } from '../../db/cycleTypes';
import { setCycleState } from '../../lib/cycle/cycleRepo';
import { addDaysKey, isDateKey, todayKey } from '../../lib/dates';
import { t } from '../../lib/i18n';
import { CYCLE_STATES, stateLabel } from './states';

/** Беременность, роды и контрацепция — один выбор с датой. Почему беременность
 *  закончилась, не спрашиваем: «Обычный цикл» — тоже ответ.
 *
 *  last — последний эпизод, даже закончившийся: дату его конца можно поправить. */
export function CycleStateSheet({ last, onClose }: { last?: CycleEpisode; onClose: () => void }) {
  const was = last && !last.endDate ? last.kind : null;
  /** С какого дня идёт то, что выбрано сейчас; у обычного цикла без эпизодов даты нет. */
  const since = last && (last.endDate ? addDaysKey(last.endDate, 1) : last.startDate);
  const [kind, setKind] = useState<EpisodeKind | null>(was);
  const [from, setFrom] = useState(since ?? todayKey());
  const [saving, setSaving] = useState(false);

  const changed = kind !== was || (since !== undefined && from !== since);
  const dated = kind !== null || last !== undefined;

  function pick(next: EpisodeKind | null) {
    setKind(next);
    setFrom(next === was && since ? since : todayKey());
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      await setCycleState(kind, from);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={t('Что сейчас')} dirty={changed}>
      <div className="space-y-4 pb-2">
        <div role="radiogroup" aria-label={t('Что сейчас')} className="flex flex-col">
          {CYCLE_STATES.map((s) => {
            const active = s.kind === kind;
            return (
              <button
                key={s.kind ?? 'none'}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => pick(s.kind)}
                className="flex min-h-12 items-center justify-between gap-3 border-b border-lh-border py-2.5 text-left last:border-b-0 active:opacity-70"
              >
                <span className="min-w-0">
                  <span className={`block ${active ? 'font-semibold text-lh-accent' : ''}`}>{stateLabel(s.kind)}</span>
                  {s.hint && <span className="block text-xs text-lh-text-secondary">{t(s.hint)}</span>}
                </span>
                {active && <GFaCheck size={ICON.inline} className="shrink-0 text-lh-accent" />}
                <Haptic off={active} />
              </button>
            );
          })}
        </div>

        {dated && (
          <Field label={t('С какого дня — можно примерно')}>
            <Input type="date" value={from} max={todayKey()} onChange={(e) => setFrom(e.target.value)} />
          </Field>
        )}

        <p className="text-sm leading-snug text-lh-text-secondary">
          {last && kind !== last.kind && from <= last.startDate && (kind === null || !last.endDate)
            ? t('Эта дата не позже начала записи «{state}» — запись сотрётся.', { state: stateLabel(last.kind) })
            : kind === null
              ? t('Прогноз считается по отмеченным менструациям.')
              : t('Прогноз и фертильные дни скроются, пока не вернёте «Обычный цикл». Отметки останутся на месте. Выбор виден только в этом разделе и в «Отчёте для врача».')}
        </p>

        <Button
          className="w-full"
          disabled={!changed || saving || !isDateKey(from) || from > todayKey()}
          onClick={() => void save()}
        >
          {t('Сохранить')}
        </Button>
      </div>
    </Sheet>
  );
}
