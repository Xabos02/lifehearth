import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import { todayKey } from '../../lib/dates';
import { t } from '../../lib/i18n';
import { ENERGY_LABEL, ENERGY_LEVELS, levelByDate } from '../../lib/energy';
import { useNavLayout } from '../../hooks/useNavLayout';
import { toggleEnergyLevel } from './energyRepo';
import type { EnergyLevel } from '../../db/types';
import { Haptic } from '../../components/ui/Haptic';
import { ICON } from '../../components/ui/icons';
import { SECTION_BY_ID } from '../../lib/sections';

const EnergyIcon = SECTION_BY_ID.get('energy')!.icon;

/** Шкала 1–5 одной тонкой строкой внизу «Сегодня»: отметка ставится одним
 *  тапом прямо отсюда. Ежедневный ритуал выживает, только если он в один жест —
 *  переход в раздел ради отметки его бы убил.
 *
 *  Строка стоит здесь всегда, и до отметки, и после: снять или поправить её —
 *  тот же тап по цифре. Раньше отмеченная сворачивалась в полосу дня наверху;
 *  Влад 24.12.2026 попросил держать силы «в самом низу» и «минималистично»
 *  (канва design/today-bottom, А). Что значит цифра, говорит её aria-label, а
 *  словами — раздел «Энергия». */
export function EnergyTodayLine() {
  const { hidden } = useNavLayout();
  const today = todayKey();
  const logs = useLiveQuery(() => db.energyLogs.toArray(), []);
  const current = levelByDate(alive(logs ?? [])).get(today) ?? null;

  // После хуков, не раньше: порядок хуков в React не может зависеть от условия.
  // Скрытый раздел молчит — выключивший «Энергию» не должен видеть ни строку
  // ввода, ни намёков на неё (то же правило, что у привычек в HabitsToday).
  if (hidden.includes('energy')) return null;

  return (
    <section className="flex items-center gap-3 pl-1" aria-label={t('Энергия')}>
      <EnergyIcon size={ICON.inline} className="shrink-0 text-lh-text-secondary" aria-hidden />
      {/* pl-3.5 — как у поля строкой выше: слова стоят в одну колонку.
          На 320px слову и пяти зонам по 44 вместе тесно — слово уступает. */}
      <span className="min-w-0 flex-1 pl-3.5 text-base text-lh-text-secondary max-[359px]:invisible">{t('Энергия')}</span>
      <div className="flex shrink-0">
        {ENERGY_LEVELS.map((n) => {
          const active = current === n;
          return (
            <button
              key={n}
              type="button"
              aria-label={`${n} — ${t(ENERGY_LABEL[n])}`}
              aria-pressed={active}
              onClick={() => void toggleEnergyLevel(today, n as EnergyLevel, current)}
              className="flex size-11 items-center justify-center active:opacity-70"
            >
              <span
                className={`flex size-8 items-center justify-center rounded-full text-sm transition-colors ${
                  active ? 'bg-lh-accent font-semibold text-lh-bg' : 'text-lh-text-secondary'
                }`}
              >
                {n}
              </span>
              {/* Оценка щёлкает (PROTOCOL §6.4) — и повторный тап тоже: он
                  снимает отметку. */}
              <Haptic />
            </button>
          );
        })}
      </div>
    </section>
  );
}
