import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../lib/i18n';
import { GFaTrashCan } from './glyphs';
import { HIT_SLOP_44_POSITIONED } from './hitSlop';
import { ICON } from './icons';

/** Снимок на весь экран.
 *
 *  Жил внутри семейного чата и был доступен только там. В задачах снимок был
 *  просто картинкой без обработчика: тап по нему уходил в строку и открывал
 *  форму задачи — рассмотреть фото было нельзя вовсе, хотя это ровно то, зачем
 *  его к задаче и прикрепляют («замерил, сфотографировал, потом посмотрю»).
 *
 *  Отличие от чатовой версии: снимков может быть несколько, поэтому между ними
 *  листают свайпом, а в углу видно, какой по счёту. В чате список всегда из
 *  одного — счётчик и свайп там просто не появляются.
 *
 *  onDelete — кнопка «Удалить фото» в углу. Нужна фото-панели «Задач»: там у
 *  снимка нет своей формы, где его можно убрать, кроме этого просмотра.
 */
export function PhotoViewer({
  photos,
  index = 0,
  onClose,
  onDelete,
}: {
  photos: string[];
  index?: number;
  onClose: () => void;
  onDelete?: (index: number) => void;
}) {
  const [i, setI] = useState(index);
  const [dx, setDx] = useState(0);
  const [from, setFrom] = useState<number | null>(null);
  // Тянули ли снимок мышью с последнего нажатия. Не по dx: после мыши приходит
  // ещё и click, а onUp к этому моменту сдвиг уже обнулил. Палец не считаем:
  // тап это или свайп, браузер решает сам и после свайпа click не шлёт.
  const dragged = useRef(false);

  // Открыт поверх всего — Escape закрывает: на маке приложение живёт в окне
  // браузера, и тянуться мышью к картинке ради закрытия неудобно.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault(); // шторка под снимком этот Escape уже не берёт
        onClose();
      }
      if (e.key === 'ArrowRight') setI((v) => Math.min(photos.length - 1, v + 1));
      if (e.key === 'ArrowLeft') setI((v) => Math.max(0, v - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, photos.length]);

  const many = photos.length > 1;
  const src = photos[Math.max(0, Math.min(photos.length - 1, i))];
  if (!src) return null;

  // Порог листания — четверть ширины. Меньше значит «дрогнула рука»: снимок
  // возвращается на место, а не перескакивает на соседний. Не больше 120px: на
  // широком окне четверть — это 360–480px мышью.
  const SWIPE = typeof window === 'undefined' ? 90 : Math.min(120, window.innerWidth / 4);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    setFrom(e.clientX);
    setDx(0);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (from == null) return;
    // Кнопку отпустили за краем окна: pointerup не пришёл, и снимок ехал бы за
    // курсором без нажатия. У касания и пера в контакте buttons = 1.
    if (e.buttons === 0) return onUp();
    const d = e.clientX - from;
    if (e.pointerType !== 'touch' && Math.abs(d) >= 8) dragged.current = true;
    if (many) setDx(d);
  };
  const onUp = () => {
    if (from == null) return;
    if (dx <= -SWIPE && i < photos.length - 1) setI(i + 1);
    else if (dx >= SWIPE && i > 0) setI(i - 1);
    setFrom(null);
    setDx(0);
  };

  // В body: строка задачи лежит в .card, а у карточки свой transform — fixed
  // внутри неё считался бы от карточки, а не от экрана.
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('Фото')}
      data-testid="photo-viewer"
      className="fixed inset-0 z-[80] flex touch-none select-none items-center justify-center bg-black/95 p-3"
      // Закрытие тапом по фону — как в чате. Свайп тапом не считается:
      // сдвинул палец, отпустил — снимок листается, а не закрывается.
      onClick={() => {
        if (dragged.current) dragged.current = false;
        else onClose();
      }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <img
        src={src}
        alt={t('Фото')}
        draggable={false}
        style={{ transform: dx ? `translateX(${dx}px)` : undefined }}
        className="max-h-full max-w-full rounded-xl object-contain"
      />
      {many && (
        <span className="pointer-events-none absolute top-[calc(env(safe-area-inset-top)+12px)] right-4 rounded-full bg-black/50 px-2.5 py-1 text-xs font-medium text-white">
          {i + 1} / {photos.length}
        </span>
      )}
      {onDelete && (
        <button
          type="button"
          aria-label={t('Удалить фото')}
          // Клик не должен дойти до фона — там он закрывает просмотр.
          onClick={(e) => {
            e.stopPropagation();
            onDelete(Math.max(0, Math.min(photos.length - 1, i)));
          }}
          className={`absolute top-[calc(env(safe-area-inset-top)+8px)] left-3 flex size-9 items-center justify-center rounded-full bg-black/50 text-white active:opacity-60 ${HIT_SLOP_44_POSITIONED}`}
        >
          <GFaTrashCan size={ICON.base} aria-hidden />
        </button>
      )}
    </div>,
    document.body,
  );
}
