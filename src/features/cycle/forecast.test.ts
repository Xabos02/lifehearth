import { describe, expect, it } from 'vitest';
import type { Cycle, CycleEpisode, EpisodeKind } from '../../db/cycleTypes';
import { addDaysKey } from '../../lib/dates';
import { predictNextPeriod } from '../../lib/cycle/predict';
import { predictionText } from './forecast';
import { defaultSince, noForecastReason } from './states';

const START = '2026-07-01';
const cycle = (startDate: string, lengthDays?: number): Cycle => ({
  startDate,
  ...(lengthDays ? { lengthDays, endDate: addDaysKey(startDate, lengthDays - 1) } : {}),
  status: lengthDays ? 'complete' : 'current',
  excluded: 0, hasDataGaps: 0, startConfirmed: 0, derivedAt: '',
});
const cycles = [...[6, 5, 4, 3, 2, 1].map((i) => cycle(addDaysKey(START, -28 * i), 28)), cycle(START)];
/** Что написано на карточке в день цикла day. */
const text = (today: string) => predictionText(predictNextPeriod({ cycles, today }), today)!;

describe('predictionText', () => {
  it('в последний день срока не обещает одну дату', () => {
    const { hi80 } = predictNextPeriod({ cycles, today: START });
    expect(text(addDaysKey(hi80!, -1)).title).toMatch(/^Ожидается до\s/);
    expect(text(hi80!).title).toBe('Ожидается со дня на день');
    expect(text(addDaysKey(hi80!, 1)).title).toBe('Пока не отмечена');
  });

  it('через три месяца не успокаивает: рядом стоит совет показаться врачу', () => {
    expect(text(addDaysKey(START, 89)).note).toContain('само по себе ни о чём не говорит');
    expect(text(addDaysKey(START, 90)).note).not.toContain('ни о чём не говорит');
  });
});

describe('строка «Что сейчас»', () => {
  const since = (kind: CycleEpisode['kind'], startDate: string, today: string, next: EpisodeKind | null = null, endDate?: string) =>
    defaultSince(next, [{ id: 'e', kind, startDate, endDate, createdAt: '', updatedAt: '' }], cycles, today);

  it('менструация вернулась — «Обычный цикл» с её первого дня, а не с сегодняшнего', () => {
    expect(since('postpartum', '2026-05-20', '2026-07-03')).toBe(START);
    // Давно, до начала записи или на гормонах — с сегодняшнего.
    expect(since('postpartum', '2026-05-20', '2026-09-01')).toBe('2026-09-01');
    expect(since('pregnancy', '2026-07-02', '2026-07-04')).toBe('2026-07-04');
    expect(since('hormonal_suppression', '2026-05-20', '2026-07-03')).toBe('2026-07-03');
  });

  it('закрыли запись по ошибке — тот же выбор предлагает открыть её, а не завести вторую', () => {
    expect(since('pregnancy', '2026-01-10', '2026-07-20', 'pregnancy', '2026-07-19')).toBe('2026-01-10');
    expect(since('pregnancy', '2024-01-10', '2026-07-20', 'pregnancy', '2024-09-01')).toBe('2026-07-20');
    expect(since('pregnancy', '2026-01-10', '2026-07-20', 'postpartum')).toBe('2026-07-20');
    expect(since('pregnancy', '2026-01-10', '2026-07-20', null, '2026-07-10')).toBe('2026-07-11');
    expect(defaultSince('pregnancy', [], cycles, '2026-07-20')).toBe('2026-07-20');
    // «После родов» выбрали на днях по ошибке — вернуться к той же беременности.
    const two = (born: string): CycleEpisode[] => [
      { id: 'p', kind: 'pregnancy', startDate: '2025-10-01', endDate: addDaysKey(born, -1), createdAt: '', updatedAt: '' },
      { id: 'b', kind: 'postpartum', startDate: born, createdAt: '', updatedAt: '' },
    ];
    expect(defaultSince('pregnancy', two('2026-07-19'), cycles, '2026-07-20')).toBe('2025-10-01');
    expect(defaultSince('pregnancy', two('2026-01-19'), cycles, '2026-07-20')).toBe('2026-07-20');
  });

  it('прогноза нет — причина одна и по делу', () => {
    const ended: CycleEpisode = { id: 'e', kind: 'pregnancy', startDate: '2025-01-01', endDate: '2025-10-01', createdAt: '', updatedAt: '' };
    const long = cycle('2026-05-01', 56);
    expect(noForecastReason({ ended, missed: long, cycles: [long], nCyclesUsed: 0 })).toMatch(/когда ответите/);
    expect(noForecastReason({ cycles: [{ ...long, excluded: 1 }], nCyclesUsed: 0 })).toMatch(/который учитывается/);
    expect(noForecastReason({ cycles: [cycle(START)], nCyclesUsed: 0 })).toBeUndefined();
    expect(noForecastReason({ ended, cycles, nCyclesUsed: 6 })).toBeUndefined();
  });
});
