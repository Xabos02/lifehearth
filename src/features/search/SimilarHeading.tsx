import { t } from '../../lib/i18n';

/** Черта между точными совпадениями и похожими (другое окончание, опечатка) —
 *  одна на все экраны поиска. */
export function SimilarHeading() {
  return (
    <div className="flex items-center gap-3 px-1">
      <span aria-hidden className="h-px flex-1 bg-lh-border-strong" />
      <h2 className="text-xs text-lh-text-secondary">{t('Похожее')}</h2>
      <span aria-hidden className="h-px flex-1 bg-lh-border-strong" />
    </div>
  );
}
