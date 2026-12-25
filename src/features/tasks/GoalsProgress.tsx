import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router';
import { differenceInCalendarDays } from 'date-fns';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import type { Task } from '../../db/types';
import { formatRu, fromKey } from '../../lib/dates';
import { goalProgress, goalProgressLabel } from '../../lib/progress';
import { compareAhead, deadlineLabel } from '../../lib/goalsAhead';
import { GFaCheck } from '../../components/ui/glyphs';
import { getLang, t } from '../../lib/i18n';
import { ICON } from '../../components/ui/icons';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';

/**
 * Приближение к целям — лентой над списком задач.
 *
 * ЗАЧЕМ ЗДЕСЬ. Цели живут в своём разделе, и туда заходят раз в неделю. А
 * задачи открывают каждый день — и именно там теряется связь между «закрыл
 * восемь дел» и «стал ближе к тому, ради чего они». Лента возвращает эту
 * связь в место, куда человек и так смотрит.
 *
 * ПОЧЕМУ ЛЕНТА, А НЕ СПИСОК. Экран задач и без того плотный: строка быстрого
 * добавления, чипы тегов, папки. Вертикальный список целей отодвинул бы сами
 * задачи за первый экран — то есть ради напоминания о цели мешал бы к ней
 * идти. Горизонтальная лента занимает одну строку при любом числе целей.
 *
 * ЧТО ВНИЗУ КАРТОЧКИ. С 20.11.2026 — по макету 02: пройденное и срок одной
 * строкой, «5 из 8 задач · до 20 дек.» (было «Осталось 5 задач»). Срок, который
 * поджимает, остаётся словами и цветом — «Срок сегодня», «Осталось 3 дня»:
 * нейтральное «до …» там спрятало бы тревогу.
 */

export function GoalsProgress() {
  const goalRows = useLiveQuery(() => db.goals.toArray(), []);
  const taskRows = useLiveQuery(() => db.tasks.toArray(), []);

  const goals = useMemo(
    () => alive(goalRows ?? []).filter((g) => g.status === 'active'),
    [goalRows],
  );

  // Все задачи одним запросом и группировка на месте: отдельный useLiveQuery на
  // каждую цель означал бы новую подписку на КАЖДУЮ цель, и они пересчитывались
  // бы при любой правке любой задачи.
  const byGoal = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of alive(taskRows ?? [])) {
      if (!task.goalId) continue;
      const arr = map.get(task.goalId);
      if (arr) arr.push(task);
      else map.set(task.goalId, [task]);
    }
    return map;
  }, [taskRows]);

  const items = useMemo(() => {
    const withProgress = goals.map((goal) => {
      const linked = byGoal.get(goal.id) ?? [];
      const value = goalProgress(goal, linked);
      const days = goal.targetDate
        ? differenceInCalendarDays(fromKey(goal.targetDate), new Date())
        : null;
      return { goal, linked, value, days };
    });
    return withProgress.sort(compareAhead);
  }, [goals, byGoal]);

  // Целей нет — блока нет. Пустая рамка с надписью «поставьте цель» на экране
  // задач была бы упрёком, а не помощью: человек пришёл сюда работать.
  if (items.length === 0) return null;

  // Макет 02: рубрика со ссылкой «Все цели», под ней карточки по две в ряд —
  // название и процент, тонкая золотая полоса, пройденное и срок мелко. Лента
  // осталась лентой (см. выше): при двух целях она и есть сетка в две
  // колонки, третья и дальше уходят вправо, а не растят экран вниз.
  return (
    <section className="mb-5" aria-label={t('Приближение к целям')}>
      <div className="mb-2.5 flex items-center justify-between px-1">
        <h2 className="lh-section">{t('Приближение к целям')}</h2>
        <Link to="/goals" className={`text-xs text-lh-accent ${HIT_SLOP_44} relative`}>
          {t('Все цели')}
        </Link>
      </div>
      <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="flex gap-3">
          {items.map(({ goal, linked, value, days }) => {
            const reached = value >= 100;
            const urgent = reached ? null : deadlineLabel(days);
            const pct = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
            // «5 из 8 задач» / «76 из 200 км»; у ручной цели процент уже стоит
            // справа вверху — повторять его внизу незачем. «0 из 0 задач»
            // ничего не говорит — там прежняя подсказка.
            const done =
              goal.progressMode === 'manual'
                ? null
                : goal.progressMode === 'tasks' && linked.length === 0
                  ? t('Привяжите задачи')
                  : goalProgressLabel(goal, linked);
            const by =
              goal.targetDate && !reached && !urgent
                ? t('до {date}', { date: formatRu(goal.targetDate, getLang() === 'ru' ? 'd MMM' : 'MMM d') })
                : null;
            return (
              <Link
                key={goal.id}
                to={`/goals/${goal.id}`}
                className="card block w-[calc(50%-6px)] shrink-0 p-3.5 transition-transform active:scale-[0.98]"
              >
                {/* Название переносится, а не режется (PROTOCOL §2.3): у макета
                    короткое имя «Раунд A», у нас — полное название цели. */}
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 text-xs break-words text-lh-text-secondary">{goal.title}</span>
                  {reached ? (
                    <GFaCheck size={ICON.inline} className="shrink-0 text-success" aria-label={t('Цель достигнута')} />
                  ) : (
                    <span className="shrink-0 text-xs font-semibold tabular-nums">{pct}%</span>
                  )}
                </div>
                {/* Полоса всегда золотая (макет 02): цвет цели здесь не читался
                    на дорожке и спорил с соседней карточкой. */}
                <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-lh-surface-2" aria-hidden>
                  <div
                    className="h-1 rounded-full bg-lh-accent transition-[width] duration-500 motion-reduce:transition-none"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <p className="mt-2 text-2xs text-lh-text-secondary tabular-nums">
                  {reached ? (
                    <span className="text-success">{t('Цель достигнута')}</span>
                  ) : (
                    <>
                      {[done, by].filter(Boolean).join(' · ')}
                      {/* Своей строкой: рядом с «0 из 2 задач» срок не влезал
                          и обрезался до «Срок пр…». */}
                      {urgent && (
                        <span className={`block font-medium ${urgent.tone === 'danger' ? 'text-danger' : 'text-warning'}`}>
                          {urgent.text}
                        </span>
                      )}
                    </>
                  )}
                </p>
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}
