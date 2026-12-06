import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { GFaChevronRight, GFaTrashCan } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { Sheet } from '../../components/ui/Sheet';
import { useToast } from '../../components/ui/toastContext';
import { db } from '../../db/db';
import { updateSettings, useSettings } from '../../hooks/useSettings';
import { t } from '../../lib/i18n';

// Плашки «Сегодня», которые можно убрать с экрана. Порядок — как на экране:
// так же они идут в шторке возврата. «Женские дни» сюда не входят: у них свой
// выключатель в настройках раздела, и строка выключена по умолчанию.
const PLATES: Record<string, string> = {
  weather: 'Погода',
  energy: 'Энергия',
  sport: 'Спорт',
  habits: 'Привычки',
  reminders: 'Напоминания',
};

// Как удержание задачи (dragTuning.ts): один жест — одно время на экране, где
// задачи и плашки стоят рядом.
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
 * возврат плашек» (06.12.2026, выбран А), меню — в облике Abacus, как меню
 * сообщения в чате семьи (§20).
 *
 * Обёртка — div без своих отступов: поля у плашек свои (mb-5), и они
 * проходят сквозь неё, раскладка экрана не меняется.
 */
export function TodayPlate({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  const hidden = useSettings().todayHidden ?? [];
  const toast = useToast();
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; y: number; timer?: ReturnType<typeof setTimeout>; fired: boolean }>({
    x: 0,
    y: 0,
    fired: false,
  });

  useEffect(() => () => clearTimeout(press.current.timer), []);
  useEffect(() => {
    if (!anchor) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setAnchor(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anchor]);

  if (hidden.includes(id)) return null;
  const name = t(PLATES[id]);

  const open = () => {
    press.current.fired = true;
    if (ref.current) setAnchor(ref.current.getBoundingClientRect());
  };
  const cancel = () => clearTimeout(press.current.timer);

  const remove = async () => {
    setAnchor(null);
    await setHidden(id, true);
    toast(t('Плашка «{name}» удалена', { name }), {
      action: { label: t('Вернуть'), onClick: () => void setHidden(id, false) },
    });
  };

  // Меню встаёт под плашкой, а если снизу места нет — над ней.
  const below = anchor ? window.innerHeight - anchor.bottom > 140 : true;
  const pos = anchor ? (below ? { top: anchor.bottom + 8 } : { bottom: window.innerHeight - anchor.top + 8 }) : {};

  return (
    <div
      ref={ref}
      className={`select-none [-webkit-touch-callout:none] ${className ?? ''}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        press.current = { x: e.clientX, y: e.clientY, fired: false };
        press.current.timer = setTimeout(open, LONG_PRESS_MS);
      }}
      onPointerMove={(e) => {
        const p = press.current;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > MOVE_CANCEL_PX) cancel();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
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
        e.preventDefault();
        cancel();
        if (!anchor) open();
        press.current.fired = false;
      }}
    >
      {children}
      {anchor &&
        createPortal(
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
              style={pos}
              className="absolute inset-x-4 mx-auto max-w-lg overflow-hidden rounded-2xl border border-lh-border bg-lh-surface-2 shadow-[var(--shadow-pop)]"
            >
              <button
                type="button"
                onClick={() => void remove()}
                className="flex min-h-12 w-full items-center justify-between gap-4 px-4 py-2.5 text-left active:bg-lh-surface"
              >
                <span className="min-w-0">
                  <span className="block text-base text-danger">{t('Удалить с «Сегодня»')}</span>
                  <span className="block text-xs text-lh-text-secondary">
                    {t('«{name}»: данные останутся, вернуть можно внизу экрана', { name })}
                  </span>
                </span>
                <GFaTrashCan size={ICON.inline} className="shrink-0 text-danger" />
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/** Строка внизу «Сегодня»: что убрано и как вернуть. Нет убранных — нет строки. */
export function HiddenPlatesRow() {
  const hidden = (useSettings().todayHidden ?? []).filter((id) => id in PLATES);
  const [open, setOpen] = useState(false);
  if (hidden.length === 0) return null;
  const order = Object.keys(PLATES).filter((id) => hidden.includes(id));
  const names = order.map((id) => t(PLATES[id])).join(', ');

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mx-auto mb-5 flex min-h-11 items-center gap-1.5 px-3 text-sm text-lh-text-secondary active:opacity-60"
      >
        {t('Скрыто: {names}', { names })}
        <GFaChevronRight size={ICON.inline} />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={t('Плашки на «Сегодня»')}>
        <p className="mb-3 text-sm text-lh-text-secondary">
          {t('Удалённые плашки не стирают записи — их можно вернуть в любой момент.')}
        </p>
        <div className="card divide-y divide-lh-border pl-4">
          {order.map((id) => (
            <div key={id} className="flex min-h-12 items-center gap-3">
              <span className="flex-1 text-base">{t(PLATES[id])}</span>
              <button
                type="button"
                onClick={() => {
                  if (hidden.length === 1) setOpen(false);
                  void setHidden(id, false);
                }}
                aria-label={t('Показать «{name}» на «Сегодня»', { name: t(PLATES[id]) })}
                className="min-h-11 px-4 text-base font-semibold text-lh-accent active:opacity-60"
              >
                {t('Показать')}
              </button>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-lh-text-secondary">{t('Удалить ещё одну — удержите её на экране.')}</p>
      </Sheet>
    </>
  );
}
