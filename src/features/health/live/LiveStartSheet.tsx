import { useState, type ReactNode } from 'react';
import { Sheet } from '../../../components/ui/Sheet';
import { Chip } from '../../../components/ui/Chip';
import { Button } from '../../../components/ui/Button';
import { Switch } from '../../../components/ui/Switch';
import { Haptic } from '../../../components/ui/Haptic';
import { GFaPlay } from '../../../components/ui/glyphs';
import { ICON } from '../../../components/ui/icons';
import { t } from '../../../lib/i18n';
import { ENERGY_LABEL, ENERGY_LEVELS } from '../../../lib/energy';
import { updateSettings, useSettings } from '../../../hooks/useSettings';
import type { EnergyLevel } from '../../../db/types';
import { formatWater } from './liveProgram';

/** Воды с собой, мл: 0 — «Без воды». */
const WATER_ML = [0, 500, 750, 1000, 1500];

/** Самочувствие 1–5 кружками 52 — шкала энергии с её словами. Повторный тап
 *  снимает выбор: отмечать не обязательно. */
export function FeelPicker({
  title,
  aside,
  value,
  onChange,
}: {
  title: string;
  /** Справа от подписи; по умолчанию — выбранное словом. */
  aside?: ReactNode;
  value: EnergyLevel | null;
  onChange: (v: EnergyLevel | null) => void;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-lh-text-secondary">{title}</span>
        {aside ?? <span className="text-sm font-semibold">{value ? t(ENERGY_LABEL[value]) : ''}</span>}
      </div>
      <div className="mt-2.5 flex justify-between">
        {ENERGY_LEVELS.map((n) => {
          const on = value === n;
          return (
            <button
              key={n}
              type="button"
              aria-label={`${n} — ${t(ENERGY_LABEL[n])}`}
              aria-pressed={on}
              onClick={() => onChange(on ? null : n)}
              className={`relative flex size-13 items-center justify-center rounded-full text-lg font-semibold tabular-nums active:scale-95 ${
                on ? 'bg-lh-accent text-lh-bg' : 'border border-lh-text-secondary text-lh-text-primary'
              }`}
            >
              {n}
              <Haptic />
            </button>
          );
        })}
      </div>
      <div className="mt-1.5 flex justify-between text-xs text-lh-text-secondary">
        <span>{t(ENERGY_LABEL[1])}</span>
        <span>{t(ENERGY_LABEL[5])}</span>
      </div>
    </div>
  );
}

/** «Перед стартом»: самочувствие и вода — ничего не обязательно, можно сразу «Старт». */
export function LiveStartSheet({
  open,
  onClose,
  onStart,
}: {
  open: boolean;
  onClose: () => void;
  onStart: (p: { feelBefore: EnergyLevel | null; waterMl: number | null }) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={t('Перед стартом')}>
      <StartForm onStart={onStart} />
    </Sheet>
  );
}

function StartForm({ onStart }: { onStart: (p: { feelBefore: EnergyLevel | null; waterMl: number | null }) => void }) {
  const settings = useSettings();
  const [feel, setFeel] = useState<EnergyLevel | null>(null);
  const [water, setWater] = useState<number | null>(null);
  return (
    <div className="space-y-5 pb-2" data-testid="live-start-sheet">
      <FeelPicker title={t('Самочувствие')} value={feel} onChange={setFeel} />
      <div>
        <p className="text-sm text-lh-text-secondary">{t('Воды с собой')}</p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {WATER_ML.map((ml) => (
            <Chip key={ml} active={water === ml} onClick={() => setWater(water === ml ? null : ml)}>
              {formatWater(ml)}
            </Chip>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{t('Кнопки музыки')}</p>
          <p className="text-xs text-lh-text-secondary">
            {t('Через Быстрые команды LHPrev, LHPlay, LHNext — в каждой одно действие: назад, пауза, вперёд')}
          </p>
        </div>
        <Switch
          checked={settings.workoutMusic === true}
          onChange={(v) => void updateSettings({ workoutMusic: v })}
          label={t('Кнопки музыки')}
        />
      </div>
      <div>
        <Button className="h-14 w-full" onClick={() => onStart({ feelBefore: feel, waterMl: water })}>
          <GFaPlay size={ICON.action} /> {t('Старт')}
        </Button>
        <p className="mt-2 text-center text-xs text-lh-text-secondary">{t('Можно ничего не отмечать — сразу «Старт»')}</p>
      </div>
    </div>
  );
}
