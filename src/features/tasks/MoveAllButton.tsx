import { GFaCalendar } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { t } from '../../lib/i18n';

/** Первая строка списка дел: перенести их все разом. Повторяющиеся по
 *  расписанию остаются (moveToDay), и есть они — так и сказано. */
export function MoveAllButton({ label, exceptRepeating, onClick }: { label: string; exceptRepeating: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-start gap-3 py-3 pr-3 pl-4 text-left leading-snug active:opacity-70"
    >
      <span className="mt-0.5 flex w-[22px] shrink-0 justify-center text-lh-accent">
        <GFaCalendar size={ICON.action} />
      </span>
      <span>
        <span className="block font-medium text-lh-accent">{label}</span>
        {exceptRepeating && <span className="mt-0.5 block text-xs text-lh-text-secondary">{t('Кроме повторяющихся')}</span>}
      </span>
    </button>
  );
}
