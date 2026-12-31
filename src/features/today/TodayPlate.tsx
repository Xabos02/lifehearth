import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { GFaBell, GFaChevronRight, GFaCloudSun, GFaDumbbell, GFaPlus, GFaTrashCan } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { Sheet } from '../../components/ui/Sheet';
import { useToast } from '../../components/ui/toastContext';
import { db } from '../../db/db';
import { BlockDragging, setWeatherTab } from '../../hooks/useBlockOrder';
import { updateSettings, useSettings } from '../../hooks/useSettings';
import { t } from '../../lib/i18n';
import { SECTION_BY_ID } from '../../lib/sections';

// Плашки «Сегодня», которые можно убрать с экрана. Порядок — обычный
// порядок экрана: так же они идут в шторке возврата. «Женские дни» сюда не входят: у них свой
// выключатель в настройках раздела, и строка выключена по умолчанию.
// Знаки — Font Awesome, как везде в облике Abacus (§20): у энергии и привычек
// знак их раздела, у остальных — тот, что у них на экране.
const PLATES: Record<string, { label: string; icon: typeof GFaBell }> = {
  weather: { label: 'Погода', icon: GFaCloudSun },
  'quick-add': { label: 'Быстрое добавление', icon: GFaPlus },
  energy: { label: 'Энергия', icon: SECTION_BY_ID.get('energy')!.icon },
  sport: { label: 'Спорт', icon: GFaDumbbell },
  habits: { label: 'Привычки', icon: SECTION_BY_ID.get('habits')!.icon },
  reminders: { label: 'Напоминания', icon: GFaBell },
};

// Как удержание задачи (dragTuning.ts): один жест — одно время на экране, где
// задачи и плашки стоят рядом. То же удержание берёт весь блок для переноса
// (DragBlock вокруг плашки): повёл палец — меню уступает место переносу.
const LONG_PRESS_MS = 400;
const MOVE_CANCEL_PX = 8;

/** Убрать плашку с «Сегодня» — только с экрана: записи и раздел остаются. */
// Список читается из базы в момент записи, а не из отрисовки: «Вернуть» в
// тосте срабатывает позже, когда могли убрать и другую плашку.
async function setHidden(id: string, hide: boolean) {
  const cur = (await db.settings.get('app'))?.todayHidden ?? [];
  const rest = cur.filter((x) => x !== id);
  await updateSettings({ todayHidden: hide ? [...rest, id] : rest });
}

/**
 * Плашка экрана «Сегодня»: удержание (или правый клик) открывает меню с
 * «Удалить с «Сегодня»». Удалённая плашка не рисуется вовсе; вернуть её —
 * строкой внизу экрана (HiddenPlatesRow). Канва — «Сегодня — удаление и
 * возврат плашек» (06.12.2026, выбран А). Облик — по макетам Abacus (§20):
 * как меню сообщения в личном чате (экран 08), удержанная плашка остаётся над
 * затемнением с золотым кольцом, под ней узкое меню с одной строкой; возврат —
 * как «Заморожены» в привычках (экран 16): значок, название, золотое «Вернуть».
 *
 * Обёртка — div без своих отступов: поля у плашек свои (mb-5), и они
 * проходят сквозь неё, раскладка экрана не меняется.
 */
export function TodayPlate({
  id,
  tab = 'today',
  className,
  children,
}: {
  id: string;
  /** Вкладка, на которой плашка стоит, — для подписи в меню. */
  tab?: 'today' | 'tasks';
  className?: string;
  children: ReactNode;
}) {
  const hidden = useSettings().todayHidden ?? [];
  const toast = useToast();
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; y: number; timer?: ReturnType<typeof setTimeout>; fired: boolean }>({
    x: 0,
    y: 0,
    fired: false,
  });

  // Повёл палец — едет весь блок, меню уступает ему место и назад не всплывает.
  const dragging = useContext(BlockDragging);
  if (dragging && anchor) setAnchor(null);

  useEffect(() => () => clearTimeout(press.current.timer), []);
  useEffect(() => {
    if (!anchor) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setAnchor(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anchor]);

  if (hidden.includes(id)) return null;
  const name = t(PLATES[id].label);

  const open = () => {
    press.current.fired = true;
    // Кадром позже: блок вокруг на время удержания сжат (useHoldToReorder), и
    // замер в этот же миг поставил бы меню мимо плашки.
    requestAnimationFrame(() => {
      if (ref.current) setAnchor(ref.current.getBoundingClientRect());
    });
  };
  const cancel = () => clearTimeout(press.current.timer);
  // Шторка, открытая из плашки, лежит порталом в body, но её касания React
  // приносит и сюда: удержание в ней открывало бы меню плашки под ней. Поле
  // ввода удержание оставляет себе: там это выделение текста и «Вставить».
  const inPlate = (target: EventTarget) =>
    Boolean(ref.current?.contains(target as Element)) && !(target as Element).closest('input');

  const remove = async () => {
    setAnchor(null);
    await setHidden(id, true);
    toast(t('Плашка «{name}» удалена', { name }), {
      action: { label: t('Вернуть'), onClick: () => void setHidden(id, false) },
    });
  };

  // Меню встаёт под плашкой, а если снизу места нет — над ней.
  const below = anchor ? window.innerHeight - anchor.bottom > 140 : true;
  const pos = anchor ? (below ? { top: anchor.bottom + 16 } : { bottom: window.innerHeight - anchor.top + 16 }) : {};

  return (
    <div
      ref={ref}
      data-plate={id}
      className={`select-none [-webkit-touch-callout:none] ${className ?? ''}`}
      onPointerDown={(e) => {
        // Новое касание — уже не отпускание после удержания: то забирает блок
        // вокруг (захват указателя), и без сброса гасло бы первое нажатие в меню.
        press.current.fired = false;
        if (e.button !== 0 || anchor || !inPlate(e.target)) return;
        press.current = { x: e.clientX, y: e.clientY, fired: false };
        press.current.timer = setTimeout(open, LONG_PRESS_MS);
      }}
      onPointerMove={(e) => {
        const p = press.current;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > MOVE_CANCEL_PX) cancel();
      }}
      onPointerUp={cancel}
      // Повёл палец, а переносить нечего (поле быстрого ввода): касание забрала
      // прокрутка, и меню уходит вместе с ней — иначе висело бы мимо плашки.
      // Только само удержание (fired): обрыв касания в меню его не закрывает.
      onPointerCancel={() => {
        cancel();
        if (press.current.fired) setAnchor(null);
      }}
      onPointerLeave={cancel}
      // Отпускание после удержания — не тап: цифра сил не отмечается,
      // привычка не закрывается.
      onClickCapture={(e) => {
        if (!press.current.fired) return;
        press.current.fired = false;
        e.preventDefault();
        e.stopPropagation();
      }}
      // Правый клик мышью и системное удержание на Android приходят сюда.
      onContextMenu={(e) => {
        if (!inPlate(e.target)) return;
        e.preventDefault();
        cancel();
        if (!anchor) open();
        press.current.fired = false;
      }}
    >
      {/* Пока открыто меню, плашка стоит над затемнением с золотым кольцом (как
          сообщение в макете чата), и тапы в неё не проходят: цифра сил под
          пальцем не отмечается, пока решают, удалять ли. Отдельный слой, а не
          z-index самой обёртки: обёртка с z-index стала бы своим контекстом
          наложения, и затемнение внутри неё легло бы поверх плашки. */}
      <div
        className={`${className ? 'flex min-w-0 flex-1' : ''} ${
          // Свой фон: в светлой теме подпись плашки иначе ложится на серое
          // затемнение и теряет контраст.
          anchor ? 'pointer-events-none relative z-[61] rounded-2xl bg-lh-bg ring-1 ring-lh-accent/35 ring-offset-8 ring-offset-lh-bg' : ''
        }`}
      >
        {children}
      </div>
      {/* Затемнение — внутри обёртки, не порталом в body: корень приложения —
          fixed, это свой контекст наложения, и плашка с z-index из него над
          затемнением в body не поднимется. Здесь оба в одном контексте. */}
      {anchor && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={name}
            onClick={() => setAnchor(null)}
            className="fixed inset-0 z-[60] animate-fade-in bg-black/55 backdrop-blur-[2px]"
          >
            <button type="button" onClick={() => setAnchor(null)} autoFocus className="sr-only">
              {t('Закрыть')}
            </button>
            <div
              onClick={(e) => e.stopPropagation()}
              // меню ~260px по ширине подписи; у правого края меню не вылезает за экран.
              style={{ ...pos, left: Math.min(anchor!.left, window.innerWidth - 260 - 16) }}
              className="absolute w-max min-w-56 overflow-hidden rounded-2xl border border-lh-border bg-lh-surface-2 shadow-[var(--shadow-pop)]"
            >
              <button
                type="button"
                onClick={() => void remove()}
                className="flex h-12 w-full items-center justify-between gap-4 px-4 text-left text-base text-danger active:bg-lh-surface"
              >
                {tab === 'tasks' ? t('Удалить с «Задач»') : t('Удалить с «Сегодня»')}
                <GFaTrashCan size={ICON.inline} />
              </button>
            </div>
          </div>
      )}
    </div>
  );
}

/** Строка внизу «Сегодня»: что убрано и как вернуть. Нет убранных — нет строки.
 *
 *  Стоит в самом низу, в полосе под «+» (--fab-strip), слева от кнопки: место
 *  там и так пустует. Унесли «+» от правого края — кнопка может лечь на строку,
 *  и та остаётся над полосой, как всё остальное. */
export function HiddenPlatesRow() {
  const settings = useSettings();
  const hidden = (settings.todayHidden ?? []).filter((id) => id in PLATES);
  const [open, setOpen] = useState(false);
  if (hidden.length === 0) return null;
  const order = Object.keys(PLATES).filter((id) => hidden.includes(id));
  const names = order.map((id) => t(PLATES[id].label)).join(', ');
  // Решает место кнопки, а не то, двигали ли её: дрожь пальца на удержании тоже
  // пишет fabPosition. 272 — половина колонки, 92 — поле экрана и mr-18 строки.
  const plus = settings.fabPosition;
  const beside = !plus || plus.x >= Math.min(window.innerWidth, window.innerWidth / 2 + 272) - 92;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`flex items-center gap-1.5 px-1 text-left text-sm text-lh-text-secondary active:opacity-60 ${
          beside ? 'mr-18 mb-[calc(var(--fab-strip,0px)*-1)] min-h-[max(2.75rem,var(--fab-strip,0px))]' : 'mb-5 min-h-11'
        }`}
      >
        {t('Скрыто: {names}', { names })}
        <GFaChevronRight size={ICON.inline} className="shrink-0" />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={t('Плашки на «Сегодня»')}>
        <p className="mb-3 text-sm text-lh-text-secondary">
          {t('Удалённые плашки не стирают записи — их можно вернуть в любой момент.')}
        </p>
        <div className="card divide-y divide-lh-border">
          {order.map((id) => {
            const { label, icon: Icon } = PLATES[id];
            return (
              <div key={id} className="flex items-center gap-3 py-1.5 pr-2 pl-4">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl tile-lh text-lh-text-secondary">
                  <Icon size={ICON.inline} />
                </span>
                <span className="flex-1 text-base">{t(label)}</span>
                <button
                  type="button"
                  onClick={() => {
                    if (hidden.length === 1) setOpen(false);
                    void setHidden(id, false);
                    // Убирали в «Задачах» — возвращают сюда: строка обещает «Сегодня».
                    if (id === 'weather') void setWeatherTab('today');
                  }}
                  aria-label={t('Показать «{name}» на «Сегодня»', { name: t(label) })}
                  className="min-h-11 px-3 text-sm text-lh-accent active:opacity-60"
                >
                  {t('Вернуть')}
                </button>
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-lh-text-secondary">{t('Удалить ещё одну — удержите её на экране.')}</p>
      </Sheet>
    </>
  );
}
