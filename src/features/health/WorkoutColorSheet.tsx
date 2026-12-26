import { ColorSwatches } from '../../components/ui/ColorSwatches';
import { Sheet } from '../../components/ui/Sheet';
import { t } from '../../lib/i18n';
import { updateSettings, useSettings } from '../../hooks/useSettings';
import { WORKOUT_COLORS, workoutColorValue } from './workouts';

/** Цвет отметки тренировки — из кнопки «Цвет» под спорт-календарём. Выбор
 *  пишется сразу, шторка остаётся открытой: точки за ней перекрашиваются на
 *  глазах, можно сравнить. */
export function WorkoutColorSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title={t('Цвет отметки')}>
      <p className="mb-4 text-sm text-lh-text-secondary">
        {t('Так отмечается день с тренировкой — в календаре, в списке и на «Сегодня».')}
      </p>
      <ColorSwatches
        label="Цвет отметки"
        colors={WORKOUT_COLORS}
        value={workoutColorValue(useSettings().workoutColor)}
        onChange={(workoutColor) => void updateSettings({ workoutColor })}
      />
    </Sheet>
  );
}
