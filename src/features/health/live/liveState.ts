import type { EnergyLevel, Workout, WorkoutTemplateItem } from '../../../db/types';
import { isDateKey } from '../../../lib/dates';
import { flattenSets } from './liveProgram';

// Идущая тренировка живёт ТОЛЬКО на устройстве — одним JSON в localStorage,
// как помодоро. В базу она пишется один раз, по «Сохранить тренировку»:
// запись «по ходу» сразу засчиталась бы как сделанная во всей статистике
// («Сегодня уже была», «N из M» за неделю, календарь), а старые клиенты
// показали бы её тренировкой на 0 минут. Цена — на другом устройстве идущую
// не видно.

export const LIVE_KEY = 'life-hub-workout-live';

export type LiveView = 'live' | 'mini' | 'finish';

export interface LiveNote {
  /** мс от старта. */
  at: number;
  text: string;
  /** «Подтягивания с поясом · подход 2». */
  where: string;
}

export interface LiveState {
  v: 1;
  /** мс. */
  startedAt: number;
  /** День старта 'YYYY-MM-DD' — записи ложатся на него и через полночь. */
  date: string;
  /** Имя шаблона; null → «Тренировка». */
  title: string | null;
  /** Программа на старте — виды формы как есть. */
  items: WorkoutTemplateItem[];
  /** «Заметка» из формы → note записей. */
  note: string;
  /** «Как прошло»: из формы, на итоге правится — уходит в записи. */
  effort: Workout['effort'];
  /** Ключ подхода → метка отметки, мс. */
  done: Record<string, number>;
  /** until — мс; total — длина отдыха, мс (растёт от «+30 сек»). */
  rest: { until: number; total: number } | null;
  feelBefore: EnergyLevel | null;
  waterMl: number | null;
  /** «Самочувствие после» с итога. В состоянии, а не в экране: «К тренировке»
   *  и перезагрузка выбор не теряют (§5.5). */
  feelAfter: EnergyLevel | null;
  notes: LiveNote[];
  view: LiveView;
  /** Минуты видов, исправленные на итоге: номер вида → минуты. */
  minutes: Record<number, number>;
  /** Километры видов, исправленные на итоге; null — дистанцию убрали. */
  km: Record<number, number | null>;
  /** Метка «Закончить», мс; есть только в виде 'finish'. Итог и запись
   *  считают конец от неё: время на экране итога в тренировку не входит. */
  endedAt: number | null;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const VIEWS: LiveView[] = ['live', 'mini', 'finish'];
const energy = (v: unknown): EnergyLevel | null => (num(v) && v >= 1 && v <= 5 ? (v as EnergyLevel) : null);

/** Состояние с устройства. Мусор (чужая версия, ручная правка, обрыв записи)
 *  — null, и ключ стирается: иначе каждый запуск спотыкался бы о него снова.
 *  Отдых, кончившийся пока приложение было закрыто, снимается молча. */
export function loadLive(now: number): LiveState | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(LIVE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<LiveState> | null;
    const ok =
      !!p &&
      p.v === 1 &&
      num(p.startedAt) &&
      typeof p.date === 'string' &&
      isDateKey(p.date) &&
      Array.isArray(p.items) &&
      p.items.length > 0 &&
      p.items.every((it) => !!it && typeof it === 'object' && typeof it.type === 'string') &&
      !!p.done &&
      typeof p.done === 'object' &&
      Object.values(p.done).every(num);
    if (!ok) throw new Error('bad live state');
    // Программу разбирает рендер провайдера, а он снаружи ErrorBoundary:
    // битый вид (null среди упражнений) ронял бы всё приложение на каждом
    // запуске. Разобрать здесь — исключение уходит в ветку, стирающую ключ.
    flattenSets(p.items!);
    const view = VIEWS.includes(p.view as LiveView) ? (p.view as LiveView) : 'live';
    const rest = p.rest && num(p.rest.until) && num(p.rest.total) && p.rest.until > now ? p.rest : null;
    return {
      v: 1,
      startedAt: p.startedAt!,
      date: p.date!,
      title: typeof p.title === 'string' ? p.title : null,
      items: p.items!,
      note: typeof p.note === 'string' ? p.note : '',
      effort: p.effort === 1 || p.effort === 2 || p.effort === 3 || p.effort === 4 ? p.effort : null,
      done: p.done!,
      rest,
      feelBefore: energy(p.feelBefore),
      waterMl: num(p.waterMl) && p.waterMl >= 0 ? p.waterMl : null,
      feelAfter: energy(p.feelAfter),
      notes: Array.isArray(p.notes) ? p.notes.filter((n) => n && num(n.at) && typeof n.text === 'string' && typeof n.where === 'string') : [],
      minutes: Object.fromEntries(Object.entries(p.minutes ?? {}).filter(([, m]) => num(m) && m >= 1 && m <= 1440)),
      km: Object.fromEntries(Object.entries(p.km ?? {}).filter(([, v]) => v === null || (num(v) && v > 0 && v < 10_000))),
      view,
      endedAt: view === 'finish' ? (num(p.endedAt) ? p.endedAt : now) : null,
    };
  } catch {
    saveLive(null);
    return null;
  }
}

/** Записать или стереть. Ошибку квоты глотаем: экран работает и без записи,
 *  теряется только восстановление после перезагрузки. */
export function saveLive(s: LiveState | null): void {
  try {
    if (s) localStorage.setItem(LIVE_KEY, JSON.stringify(s));
    else localStorage.removeItem(LIVE_KEY);
  } catch {
    /* квота или приватный режим */
  }
}
