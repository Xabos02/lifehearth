import { GFaCheck } from '../../components/ui/glyphs';
import { isLightColor, ON_COLOR_DARK, toneBody, toneVars } from '../../lib/colors';
import { t } from '../../lib/i18n';

interface Props {
  checked: boolean;
  /** false — клик отбит (конец удержания, а не отметка): он отменяется, и
   *  накладка не щёлкает и не вибрирует (PROTOCOL §6.4). */
  onChange: () => unknown;
  /** hex-цвет проекта/привычки; по умолчанию акцентный */
  color?: string;
  size?: number;
}

/**
 * Невидимая область касания 44x44 (минимум Apple HIG) для кнопок, которые
 * визуально должны остаться мелкими: псевдоэлемент абсолютный и центрирован,
 * поэтому не меняет ни размер кнопки, ни раскладку — плотность списков
 * сохраняется. Тап по псевдоэлементу засчитывается самой кнопке.
 *
 * Живёт здесь, а не в index.css: утилитарные классы там задаются на весь
 * проект, а нам нужен один общий набор классов для всех мелких контролов.
 *
 * Осторожно: у элемента не должно быть overflow:hidden (обрежет и хит-зону),
 * а до соседнего интерактивного элемента нужно ≥11px зазора — иначе зоны
 * перекроются и промах уйдёт к тому, кто выше по DOM.
 */
// Реэкспорт: 25 мест уже импортируют константу отсюда, и переезд ради переезда
// им ни к чему. Определение — в hitSlop.ts.
export { HIT_SLOP_44 } from './hitSlop';
import { HIT_SLOP_44 } from './hitSlop';
import { Haptic } from './Haptic';

/** Чекбокс задачи — скруглённый квадрат (как в списках iOS). Пустой —
 *  спокойная серая рамка; выполненный — заливка цветом проекта/акцента
 *  и галочка. Лаконичнее прежнего крупного цветного кольца. */
export function TaskCheck({ checked, onChange, color, size = 22 }: Props) {
  // На цвете проекта — белая или тёмная галочка, какая контрастнее
  // (isLightColor): белая держит 4.5 лишь на двух цветах палитры из 27.
  // Золото по умолчанию — глиф --lh-bg, как у золотых кнопок: в
  // тёмной теме он тёмный (8.74), в светлой светлый (5.74). Всегда тёмная
  // галочка на светлом золоте давала 3.09.
  const body = toneBody(color ?? '');
  const checkColor = !color ? 'var(--lh-bg)' : isLightColor(color) ? ON_COLOR_DARK : '#fff';
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        if (onChange() === false) e.preventDefault();
      }}
      aria-label={checked ? t('Снять отметку') : t('Выполнить')}
      className={`flex shrink-0 items-center justify-center rounded-[6px] border-2 transition-transform duration-150 active:scale-90 user-tone ${HIT_SLOP_44}`}
      style={{
        ...toneVars(color || 'var(--lh-accent)'),
        width: size,
        height: size,
        borderColor: 'var(--tone)', // рамка цвета проекта и у пустого квадрата — видно цвет
        background: checked ? body : 'transparent',
        // Классический цвет — сам собой, а видимость держит кромка (toneFill).
        ...(body === color && { borderWidth: 1, boxShadow: `inset 0 0 0 1.5px ${body}` }),
      }}
    >
      {checked && <GFaCheck size={size - 10} style={{ color: checkColor }} />}
      {/* Отметка чувствуется под пальцем — и постановка, и снятие (§6.4). */}
      <Haptic />
    </button>
  );
}
