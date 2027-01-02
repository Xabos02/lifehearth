import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import { todayKey } from '../../lib/dates';
import { todayHabits, type TodayHabit } from '../../lib/habits';

/** Привычки, которые сегодня просят отметки, и их состояние.
 *
 *  Живёт отдельным хуком, потому что читателей двое: список на «Сегодня» и
 *  полоса дня, которая показывает счётчик, когда список свёрнут. Считать одно
 *  и то же в двух местах — верный способ разойтись в цифрах: «2 из 3» в полосе
 *  при трёх галочках в списке человек воспримет как поломку, а не как разные
 *  формулы. */
export function useTodayHabits(): { planned: TodayHabit[]; doneCount: number; allDone: boolean } {
  const habits = alive(useLiveQuery(() => db.habits.toArray(), []) ?? []);
  const logs = alive(useLiveQuery(() => db.habitLogs.toArray(), []) ?? []);
  const planned = todayHabits(habits, logs, todayKey());
  const doneCount = planned.filter((h) => h.done).length;
  return {
    planned,
    doneCount,
    // Пустой список не «выполнен»: сворачивать нечего, и полосе показывать нечего.
    allDone: planned.length > 0 && doneCount === planned.length,
  };
}
