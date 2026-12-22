import { useRef, type ReactNode } from 'react';
import { useHoldToReorder } from '../../features/tasks/useHoldToReorder';
import { BlockDragging } from '../../hooks/useBlockOrder';
import type { DragAt } from '../../hooks/useDragOrder';

/** Касание не про блок: в поле удержание — это выделение текста и «Вставить», а
 *  поле быстрого ввода целиком не переносят, у него только меню «Удалить»,
 *  неспешный тап по «Скопировать» у задачи — копия (как и в TaskItem), открытое
 *  меню плашки — своё окно, а шторки из блока лежат порталом в body, но их
 *  события React всё равно приносит сюда. */
const notBlock = (block: Element | null, target: EventTarget) =>
  !block?.contains(target as Element) ||
  (target as Element).closest('input, textarea, select, [contenteditable], [data-plate="quick-add"], [data-copy-task], [role="dialog"]') !== null;

/** Блок экрана, который переставляют удержанием: взяли — ведёт useDragOrder.
 *
 *  Обёртка без своих отступов: поля у блоков свои и проходят сквозь неё,
 *  раскладка экрана не меняется. Блок, который ничего не рисует, даёт обёртку
 *  нулевой высоты — в перенос она не попадает. */
export function DragBlock({
  id,
  onGrab,
  dimmed,
  line,
  children,
}: {
  id: string;
  /** `target` — за что взяли: у блока бывает меню только на части. */
  onGrab: (at: DragAt, target: Element) => void;
  /** Блок у пальца — на старом месте гаснет. */
  dimmed: boolean;
  line: 'top' | 'bottom' | null;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const at = useRef({ x: 0, y: 0 });
  const target = useRef<Element | null>(null);
  const { headerProps } = useHoldToReorder<HTMLDivElement>(({ pointerId }) => {
    held.current = true;
    // Сжатие снимаем сразу, без 120 мс возврата: меню плашки внутри — fixed, а
    // под преобразованным предком оно встало бы не по экрану.
    const handle = root.current?.firstElementChild as HTMLElement | null | undefined;
    if (handle) handle.style.transition = 'none';
    // Где палец сейчас, а не где коснулся: за удержание он вправе сползти.
    onGrab({ ...at.current, pointerId }, target.current!);
  });

  return (
    <div
      ref={root}
      data-block={id}
      className="relative select-none [-webkit-touch-callout:none]"
      // Отпускание после удержания — не тап по тому, что под пальцем.
      onClickCapture={(e) => {
        if (!held.current) return;
        held.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
      // Ссылку («Женские дни») браузер иначе поднимает сам и обрывает жест.
      onDragStart={(e) => e.preventDefault()}
      // Долгое нажатие на Android иначе открывает меню ссылки поверх переноса.
      onContextMenu={(e) => {
        if (!notBlock(root.current, e.target)) e.preventDefault();
      }}
    >
      {/* Гаснет содержимое, а не обёртка: линия на ней остаётся яркой. */}
      <div
        {...headerProps}
        className={dimmed ? 'opacity-40' : undefined}
        onPointerDown={(e) => {
          held.current = false;
          if (notBlock(root.current, e.target)) return;
          at.current = { x: e.clientX, y: e.clientY };
          target.current = e.target as Element;
          headerProps.onPointerDown(e);
          // Сжатие «держу» — не с первого мгновения и не больше 16px на высокий
          // блок: здесь в него попадают и обычные нажатия, и начало прокрутки, и
          // список задач дёргался бы от каждого касания.
          const handle = e.currentTarget;
          if (e.button !== 0 || e.ctrlKey) return;
          handle.style.transition = 'transform 250ms ease-out 150ms';
          handle.style.transform = `scale(${Math.max(0.97, 1 - 16 / handle.offsetHeight)})`;
        }}
        onPointerMove={(e) => {
          at.current = { x: e.clientX, y: e.clientY };
          headerProps.onPointerMove(e);
        }}
      >
        <BlockDragging value={dimmed}>{children}</BlockDragging>
      </div>
      {/* Поверх промежутка и без своей высоты: блоки под пальцем стоят (§6.3). */}
      {line && (
        <span
          aria-hidden
          data-testid="block-drop-line"
          className={`pointer-events-none absolute inset-x-0 z-[1] h-1 rounded-full bg-lh-accent ${line === 'top' ? '-top-3' : '-bottom-3'}`}
        />
      )}
    </div>
  );
}
