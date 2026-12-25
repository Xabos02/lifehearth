// Состояние замка раздела «Женские дни».
//
// Живёт в модуле, а не в компоненте и не в хранилище. В компоненте — потому
// что раздел должен оставаться открытым при переходе на его настройки и
// обратно. Не в localStorage — потому что тогда замок пережил бы перезагрузку
// и закрытие приложения, то есть не защищал бы ровно в тот момент, ради
// которого заводился: телефон дали подержать, вкладка осталась открытой.

let unlocked = false;
const listeners = new Set<() => void>();

export function isUnlocked(): boolean {
  return unlocked;
}

export function unlockCycleSection(): void {
  unlocked = true;
  savePinTries(null);
  listeners.forEach((l) => l());
}

export function lockCycleSection(): void {
  unlocked = false;
  listeners.forEach((l) => l());
}

// Неверные попытки, наоборот, переживают перезагрузку: паузу, которую снимает
// обновление страницы или уход из раздела, при подборе кода просто обходят.
// Счёт обнуляет только верный код.
const TRIES_KEY = 'life-hub-cycle-pin-tries';

export interface PinTries {
  count: number;
  waitUntil: number;
}

/** maxWait — потолок паузы: часы телефона перевели назад, и без него «30 с»
 *  превращались бы в часы. */
export function loadPinTries(maxWait: number): PinTries {
  try {
    const v = JSON.parse(localStorage.getItem(TRIES_KEY) ?? '{}') as Partial<PinTries>;
    return { count: Number(v.count) || 0, waitUntil: Math.min(Number(v.waitUntil) || 0, Date.now() + maxWait) };
  } catch {
    return { count: 0, waitUntil: 0 };
  }
}

export function savePinTries(tries: PinTries | null): void {
  try {
    if (tries) localStorage.setItem(TRIES_KEY, JSON.stringify(tries));
    else localStorage.removeItem(TRIES_KEY);
  } catch {
    /* хранилище недоступно — пауза живёт до перезагрузки, как раньше */
  }
}

export function subscribeLock(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
