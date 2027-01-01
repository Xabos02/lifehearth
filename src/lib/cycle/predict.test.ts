import { describe, expect, it } from 'vitest';
import {
  LUTEAL_PHASE_DAYS,
  estimateOvulation,
  fertileDays,
  fertilityMap,
  missedPeriodCycle,
  poolForPrediction,
  predictNextPeriod,
  startsCycleEarly,
} from './predict';
import { daysBetween } from './derive';
import type { Cycle, CycleDayLog, CycleEpisode, CycleOverride, LocalDate } from '../../db/cycleTypes';
import { addDaysKey } from '../dates';

const NOW = '2026-07-25T10:00:00.000Z';

/** Строит цепочку завершённых циклов заданных длин, начиная с start. */
function chain(start: LocalDate, lengths: number[], periodLen = 5): Cycle[] {
  const out: Cycle[] = [];
  let cursor = start;
  for (const len of lengths) {
    const end = addDaysKey(cursor, len - 1);
    out.push({
      startDate: cursor,
      endDate: end,
      lengthDays: len,
      periodEndDate: addDaysKey(cursor, periodLen - 1),
      periodLengthDays: periodLen,
      status: 'complete',
      excluded: 0,
      hasDataGaps: 0,
      startConfirmed: 0,
      derivedAt: NOW,
    });
    cursor = addDaysKey(cursor, len);
  }
  // Текущий цикл — от него и считается прогноз.
  out.push({
    startDate: cursor,
    periodEndDate: addDaysKey(cursor, periodLen - 1),
    periodLengthDays: periodLen,
    status: 'current',
    excluded: 0,
    hasDataGaps: 0,
    startConfirmed: 0,
    derivedAt: NOW,
  });
  return out;
}

describe('poolForPrediction', () => {
  it('отбрасывает исключённые и текущий, а цикл с неотмеченным днём менструации оставляет', () => {
    const cycles = chain('2026-01-01', [28, 29, 27]);
    cycles[0].excluded = 1;
    // Пропуск внутри менструации: derive ставит hasDataGaps, но длина — от
    // начала до начала — от него не врёт. Раньше такой цикл выпадал целиком.
    cycles[1].hasDataGaps = 1;
    const { pool } = poolForPrediction(cycles);
    expect(pool.map((c) => c.startDate)).toEqual([cycles[1].startDate, cycles[2].startDate]);
  });

  it('цикл, длину которого исказила неотмеченная менструация, не проходит и в широком фильтре', () => {
    // Длинные свои циклы расширяют фильтр до 90 дней, и 65 прошёл бы по
    // длине. Держит его только пометка derive: от 60 дней — пропущенная
    // менструация, пока человек не подтвердил начало.
    const cycles = chain('2026-01-01', [50, 55, 48, 65]);
    cycles[3].hasDataGaps = 1;
    const { pool, widened } = poolForPrediction(cycles);
    expect(widened).toBe(true);
    expect(pool.map((c) => c.lengthDays)).toEqual([50, 55, 48]);
  });

  it('исключение убирает из пула только сам цикл, а остальные не трогает', () => {
    // Широкий фильтр или узкий, решали уже без исключённых: из 28, 31 и 50
    // убрали 31 — и 50, которые выбросом и были, входили в прогноз.
    // confirmed — про этот длинный ответили «её не было»: такие у неё бывают.
    const lens = (lengths: number[], excluded: number[], confirmed?: number) => {
      const cycles = chain('2026-01-01', lengths);
      for (const i of excluded) cycles[i].excluded = 1;
      if (confirmed !== undefined) cycles[confirmed].startConfirmed = 1;
      return poolForPrediction(cycles).pool.map((c) => c.lengthDays);
    };
    expect(lens([28, 31, 50], [1])).toEqual([28]);
    expect(lens([28, 29, 50, 52, 51, 53], [2], 3)).toEqual([28, 29, 52, 51, 53]);
    // Не считать все прежние, а циклы теперь длинные: прогноз — по ним, а не «нет».
    expect(lens([28, 28, 28, 50, 52], [0, 1, 2], 3)).toEqual([50, 52]);
    // И один оставшийся прежний их не перевешивает: длинных среди учтённых больше.
    expect(lens([28, 28, 28, 28, 50, 52, 51], [0, 1, 2], 4)).toEqual([28, 50, 52, 51]);
  });

  it('подтверждённый пользователем цикл с пропусками остаётся в пуле', () => {
    const cycles = chain('2026-01-01', [28, 29]);
    cycles[0].hasDataGaps = 1;
    cycles[0].startConfirmed = 1;
    const { pool } = poolForPrediction(cycles);
    expect(pool).toHaveLength(2);
  });

  it('отбрасывает выбросы по длине, но не клинически короткие циклы', () => {
    const cycles = chain('2026-01-01', [22, 28, 29, 120]);
    const { pool, widened } = poolForPrediction(cycles);
    // 22 дня — короткий цикл, а не ошибка данных: остаётся.
    // 120 дней — пропущенная менструация: уходит.
    expect(pool.map((c) => c.lengthDays)).toEqual([22, 28, 29]);
    expect(widened).toBe(false);
  });

  it('расширяет фильтр, если по обычному отсеялась половина', () => {
    // У человека с длинными циклами обычный фильтр выбросил бы почти всё, и
    // прогноз не построился бы никогда.
    const cycles = chain('2026-01-01', [55, 60, 48, 52]);
    const { pool, widened } = poolForPrediction(cycles);
    expect(widened).toBe(true);
    expect(pool).toHaveLength(4);
  });

  it('исключает циклы, пересекающиеся с эпизодом', () => {
    const cycles = chain('2026-01-01', [28, 28, 28]);
    const episodes: CycleEpisode[] = [
      {
        id: 'e1',
        kind: 'pregnancy',
        startDate: '2026-02-01',
        endDate: '2026-02-20',
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    const { pool } = poolForPrediction(cycles, episodes);
    // Средний цикл (01-29…02-25) накрывает эпизод, первый был до него. Какими
    // циклы станут после беременности, прежние не говорят: счёт начат заново.
    expect(pool.map((c) => c.startDate)).toEqual(['2026-02-26']);
    // Пока эпизод идёт, прежние циклы остаются: статистика о них верна.
    const ongoing = [{ ...episodes[0], endDate: undefined }];
    expect(poolForPrediction(cycles, ongoing).pool.map((c) => c.startDate)).toEqual(['2026-01-01']);
  });
});

describe('забытая менструация в начале учёта', () => {
  const lens = (lengths: number[], confirmed: number[] = []) => {
    const cycles = chain('2026-01-01', lengths);
    for (const i of confirmed) cycles[i].startConfirmed = 1;
    return poolForPrediction(cycles).pool.map((c) => c.lengthDays);
  };
  const asked = (lengths: number[], patch: (c: Cycle[]) => void = () => undefined) => {
    const cycles = chain('2026-01-01', lengths);
    patch(cycles);
    return missedPeriodCycle(cycles)?.lengthDays;
  };

  it('56 дней рядом с 28 среднюю не раздувают: было «в среднем 42»', () => {
    expect(lens([28, 56])).toEqual([28]);
    expect(lens([56, 28])).toEqual([28]);
    expect(lens([28, 28, 56, 56])).toEqual([28, 28]);
    expect(lens([56])).toEqual([]);
  });

  it('пока циклов один-два, спрашивает о длинном, а не молчит', () => {
    expect(asked([28, 56])).toBe(56);
    expect(asked([56])).toBe(56);
    // Больше 60 дней в расчёт не шло и раньше — но и причины никто не называл.
    expect(asked([65], (c) => { c[0].hasDataGaps = 1; })).toBe(65);
    expect(asked([28, 28, 56])).toBeUndefined();
    expect(asked([28, 40])).toBeUndefined();
  });

  it('«цикл правда такой» — считает его и больше не спрашивает', () => {
    expect(lens([56], [0])).toEqual([56]);
    expect(lens([28, 56], [1])).toEqual([28, 56]);
    expect(lens([95], [0])).toEqual([95]);
    expect(asked([56], (c) => { c[0].startConfirmed = 1; })).toBeUndefined();
  });

  it('и в длинной истории: было «в среднем 46,7» без единого вопроса', () => {
    expect([lens([56, 28, 56]), asked([56, 28, 56])]).toEqual([[28], 56]);
    expect([lens([28, 56, 57]), asked([28, 56, 57])]).toEqual([[28], 57]);
    // Все длиннее 60: в расчёт не шли, а спросить было некому.
    expect(asked([65, 66, 67], (cs) => { for (const c of cs) c.hasDataGaps = 1; })).toBe(67);
    // Один ответ «её не было» — и про остальные такие же.
    expect(lens([28, 56, 57], [2])).toEqual([28, 56, 57]);
    // Обычных большинство — ответ ничего не меняет, и вопроса нет.
    expect([lens([28, 28, 56]), asked([28, 28, 56])]).toEqual([[28, 28], undefined]);
  });

  it('один ответ «её не было» не отключает защиту насовсем', () => {
    expect(lens([28, 50, 28, 56], [1])).toEqual([28, 28]);
    const cycles = chain('2026-01-01', [30, 48, 30, 85]);
    cycles[1].startConfirmed = 1;
    cycles[3].hasDataGaps = 1;
    expect(poolForPrediction(cycles).pool.map((c) => c.lengthDays)).toEqual([30, 30]);
  });

  it('длинных явное большинство — они её, и один обычный этого не меняет', () => {
    for (const own of [[45, 47, 46, 48, 47, 46], [44, 50, 49, 51, 52, 48], [28, 50, 50, 50, 50]]) {
      expect(asked(own)).toBeUndefined();
      expect(lens(own).length).toBeGreaterThanOrEqual(own.length - 1);
    }
    // 46 рядом с 44 — не «вдвое длиннее».
    expect([lens([44, 46]), asked([44, 46])]).toEqual([[44, 46], undefined]);
  });

  it('две забытые уже признаны — третью такую же нормой не считает', () => {
    const forgot = (cs: Cycle[]) => { for (const c of cs.slice(0, 2)) { c.excluded = 1; c.excludeReason = 'missed_period'; } };
    expect(asked([56, 56, 56], forgot)).toBe(56);
  });

  it('о давнем цикле, который на прогноз не влияет, не спрашивает', () => {
    expect(asked([...Array(13).fill(50), ...Array(12).fill(28)])).toBeUndefined();
  });

  it('исключённый вручную и беременность — не повод спрашивать', () => {
    expect(asked([56], (c) => { c[0].excluded = 1; })).toBeUndefined();
    const cycles = chain('2026-01-01', [300]);
    const episodes: CycleEpisode[] = [
      { id: 'e1', kind: 'pregnancy', startDate: '2026-02-01', endDate: '2026-10-20', createdAt: NOW, updatedAt: NOW },
    ];
    expect(missedPeriodCycle(cycles, episodes)).toBeUndefined();
  });

  it('длинные циклы подряд остаются её циклами', () => {
    expect(lens([50, 52, 49])).toEqual([50, 52, 49]);
  });
});

describe('predictNextPeriod', () => {
  it('без данных прогноза нет', () => {
    const r = predictNextPeriod({ cycles: [], today: '2026-07-25' });
    expect(r.confidence).toBe('none');
    expect(r.predictedStart).toBeUndefined();
  });

  it('при одном-двух циклах честно помечает опору на популяционные данные', () => {
    const cycles = chain('2026-06-01', [28]);
    const r = predictNextPeriod({ cycles, today: '2026-07-05' });
    expect(r.confidence).toBe('population_prior');
    expect(r.nCyclesUsed).toBe(1);
    // Центр тянется к популяционным 29 дням, а не равен её единственным 28.
    expect(r.centerLength).toBeGreaterThan(28);
    expect(r.centerLength).toBeLessThan(29);
  });

  it('на стабильных циклах даёт узкий интервал и центр рядом с её длиной', () => {
    const cycles = chain('2026-01-01', [28, 28, 28, 28, 28, 28, 28, 28]);
    const last = cycles[cycles.length - 1].startDate;
    const r = predictNextPeriod({ cycles, today: addDaysKey(last, 10) });
    expect(r.confidence).toBe('normal');
    expect(Math.round(r.centerLength!)).toBe(28);
    // Прогноз — ровно через 28 дней от начала текущего цикла.
    expect(r.predictedStart).toBe(addDaysKey(last, 28));
    // Интервал не схлопывается в ноль даже при идеально ровных данных:
    // обещать нулевую погрешность нельзя.
    expect(daysBetween(r.lo80!, r.hi80!)).toBeGreaterThanOrEqual(2);
  });

  it('80-процентный интервал всегда шире 50-процентного', () => {
    const cycles = chain('2026-01-01', [26, 30, 28, 31, 27, 29]);
    const last = cycles[cycles.length - 1].startDate;
    const r = predictNextPeriod({ cycles, today: addDaysKey(last, 5) });
    expect(daysBetween(r.lo80!, r.hi80!)).toBeGreaterThan(daysBetween(r.lo50!, r.hi50!));
    expect(r.lo80! <= r.lo50!).toBe(true);
    expect(r.hi80! >= r.hi50!).toBe(true);
  });

  it('при большом разбросе понижает уверенность', () => {
    const cycles = chain('2026-01-01', [22, 40, 25, 38, 23, 41]);
    const last = cycles[cycles.length - 1].startDate;
    const r = predictNextPeriod({ cycles, today: addDaysKey(last, 5) });
    expect(r.confidence).toBe('very_wide');
  });

  it('замечает дрейф длины и расширяет интервал', () => {
    // Первые циклы короткие, последние заметно длиннее — перименопауза или
    // послеродовой период выглядят именно так.
    const steady = chain('2026-01-01', [27, 27, 27, 27, 27, 27]);
    const drifting = chain('2026-01-01', [27, 27, 27, 34, 35, 36]);
    const a = predictNextPeriod({
      cycles: steady,
      today: addDaysKey(steady[steady.length - 1].startDate, 5),
    });
    const b = predictNextPeriod({
      cycles: drifting,
      today: addDaysKey(drifting[drifting.length - 1].startDate, 5),
    });
    expect(b.drift).toBe(true);
    expect(a.drift).toBe(false);
    expect(b.sigma!).toBeGreaterThan(a.sigma!);
    // Центр смещён в сторону последних циклов, а не остался на медиане всех.
    expect(b.centerLength!).toBeGreaterThan(30);
  });

  it('называет ту причину широкого интервала, из-за которой он и широк', () => {
    const reason = (lengths: number[]) => {
      const cycles = chain('2026-01-01', lengths);
      const r = predictNextPeriod({
        cycles,
        today: addDaysKey(cycles[cycles.length - 1].startDate, 3),
      });
      return [r.confidence, r.wideBecause];
    };
    // Четыре ровных цикла: до шести разброс популяционный, и интервал широк
    // не из-за её длин — экран писал «циклы заметно разной длины».
    expect(reason([28, 28, 28, 28])).toEqual(['wide', 'few_cycles']);
    // σ > 5 при размахе в 8 дней: «разница больше двух недель» была неправдой.
    expect(reason([24, 32, 28, 24, 32, 28])).toEqual(['very_wide', 'variability']);
    expect(reason([22, 40, 25, 38, 23, 41])).toEqual(['very_wide', 'spread']);
    // Разброс свой маленький, широким интервал сделал сдвиг последних циклов.
    expect(reason([27, 27, 27, 30, 31, 31])).toEqual(['wide', 'drift']);
    expect(reason([26, 30, 28, 26, 30, 28])).toEqual(['wide', 'variability']);
    expect(reason([28, 28, 28, 28, 28, 28])).toEqual(['normal', undefined]);
  });

  it('внутри эпизода прогноза нет', () => {
    const cycles = chain('2026-01-01', [28, 28]);
    const last = cycles[cycles.length - 1].startDate;
    const episodes: CycleEpisode[] = [
      { id: 'e1', kind: 'pregnancy', startDate: last, createdAt: NOW, updatedAt: NOW },
    ];
    const r = predictNextPeriod({ cycles, episodes, today: addDaysKey(last, 30) });
    expect(r.confidence).toBe('none');
    expect(r.predictedStart).toBeUndefined();
  });

  it('счёт «больше ожидаемого» начинается, когда прошёл весь обещанный срок', () => {
    // Было: от середины прогноза. «Между 17 и 29 июля» — и 25-го же «прошло на
    // 2 дня больше ожидаемого».
    const cycles = chain('2026-01-01', [28, 28, 28, 28]);
    const last = cycles[cycles.length - 1].startDate;
    const { hi80 } = predictNextPeriod({ cycles, today: last });
    const past = (today: LocalDate) => predictNextPeriod({ cycles, today }).daysPastPrediction;
    expect(past(addDaysKey(last, 20))).toBe(0);
    expect(past(addDaysKey(last, 33))).toBe(0);
    expect(past(hi80!)).toBe(0);
    expect(past(addDaysKey(hi80!, 1))).toBe(1);
    expect(past(addDaysKey(hi80!, 20))).toBe(20);
  });
});

describe('estimateOvulation', () => {
  it('ставит овуляцию за 13 дней до прогноза', () => {
    const cycles = chain('2026-01-01', [28, 28, 28, 28, 28, 28]);
    const last = cycles[cycles.length - 1].startDate;
    const p = predictNextPeriod({ cycles, today: addDaysKey(last, 5) });
    const ov = estimateOvulation(p);
    expect(ov.basis).toBe('calendar');
    expect(daysBetween(ov.centerDate!, p.predictedStart!)).toBe(LUTEAL_PHASE_DAYS);
  });

  it('складывает неопределённости: оценка овуляции всегда шире прогноза', () => {
    const cycles = chain('2026-01-01', [27, 29, 28, 30, 26, 29]);
    const last = cycles[cycles.length - 1].startDate;
    const p = predictNextPeriod({ cycles, today: addDaysKey(last, 5) });
    const ov = estimateOvulation(p);
    expect(ov.sigma!).toBeGreaterThan(p.sigma!);
  });

  it('при очень большом разбросе овуляцию не показывает вообще', () => {
    const cycles = chain('2026-01-01', [22, 40, 25, 38, 23, 41]);
    const last = cycles[cycles.length - 1].startDate;
    const p = predictNextPeriod({ cycles, today: addDaysKey(last, 5) });
    const ov = estimateOvulation(p);
    expect(ov.basis).toBe('none');
    expect(ov.centerDate).toBeUndefined();
  });

  it('использует собственную длину лютеиновой фазы, если она наблюдалась', () => {
    const cycles = chain('2026-01-01', [28, 28, 28, 28, 28, 28]);
    const last = cycles[cycles.length - 1].startDate;
    const p = predictNextPeriod({ cycles, today: addDaysKey(last, 5) });
    const ov = estimateOvulation(p, [11, 11, 12]);
    expect(daysBetween(ov.centerDate!, p.predictedStart!)).toBe(11);
  });
});

describe('fertilityMap', () => {
  const cycles = chain('2026-01-01', [28, 28, 28, 28, 28, 28]);
  const last = cycles[cycles.length - 1].startDate;
  const p = predictNextPeriod({ cycles, today: addDaysKey(last, 5) });
  const ov = estimateOvulation(p);
  const map = fertilityMap(ov, last, 40);

  it('вероятность максимальна не позже дня овуляции', () => {
    const peak = map.reduce((a, b) => (b.probability > a.probability ? b : a));
    expect(peak.date <= ov.centerDate!).toBe(true);
  });

  it('окно заканчивается днём овуляции, а не тянется после', () => {
    const center = map.find((d) => d.date === ov.centerDate!)!;
    const after3 = map.find((d) => d.date === addDaysKey(ov.centerDate!, 3))!;
    const before3 = map.find((d) => d.date === addDaysKey(ov.centerDate!, -3))!;
    expect(after3.probability).toBeLessThan(center.probability);
    // За три дня ДО овуляции вероятность выше, чем через три дня ПОСЛЕ —
    // это и есть асимметрия окна по Wilcox.
    expect(before3.probability).toBeGreaterThan(after3.probability);
  });

  it('все вероятности лежат в 0..1', () => {
    for (const d of map) {
      expect(d.probability).toBeGreaterThanOrEqual(0);
      expect(d.probability).toBeLessThanOrEqual(1);
    }
  });

  it('чем шире неопределённость, тем более размазана карта', () => {
    const sharp = fertilityMap({ ...ov, sigma: 1 }, last, 40);
    const blurry = fertilityMap({ ...ov, sigma: 6 }, last, 40);
    const peakOf = (m: typeof map) => Math.max(...m.map((d) => d.probability));
    expect(peakOf(sharp)).toBeGreaterThan(peakOf(blurry));
  });

  it('без оценки овуляции карта пустая', () => {
    expect(fertilityMap({ basis: 'none' }, last, 10)).toEqual([]);
  });
});

describe('fertileDays: две ступени из одного расчёта', () => {
  /** Дни цикла каждой ступени: «9–18» читается и сверяется глазами. */
  function levels(lengths: number[], period: number[] = []) {
    const cycles = chain('2026-01-01', lengths);
    const start = cycles[cycles.length - 1].startDate;
    const map = fertileDays(
      predictNextPeriod({ cycles, today: addDaysKey(start, 5) }),
      new Set(period.map((d) => addDaysKey(start, d - 1))),
    );
    const of = (level: string) =>
      [...map].filter(([, l]) => l === level).map(([date]) => daysBetween(start, date) + 1);
    return { likely: of('likely'), all: [...map.keys()].map((date) => daysBetween(start, date) + 1) };
  }
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

  it('ровный цикл 28: ярко шесть дней, вокруг — по два-четыре', () => {
    // Было одинаковой чертой: 22 дня (3–24) на трёх циклах и 16 (6–21) на шести.
    expect(levels([28, 28, 28])).toEqual({ likely: range(11, 16), all: range(7, 20) });
    expect(levels(Array(6).fill(28))).toEqual({ likely: range(11, 16), all: range(9, 18) });
    expect(levels(Array(12).fill(28))).toEqual({ likely: range(11, 16), all: range(9, 18) });
  });

  it('до трёх циклов яркой ступени нет: своих данных ещё мало', () => {
    for (const lengths of [[28], [24], [28, 28]]) {
      const r = levels(lengths);
      expect(r.likely, String(lengths)).toEqual([]);
      expect(r.all.length, String(lengths)).toBe(14);
    }
  });

  it('на отмеченной менструации гаснет только бледная ступень', () => {
    // При цикле 21 день окно честно заходит на последние дни менструации:
    // спрятать и его — убрать почти четверть настоящих фертильных дней.
    const plain = levels(Array(6).fill(21));
    const r = levels(Array(6).fill(21), [1, 2, 3, 4, 5]);
    expect(r.likely).toEqual(range(4, 9));
    expect(plain.all).toContain(3);
    expect(r.all).toEqual(range(4, 11));
  });

  it('циклы слишком разные или их нет — пусто', () => {
    expect(levels([22, 40, 28]).all).toEqual([]);
    expect(levels([]).all).toEqual([]);
  });
});

describe('startsCycleEarly: «Скудно» в середине цикла', () => {
  /** Менструации по пять дней через lengths; отметка — на день day последнего
   *  цикла, later — с какого дня отмечено после неё, excluded — какие циклы
   *  (по порядку) человек не считает, pregnantFrom — с какого дня беременность. */
  function early(lengths: number[], day: number, later: number[] = [], excluded: number[] = [], pregnantFrom?: number) {
    const starts = ['2026-01-01'];
    for (const len of lengths) starts.push(addDaysKey(starts[starts.length - 1], len));
    const last = starts[starts.length - 1];
    const days = [...starts, ...later.map((n) => addDaysKey(last, n - 1))].flatMap((s) =>
      [0, 1, 2, 3, 4].map((i) => ({ date: addDaysKey(s, i), bleeding: 'medium' }) as CycleDayLog),
    );
    const overrides = excluded.map((i) => ({ startDate: starts[i], excluded: 1 }) as CycleOverride);
    const episodes = pregnantFrom
      ? [{ id: 'e1', kind: 'pregnancy', startDate: addDaysKey(last, pregnantFrom - 1) } as CycleEpisode]
      : [];
    return startsCycleEarly({ days, overrides, episodes }, addDaysKey(last, day - 1));
  }

  it('спрашивает до нижней границы прогноза, в срок — нет', () => {
    expect(early([28, 28, 28], 17)).toBe(true);
    expect(early([28, 28, 28], 19)).toBe(true);
    expect(early([35, 35, 35], 17)).toBe(true);
    expect(early([28, 28, 28], 26)).toBe(false);
    expect(early(Array(6).fill(21), 21)).toBe(false);
  });

  it('пока своих циклов нет — по самому короткому обычному', () => {
    expect(early([], 19)).toBe(true);
    expect(early([], 23)).toBe(false);
  });

  it('в менструации и сразу после неё новый цикл не начинается — и вопроса нет', () => {
    expect(early([28, 28, 28], 6)).toBe(false);
    expect(early([28, 28, 28], 12)).toBe(false);
    expect(startsCycleEarly({ days: [], overrides: [], episodes: [] }, '2026-01-01')).toBe(false);
  });

  it('день задним числом: следующая менструация отмечена позже — спрашивает', () => {
    expect(early([28, 28, 28], 19, [29])).toBe(true);
  });

  it('день вплотную к уже отмеченной менструации её продлевает — вопроса нет', () => {
    expect(early(Array(6).fill(28), 25, [26])).toBe(false);
    // И повторная отметка первого дня подтверждённого раннего цикла.
    expect(early(Array(6).fill(28), 20, [20])).toBe(false);
  });

  it('во время беременности и на контрацепции о начале менструации не спрашивает', () => {
    expect(early([28, 28, 28], 19)).toBe(true);
    expect(early([28, 28, 28], 19, [], [], 10)).toBe(false);
  });

  it('исключённые циклы в срок не входят — как и в прогноз на экране', () => {
    expect(early([26, 40, 41], 28)).toBe(true);
    expect(early([26, 40, 41], 28, [], [1, 2])).toBe(false);
  });
});
