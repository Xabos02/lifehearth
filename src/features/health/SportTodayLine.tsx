import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate } from 'react-router';
import { db } from '../../db/db';
import { toneVars } from '../../lib/colors';
import { todayKey } from '../../lib/dates';
import { t } from '../../lib/i18n';
import { useNavLayout } from '../../hooks/useNavLayout';
import { useSettings } from '../../hooks/useSettings';
import { GFaChevronRight as ChevronRight } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { DEFAULT_WEEKLY_GOAL, workoutColor } from './workouts';
import { lastSessionLead, todayAdvice, weekProgress } from './workoutStats';
import { adviceTitle, describeSession, relativeDay } from './workoutText';
import { WorkoutSheet } from './WorkoutSheet';
import { shownWorkouts } from './workoutRepo';
import { useTemplates } from './templateRepo';
import { nextTemplate, sessions } from './sessions';
import type { WorkoutTemplate } from '../../db/types';
import { useLiveNow, useLiveWorkout } from './live/liveWorkout';
import { formatElapsed, formatRest } from './live/liveProgram';

/** Строка спорта на «Сегодня»: что по ритму и кнопка отметить — одним
 *  жестом с главного экрана, как шкала энергии. «После каждой тренировки
 *  отмечать» переживает месяц, только если не надо идти в раздел.
 *
 *  Появляется после первой тренировки: новичку и семье, которым раздел не
 *  нужен, строка не навязывается. Скрытый раздел — молчит. */
export function SportTodayLine() {
  const { hidden } = useNavLayout();
  const settings = useSettings();
  const navigate = useNavigate();
  const { live } = useLiveWorkout();
  const today = todayKey();
  const rows = useLiveQuery(() => db.workouts.toArray(), []);
  // Дата формы — на нажатии «Отметить», а не из отрисовки: «Сегодня»
  // перерисовывается в полночь, и новая дата в ключе формы стирала набранное
  // (аудит 1.64.0, H4). Тот же приём, что в HealthPage. Шаблон — тоже: после
  // записи с другого устройства следующим стал бы уже другой.
  const [form, setForm] = useState<{ date: string; template: WorkoutTemplate | null } | null>(null);
  const templates = useTemplates();

  const workouts = useMemo(() => shownWorkouts(rows ?? []), [rows]);
  const all = useMemo(() => sessions(workouts), [workouts]);
  const goal = settings.workoutWeeklyGoal ?? DEFAULT_WEEKLY_GOAL;
  const advice = todayAdvice(workouts, today, goal);
  // Последнее занятие целиком: три вида подряд — одна тренировка на 68 минут,
  // а не бокс на одиннадцать.
  const last = all.find((s) => s.date <= today);
  const week = weekProgress(workouts, today, goal);

  if (hidden.includes('health')) return null;
  // Идущую тренировку видно и у того, кто ещё ни одной не записал.
  if (!rows || (advice === 'start' && !live)) return null;

  const done = advice === 'done' && last;
  const color = workoutColor(settings.workoutColor);
  const next = advice === 'train' ? nextTemplate(templates ?? [], workouts, today) : null;

  return (
    <section className="mb-5" data-testid="sport-today">
      <h2 className="mb-2 flex items-center justify-between px-1 lh-section">
        <span>{t('Спорт')}</span>
        <span className="text-xs font-normal">{t('{done} из {goal} на неделе', { done: week.done, goal: week.goal })}</span>
      </h2>
      {live ? (
        <LiveLine />
      ) : (
        <div className="card">
          <div
            role={done ? 'button' : undefined}
            tabIndex={done ? 0 : undefined}
            onClick={done ? () => navigate('/more/health') : undefined}
            onKeyDown={
              done
                ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') navigate('/more/health');
                  }
                : undefined
            }
            className={`flex items-center gap-3 px-4 py-3 ${done ? 'active:opacity-80' : ''}`}
          >
            <span className="user-tone size-2.5 shrink-0 rounded-full" style={{ ...toneVars(color), background: 'var(--tone)' }} aria-hidden />
            <span className="min-w-0 flex-1">
              {/* Без truncate: рядом с кнопкой заголовку остаётся ~180px, и
                  «Сегодня — тренировка» резалось многоточием; перенос честнее. */}
              <span className="block font-semibold leading-tight">{adviceTitle(advice)}</span>
              {/* До двух строк: у занятия из нескольких видов многоточие съедало
                  бы минуты. */}
              <span className="line-clamp-2 text-xs text-lh-text-secondary wrap-anywhere">
                {last && [!done && relativeDay(last.date, today), describeSession(last)].filter(Boolean).join('\u00A0· ')}
              </span>
            </span>
            {done ? (
              <ChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
            ) : (
              <button
                type="button"
                onClick={() => setForm({ date: todayKey(), template: null })}
                className={`shrink-0 rounded-full bg-lh-accent px-3.5 py-1.5 text-sm font-semibold text-lh-bg active:opacity-80 ${HIT_SLOP_44}`}
              >
                {t('Отметить')}
              </button>
            )}
          </div>
          {/* Программа чередуется («А», потом «Б») — следующая в один тап, без
              похода в «Здоровье» за чипом. */}
          {next && (
            <button
              type="button"
              onClick={() => setForm({ date: todayKey(), template: next })}
              className="flex min-h-11 w-full items-center gap-3 border-t border-lh-border px-4 py-2.5 text-left active:opacity-70"
            >
              {/* Пустое место под точкой: текст строк карточки — по одной линии. */}
              <span className="size-2.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block font-medium leading-tight wrap-anywhere">{next.name}</span>
                <span className="block text-xs text-lh-text-secondary">{t('Следующая по шаблону')}</span>
              </span>
              <ChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
            </button>
          )}
        </div>
      )}
      <WorkoutSheet
        open={form !== null}
        onClose={() => setForm(null)}
        workout={null}
        date={form?.date ?? today}
        template={form?.template}
        last={lastSessionLead(workouts, today)}
      />
    </section>
  );
}

/** Идёт тренировка: название, общее время, где сейчас, и «Вернуться» на экран.
 *  Отдельный узел — по тику перерисовывается только он, а не строка спорта. */
function LiveLine() {
  const { live, sets, cur, setView } = useLiveWorkout();
  const now = useLiveNow();
  if (!live) return null;
  const set = cur >= 0 ? sets[cur] : null;
  const where = !set
    ? t('все подходы отмечены')
    : live.rest
      ? t('отдых {time}', { time: formatRest(live.rest.until - now) })
      : set.n > 1
        ? t('подход {k} из {n}', { k: set.s + 1, n: set.n })
        : set.name;
  return (
    <div className="card flex items-center gap-3 px-4 py-3" data-testid="sport-today-live">
      <span className="size-2.5 shrink-0 rounded-full bg-lh-accent" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block font-semibold leading-tight">{t('Идёт тренировка')}</span>
        {/* Без truncate, как на канве Mini: рядом с «Вернуться» многоточие
            съедало «где» — ради него строка и нужна. */}
        <span className="block text-xs tabular-nums text-lh-text-secondary">
          {[live.title || t('Тренировка'), formatElapsed(now - live.startedAt), where].join(' · ')}
        </span>
      </span>
      <button
        type="button"
        onClick={() => setView('live')}
        className={`shrink-0 rounded-full bg-lh-accent px-3.5 py-1.5 text-sm font-semibold text-lh-bg active:opacity-80 ${HIT_SLOP_44}`}
      >
        {t('Вернуться')}
      </button>
    </div>
  );
}
