import { useState } from 'react';
import { TaskCheck } from '../../components/ui/Checkbox';
import { ProgressRing } from '../../components/ui/ProgressRing';
import { todayKey } from '../../lib/dates';
import { useNavLayout } from '../../hooks/useNavLayout';
import { decimal } from '../health/workoutText';
import { toggleHabitDone } from './habitRepo';
import { HabitLogSheet } from './HabitLogSheet';
import { useTodayHabits } from './useTodayHabits';
import type { Habit } from '../../db/types';
import { t } from '../../lib/i18n';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { weekText } from './dayCircle';

/** Блок на «Сегодня»: запланированные на сегодня привычки с быстрой отметкой.
 *  Если на сегодня привычек нет — блок скрывается целиком (return null).
 *
 *  Скрытый раздел молчит: человек, выключивший «Привычки» в настройке
 *  разделов (выгорание, отпуск, «отстаньте все»), не должен каждый день
 *  видеть чек-лист на «Сегодня». Выключение раздела заодно замораживает все
 *  привычки разом (см. freezeAllForSection в habitRepo) — за паузу серии не
 *  сгорают, а todayHabits дополнительно прячет с «Сегодня» и привычки,
 *  замороженные вручную из шита, и закрытую неделю у «N раз в неделю». */
export function HabitsToday({ collapsed = false }: { collapsed?: boolean }) {
  const { hidden } = useNavLayout();
  const today = todayKey();
  // Окно значения пишет в день, в который его открыли, и живёт отдельно от списка:
  // норму недели может закрыть отметка с другого телефона, а набранное должно уцелеть.
  const [log, setLog] = useState<{ habit: Habit; date: string; value: number } | null>(null);
  const { planned, doneCount, allDone } = useTodayHabits();

  // После хуков, не раньше: порядок хуков в React не может зависеть от условия.
  if (hidden.includes('habits')) return null;
  // Всё на сегодня закрыто — счётчик показывает полоса дня, а список
  // сворачивается: галочки, по которым уже нечего нажимать, занимали место
  // до конца суток. Тап по ячейке полосы разворачивает обратно (open).
  //
  // Но только если список был закрыт УЖЕ при открытии экрана: снять галочку,
  // поставленную по ошибке, надо там же, где её поставили, а не после
  // разворачивания. Решение приходит сверху, от общего снимка дня.
  const listed = planned.length > 0 && !(collapsed && allDone);
  if (!listed && !log) return null;

  return (
    <>
      {listed && (
        <section className="mb-5">
          <h2 className="mb-2 flex items-center justify-between px-1 lh-section">
            <span>{t('Привычки')}</span>
            <span className="text-xs font-normal">
              {doneCount}/{planned.length}
            </span>
          </h2>
          <div className="card divide-y divide-lh-border px-4">
            {planned.map(({ habit: h, value: mark, done, week }) => {
              const counted = h.target != null;
              const target = h.target ?? 0;
              const value = mark ?? 0;
              const pct = counted && target > 0 ? Math.min(100, (value / target) * 100) : 0;
              return (
                <div
                  key={h.id}
                  onClick={() => {
                    if (counted) setLog({ habit: h, date: today, value });
                    else void toggleHabitDone(h.id, today, !done);
                  }}
                  className="flex items-center gap-3 py-3 active:opacity-80"
                >
                  <span className="text-lg leading-none" aria-hidden>
                    {h.emoji}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className={`truncate ${done ? 'text-lh-text-secondary line-through' : 'font-medium'}`}>
                      {h.name}
                    </p>
                    {counted && (
                      <p className="mt-0.5 text-xs text-lh-text-secondary">
                        {decimal(value, 3)}/{decimal(target, 3)}
                        {h.unit ? ` ${h.unit}` : ''}
                      </p>
                    )}
                    {h.schedule.type === 'timesPerWeek' && (
                      <p className="mt-0.5 text-xs text-lh-text-secondary">{weekText(week, h.schedule.times)}</p>
                    )}
                  </div>
                  {counted ? (
                    <button
                      type="button"
                      aria-label={t('Ввести значение')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setLog({ habit: h, date: today, value });
                      }}
                      className={HIT_SLOP_44}
                    >
                      <ProgressRing
                        value={pct}
                        size={40}
                        strokeWidth={4}
                        color={h.color}
                        label={done ? '✓' : decimal(value, 3)}
                      />
                    </button>
                  ) : (
                    <TaskCheck
                      checked={done}
                      color={h.color}
                      onChange={() => void toggleHabitDone(h.id, today, !done)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      <HabitLogSheet open={log != null} onClose={() => setLog(null)} habit={log?.habit ?? null} date={log?.date ?? today} currentValue={log?.value ?? 0} />
    </>
  );
}
