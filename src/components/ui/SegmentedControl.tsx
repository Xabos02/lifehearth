import { Haptic } from './Haptic';

interface Option<T extends string> {
  value: T;
  label: string;
}

interface Props<T extends string> {
  options: Option<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Сетка в N столбцов вместо одной строки — когда сегменты в строку не
   *  помещаются на узком экране. В двух столбцах нечётный последний — во всю
   *  ширину, без дыры рядом. */
  columns?: number;
}

export function SegmentedControl<T extends string>({ options, value, onChange, columns }: Props<T>) {
  // Обводка трека — ring-inset, а не border: border съедает 2px ширины, и их
  // целиком теряет самый короткий сегмент (длинные упираются в свой текст).
  // В шите места «Еда» на Linux так ушла с 44 до 42px — ниже зоны касания.
  // min-h-11 у сегмента: text-sm с py-2.5 дают 41.75px. 44 до 11.10.2026
  // держались только потому, что кнопка рисовалась кеглем 17px (index.css).
  return (
    <div
      className={`${columns ? 'grid' : 'flex'} rounded-lh-btn bg-lh-surface-2 p-1 ring-1 ring-inset ring-lh-border`}
      style={columns ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`min-h-11 flex-1 ${columns === 2 ? 'last:odd:col-span-2' : ''} whitespace-nowrap rounded-lh-sm px-1 py-2.5 text-sm transition-all duration-200 ${
            value === o.value
              ? 'bg-lh-accent font-semibold text-lh-bg'
              : 'text-lh-text-secondary active:text-lh-text-primary'
          }`}
        >
          {o.label}
          {/* Смена выбора щёлкает (§6.4); тап по уже выбранному ничего не
              меняет — накладка пропускает его сквозь себя. */}
          <Haptic off={value === o.value} />
        </button>
      ))}
    </div>
  );
}
