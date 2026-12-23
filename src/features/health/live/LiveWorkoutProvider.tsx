import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { WorkoutLive } from '../../../db/types';
import { t } from '../../../lib/i18n';
import { useToast } from '../../../components/ui/toastContext';
import { ensureAudio, playAlarm } from '../../focus/alarms';
import { addWorkout, addWorkoutSession, type WorkoutDraft } from '../workoutRepo';
import { currentIndex, doneItem, finishTimes, flattenSets, forgetMinutes, noteSetIndex, patchExercise, restAfter, whereLabel } from './liveProgram';
import { LIVE_KEY, loadLive, saveLive, type LiveState } from './liveState';
import { LiveCtx, LiveNowCtx, type LiveActions } from './liveWorkout';

/** Конец отдыха, замеченный позже этого (страница спала), звенит молча:
 *  сигнал «за прошлое» сбивает больше, чем помогает. */
const LATE_MS = 3000;

/** Идущая тренировка: состояние на устройстве, действия и тик часов.
 *
 *  Время — только от меток (startedAt, rest.until), никаких счётчиков:
 *  свернул или заблокировал телефон — по возвращении часы верные. Тик —
 *  отдельным контекстом, как у помодоро: форма и шторки, которым часы не
 *  нужны, по нему не перерисовываются. */
export function LiveWorkoutProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const [s, setS] = useState<LiveState | null>(() => loadLive(Date.now()));
  const sRef = useRef(s);
  const [now, setNow] = useState(() => Date.now());

  const persist = useCallback((next: LiveState | null) => {
    sRef.current = next; // синхронно — следующее действие в том же тике видит свежее
    setS(next);
    setNow(Date.now());
    saveLive(next);
  }, []);

  // Тик — раз в секунду, на границе секунды от старта: часы не перескакивают.
  const startedAt = s?.startedAt ?? null;
  useEffect(() => {
    if (startedAt == null) return;
    let id: ReturnType<typeof setTimeout>;
    const loop = () => {
      const n = Date.now();
      setNow(n);
      id = setTimeout(loop, 1000 - ((n - startedAt) % 1000) + 5);
    };
    id = setTimeout(loop, 0);
    return () => clearTimeout(id);
  }, [startedAt]);

  // Конец отдыха: сигнал, если страница видна, и сразу следующий подход.
  const restUntil = s?.rest?.until ?? null;
  useEffect(() => {
    if (restUntil == null) return;
    const id = setTimeout(
      () => {
        const cur = sRef.current;
        if (!cur?.rest) return;
        // Сигнал фазы, как конец перерыва в «Фокусе» (PROTOCOL §21).
        if (document.visibilityState === 'visible' && Date.now() - cur.rest.until < LATE_MS) playAlarm('bell', 0.8);
        persist({ ...cur, rest: null });
      },
      Math.max(0, restUntil - Date.now()),
    );
    return () => clearTimeout(id);
  }, [restUntil, persist]);

  // Вторая вкладка или окно на том же устройстве: их запись — новая правда.
  // Иначе каждая держала бы свою копию и писала её поверх общей: сохранённая
  // в одной тренировка «воскресала» бы в другой, а сохранить её можно было бы
  // дважды.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== LIVE_KEY) return;
      const next = loadLive(Date.now());
      sRef.current = next;
      setS(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Возврат из фона: просроченный отдых снять молча, часы — сразу верные.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      const cur = sRef.current;
      if (!cur) return;
      const n = Date.now();
      if (cur.rest && cur.rest.until <= n) persist({ ...cur, rest: null });
      else setNow(n);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [persist]);

  const sets = useMemo(() => (s ? flattenSets(s.items) : []), [s]);
  const cur = s ? currentIndex(sets, s.done) : -1;

  const start: LiveActions['start'] = useCallback(
    (p) => {
      ensureAudio(); // жест пользователя — разлочить звук на iOS
      persist({
        v: 1,
        startedAt: Date.now(),
        date: p.date,
        title: p.title,
        items: p.items,
        note: p.note,
        effort: p.effort,
        done: {},
        rest: null,
        feelBefore: p.feelBefore,
        waterMl: p.waterMl,
        feelAfter: null,
        notes: [],
        minutes: {},
        km: {},
        view: 'live',
        endedAt: null,
      });
    },
    [persist],
  );

  // ensureAudio — в каждом жесте, а не только в «Старт»: после перезагрузки
  // (тихое обновление, iOS выгрузил страницу) звук создаётся заново, и без
  // жеста iOS держит его спящим — колокольчик отдыха молчал бы до конца.
  const check = useCallback(() => {
    ensureAudio();
    const st = sRef.current;
    if (!st) return;
    const list = flattenSets(st.items);
    const i = currentIndex(list, st.done);
    if (i < 0) return;
    const n = Date.now();
    const done = { ...st.done, [list[i].key]: n };
    const sec = restAfter(list, i, done);
    // Отдыхать перед пустотой незачем: всё остальное уже отмечено.
    const rest = sec != null && currentIndex(list, done) >= 0 ? { until: n + sec * 1000, total: sec * 1000 } : null;
    persist({ ...st, done, rest, minutes: forgetMinutes(st.minutes, list[i].key) });
  }, [persist]);

  const toggleSet = useCallback(
    (key: string) => {
      const st = sRef.current;
      if (!st) return;
      const done = { ...st.done };
      if (done[key] != null) delete done[key];
      else done[key] = Date.now();
      // Отмечено всё — отдых снимается, как в check(): иначе колокольчик
      // прозвенел бы над «Все подходы отмечены».
      const rest = currentIndex(flattenSets(st.items), done) < 0 ? null : st.rest;
      persist({ ...st, done, rest, minutes: forgetMinutes(st.minutes, key) });
    },
    [persist],
  );

  const editExercise: LiveActions['editExercise'] = useCallback(
    (ki, ei, patch) => {
      const st = sRef.current;
      if (st) persist({ ...st, items: patchExercise(st.items, ki, ei, patch) });
    },
    [persist],
  );

  const skipRest = useCallback(() => {
    ensureAudio();
    const st = sRef.current;
    if (st?.rest) persist({ ...st, rest: null });
  }, [persist]);

  const addRest = useCallback(() => {
    ensureAudio();
    const st = sRef.current;
    if (st?.rest) persist({ ...st, rest: { until: st.rest.until + 30_000, total: st.rest.total + 30_000 } });
  }, [persist]);

  const addNote = useCallback(
    (text: string, when: number) => {
      const st = sRef.current;
      const body = text.trim();
      if (!st || !body) return;
      const list = flattenSets(st.items);
      const at = noteSetIndex(list, st.done, st.rest != null);
      // Время — то, что показывал чип шторки, а не момент «Добавить».
      persist({ ...st, notes: [...st.notes, { at: when - st.startedAt, text: body, where: at >= 0 ? whereLabel(list[at]) : '' }] });
    },
    [persist],
  );

  const setNotes: LiveActions['setNotes'] = useCallback(
    (change) => {
      const st = sRef.current;
      if (st) persist({ ...st, notes: change(st.notes) });
    },
    [persist],
  );

  const setView: LiveActions['setView'] = useCallback(
    (view) => {
      const st = sRef.current;
      if (!st || st.view === view) return;
      // «Закончить» ставит метку конца и снимает отдых: часы итога стоят, а
      // колокольчик отдыха над итогом не звенит. Вернулся доделывать — метки нет.
      if (view === 'finish') persist({ ...st, view, rest: null, endedAt: Date.now() });
      else persist({ ...st, view, endedAt: null });
    },
    [persist],
  );

  const setFinish: LiveActions['setFinish'] = useCallback(
    (p) => {
      const st = sRef.current;
      if (st) persist({ ...st, ...p });
    },
    [persist],
  );

  const save = useCallback(async () => {
    const st = sRef.current;
    if (!st) return;
    const { feelAfter, effort } = st;
    const list = flattenSets(st.items);
    const { keep, minutes, km, endedAt } = finishTimes(st, list);
    const live: WorkoutLive = {
      startedAt: new Date(st.startedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      setsDone: list.filter((x) => st.done[x.key] != null).length,
      setsTotal: list.length,
      ...(st.feelBefore != null ? { feelBefore: st.feelBefore } : {}),
      ...(feelAfter != null ? { feelAfter } : {}),
      ...(st.waterMl != null ? { waterMl: st.waterMl } : {}),
      ...(st.notes.length ? { notes: st.notes } : {}),
    };
    const drafts: WorkoutDraft[] = st.items
      .map((it, k) => ({
        ...doneItem(it, k, list, st.done),
        minutes: minutes[k],
        distanceKm: km[k],
        date: st.date,
        effort,
        note: st.note.trim(),
        source: 'manual' as const,
        groupId: null,
        ...(st.title ? { templateName: st.title } : {}),
      }))
      .filter((_, k) => keep[k])
      .map((d, i) => (i === 0 ? { ...d, live } : d));
    if (drafts.length === 1) await addWorkout(drafts[0]);
    else await addWorkoutSession(drafts);
    persist(null);
    toast(t('Тренировка сохранена'), { tone: 'success' });
  }, [persist, toast]);

  const discard = useCallback(() => {
    persist(null);
    toast(t('Тренировка отменена'));
  }, [persist, toast]);

  const actions = useMemo(
    () => ({ live: s, sets, cur, start, check, toggleSet, editExercise, skipRest, addRest, addNote, setNotes, setView, setFinish, save, discard }),
    [s, sets, cur, start, check, toggleSet, editExercise, skipRest, addRest, addNote, setNotes, setView, setFinish, save, discard],
  );

  return (
    <LiveCtx.Provider value={actions}>
      <LiveNowCtx.Provider value={now}>{children}</LiveNowCtx.Provider>
    </LiveCtx.Provider>
  );
}
