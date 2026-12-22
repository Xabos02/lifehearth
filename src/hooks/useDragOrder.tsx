import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { autoScrollStep } from '../features/tasks/autoScroll';
import {
  DRAG_START_THRESHOLD,
  DROP_HYSTERESIS,
  getScrollParent,
  lockPageScroll,
  placeGhost,
} from '../features/tasks/dragTuning';
import { buzz } from '../lib/feedback';
import type { SectionId } from '../lib/sections';

/** Насколько плашка поднята над нижней панелью, когда палец на вкладке, px. */
const GHOST_OVER_TAB = 28;

export type DragAt = { x: number; y: number; pointerId: number };

/** Перенос строк и блоков одной колонкой: линия «встанет сюда» поверх строк, у
 *  пальца — плашка с названием, у краёв лента докручивается (PROTOCOL §6.3).
 *
 *  Вынесено из HomePage перемещением: тем же жестом двигаются разделы на «Ещё»
 *  и блоки «Сегодня». Удержание сюда не входит — его ведёт useHoldToReorder и
 *  зовёт `start` в миг захвата. */
export function useDragOrder<T extends string>({
  rowEl,
  label,
  onDrop,
  onTab,
  slop = DRAG_START_THRESHOLD,
}: {
  rowEl: (id: T) => HTMLElement | null;
  label: (id: T) => string;
  /** Отпустили: `gap` — перед какой из `rows` встать (rows.length — в конец). */
  onDrop: (id: T, gap: number, rows: T[]) => void;
  /** Отпустили над вкладкой нижней панели, названной в `start`. */
  onTab?: (id: T) => void;
  /** Сдвиг от места захвата, с которого перенос пошёл, px. */
  slop?: number;
}) {
  const [drag, setDrag] = useState<{ id: T; rows: T[]; insert: number | null; moved: boolean } | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const ptr = useRef({ x: 0, y: 0 });
  // Где плашка: у пальца, а над вкладкой — выше него. Отдельно от пальца, потому
  // что при перерисовке её ставит ref-функция, и без этого подъём терялся.
  const ghostAt = useRef({ x: 0, y: 0 });
  // Снять идущий жест: слушатели окна, цикл кадров, запрет прокрутки. Зовётся
  // и при уходе с экрана посреди жеста.
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  /** `rows` — что на экране в миг захвата, по порядку; `tab` — вкладка нижней
   *  панели, которая примет этот блок. */
  const start = (id: T, at: DragAt, rows: T[], tab?: SectionId | null) => {
    if (stop.current) return; // один жест за раз: второй палец не ведёт свой
    buzz(); // «взял» — только Android (PROTOCOL §6.4)
    ptr.current = ghostAt.current = { x: at.x, y: at.y };
    let insert: number | null = null;
    let moved = false;
    let shown = false; // «палец пошёл» уже на экране
    let raf = 0;
    const tabEl = tab ? document.querySelector<HTMLElement>(`[data-tab="${tab}"]`) : null;
    let overTab = false;
    let overBar = false;
    const scroller = getScrollParent(rowEl(id));
    // Сколько строк серединой выше пальца = перед какой встанет. Люфт у
    // середины (DROP_HYSTERESIS): дрожь пальца на границе не перекидывает линию.
    const indexAt = (y: number) => {
      let idx = 0;
      rows.forEach((rowId, i) => {
        const el = rowEl(rowId);
        if (!el) return;
        const r = el.getBoundingClientRect();
        const lag = insert == null ? 0 : i < insert ? -DROP_HYSTERESIS : DROP_HYSTERESIS;
        if (y > r.top + r.height / 2 + lag) idx++;
      });
      return idx;
    };
    // Над вкладкой, которая примет блок: подсветка — на ней, линии «встанет
    // сюда» нет, а плашка поднята над панелью, чтобы не закрывать подпись.
    const aimTab = () => {
      const r = tabEl?.getBoundingClientRect();
      const { x, y } = ptr.current;
      // Панель вне своей вкладки — промах, а не «поставь в самый низ»: линии и
      // докрутки там нет, отпустил — блок остался где стоял.
      overBar = r != null && y >= r.top;
      overTab = overBar && x >= r!.left && x <= r!.right;
      tabEl?.toggleAttribute('data-drop', overTab);
      ghostAt.current = { x, y: overTab ? r!.top - GHOST_OVER_TAB : y };
      placeGhost(ghostRef.current, x, ghostAt.current.y);
    };
    const aim = () => {
      const idx = overBar ? null : indexAt(ptr.current.y);
      if (idx === insert && shown) return;
      insert = idx;
      shown = true;
      setDrag({ id, rows, insert: idx, moved: true });
    };
    // Лента выше экрана: у краёв докручивается сама — прокрутка пальцем на
    // время жеста заблокирована. Верх зоны — под липкой шапкой экрана.
    const tick = () => {
      if (moved && scroller && !overBar) {
        const r = scroller.getBoundingClientRect();
        const header = document.querySelector('header');
        const step = autoScrollStep(ptr.current.y, Math.max(r.top, header?.getBoundingClientRect().bottom ?? r.top), r.bottom);
        if (step) {
          scroller.scrollTop += step;
          aim();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== at.pointerId) return;
      e.preventDefault();
      ptr.current = { x: e.clientX, y: e.clientY };
      aimTab();
      if (!moved && Math.hypot(e.clientX - at.x, e.clientY - at.y) < slop) return;
      moved = true;
      aim();
    };
    let unlock = () => {};
    const end = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      unlock();
      tabEl?.removeAttribute('data-drop');
      stop.current = null;
      setDrag(null);
    };
    const finish = (e: PointerEvent) => {
      if (e.pointerId !== at.pointerId) return;
      end();
      if (overTab) onTab?.(id);
      else if (insert != null) onDrop(id, insert, rows); // удержание без движения — ничего
    };
    // Системный обрыв жеста (звонок, шторка уведомлений) — не «отпустил
    // здесь»: переноса нет.
    const cancel = (e: PointerEvent) => {
      if (e.pointerId === at.pointerId) end();
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    unlock = lockPageScroll();
    stop.current = end;
    setDrag({ id, rows, insert: null, moved: false });
    raf = requestAnimationFrame(tick);
  };

  /** Линия «встанет сюда» — у верхнего или нижнего края этой строки. */
  const lineAt = (id: T): 'top' | 'bottom' | null => {
    if (drag?.insert == null) return null;
    const i = drag.rows.indexOf(id);
    if (i === -1) return null;
    return drag.insert === i ? 'top' : drag.insert === drag.rows.length && i === drag.rows.length - 1 ? 'bottom' : null;
  };

  // Плашка у пальца — в body: у экрана при переходах бывает свой transform, и
  // fixed внутри него считался бы не от окна.
  const ghost = (testId: string): ReactNode =>
    drag &&
    createPortal(
      <div
        ref={(el) => {
          ghostRef.current = el;
          placeGhost(el, ghostAt.current.x, ghostAt.current.y);
        }}
        className="pointer-events-none fixed top-0 left-0 z-[70] will-change-transform"
        data-testid={testId}
      >
        <div className="max-w-[78vw] -translate-y-1/2 translate-x-3 truncate rounded-xl border border-lh-accent bg-lh-surface-2 px-3 py-2 text-sm font-semibold opacity-95 shadow-lg shadow-black/30">
          {label(drag.id)}
        </div>
      </div>,
      document.body,
    );

  return { drag, start, lineAt, ghost };
}
