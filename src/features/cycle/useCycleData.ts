// Единая точка чтения данных раздела. Все экраны берут отсюда, чтобы прогноз
// и статистика считались один раз за рендер, а не в каждом компоненте заново.

import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import type { Cycle, CycleDayLog, CycleEpisode, CycleSettings } from '../../db/cycleTypes';
import { isDateKey } from '../../lib/dates';
import { useDayRollover } from '../../hooks/useDayRollover';
import { DEFAULT_CYCLE_SETTINGS } from '../../lib/cycle/cycleRepo';
import { cycleDayFor } from '../../lib/cycle/derive';
import { detectAnomalies, type Anomaly } from '../../lib/cycle/anomalies';
import {
  fertileDays,
  doubtfulCycles,
  predictNextPeriod,
  restartEpisode,
  type CyclePredictionResult,
  type FertileLevel,
} from '../../lib/cycle/predict';
import { noForecastReason } from './states';
import { forecastStats, predictionAccuracy, type Accuracy, type CycleStats } from '../../lib/cycle/stats';

export interface CycleData {
  /** undefined, пока Dexie не ответил: отличается от «данных нет». */
  loading: boolean;
  settings: CycleSettings;
  days: CycleDayLog[];
  dayByDate: Map<string, CycleDayLog>;
  cycles: Cycle[];
  episodes: CycleEpisode[];
  /** Беременность, роды или контрацепция, которые идут сейчас. */
  episode?: CycleEpisode;
  /** Последний закончившийся эпизод: счёт начат заново после него. */
  ended?: CycleEpisode;
  /** Почему прогноза нет из-за эпизода — словами; undefined, если дело не в нём. */
  noForecast?: string;
  /** Цикл, посреди которого, похоже, забыта менструация: о нём спрашиваем. */
  missed?: Cycle;
  /** Начала всех циклов под вопросом: до ответа они не считаются. */
  doubtful: Set<string>;
  today: string;
  currentDay?: number;
  prediction: CyclePredictionResult;
  /** Включены и прогноз, и «Фертильные дни»: без прогноза показывать нечего. */
  showFertile: boolean;
  fertile: Map<string, FertileLevel>;
  /** По той же выборке, что и прогноз (forecastStats). */
  stats: CycleStats;
  /** Начала циклов, по которым посчитаны stats и прогноз (последние 12 годных). */
  counted: Set<string>;
  /** Начала всех годных циклов: завершённый цикл не отсюда — «не учитывается». */
  eligible: Set<string>;
  accuracy: Accuracy;
  anomalies: Anomaly[];
  hasAnyData: boolean;
}

export function useCycleData(): CycleData {
  const today = useDayRollover();

  const settingsRow = useLiveQuery(() => db.cycleSettings.get('app'), []);
  const days = useLiveQuery(() => db.cycleDays.toArray(), []);
  const cycles = useLiveQuery(() => db.cycles.orderBy('startDate').toArray(), []);
  const episodes = useLiveQuery(() => db.cycleEpisodes.orderBy('startDate').toArray(), []);
  const predictions = useLiveQuery(() => db.cyclePredictions.toArray(), []);

  const loading =
    settingsRow === undefined ||
    days === undefined ||
    cycles === undefined ||
    episodes === undefined;

  return useMemo(() => {
    // Значения по умолчанию собираются ВНУТРИ useMemo: снаружи это был бы
    // новый объект на каждый рендер, мемоизация сбрасывалась бы всегда, и
    // прогноз со статистикой считались бы заново без всякой причины.
    const settings: CycleSettings = settingsRow ?? {
      ...DEFAULT_CYCLE_SETTINGS,
      updatedAt: '1970-01-01T00:00:00.000Z',
    };
    // «30 февраля» из переноса до 1.111.0 лежит в базе, но показать его нечем:
    // формат даты на нём падает (отчёт для врача).
    const dayList = (days ?? []).filter((d) => isDateKey(d.date));
    const cycleList = (cycles ?? []).filter((c) => isDateKey(c.startDate));
    const episodeList = episodes ?? [];

    const prediction = predictNextPeriod({ cycles: cycleList, episodes: episodeList, today });
    const { stats, counted, eligible } = forecastStats(cycleList, episodeList);
    const showFertile = settings.predictionsEnabled && settings.fertilityDisplay !== 'off';

    const episode = episodeList.find((e) => !e.endDate);
    const ended = restartEpisode(episodeList);
    const doubtful = doubtfulCycles(cycleList, episodeList);
    const missed = doubtful[doubtful.length - 1] as Cycle | undefined;

    return {
      loading,
      settings,
      days: dayList,
      dayByDate: new Map(dayList.map((d) => [d.date, d])),
      cycles: cycleList,
      episodes: episodeList,
      episode,
      ended,
      noForecast: noForecastReason({
        episode,
        ended,
        missed,
        cycles: cycleList,
        nCyclesUsed: prediction.nCyclesUsed,
      }),
      missed,
      doubtful: new Set(doubtful.map((c) => c.startDate)),
      today,
      currentDay: cycleDayFor(today, cycleList, episodeList),
      prediction,
      showFertile,
      fertile: showFertile
        ? fertileDays(prediction, new Set(dayList.filter((d) => d.isBleedingDay).map((d) => d.date)))
        : new Map(),
      stats,
      counted,
      eligible,
      accuracy: predictionAccuracy(predictions ?? []),
      anomalies: detectAnomalies({
        cycles: cycleList,
        days: dayList,
        episodes: episodeList,
        today,
        onSuppressiveMethod:
          settings.mode === 'contraception' &&
          settings.contraception?.regimen === 'continuous',
      }),
      hasAnyData: dayList.length > 0 || episodeList.length > 0,
    };
  }, [days, cycles, episodes, predictions, settingsRow, loading, today]);
}
