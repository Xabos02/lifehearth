import type { CycleEpisode, EpisodeKind } from '../../db/cycleTypes';
import { EPISODE_KIND_LABELS } from '../../lib/cycle/report';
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
