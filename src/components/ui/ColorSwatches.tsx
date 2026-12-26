import type { ReactNode } from 'react';
import { ON_COLOR_DARK, SWATCHES, isLightColor, sameColor, swatchEdge, type Swatch } from '../../lib/colors';
import { t } from '../../lib/i18n';
import { GFaCheck } from './glyphs';
import { HIT_SLOP_44 } from './hitSlop';
import { ICON } from './icons';

/** Ряд кружков выбора цвета — один на все формы.
 *
 *  Кружок 36px и зазор 8: шаг сетки ровно 44, зоны касания соседей стоят
 *  впритык и не налезают. Выбранный — галочкой и обводкой с просветом: рамка
 *  вплотную терялась на белом в тёмной теме и на чёрном в светлой. Выбор цвета
 *  молчит (PROTOCOL §6.4). */
export function ColorSwatches({
  value,
  onChange,
  colors = SWATCHES,
  label = 'Цвет',
  children,
}: {
  value: string | null;
  onChange: (value: string) => void;
  /** paint — чем красить, когда value не цвет, а имя токена темы. */
  colors?: (Swatch & { paint?: string })[];
  label?: string;
  /** Кружок перед цветами — «Без цвета». */
  children?: ReactNode;
}) {
  return (
    <div role="radiogroup" aria-label={t(label)} className="flex flex-wrap gap-2">
      {children}
      {colors.map(({ value: c, name, paint }) => {
        const on = sameColor(value, c);
        return (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={t(name)}
            onClick={() => onChange(c)}
            className={`flex size-9 items-center justify-center rounded-full ${swatchEdge(c)} ${HIT_SLOP_44} ${
              on ? 'outline-2 outline-offset-2 outline-lh-text-primary' : ''
            }`}
            style={{ background: paint ?? c }}
          >
            {/* Токен темы сам светлеет и темнеет вместе с фоном — глиф на нём цвета фона. */}
            {on && <GFaCheck size={ICON.inline} color={paint ? 'var(--lh-bg)' : isLightColor(c) ? ON_COLOR_DARK : '#fff'} />}
          </button>
        );
      })}
    </div>
  );
}
