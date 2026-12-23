import { Sheet } from '../../../components/ui/Sheet';
import { Haptic } from '../../../components/ui/Haptic';
import { GFaCheck, GFaPen } from '../../../components/ui/glyphs';
import { ICON } from '../../../components/ui/icons';
import { HIT_SLOP_44 } from '../../../components/ui/hitSlop';
import { t } from '../../../lib/i18n';
import { formatAmount } from '../exercises';
import { kindChips, type LiveSet } from './liveProgram';
import { useLiveWorkout } from './liveWorkout';

type OnEdit = (ki: number, ei: number) => void;

/** «Вся программа»: виды и упражнения с кружками подходов. Кружком отметку
 *  можно поставить и снять — исправить промах главной кнопкой; карандаш —
 *  «Вес и повторы», отметок он не трогает. */
export function LiveProgramSheet({ open, onClose, onEdit }: { open: boolean; onClose: () => void; onEdit: OnEdit }) {
  return (
    <Sheet open={open} onClose={onClose} title={t('Программа')}>
      <Program onEdit={onEdit} />
    </Sheet>
  );
}

function Program({ onEdit }: { onEdit: OnEdit }) {
  const { live, sets, cur, toggleSet } = useLiveWorkout();
  if (!live) return null;
  return (
    <div className="pb-2">
      {live.items.map((it, ki) => {
        const kindSets = sets.filter((x) => x.ki === ki);
        // Подходы одного упражнения идут подряд — собираем их в строки.
        const rows: LiveSet[][] = [];
        for (const x of kindSets) {
          const last = rows[rows.length - 1];
          if (last && last[0].ei === x.ei) last.push(x);
          else rows.push([x]);
        }
        const head = [kindSets[0]?.kindLabel ?? '', ...kindChips(it)].filter(Boolean).join(' · ');
        return (
          <div key={ki}>
            <p className="lh-section px-1 pt-3 pb-2">{head}</p>
            {/* Группа в шторке — на surface-2, как в карточке задачи: .card
                того же цвета, что шторка, и сливался бы с ней. */}
            <div className="rounded-lh-card border border-lh-border bg-lh-surface-2">
              {rows.map((row, r) => {
                const first = row[0];
                const e = first.ei >= 0 ? (it.exercises ?? [])[first.ei] : null;
                const meta = e
                  ? [formatAmount(e), e.weight ?? '', e.rest ? t('отдых {rest}', { rest: e.rest }) : '']
                  : kindChips(it);
                return (
                  <div key={first.key} className={`px-4 py-3 ${r > 0 ? 'border-t border-lh-border' : ''}`}>
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold break-words">{first.name}</p>
                        {meta.some(Boolean) && (
                          <p className="text-xs tabular-nums text-lh-text-secondary">{meta.filter(Boolean).join(' · ')}</p>
                        )}
                      </div>
                      {/* -mt-2: карандаш 44 заходит в отступ строки, и до зон
                          кружков ниже (44 вокруг 36) остаётся 4px (§5.1). */}
                      {e && (
                        <button
                          type="button"
                          onClick={() => onEdit(ki, first.ei)}
                          aria-label={t('Изменить: {name}', { name: first.name })}
                          className="-mt-2 -mr-3 flex size-11 shrink-0 items-center justify-center text-lh-text-secondary active:opacity-60"
                        >
                          <GFaPen size={ICON.inline} />
                        </button>
                      )}
                    </div>
                    {/* Кружок 36 через gap-2 — шаг 44: соседние зоны не налезают (§5.1). */}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {row.map((x) => {
                        const done = live.done[x.key] != null;
                        const isCur = sets[cur]?.key === x.key;
                        return (
                          <button
                            key={x.key}
                            type="button"
                            aria-pressed={done}
                            aria-label={
                              done
                                ? t('Снять отметку: {name}, подход {n}', { name: x.name, n: x.s + 1 })
                                : t('Отметить: {name}, подход {n}', { name: x.name, n: x.s + 1 })
                            }
                            onClick={() => toggleSet(x.key)}
                            className={`flex size-9 items-center justify-center rounded-full text-sm font-semibold tabular-nums active:scale-95 ${HIT_SLOP_44} ${
                              done
                                ? 'bg-lh-accent text-lh-bg'
                                : isCur
                                  ? 'border-2 border-lh-accent text-lh-accent'
                                  : 'border border-lh-text-secondary text-lh-text-secondary'
                            }`}
                          >
                            {done ? <GFaCheck size={ICON.inline} /> : x.s + 1}
                            <Haptic />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
