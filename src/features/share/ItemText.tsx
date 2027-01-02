import { captureLines, type CaptureItem } from '../../lib/captureSplit';
import { t, tPlur } from '../../lib/i18n';
import { describeParsed } from '../../lib/nlDate';
import { remindNote } from '../../lib/push';

/** Что получится: название, срок и сколько строк уйдёт в заметки дела. */
export function ItemText({
  item,
  reminds,
  title = true,
  muted = false,
  clamp = 'line-clamp-3',
}: {
  item: CaptureItem;
  /** Уведомления включены: дело с часом напомнит само. */
  reminds: boolean;
  title?: boolean;
  muted?: boolean;
  clamp?: string;
}) {
  const when = describeParsed(item, remindNote(item, reminds));
  const rest = captureLines(item.notes).length;
  return (
    <span className="min-w-0 flex-1">
      {title && (
        <span className={`${clamp} text-base wrap-anywhere ${muted ? 'text-lh-text-secondary' : ''}`}>{item.title}</span>
      )}
      <span className={`block text-xs ${when && !muted ? 'text-lh-accent' : 'text-lh-text-secondary'}`}>
        {when ?? t('без срока')}
      </span>
      {rest > 0 && (
        <span className="block text-xs text-lh-text-secondary">
          {/* «Остальные 1 строка» и «21 строка» не согласуются — там без числа. */}
          {rest % 10 === 1 && rest % 100 !== 11
            ? t('Остальное — в заметки дела')
            : t('Остальные {lines} — в заметки дела', { lines: tPlur(rest, ['строка', 'строки', 'строк']) })}
        </span>
      )}
    </span>
  );
}
