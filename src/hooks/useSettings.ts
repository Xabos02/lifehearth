import { useLiveQuery } from 'dexie-react-hooks';
import { db, DEFAULT_SETTINGS } from '../db/db';
import type { Settings } from '../db/types';
import { now } from '../db/repo';
import { syncAutoTasks } from '../lib/cycle/cycleRepo';

// Последний ответ базы. Первый кадр каждого экрана ждёт запроса, и вместо
// умолчаний на нём — то, что уже известно: иначе «Сегодня» при каждом открытии
// показывала бы блоки в обычном порядке и тут же их переставляла. На запуске её
// заполняет main.tsx — он читает настройки до первого рендера.
let last: Settings | undefined;
export const seedSettings = (s: Settings | undefined) => {
  last = s;
};

export function useSettings(): Settings {
  return useLiveQuery(async () => (last = await db.settings.get('app')), []) ?? last ?? DEFAULT_SETTINGS;
}

export async function updateSettings(
  changes: Partial<Omit<Settings, 'id'>>,
): Promise<void> {
  // Выбрать женский пол — и значит включить «Женские дни» (гейт так и обещает:
  // «Включает раздел»). Раздел мог остаться среди спрятанных с прошлого
  // женского профиля — снимаем. Только при ПЕРЕХОДЕ на женский: повторный тап
  // по уже выбранному «Женский» в профиле не отменяет «спрятала сама».
  if (changes.gender === 'female') {
    const cur = await db.settings.get('app');
    const hidden = cur?.navConfig?.hidden;
    if (cur?.navConfig && cur.gender !== 'female' && Array.isArray(hidden) && hidden.includes('cycle')) {
      changes = { ...changes, navConfig: { ...cur.navConfig, hidden: hidden.filter((id) => id !== 'cycle') } };
    }
  }
  await db.settings.update('app', { ...changes, updatedAt: now() });
  // Пол решает, существуют ли «Женские дни», а с ними и их задачи в общем
  // списке: при смене на мужской нетронутые уходят в корзину сразу. Раньше
  // они оставались — раздела нет, а «Плановый визит к врачу» висит. Сбой
  // пересчёта глушим, как в rebuildCycles: пол уже записан, и отклонять его
  // сохранение из-за задач незачем — они останутся как были до следующего
  // пересчёта.
  if (changes.gender !== undefined) {
    try {
      await syncAutoTasks();
    } catch {
      /* автозадачи подождут следующего пересчёта */
    }
  }
}
