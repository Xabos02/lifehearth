import { useLocation } from 'react-router';
import { GFaCheck, GFaFlagCheckered, GFaForwardStep } from '../../../components/ui/glyphs';
import { ICON } from '../../../components/ui/icons';
import { Haptic } from '../../../components/ui/Haptic';
import { t } from '../../../lib/i18n';
import { HIT_SLOP_44 } from '../../../components/ui/hitSlop';
import { formatElapsed, formatRest } from './liveProgram';
import { useLiveNow, useLiveWorkout, useTapGuard } from './liveWorkout';

/** Свёрнутая тренировка — строка над таб-баром, как мини-таймер «Фокуса».
 *  Тап по строке — обратно на экран; галочка отмечает текущий подход. */
export function LiveMiniBar() {
  const { live, sets, cur, check, skipRest, setView } = useLiveWorkout();
  const now = useLiveNow();
  const { pathname } = useLocation();
  const role = !live ? 'none' : cur < 0 ? 'finish' : live.rest ? 'rest' : 'check';
  const pass = useTapGuard(role);
  if (!live || live.view !== 'mini') return null;
  if (/^\/notes\/.+/.test(pathname)) return null; // там таб-бара нет

  const open = () => setView('live');
  const set = role === 'check' ? sets[cur] : null;
  const label = set
    ? set.name
    : role === 'rest' && live.rest
      ? t('Отдых {time}', { time: formatRest(live.rest.until - now) })
      : t('Все подходы отмечены');
  // Режется имя, а не номер подхода: ради «подход 2 из 4» строка и нужна.
  const of = set && set.n > 1 ? `· ${t('подход {k} из {n}', { k: set.s + 1, n: set.n })}` : '';
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={t('Открыть тренировку')}
      data-testid="live-mini"
      onClick={open}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      }}
      className="z-30 flex shrink-0 cursor-pointer items-center gap-2 border-t border-lh-border bg-lh-surface-2 px-4 py-2 active:opacity-80"
    >
      <span className="size-2.5 shrink-0 rounded-full bg-lh-accent" />
      <span className="shrink-0 text-sm font-semibold tabular-nums text-lh-accent">{formatElapsed(now - live.startedAt)}</span>
      {/* Пробел между частями — для текста и чтеца; на экране его нет (flex), отступ — gap. */}
      <span className="flex min-w-0 flex-1 gap-1 text-sm">
        <span className="min-w-0 truncate">{label}</span>{' '}
        {of && <span className="shrink-0">{of}</span>}
      </span>
      <button
        type="button"
        aria-label={role === 'finish' ? t('Закончить тренировку') : role === 'rest' ? t('Пропустить отдых') : t('Отметить подход')}
        onClick={(e) => {
          e.stopPropagation();
          if (!pass()) {
            e.preventDefault(); // отбитый тап — без щелчка Haptic (§6.4)
            return;
          }
          if (role === 'finish') setView('finish');
          else if (role === 'rest') skipRest();
          else check();
        }}
        className={`flex size-9 shrink-0 items-center justify-center rounded-full text-lh-accent active:opacity-60 ${HIT_SLOP_44}`}
      >
        {role === 'finish' ? (
          <GFaFlagCheckered size={ICON.action} />
        ) : role === 'rest' ? (
          <GFaForwardStep size={ICON.action} />
        ) : (
          <GFaCheck size={ICON.action} />
        )}
        <Haptic off={role === 'finish'} />
      </button>
    </div>
  );
}
