import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { GFaCheck } from '../../components/ui/glyphs';
import { Haptic } from '../../components/ui/Haptic';
import { Field, Input } from '../../components/ui/Input';
import { ICON } from '../../components/ui/icons';
import { Sheet } from '../../components/ui/Sheet';
import type { Cycle, CycleEpisode, EpisodeKind } from '../../db/cycleTypes';
import { setCycleState, stateChange } from '../../lib/cycle/cycleRepo';
import { addDaysKey, formatRu, isDateKey, todayKey } from '../../lib/dates';
import { t } from '../../lib/i18n';
import { CYCLE_STATES, defaultSince, stateLabel } from './states';

/** Беременность, роды и контрацепция — один выбор с датой. Почему беременность
 *  закончилась, не спрашиваем: «Обычный цикл» — тоже ответ. */
export function CycleStateSheet({
  episodes,
  cycles,
  onClose,
}: {
  episodes: CycleEpisode[];
  cycles: Cycle[];
  onClose: () => void;
}) {
  /** Последняя запись, даже закончившаяся: дату её конца можно поправить. */
  const last = episodes[episodes.length - 1] as CycleEpisode | undefined;
  const was = last && !last.endDate ? last.kind : null;
  /** С какого дня идёт то, что выбрано сейчас; у обычного цикла без эпизодов даты нет. */
  const since = last && (last.endDate ? addDaysKey(last.endDate, 1) : last.startDate);
  const [kind, setKind] = useState<EpisodeKind | null>(was);
  const [from, setFrom] = useState(since ?? todayKey());
  const [saving, setSaving] = useState(false);

  const changed = kind !== was || (since !== undefined && from !== since);
  const dated = kind !== null || last !== undefined;
  /** Что станет с прежней записью: говорим до «Сохранить», а не молча. */
  const { fate, before, blockedBy } = isDateKey(from) ? stateChange(episodes, kind, from) : {};

  function pick(next: EpisodeKind | null) {
    setKind(next);
    setFrom(defaultSince(next, episodes, cycles, todayKey()));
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

  function explain(): string {
    if (blockedBy) {
      return t('Есть запись «{state}» по {date}. Выберите день после неё.', {
        state: stateLabel(blockedBy.kind),
        date: formatRu(blockedBy.endDate!),
      });
    }
    const state = last && stateLabel(last.kind);
    if (fate === 'erased') return t('Эта дата не позже начала записи «{state}» — запись сотрётся.', { state: state! });
    const until = fate === 'ends' ? formatRu(addDaysKey(from, -1)) : '';
    if (kind === null) {
      if (fate !== 'ends') return t('Прогноз считается по отмеченным менструациям.');
      return [
        t('Запись «{state}» — по {date}, дальше счёт циклов начнётся заново.', { state: state!, date: until }),
        // Дата уже на первом дне менструации — советовать нечего.
        !cycles.some((c) => c.startDate === from) && t('Если менструация уже пришла, поставьте её первый день.'),
        t('Записали по ошибке — поставьте {start}: запись сотрётся.', { start: formatRu(last!.startDate) }),
      ].filter(Boolean).join(' ');
    }
    const hides = t('Прогноз и фертильные дни скроются, пока не вернёте «Обычный цикл». Отметки останутся на месте. Выбор виден только в этом разделе и в «Отчёте для врача».');
    if (fate === 'back') {
      return `${t('Запись «{state}» сотрётся, а «{before}» продолжится — с {date}.', { state: state!, before: stateLabel(before!.kind), date: formatRu(from) })} ${hides}`;
    }
    if (fate === 'moves' && before) {
      return `${t('Запись «{state}» закончится {date}.', { state: stateLabel(before.kind), date: formatRu(addDaysKey(from, -1)) })} ${hides}`;
    }
    if (fate === 'ends') return `${t('Запись «{state}» закончится {date}.', { state: state!, date: until })} ${hides}`;
    if (fate === 'moves' && last?.endDate) return `${t('Запись «{state}» откроется снова, с {date}.', { state: state!, date: formatRu(from) })} ${hides}`;
    return hides;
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

        <p aria-live="polite" className="text-sm leading-snug text-lh-text-secondary">
          {explain()}
        </p>

        <Button
          className="w-full"
          disabled={!changed || saving || !isDateKey(from) || from > todayKey() || blockedBy !== undefined}
          onClick={() => void save()}
        >
          {t('Сохранить')}
        </Button>
      </div>
    </Sheet>
  );
}
