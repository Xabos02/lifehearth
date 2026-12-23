import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  GFaBackwardStep,
  GFaCheck,
  GFaChevronRight,
  GFaComment,
  GFaCompress,
  GFaFlagCheckered,
  GFaForwardStep,
  GFaListUl,
  GFaPause,
  GFaPen,
  GFaPlay,
} from '../../../components/ui/glyphs';
import { ICON } from '../../../components/ui/icons';
import { Haptic } from '../../../components/ui/Haptic';
import { HIT_SLOP_44 } from '../../../components/ui/hitSlop';
import { db } from '../../../db/db';
import { useSettings } from '../../../hooks/useSettings';
import { t, tPlural } from '../../../lib/i18n';
import { ExerciseHistorySheet } from '../ExerciseHistorySheet';
import { amountAndWeight, formatAmount } from '../exercises';
import { exerciseHistory } from '../sessions';
import { shownWorkouts } from '../workoutRepo';
import { shortDay } from '../workoutText';
import { formatElapsed, formatRest, nextAfter, type LiveSet } from './liveProgram';
import { useLiveNow, useLiveWorkout, useTapGuard } from './liveWorkout';
import type { LiveState } from './liveState';
import { LiveEditSheet } from './LiveEditSheet';
import { LiveFinish } from './LiveFinish';
import { LiveNoteSheet } from './LiveNoteSheet';
import { LiveProgramSheet } from './LiveProgramSheet';

const SETS_FORMS = ['подхода', 'подходов', 'подходов'] as const;

/** Экран идущей тренировки (канва design/workout-live, вариант Б): общее
 *  время, один подход крупно и главная кнопка под большим пальцем. Слой
 *  внутри #app-frame, как «На весь экран» у «Фокуса»: шторки, вопросы и тосты
 *  встают поверх него. Пока он открыт, экран не гаснет (Wake Lock). */
export function LiveWorkoutScreen() {
  const { live } = useLiveWorkout();
  if (!live || live.view === 'mini') return null;
  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-lh-bg pt-[env(safe-area-inset-top)] text-lh-text-primary"
      data-testid="live-workout"
    >
      <WakeLock />
      {live.view === 'finish' ? <LiveFinish /> : <LiveMain live={live} />}
    </div>
  );
}

/** Экран не гаснет, пока слой на экране. Блокировку система снимает при
 *  сворачивании — по возвращении просим снова (как FocusFullscreen). */
function WakeLock() {
  const lock = useRef<WakeLockSentinel | null>(null);
  useEffect(() => {
    let alive = true;
    const acquire = async () => {
      try {
        if (!('wakeLock' in navigator) || lock.current || document.visibilityState !== 'visible') return;
        const l = await navigator.wakeLock.request('screen');
        if (!alive) {
          void l.release();
          return;
        }
        lock.current = l;
        l.addEventListener('release', () => {
          if (lock.current === l) lock.current = null;
        });
      } catch {
        /* нет API или отказ — просто гаснет как обычно */
      }
    };
    void acquire();
    const onVis = () => {
      if (document.visibilityState === 'visible') void acquire();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVis);
      void lock.current?.release();
      lock.current = null;
    };
  }, []);
  return null;
}

// Невысокий экран (iPhone SE, 667): карточка с длинным названием, пометкой и
// «В прошлый раз» должна помещаться целиком — над ней ужимается шапка: подпись
// часов остаётся читалке, часы — text-5xl вместо 72 (классы max-height ниже).

/** Общее время — от метки старта, тикает только этот узел. */
function TotalClock({ startedAt }: { startedAt: number }) {
  const now = useLiveNow();
  return (
    <span className="mt-1 block text-[72px] font-light leading-none tabular-nums tracking-tight [@media(max-height:700px)]:text-5xl" data-testid="live-clock">
      {formatElapsed(now - startedAt)}
    </span>
  );
}

/** Остаток отдыха и его полоса. */
function RestClock({ rest }: { rest: NonNullable<LiveState['rest']> }) {
  const { addRest } = useLiveWorkout();
  const now = useLiveNow();
  const left = Math.max(0, Math.min(rest.total, rest.until - now));
  const frac = rest.total > 0 ? 1 - left / rest.total : 1;
  return (
    <>
      <div className="mt-2 flex items-end justify-between gap-3">
        <span className="text-[72px] font-light leading-none tabular-nums tracking-tight">{formatRest(left)}</span>
        <button
          type="button"
          onClick={addRest}
          className="relative mb-1 min-h-11 shrink-0 rounded-lh-btn border border-lh-border-strong px-4 text-sm font-medium active:opacity-70"
        >
          {t('+30\u00A0сек')}
          <Haptic />
        </button>
      </div>
      <div
        className="mt-3 h-[3px] overflow-hidden rounded-full bg-lh-surface-2"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(frac * 100)}
        aria-label={t('Прогресс отдыха')}
      >
        <div className="h-full rounded-full bg-lh-accent" style={{ width: `${frac * 100}%` }} />
      </div>
    </>
  );
}

function Chips({ list, small = false, children }: { list: string[]; small?: boolean; children?: ReactNode }) {
  if (!list.length && !children) return null;
  return (
    <div className={`flex flex-wrap gap-2 ${small ? 'mt-2' : 'mt-3'}`}>
      {list.map((c, i) => (
        <span
          key={i}
          className={`inline-flex items-center rounded-full bg-lh-surface-2 tabular-nums ${small ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-sm'}`}
        >
          {c}
        </span>
      ))}
      {children}
    </div>
  );
}

/** «Подход 2 из 4» — у одиночного подхода тоже, как на канве. */
const setOf = (x: LiveSet) => t('Подход {k} из {n}', { k: x.s + 1, n: x.n });

function LiveMain({ live }: { live: LiveState }) {
  const { sets, cur, check, skipRest, setView, editExercise } = useLiveWorkout();
  const settings = useSettings();
  const [noteAt, setNoteAt] = useState<number | null>(null);
  const [programOpen, setProgramOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** Вид и упражнение на правке. По номерам, а не «текущее»: пока шторка
   *  открыта, другая вкладка может отметить подход и сдвинуть текущее. */
  const [edit, setEdit] = useState<{ ki: number; ei: number } | null>(null);

  const total = sets.length;
  const doneCount = sets.filter((x) => live.done[x.key] != null).length;
  const set = cur >= 0 ? sets[cur] : null;
  const role = !set ? 'finish' : live.rest ? 'rest' : 'check';
  const pass = useTapGuard(role);
  const title = live.title || t('Тренировка');
  const exCount = set ? (live.items[set.ki].exercises ?? []).length : 0;

  // «В прошлый раз»: записи — здесь, а не под часами: этот узел на тик не
  // подписан, и список перебирается только на новом упражнении или записи.
  const rows = useLiveQuery(() => db.workouts.toArray(), []);
  const workouts = useMemo(() => shownWorkouts(rows ?? []), [rows]);
  const exName = set && set.ei >= 0 ? set.name : null;
  const last = useMemo(
    () => (exName ? (exerciseHistory(workouts, exName).find((p) => amountAndWeight(p.exercise)) ?? null) : null),
    [workouts, exName],
  );

  const nextI = cur >= 0 ? nextAfter(sets, live.done, cur) : -1;
  const next = nextI >= 0 ? sets[nextI] : null;
  let nextLine = t('Это последний подход');
  if (set && next) {
    if (next.ki === set.ki && next.ei === set.ei) nextLine = t('Дальше: подход {k} из {n}', { k: next.s + 1, n: next.n });
    else {
      const e = next.ei >= 0 ? (live.items[next.ki].exercises ?? [])[next.ei] : null;
      const amount = e && next.n > 1 ? formatAmount(e) : '';
      nextLine = t('Дальше: {what}', { what: amount ? `${next.name} · ${amount}` : next.name });
    }
  }

  const onMain = (e: MouseEvent) => {
    // Отбитый тап отменяется (§6.4): иначе накладка Haptic щёлкнула бы, хотя
    // ничего не изменилось.
    if (!pass()) {
      e.preventDefault();
      return;
    }
    if (role === 'check') check();
    else if (role === 'rest') skipRest();
    else setView('finish');
  };

  return (
    <>
      <div className="flex h-11 shrink-0 items-center justify-between px-2">
        <button
          type="button"
          onClick={() => setView('mini')}
          className="flex h-11 items-center gap-2 px-2 text-base text-lh-accent active:opacity-60"
        >
          <GFaCompress size={ICON.base} /> {t('Свернуть')}
        </button>
        <button
          type="button"
          onClick={() => setView('finish')}
          className="flex h-11 items-center gap-2 px-2 text-base font-semibold text-lh-accent active:opacity-60"
        >
          <GFaFlagCheckered size={ICON.base} /> {t('Закончить')}
        </button>
      </div>

      <div className="shrink-0 px-5 pt-1 text-center [@media(max-height:700px)]:pt-0">
        <p className="lh-section [@media(max-height:700px)]:sr-only">{t('Общее время')}</p>
        <TotalClock startedAt={live.startedAt} />
        <div
          className="mx-auto mt-3 h-[3px] w-[260px] max-w-full overflow-hidden rounded-full bg-lh-surface-2"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={doneCount}
          aria-label={t('Прогресс тренировки')}
        >
          <div className="h-full rounded-full bg-lh-accent" style={{ width: `${total ? (doneCount / total) * 100 : 0}%` }} />
        </div>
        <p className="mt-2 truncate text-xs tabular-nums text-lh-text-secondary">
          {t('{done} из {total} {sets} · {title}', { done: doneCount, total, sets: tPlural(total, SETS_FORMS), title })}
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 [@media(max-height:700px)]:pt-3">
        <div className="card p-4 [@media(max-height:700px)]:p-3" data-testid="live-card">
          {!set ? (
            <>
              <p className="text-lg font-semibold">{t('Все подходы отмечены')}</p>
              <p className="mt-1 text-sm text-lh-text-secondary">{t('Дальше — итог и самочувствие после')}</p>
            </>
          ) : live.rest ? (
            <>
              <p className="lh-section">{t('Отдых')}</p>
              <RestClock rest={live.rest} />
              <p className="mt-4 text-sm">
                {t('Дальше:')} <span className="font-semibold">{set.name}</span> ·{' '}
                <span className="whitespace-nowrap">
                  {set.n > 1 ? t('подход {k} из {n}', { k: set.s + 1, n: set.n }) : t('один подход')}
                </span>
              </p>
              <Chips list={set.chips} small />
            </>
          ) : (
            <>
              <p className="lh-section">
                {exCount > 1
                  ? `${set.kindLabel} · ${t('упражнение {i} из {n}', { i: set.ei + 1, n: exCount })}`
                  : set.kindLabel}
              </p>
              <p className="mt-2 text-2xl font-semibold break-words">{set.name}</p>
              <Chips list={set.chips}>
                {set.ei >= 0 && (
                  <button
                    type="button"
                    onClick={() => setEdit({ ki: set.ki, ei: set.ei })}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-full border border-lh-border-strong px-3 text-sm font-medium active:opacity-70 ${HIT_SLOP_44} after:w-full`}
                  >
                    <GFaPen size={ICON.inline} className="shrink-0 text-lh-text-secondary" /> {t('Вес и повторы')}
                  </button>
                )}
              </Chips>
              {/* mt-2: зона чипа-кнопки выступает вниз на 6px — ряды не налезают (§5.1). */}
              {last && (
                <button
                  type="button"
                  onClick={() => setHistoryOpen(true)}
                  className="mt-2 flex min-h-11 w-full items-center justify-between gap-2 text-left text-sm active:opacity-60"
                >
                  {/* inline-block: не влезло — переносится целиком, «кг» не висит одно. */}
                  <span className="min-w-0 tabular-nums">
                    <span className="text-lh-text-secondary">{t('В прошлый раз, {date}:', { date: shortDay(last.date) })}</span>{' '}
                    <span className="inline-block max-w-full break-words">{amountAndWeight(last.exercise)}</span>
                  </span>
                  <GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
                </button>
              )}
              {set.note && <p className="mt-2 text-xs text-lh-text-secondary">{set.note}</p>}
              <div className="mt-3 flex flex-col gap-2 [@media(max-height:700px)]:flex-row-reverse [@media(max-height:700px)]:items-center [@media(max-height:700px)]:gap-3">
                <div className="flex gap-1.5 [@media(max-height:700px)]:flex-1" aria-hidden>
                  {Array.from({ length: set.n }, (_, s) => {
                    const k = sets[cur - set.s + s]?.key;
                    const bg = k && live.done[k] != null ? 'bg-lh-accent' : s === set.s ? 'bg-lh-accent-border' : 'bg-lh-border-strong';
                    return <span key={s} className={`h-1 flex-1 rounded-full ${bg}`} />;
                  })}
                </div>
                <p className="text-base font-semibold">{setOf(set)}</p>
              </div>
            </>
          )}
        </div>
        {set && !live.rest && <p className="mt-3 px-1 text-xs text-lh-text-secondary">{nextLine}</p>}
      </div>

      <div className="flex shrink-0 flex-col px-4 pt-3 pb-2">
        <button
          type="button"
          onClick={onMain}
          data-testid="live-main-button"
          className="relative flex h-16 w-full items-center justify-center gap-2 rounded-lh-btn bg-lh-accent px-4 text-base font-semibold text-lh-bg active:opacity-90"
        >
          {role === 'check' && set ? (
            <>
              <GFaCheck size={ICON.base} />
              {t('{what} — готово', { what: set.n > 1 ? setOf(set) : set.name })}
            </>
          ) : role === 'rest' ? (
            <>
              <GFaForwardStep size={ICON.base} /> {t('Пропустить отдых')}
            </>
          ) : (
            <>
              <GFaFlagCheckered size={ICON.base} /> {t('Закончить тренировку')}
            </>
          )}
          {/* Накладка остаётся при любой роли: кнопка та же, меняется подпись
              (§6.4). «Закончить» — переход, он молчит. */}
          <Haptic off={role === 'finish'} />
        </button>
        <button
          type="button"
          onClick={() => setProgramOpen(true)}
          className="flex min-h-11 items-center justify-center gap-2 text-sm font-medium text-lh-accent active:opacity-60"
        >
          <GFaListUl size={ICON.action} /> {t('Вся программа')}
        </button>
      </div>

      <div className="flex shrink-0 gap-2 border-t border-lh-border bg-lh-surface px-4 pt-2 pb-[calc(env(safe-area-inset-bottom)+8px)]">
        <button
          type="button"
          onClick={() => setNoteAt(Date.now())}
          className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lh-btn bg-lh-surface-2 text-sm font-medium active:opacity-70"
        >
          <GFaComment size={ICON.action} /> {t('Заметка')}
        </button>
        {settings.workoutMusic === true && <MusicButtons />}
      </div>

      <LiveNoteSheet open={noteAt !== null} onClose={() => setNoteAt(null)} openedAt={noteAt ?? 0} />
      <LiveProgramSheet open={programOpen} onClose={() => setProgramOpen(false)} />
      <ExerciseHistorySheet name={historyOpen ? exName : null} workouts={workouts} onClose={() => setHistoryOpen(false)} />
      <LiveEditSheet
        ex={edit ? (live.items[edit.ki]?.exercises?.[edit.ei] ?? null) : null}
        last={last}
        onSave={(patch) => edit && editExercise(edit.ki, edit.ei, patch)}
        onClose={() => setEdit(null)}
      />
    </>
  );
}

/** Музыка — Быстрыми командами: чужим плеером веб-приложение не управляет,
 *  каждая кнопка запускает свою команду с одним действием. Что играет и стоит
 *  ли на паузе, приложение не знает — у средней кнопки общий значок. */
function MusicButtons() {
  const cls = 'flex min-h-12 w-14 items-center justify-center rounded-lh-btn bg-lh-surface-2 active:opacity-70';
  return (
    <>
      <a href="shortcuts://run-shortcut?name=LHPrev" aria-label={t('Предыдущий трек')} className={cls}>
        <GFaBackwardStep size={ICON.action} />
      </a>
      <a href="shortcuts://run-shortcut?name=LHPlay" aria-label={t('Пауза или воспроизведение')} className={cls}>
        <GFaPlay size={ICON.action} />
        <GFaPause size={ICON.action} />
      </a>
      <a href="shortcuts://run-shortcut?name=LHNext" aria-label={t('Следующий трек')} className={cls}>
        <GFaForwardStep size={ICON.action} />
      </a>
    </>
  );
}
