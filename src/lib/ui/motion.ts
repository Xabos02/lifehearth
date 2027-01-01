// Движение, которого не сыграть одним CSS: уход слоя, который React уже снял, и
// смена экрана. Кривые и длительности — PROTOCOL.md §6.

const MS = 200;
/** Кривая въезда шторки — она же у ухода и смены экрана. */
const EASE = 'cubic-bezier(0.32, 0.72, 0.3, 1)';
/** На сколько px экран не доезжает до места в начале перехода. */
const SCREEN_SHIFT = 32;

/** «Уменьшение движения». Общий блок в index.css гасит CSS, а до element.animate
 *  и плавной прокрутки из кода не дотягивается — там спрашивают здесь. */
export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Как уезжать `distance` px, если палец отпустил панель на скорости `velocity`
 *  px/мс. Наклон cubic-bezier(x1, y1, …) в начале — y1/x1, поэтому y1 подбираем
 *  так, чтобы панель тронулась ровно с этой скоростью. Быстрее, чем кривая
 *  умеет за 200 мс (y1 > 1), — короче сам уход. */
export function exitTiming(distance: number, velocity: number): { duration: number; easing: string } {
  const d = Math.max(distance, 1);
  const v = Math.max(velocity, 0);
  const duration = Math.min(MS, d / (v * 0.32));
  const y1 = Math.min(1, (v * duration * 0.32) / d);
  return { duration, easing: `cubic-bezier(0.32, ${y1.toFixed(3)}, 0.3, 1)` };
}

interface Part {
  el: HTMLElement;
  from: Keyframe;
  to: Keyframe;
  timing?: { duration: number; easing: string };
}

/** Доиграть уход слоя, который React снимает. Звать из очистки ref на корневом
 *  узле: он в этот миг ещё в документе.
 *
 *  Состояние не ждёт движения: форма размонтирована, запись ушла, экран под
 *  слоем снова листается. Остаётся один узел — возвращаем его на прежнее место,
 *  глухим к касаниям и скрытым от диктора, и убираем, когда он уедет. Сам узел,
 *  а не копия: у копии пропали бы выбор в списках и кадр камеры, а фотографии
 *  могли бы мигнуть, пока декодируются заново. */
export function leave(root: HTMLElement, parts: Part[]) {
  // Системное «назад» анимирует сам Safari (см. ScreenEntrance в App.tsx): слой
  // уходит вместе с экраном, а не выезжает поверх прежнего.
  if (window.event?.type === 'popstate') return;
  const slot = document.createComment('');
  root.before(slot);
  const scrolled = [...root.querySelectorAll('*')]
    .map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }))
    .filter((s) => s.top || s.left);
  // Микрозадача — это после снятия узла, но до отрисовки кадра.
  queueMicrotask(() => {
    // Узел на месте — это StrictMode примеряет очистку при монтировании.
    if (root.isConnected) {
      slot.remove();
      return;
    }
    root.dataset.leaving = '';
    root.inert = true;
    root.ariaHidden = 'true';
    // Верхнее окно ищут по роли (Escape в Sheet.tsx) — уходящее уже не окно.
    for (const el of root.querySelectorAll('[role="dialog"]')) el.removeAttribute('role');
    slot.replaceWith(root);
    for (const s of scrolled) s.el.scrollTo({ top: s.top, left: s.left, behavior: 'instant' });
    // fill: иначе между концом движения и уборкой узла мелькнёт кадр на месте.
    const play = ({ el, from, to, timing }: Part) =>
      el.animate([from, to], { duration: MS, easing: EASE, ...timing, fill: 'forwards' });
    const calm = reducedMotion();
    // Гаснет там, где стоял: форма, закрытая не сразу, уже вернула панель наверх.
    if (calm) for (const p of parts) Object.assign(p.el.style, p.from);
    const running = calm ? [play({ el: root, from: { opacity: 1 }, to: { opacity: 0 } })] : parts.map(play);
    // Все, а не последнюю: брошенная панель уходит раньше, чем гаснет затемнение.
    void Promise.all(running.map((a) => a.finished)).then(() => root.remove());
  });
}

/** Пометка в состоянии ссылки, когда она ведёт не вглубь: стрелка «Назад» и
 *  вкладка нижней панели. */
export interface NavState {
  nav: 'back' | 'tab';
}

/** Новый экран встаёт на место: глубже — справа, назад — слева. Прежний просто
 *  сменяется: держать два длинных списка ради 200 мс старому телефону дорого.
 *
 *  Пока на el есть transform, всё прибитое внутри (position: fixed) считает края
 *  от него и ездит вместе с лентой. Поэтому «+» живёт в каркасе, а не в экране
 *  (Fab.tsx), и новому прибитому элементу место там же. */
export function enterScreen(el: HTMLElement, back: boolean) {
  if (reducedMotion()) return;
  for (const a of el.getAnimations()) a.cancel();
  el.animate(
    [
      { transform: `translateX(${back ? -SCREEN_SHIFT : SCREEN_SHIFT}px)`, opacity: 0 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: MS, easing: EASE },
  );
}
