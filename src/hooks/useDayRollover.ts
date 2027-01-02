import { useSyncExternalStore } from 'react';
import { todayKey } from '../lib/dates';

/** Ключ сегодняшнего дня, который меняется сам на смене суток. «Сегодня»,
 *  посчитанное при рендере, у открытого с вечера экрана утром оставалось
 *  вчерашним: «Привычки» отмечали вчерашний день, «Календарь» держал рамку на
 *  вчера (аудит 1.64.0 H15, тестирование 1.98.0). Ключ возвращается, чтобы
 *  его можно было поставить в зависимости useMemo; memo-строка, которой
 *  перерисовка родителя не достаётся, подписывается сама.
 *  Таймер до полуночи в фоне и во сне телефона сдвигается, поэтому на него
 *  одного не полагаемся: день проверяется и при возврате в приложение, и раз
 *  в минуту (перевод часов, сон компьютера без смены видимости).
 *  Таймеры и слушатель — одни на всех подписчиков: строк задач бывают сотни.
 *  Тот же день — тот же снимок, и React лишний раз не рисует. */
const listeners = new Set<() => void>();
let poll = 0;
let midnight = 0;
/** Пересчитать сейчас, не дожидаясь минуты. */
export const notify = () => listeners.forEach((l) => l());

/** Открытый экран меняет день ровно в полночь: с одним минутным опросом тап
 *  по привычке в 00:00:30 ещё снимал вчерашнюю отметку. Сработал на миг
 *  раньше — день прежний, и таймер просто встаёт на оставшиеся миллисекунды. */
function armMidnight() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  midnight = window.setTimeout(() => {
    notify();
    if (listeners.size > 0) armMidnight();
  }, next.getTime() - now.getTime());
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    poll = window.setInterval(notify, 60_000);
    armMidnight();
    document.addEventListener('visibilitychange', notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.clearInterval(poll);
      window.clearTimeout(midnight);
      document.removeEventListener('visibilitychange', notify);
    }
  };
}

/** То, что зависит от часов, — теми же таймерами: пересчитывается раз в минуту,
 *  в полночь и при возврате в приложение. snapshot — примитив и одна и та же
 *  функция между отрисовками. */
export function useClock<T extends string | null>(snapshot: () => T): T {
  return useSyncExternalStore(subscribe, snapshot);
}

export const useDayRollover = (): string => useClock(todayKey);
