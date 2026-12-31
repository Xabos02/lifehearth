import { useSyncExternalStore } from 'react';
import { isTouch } from '../lib/platform';

const DISMISS_KEY = 'life-hub-install-dismissed';
const FIRST_SKIPPED_KEY = 'life-hub-install-first-skipped';

function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    // старый Safari-флаг
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

/* Видимость install-баннера как крошечный внешний стор: на неё подписаны и сам
   баннер, и Fab (поднимается выше, чтобы не наезжать на карточку). */
const listeners = new Set<() => void>();

function bannerVisible(): boolean {
  // Инструкция «Поделиться → На экран “Домой”» — про Safari на iPhone/iPad.
  // На Mac/Windows она неверна, а риска потерять данные меньше — не показываем.
  return isTouch && !isStandalone() && localStorage.getItem(DISMISS_KEY) !== '1';
}

/** Скрыть баннер навсегда и оповестить подписчиков (баннер + Fab). */
export function dismissInstallBanner(): void {
  localStorage.setItem(DISMISS_KEY, '1');
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** С чего на iPhone начинается установка: «Меню страницы» слева от адреса
 *  (Safari 27), три точки справа (26), сразу «Поделиться» внизу (18 и раньше).
 *  other — другой браузер или окно внутри приложения. */
export type InstallStart = 'menu' | 'dots' | 'share' | 'other';

// Вид строки Safari целиком: у Chrome, Яндекса и Edge в ней лишнее слово, у
// голого окна внутри приложений нет «Version/», а Telegram выдаёт себя за Safari,
// но с настоящим номером прошивки — у Safari он заморожен на 15E148. Версию берём
// только отсюда: номер iOS Safari с 26-й заморозил на 18_6/18_7.
const SAFARI_UA =
  /^Mozilla\/5\.0 \((?:iPhone|iPod touch);[^)]*\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\) Version\/(\d+)[\d.,]* Mobile\/15E148 Safari\/[\d.]+$/;

/** null — не iPhone или уже открыто значком: ставить нечего. */
export function installStart(ua = navigator.userAgent, standalone = isStandalone()): InstallStart | null {
  if (!ua.includes('iPhone') || standalone) return null;
  const version = SAFARI_UA.exec(ua)?.[1];
  if (!version) return 'other';
  return +version > 26 ? 'menu' : +version === 26 ? 'dots' : 'share';
}

/** «Посмотреть так»: установку первой больше не предлагать (баннер остаётся). */
export function skipInstallFirst(): void {
  localStorage.setItem(FIRST_SKIPPED_KEY, '1');
  listeners.forEach((l) => l());
}

/** Показывать ли экран установки раньше знакомства — и с какой кнопки. */
export function useInstallFirst(): InstallStart | null {
  return useSyncExternalStore(subscribe, () => (localStorage.getItem(FIRST_SKIPPED_KEY) === '1' ? null : installStart()));
}

/** Видимость install-баннера (для баннера, Fab и других плавающих элементов). */
export function useInstallBannerVisible(): boolean {
  return useSyncExternalStore(subscribe, bannerVisible);
}
