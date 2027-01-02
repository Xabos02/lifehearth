import { t } from '../lib/i18n';
import { pushPaused } from '../lib/push';

/** У дела есть час, а напомнить это устройство не сможет: честно об этом — и сразу
 *  «Включить» (usePush). */
export function PushOff({ onEnable, className }: { onEnable: () => Promise<void>; className: string }) {
  return (
    <div className={`flex items-center justify-between gap-3 ${className}`}>
      <span className="text-xs text-lh-text-secondary">
        {pushPaused() ? t('Уведомления на паузе — не\u00A0напомню') : t('Уведомления выключены — не\u00A0напомню')}
      </span>
      <button
        type="button"
        onClick={() => void onEnable()}
        className="flex h-11 shrink-0 items-center px-1 text-sm font-semibold text-lh-accent active:opacity-60"
      >
        {t('Включить')}
      </button>
    </div>
  );
}
