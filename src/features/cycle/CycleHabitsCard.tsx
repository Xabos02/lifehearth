import type { ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import type { Cycle } from '../../db/cycleTypes';
import { buildEnergyByCycle, buildHabitsByCycle, type HabitsCycleWindow } from '../../lib/cycle/habitsByCycle';
import { formatAvg, levelByDate } from '../../lib/energy';
import { t, tPlur } from '../../lib/i18n';

/** Ретроспективы «по дням цикла» — привычки и силы. Только её числа с
 *  количеством наблюдений, никаких интерпретаций и советов. Каждая карточка
 *  монтируется лишь при своём включённом тумблере в настройках раздела, поэтому
 *  у всех остальных запросов к привычкам и силам отсюда не происходит вовсе. */

const WINDOW_LABEL: Record<HabitsCycleWindow, string> = {
  period: 'Дни менструации',
  preMenstrual: 'Перед менструацией',
  other: 'Остальные дни',
};

/** Сколько циклов за числами, — обязано стоять рядом с ними: 40% против 60% на
 *  двух циклах и на двенадцати — это разные по весу наблюдения, и решать,
 *  верить ли им, можно только зная n. */
const cyclesText = (n: number) =>
  tPlur(n, ['завершённый цикл', 'завершённых цикла', 'завершённых циклов']);

/** Карточка из трёх окон; rows undefined — данных мало, вместо таблицы empty. */
function WindowsCard({
  title,
  empty,
  note,
  rows,
}: {
  title: string;
  empty: string;
  note: string;
  rows: { window: HabitsCycleWindow; value: ReactNode; count: string }[] | undefined;
}) {
  return (
    <section>
      <h2 className="mb-1.5 px-1 lh-section">{title}</h2>
      {rows === undefined ? (
        <div className="card p-4">
          <p className="text-sm leading-snug text-lh-text-secondary">{empty}</p>
        </div>
      ) : (
        <>
          <div className="card divide-y divide-lh-border px-4">
            {rows.map((r) => (
              <div key={r.window} className="flex items-baseline justify-between gap-3 py-3">
                <span className="min-w-[6rem] flex-1 text-sm text-lh-text-secondary">
                  {t(WINDOW_LABEL[r.window])}
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {r.value} <span className="font-normal text-lh-text-secondary">{r.count}</span>
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 px-1 text-xs leading-snug text-lh-text-secondary">{note}</p>
        </>
      )}
    </section>
  );
}

export function CycleHabitsCard({ cycles }: { cycles: Cycle[] }) {
  const habits = useLiveQuery(() => db.habits.toArray(), []);
  const logs = useLiveQuery(() => db.habitLogs.toArray(), []);

  // Пока Dexie не ответил — ничего: мигание «мало данных» → таблица хуже,
  // чем секунда пустоты.
  if (habits === undefined || logs === undefined) return null;

  const view = buildHabitsByCycle(habits, logs, cycles);

  return (
    <WindowsCard
      title={t('Привычки по циклу')}
      empty={t(
        'Пока мало данных. Сравнение появится, когда наберутся два завершённых цикла и регулярные отметки привычек.',
      )}
      note={t('Доля выполненных привычек за {n}. Это ваши отметки, а не вывод о работоспособности.', {
        n: cyclesText(view?.cyclesUsed ?? 0),
      })}
      rows={view?.rows.map((r) => ({
        window: r.window,
        value: `${Math.round(r.share * 100)}%`,
        count: `(${t('{done} из {total}', { done: r.done, total: r.planned })})`,
      }))}
    />
  );
}

export function CycleEnergyCard({ cycles }: { cycles: Cycle[] }) {
  const logs = useLiveQuery(() => db.energyLogs.toArray(), []);
  if (logs === undefined) return null;

  const view = buildEnergyByCycle(levelByDate(alive(logs)), cycles);

  return (
    <WindowsCard
      title={t('Силы по циклу')}
      empty={t(
        'Пока мало данных. Сравнение появится, когда наберутся два завершённых цикла и регулярные отметки в «Энергии».',
      )}
      note={t('Средняя отметка сил от 1 до 5 за {n}. Это ваши отметки, а не вывод о работоспособности.', {
        n: cyclesText(view?.cyclesUsed ?? 0),
      })}
      rows={view?.rows.map((r) => ({
        window: r.window,
        value: formatAvg(r.avg),
        count: t('({n} дн.)', { n: r.n }),
      }))}
    />
  );
}
