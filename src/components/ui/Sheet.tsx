import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { GFaXmark } from '../../components/ui/glyphs';
import { t } from '../../lib/i18n';
import { useKeyboardInset } from '../../hooks/useKeyboardInset';
import { isTouch } from '../../lib/platform';
import { exitTiming, leave } from '../../lib/ui/motion';
import { holdForSheet } from '../../lib/updateReload';
import { confirmAction } from './confirmStore';
import { HIT_SLOP_44 } from './hitSlop';
import { UnsavedContext } from './unsaved';
import { ICON } from '../../components/ui/icons';

interface Props {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** Имя окна для скринридера, когда видимого заголовка нет. */
  label?: string;
  /** Строка под заголовком — откуда форма: «Новая тренировка по шаблону»
   *  (канва design/template-title, А). */
  subtitle?: string;
  /** Своё содержимое шапки вместо заголовка — крошки формы задачи (макет
   *  Abacus 03). Заголовок h2 тогда ставит сама форма. */
  header?: ReactNode;
  /** Подвал, прибитый к низу панели: кнопки формы видны при любой прокрутке
   *  (макет Abacus 03). Отступ под home-индикатор берёт он, а не панель. */
  footer?: ReactNode;
  /** Откуда выезжает панель. 'left' — боковая шторка во всю высоту
   *  (папки «Заметок», решение Влада 07.12.2026): закрывается смахиванием
   *  влево, ручки нет. По умолчанию — снизу. */
  side?: 'bottom' | 'left';
  /** В форме есть несохранённое — перед закрытием рукой спросить. Формы
   *  внутри шторки сообщают о нём сами, через useUnsaved (unsaved.ts). */
  dirty?: boolean;
  children: ReactNode;
}

/** Протянул дальше этого порога (px) — закрываем. */
const CLOSE_DISTANCE = 100;
/** Быстрый флик вниз (px/мс) — закрываем независимо от расстояния. */
const FLICK_VELOCITY = 0.55;
/** Первые пиксели вниз ещё не жест. Палец на шапке — тап по заголовку,
 *  промах мимо крестика — всегда чуть смещается, и без порога панель
 *  вздрагивала под каждым касанием. Когда порог пройден, панель начинает
 *  движение с нуля, а не прыгает сразу на 12px. */
const DRAG_START = 12;
/** Палец ушёл вбок дальше этого раньше, чем вниз, — это не снятие шторки:
 *  жест отпускаем совсем, панель не двигается и не закрывается. */
const DRAG_X_ABORT = 10;

/** Сколько открытых шторок сейчас держат прокрутку приложения. Запрет
 *  ставит первая, снимает последняя. Раньше каждая запоминала прежнее
 *  значение и возвращала его сама: шторка поверх шторки запоминала уже
 *  выставленный запрет, и когда обе уходили разом (системное «Назад», тап
 *  по пушу), внешняя возвращала прокрутку, а внутренняя следом — запрет.
 *  Лента после этого не листалась ни на одном экране до перезапуска. */
let scrollLocks = 0;

/** Bottom sheet — стандартный контейнер быстрых форм создания/редактирования.
 *  Закрывается свайпом вниз по «ручке»/шапке. */
export function Sheet({ open, onClose, title, label = title, subtitle, header, footer, side = 'bottom', dirty, children }: Props) {
  const left = side === 'left';
  // Жест считаем по одной оси: «вдоль» — в сторону закрытия (вниз у нижней,
  // влево у боковой), «поперёк» — другая ось, по ней жест отпускается.
  const along = (e: PointerEvent<HTMLDivElement>) => (left ? -e.clientX : e.clientY);
  const across = (e: PointerEvent<HTMLDivElement>) => (left ? e.clientY : e.clientX);
  const panelRef = useRef<HTMLDivElement>(null);
  const unsaved = useRef(false);
  // Клавиатура накрывала нижнюю часть панели: она прибита к низу
  // layout-вьюпорта, а клавиатура живёт поверх него. Под ней оказывались
  // последние поля и ряд кнопок — «Сохранить» нажать было нельзя, и
  // доскроллить к ней тоже: низ самой панели уже под клавиатурой.
  const keyboardInset = useKeyboardInset();
  // Тап, который убрал клавиатуру, не должен ещё и закрыть шторку: click
  // приходит следом за pointerdown, и без этого флага одно касание делало бы
  // и то, и другое.
  const swallowClick = useRef(false);
  // Текущее смещение панели за пальцем; null — drag не активен (нет transform).
  const [dragY, setDragY] = useState<number | null>(null);
  // Сведения о текущем жесте для расчёта скорости и delta; вне state, чтобы не дёргать рендер.
  // active — порог DRAG_START пройден и панель уже идёт за пальцем.
  const gesture = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastY: number;
    lastT: number;
    velocity: number;
    active: boolean;
  } | null>(null);
  // С какой скоростью палец отпустил панель — с ней она и уедет. Со временем:
  // форма могла спросить «Закрыть без сохранения?», и к ответу бросок остыл.
  const flick = useRef({ velocity: 0, at: -Infinity });

  // Закрытая шторка снимается сразу, а уходит — её узел сам по себе (motion.ts).
  // Очисткой ref, а не эффектом: она срабатывает, пока панель ещё в документе и
  // стоит там, где её отпустили, — и по open, и когда снимают саму форму.
  const leaveRef = useCallback(
    (root: HTMLDivElement) => () => {
      const [shade, panel] = root.children as unknown as HTMLElement[];
      const now = new DOMMatrixReadOnly(getComputedStyle(panel).transform);
      const axis = left ? 'X' : 'Y';
      const from = left ? now.m41 : now.m42;
      const to = left ? -panel.offsetWidth : panel.offsetHeight;
      const { velocity, at } = flick.current;
      const thrown = performance.now() - at < 100;
      leave(root, [
        { el: shade, from: { opacity: getComputedStyle(shade).opacity }, to: { opacity: 0 } },
        {
          el: panel,
          from: { transform: `translate${axis}(${from}px)` },
          to: { transform: `translate${axis}(${to}px)` },
          timing: thrown ? exitTiming(Math.abs(to - from), velocity) : undefined,
        },
      ]);
    },
    [left],
  );

  // Клавиатура поднимает панель и на свою высоту срезает её снизу: поле в
  // фокусе, стоявшее у нижнего края длинной формы, оказывалось под краем —
  // печатаешь и не видишь. Докручиваем панель к нему.
  useEffect(() => {
    if (keyboardInset <= 0) return;
    const el = document.activeElement;
    if (el instanceof HTMLElement && panelRef.current?.contains(el)) el.scrollIntoView({ block: 'nearest' });
  }, [keyboardInset]);

  // При открытии сбрасываем прокрутку шита наверх — формы открываются с верха,
  // а не «доскроленными» вниз (баг iOS с автофокусом/восстановлением скролла).
  useEffect(() => {
    if (open) {
      gesture.current = null;
      panelRef.current?.scrollTo({ top: 0 });
    }
  }, [open]);

  // Новая версия приложения ждёт, пока форму закроют: перезагрузка стёрла бы
  // набранное. Держит любая шторка — своё «есть что терять» у форм разное.
  useEffect(() => (open ? holdForSheet() : undefined), [open]);

  // Пока форма открыта, страница под ней не прокручивается вовсе.
  //
  // overscroll-contain на самой панели останавливает перетекание прокрутки,
  // но остаются пути мимо неё: палец на затемнении, инерция, колесо мыши над
  // краем. Замораживаем прокручиваемый контейнер приложения и возвращаем ему
  // ровно ту позицию, на которой человек остановился, — иначе форма
  // закрывается, а список оказывается не там, где был.
  useEffect(() => {
    if (!open) return;
    const scroller = document.querySelector<HTMLElement>('[data-app-scroll]');
    if (!scroller) return;
    const at = scroller.scrollTop;
    // Своего overflowY в разметке у контейнера нет — снятый запрет это ''.
    if (scrollLocks++ === 0) scroller.style.overflowY = 'hidden';
    return () => {
      if (--scrollLocks === 0) scroller.style.overflowY = '';
      scroller.scrollTop = at;
    };
  }, [open]);

  // Escape — как крестик: на маке приложение живёт в окне браузера. Берёт его
  // только верхнее окно; preventDefault говорит остальным, что он уже занят.
  // Без списка зависимостей: requestClose должен видеть свежие dirty и onClose.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if ([...document.querySelectorAll('[role="dialog"]')].at(-1) !== panelRef.current) return;
      e.preventDefault();
      void requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!open) return null;

  // Крестик, свайп, Escape и тап мимо — все пути закрытия рукой. Набранное в форме
  // раньше пропадало молча: спрашивали только «Задачи» и тренировки.
  async function requestClose() {
    if (
      (dirty || unsaved.current) &&
      !(await confirmAction({ title: t('Закрыть без сохранения?'), confirmLabel: t('Закрыть без сохранения') }))
    )
      return;
    onClose();
  }

  function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
    // Жест начинаем только когда контент прокручен к самому верху,
    // иначе свайп вниз — это обычная прокрутка. Боковую смахивают вбок —
    // прокрутка ей не помеха.
    if (!left && (panelRef.current?.scrollTop ?? 0) > 0) return;
    // Второй палец посреди смахивания жест не перехватывает: первый остался бы
    // без жеста, а панель — сдвинутой.
    if (gesture.current?.active) return;
    gesture.current = {
      pointerId: e.pointerId,
      startX: across(e),
      startY: along(e),
      lastY: along(e),
      lastT: e.timeStamp,
      velocity: 0,
      active: false,
    };
    // Боковую тянут за всю панель, а не за шапку: захват с первого касания
    // увёл бы pointerup со строки — тап по папке перестал бы быть кликом.
    // Ей — захват, только когда панель уже пошла за пальцем (ниже).
    if (!left) e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointerId) return;
    // Кнопку мыши отпустили мимо панели — на затемнении: pointerup ушёл туда, а
    // жест остался. Наведение тоже шлёт pointermove, и панель потом ехала бы за
    // курсором без нажатия (ревью 07.12.2026). У касания и пера в контакте
    // buttons = 1.
    if (e.buttons === 0) {
      gesture.current = null;
      setDragY(null);
      return;
    }
    // Жест забрала строка внутри панели (удержание папки — перестановка): палец
    // теперь двигает её, а не шторку. Признак — touch-action: none, который
    // useHoldToReorder ставит строке, когда удержание сработало. Не
    // hasPointerCapture: касание неявно захватывает кнопку под пальцем с
    // первого же pointerdown, и смахивание по строке папки не закрывало шторку.
    for (let n = e.target as HTMLElement | null; n && n !== e.currentTarget; n = n.parentElement) {
      if (n.style.touchAction === 'none') {
        gesture.current = null;
        return;
      }
    }
    // Скорость считаем и до порога: быстрый флик проходит 12px за один-два
    // кадра, и без этого отпускание сразу после порога видело бы нулевую.
    const y = along(e);
    const dt = e.timeStamp - g.lastT;
    if (dt > 0) g.velocity = (y - g.lastY) / dt;
    g.lastY = y;
    g.lastT = e.timeStamp;
    if (!g.active) {
      const dx = Math.abs(across(e) - g.startX);
      if (dx > DRAG_X_ABORT && dx > y - g.startY) {
        gesture.current = null;
        return;
      }
      if (y - g.startY < DRAG_START) return;
      g.active = true;
      g.startY += DRAG_START;
      // Захват — с этого момента: pointerup придёт панели, и клик уйдёт ей же,
      // а не строке, на которой начали смахивать.
      if (left) e.currentTarget.setPointerCapture(e.pointerId);
    }
    const dy = y - g.startY;
    // Тянем только вниз; вверх не уводим (резинка только в одну сторону).
    setDragY(dy > 0 ? dy : 0);
  }

  function handlePointerUp(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (g && e.pointerId !== g.pointerId) return;
    gesture.current = null;
    // Порог не пройден — панель не двигалась, и закрывать её нечем.
    if (!g || !g.active) return;
    const travelled = g.lastY - g.startY;
    if (travelled > CLOSE_DISTANCE || g.velocity > FLICK_VELOCITY) {
      // Сброс смещения делаем здесь, а не в эффекте открытия: иначе панель
      // при следующем открытии осталась бы сдвинутой на величину свайпа.
      setDragY(null);
      // Палец постоял перед отпусканием — броска не было.
      flick.current = { velocity: e.timeStamp - g.lastT < 60 ? g.velocity : 0, at: performance.now() };
      void requestClose();
    } else {
      // Пружинит обратно: transition включается только на отпускании.
      setDragY(null);
    }
  }

  const dragging = dragY !== null;
  const swipe = {
    onPointerDown: handlePointerDown,
    onPointerMove: handlePointerMove,
    onPointerUp: handlePointerUp,
    onPointerCancel: handlePointerUp,
  };

  return createPortal(
    <div ref={leaveRef} className="fixed inset-0 z-50">
      <div
        // touch-none: перетаскивание по затемнению — это не прокрутка. Без
        // него палец на подложке двигал страницу под шторкой.
        className="absolute inset-0 animate-fade-in touch-none bg-black/60"
        // Решение принимаем на pointerdown, а не на click: браузер снимает
        // фокус с поля сам, ещё до клика, и к обработчику click проверять уже
        // нечего — активным элементом будет body.
        onPointerDown={(e) => {
          // Тап мимо панели, когда человек печатает, — это «убери клавиатуру»,
          // а не «выбрось форму». Раньше он закрывал шторку, и заполненная
          // задача с чек-листом и фотографиями исчезала от одного промаха.
          // Снимаем фокус сами; закрывает уже следующий тап.
          const active = document.activeElement as HTMLElement | null;
          const typing =
            active &&
            panelRef.current?.contains(active) &&
            (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
          if (!typing || (keyboardInset === 0 && !isTouch)) return;
          e.preventDefault(); // фокус не отдаём браузеру — снимаем сами
          active.blur();
          swallowClick.current = true;
        }}
        onClick={() => {
          if (swallowClick.current) {
            swallowClick.current = false;
            return;
          }
          void requestClose();
        }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        // Боковую шторку смахивают влево с любого места панели — так ведут себя
        // боковые меню везде; узкую шапку палец не ищет. touch-pan-y (ниже):
        // вертикаль браузер отдаёт прокрутке, горизонталь приходит жесту.
        {...(left ? swipe : {})}
        // Панель въезжает четверть секунды и принимала касания уже в пути:
        // второй тап двойного касания по кнопке, открывшей шторку, попадал в её
        // содержимое — убирал вид из формы тренировки, раскрывал строку. Пока
        // идёт въезд, клики по содержимому гасим. «Идёт» — по самой анимации,
        // а не по таймеру от открытия: под нагрузкой она стартует до 170 мс позже
        // открытия, и прежние 400 мс снимали защиту, пока панель ещё ехала.
        // «Уменьшение движения» сводит въезд к 0.01 мс — клики проходят сразу.
        // Гасим только клики по содержимому панели: затемнение ведёт свой счёт
        // касаний («первый тап убирает клавиатуру, второй закрывает»).
        onClickCapture={(e) => {
          const entering = e.currentTarget
            .getAnimations()
            .some((a) => ['sheet-up', 'drawer-in'].includes((a as CSSAnimation).animationName));
          if (!entering) return;
          e.stopPropagation();
          e.preventDefault();
        }}
        // overscroll-none, а не contain: оба не дают прокрутке перетечь на
        // страницу ПОД панелью, но contain оставлял пружину внутри неё —
        // долистал форму до конца, потянул дальше, и края окна отъезжали.
        // overflow-x-hidden: панель листается только вверх-вниз. Стоило
        // чему-то внутри оказаться шире (поле даты в iOS держит свою
        // минимальную ширину), и вся форма уезжала пальцем вбок. Владелец
        // (20.09): «это окно должно быть мёртвым и никуда не двигаться
        // вправо-влево, не плавать».
        className={`absolute overflow-y-auto overflow-x-hidden overscroll-none border-lh-border-strong bg-lh-surface shadow-[var(--shadow-pop)] ${
          left
            ? 'inset-y-0 left-0 w-[85%] max-w-xs touch-pan-y animate-drawer-in rounded-r-3xl border-r'
            : 'inset-x-0 bottom-0 mx-auto max-h-[88dvh] w-full max-w-lg animate-sheet-up rounded-t-3xl border-t'
        } ${footer ? '' : 'pb-[calc(env(safe-area-inset-bottom)+16px)]'}`}
        style={{
          // Под липким подвалом поле в фокусе не должно прятаться: докрутка к
          // нему (клавиатура, фокус) учитывает высоту подвала — 81px плюс
          // home-индикатор, с запасом.
          scrollPaddingBottom: footer ? 'calc(env(safe-area-inset-bottom) + 96px)' : undefined,
          // Панель поднимается ровно на высоту клавиатуры, а её потолок на ту
          // же величину опускается — иначе поднятая панель упёрлась бы в
          // верхний край экрана и нижние поля всё равно остались бы за кадром.
          transform: left
            ? `translateX(${dragging ? -dragY : 0}px)`
            : dragging
              ? `translateY(${dragY - keyboardInset}px)`
              : `translateY(-${keyboardInset}px)`,
          // Пустой transform держит панель на месте и даёт пружину обратно
          // после drag, не перезапуская keyframe-анимацию входа.
          transition: dragging ? 'none' : 'transform 0.2s ease-out',
          maxHeight: !left && keyboardInset > 0 ? `calc(88dvh - ${keyboardInset}px)` : undefined,
        }}
      >
        {/* z-30, как у шапки экрана: панель с transform — свой контекст
            наложения, и при равных z выше рисуется то, что позже в DOM.
            На z-10 крестик очистки поля (тоже z-10) при прокрутке
            проступал поверх заголовка и забирал нажатия по шапке.
            Просмотр фото внутри шторки (z-[70]) остаётся над ней. */}
        <div
          {...(left ? {} : swipe)}
          // Боковой шторке отступ под чёлку даёт шапка, а не панель: липкая
          // шапка прилипает к краю панели и уехала бы под вырез.
          className={`sticky top-0 z-30 cursor-grab touch-none bg-lh-surface px-4 pb-2 active:cursor-grabbing ${
            left ? 'pt-[calc(env(safe-area-inset-top)+12px)]' : 'pt-2.5'
          }`}
        >
          {!left && <div className="mx-auto mb-2.5 h-1 w-9 rounded-full bg-lh-text-secondary/75" />}
          <div className="flex items-center justify-between gap-3">
            {/* Без заголовка (меню «⋯» заметок) — без пустого h2: читалка
                объявляла бы безымянный заголовок. ml-auto держит крестик справа. */}
            {header ?? (title && (
              // Заголовок бывает пользовательским (имя шаблона, привычки, цели):
              // слово без пробелов рвётся, а не выталкивает крестик за край.
              <div className="min-w-0">
                <h2 className="text-lg font-semibold text-lh-text-primary wrap-anywhere">{title}</h2>
                {subtitle && <p className="text-sm text-lh-text-secondary">{subtitle}</p>}
              </div>
            ))}
            {/* Крестик остаётся мелким (30px): визуально он служебный и
                раздувать его незачем. А вот зону касания псевдоэлемент
                добирает до 44×44 — палец мимо служебной кнопки промахивается
                ровно так же, как мимо главной. Ограничение hitSlop про 11px
                между соседями соблюдено: рядом с крестиком ничего нет. */}
            <button
              onClick={() => void requestClose()}
              onPointerDown={(e) => e.stopPropagation()}
              aria-label={t('Закрыть')}
              className={`ml-auto rounded-full bg-lh-surface-2 p-2 text-lh-text-secondary transition-transform active:scale-90 ${HIT_SLOP_44}`}
            >
              <GFaXmark size={ICON.inline} />
            </button>
          </div>
        </div>
        <div className="px-4 pt-1">
          <UnsavedContext.Provider value={unsaved}>{children}</UnsavedContext.Provider>
        </div>
        {footer && (
          <div className="sticky bottom-0 z-30 border-t border-lh-border bg-lh-surface px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+16px)]">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
