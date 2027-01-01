import type { Cycle, CycleEpisode, EpisodeKind } from '../../db/cycleTypes';
import { daysBetween } from '../../lib/cycle/derive';
import { EPISODE_KIND_LABELS } from '../../lib/cycle/report';
import { addDaysKey } from '../../lib/dates';
import { t } from '../../lib/i18n';

/** Один выбор вместо трёх экранов: идёт что-то одно. null — обычный цикл. */
export const CYCLE_STATES: { kind: EpisodeKind | null; hint?: string }[] = [
  { kind: null },
  { kind: 'pregnancy' },
  { kind: 'postpartum', hint: 'Пока цикл не вернулся' },
  { kind: 'hormonal_suppression', hint: 'Таблетки, пластырь, кольцо, имплант, гормональная спираль' },
];

export const stateLabel = (kind: EpisodeKind | null): string =>
  t(kind === null ? 'Обычный цикл' : EPISODE_KIND_LABELS[kind]);

/** Дата, которую шторка предлагает для выбора next. */
export function defaultSince(
  next: EpisodeKind | null,
  episodes: CycleEpisode[],
  cycles: Cycle[],
  today: string,
): string {
  const [prev, last] = [episodes[episodes.length - 2], episodes[episodes.length - 1]] as (CycleEpisode | undefined)[];
  if (!last) return today;
  // Запись закрыли на днях и выбирают снова — скорее открыть её, чем завести вторую.
  if (next === last.kind) return !last.endDate || daysBetween(last.endDate, today) <= 7 ? last.startDate : today;
  // То же с записью перед ней: «После родов» нажали случайно — беременность продолжается.
  if (next && next === prev?.kind && !last.endDate && addDaysKey(prev.endDate!, 1) === last.startDate && daysBetween(last.startDate, today) <= 7) {
    return prev.startDate;
  }
  if (next) return today;
  if (last.endDate) return addDaysKey(last.endDate, 1);
  // Менструация вернулась — «Обычный цикл» с её первого дня: с сегодняшнего она
  // осталась бы внутри записи, и нынешний цикл пропал бы. На гормонах
  // кровотечения от препарата, им веры нет.
  const start = cycles[cycles.length - 1]?.startDate;
  return last.kind !== 'hormonal_suppression' && start > last.startDate && daysBetween(start, today) <= 35
    ? start
    : today;
}

/** Почему прогноза нет — одной фразой, или undefined: он есть либо идёт самый
 *  первый цикл. */
export function noForecastReason(d: {
  episode?: CycleEpisode;
  ended?: CycleEpisode;
  missed?: Cycle;
  cycles: Cycle[];
  nCyclesUsed: number;
}): string | undefined {
  if (d.episode) return hiddenBecause(d.episode);
  if (d.nCyclesUsed > 0) return undefined;
  if (d.missed) return t('Прогноз появится, когда ответите, не пропущена ли менструация.');
  if (d.ended) return returnsWhen(d.ended);
  return d.cycles.some((c) => c.status !== 'current')
    ? t('Прогноз появится после первого полного цикла, который учитывается.')
    : undefined;
}

/** Почему прогноза нет, пока эпизод идёт. */
export function hiddenBecause(episode: CycleEpisode): string {
  switch (episode.kind) {
    case 'pregnancy':
      return t('Прогноз и фертильные дни скрыты: во время беременности менструаций нет.');
    case 'postpartum':
      return t('Прогноз и фертильные дни скрыты: когда вернётся цикл, по прежним датам не посчитать.');
    case 'hormonal_suppression':
      return t('Прогноз и фертильные дни скрыты: на гормональной контрацепции кровотечения зависят от препарата, а не от цикла.');
    default:
      return t('Прогноз и фертильные дни скрыты: сейчас не обычный цикл.');
  }
}

/** Эпизод закончился, а считать ещё не по чему. */
export function returnsWhen(ended: CycleEpisode): string {
  switch (ended.kind) {
    case 'pregnancy':
    case 'postpartum':
      return t('Прогноз вернётся после первого полного цикла после беременности: от одной менструации до следующей.');
    case 'hormonal_suppression':
      return t('Прогноз вернётся после первого полного цикла без гормонов: от одной менструации до следующей.');
    default:
      return t('Прогноз вернётся после первого полного цикла: от одной менструации до следующей.');
  }
}
