import { describe, expect, it } from 'vitest';
import type { WorkoutExercise, WorkoutTemplateItem } from '../../../db/types';
import {
  amountChip,
  currentIndex,
  doneExercises,
  doneItem,
  finishTimes,
  flattenSets,
  forgetMinutes,
  formatElapsed,
  formatRest,
  keptKinds,
  kindMinutes,
  kmFromText,
  nextAfter,
  noteSetIndex,
  patchExercise,
  restAfter,
  restSec,
  whereLabel,
} from './liveProgram';

// «Тренировка А» владельца — та же, что в e2e/sport-templates.spec.ts (TEMPLATE_A).
const item = (type: WorkoutTemplateItem['type'], minutes: number, distanceKm: number | null, exercises: WorkoutExercise[]) => ({
  type,
  customLabel: null,
  customColor: null,
  minutes,
  distanceKm,
  exercises,
});
const ex = (e: Partial<WorkoutExercise> & { name: string }): WorkoutExercise => ({ sets: null, reps: null, ...e });

const TEMPLATE_A: WorkoutTemplateItem[] = [
  item('run', 12, 2, [ex({ name: 'Дорожка', note: '10,5–11,5 км/ч, уклон 1,5–2%' })]),
  item('strength', 45, null, [
    ex({ name: 'Подтягивания с поясом', sets: 4, reps: 6, repsTo: 8, weight: '+10–15 кг', rest: '2 мин', note: 'Разминка 1×5–6' }),
    ex({ name: 'Брусья с поясом', sets: 4, reps: 8, repsTo: 10, weight: '+15–20 кг', rest: '2 мин' }),
    ex({ name: 'Изометрия на шею', sets: 2, reps: 12, repsTo: 15, unit: 'sec', rest: '30 сек' }),
  ]),
  item('boxing', 11, null, [ex({ name: 'Раунд 1', reps: 3, unit: 'min', rest: '1 мин', note: 'Джеб с шагом, сайд-степ' })]),
];

const NB = '\u00A0';

describe('flattenSets — «Тренировка А»', () => {
  const sets = flattenSets(TEMPLATE_A);

  it('12 подходов: дорожка, 4 + 4 + 2 силовой, раунд', () => {
    expect(sets.map((x) => x.key)).toEqual([
      '0.0.0',
      '1.0.0', '1.0.1', '1.0.2', '1.0.3',
      '1.1.0', '1.1.1', '1.1.2', '1.1.3',
      '1.2.0', '1.2.1',
      '2.0.0',
    ]);
    expect(sets[2]).toMatchObject({ ki: 1, ei: 0, s: 1, n: 4, name: 'Подтягивания с поясом', kindLabel: 'Силовая' });
  });

  it('чипы: объём, вес, отдых; у дорожки без повторов — план вида', () => {
    expect(sets[0].chips).toEqual([`12${NB}мин`, `2${NB}км`]);
    expect(sets[0].note).toBe('10,5–11,5 км/ч, уклон 1,5–2%');
    expect(sets[1].chips).toEqual([`6–8${NB}повторов`, '+10–15 кг', 'отдых 2 мин']);
    expect(sets[9].chips).toEqual([`12–15${NB}сек`, 'отдых 30 сек']);
    expect(sets[11].chips).toEqual([`3${NB}мин`, 'отдых 1 мин']);
    expect(sets[1].restSec).toBe(120);
    expect(sets[0].restSec).toBeNull();
  });

  it('вид без упражнений — один подход с минутами и км вида', () => {
    const [only] = flattenSets([item('run', 30, 5.5, [])]);
    expect(only).toMatchObject({ key: '0.k', ei: -1, n: 1, name: 'Бег', chips: [`30${NB}мин`, `5,5${NB}км`] });
  });

  it('отдых — только перед подходом того же вида', () => {
    // Отмечено всё по порядку до i включительно — как главной кнопкой.
    const upTo = (i: number) => Object.fromEntries(sets.slice(0, i + 1).map((x) => [x.key, 1]));
    expect(restAfter(sets, 4, upTo(4))).toBe(120); // подтягивания 4 → брусья
    expect(restAfter(sets, 1, upTo(1))).toBe(120); // подтягивания 1 → 2
    expect(restAfter(sets, 10, upTo(10))).toBeNull(); // шея 2 → бокс
    expect(restAfter(sets, 0, upTo(0))).toBeNull(); // бег → силовая
    expect(restAfter(sets, 11, upTo(11))).toBeNull(); // последний
    // Шея 2 отмечена из «Вся программа» заранее — после шеи 1 дальше бокс, отдыха нет.
    expect(restAfter(sets, 9, { ...upTo(9), '1.2.1': 1 })).toBeNull();
  });

  it('текущий и следующий — первые неотмеченные', () => {
    expect(currentIndex(sets, {})).toBe(0);
    const done = { '0.0.0': 1, '1.0.0': 2, '1.0.2': 3 };
    expect(currentIndex(sets, done)).toBe(2);
    expect(nextAfter(sets, done, 2)).toBe(4);
    const all = Object.fromEntries(sets.map((x, i) => [x.key, i]));
    expect(currentIndex(sets, all)).toBe(-1);
    expect(nextAfter(sets, { ...all, '2.0.0': undefined as unknown as number }, 0)).toBe(11);
  });

  it('где был: подход у многоподходного, имя у одиночного', () => {
    expect(whereLabel(sets[2])).toBe('Подтягивания с поясом · подход 2');
    expect(whereLabel(sets[0])).toBe('Дорожка');
    // В отдыхе заметка цепляется к только что сделанному, а не к следующему.
    const done = { '0.0.0': 100, '1.0.0': 200 };
    expect(noteSetIndex(sets, done, true)).toBe(1);
    expect(noteSetIndex(sets, done, false)).toBe(2);
  });
});

describe('amountChip', () => {
  it('повторы склоняются по верхней границе', () => {
    expect(amountChip(ex({ name: 'x', reps: 2, repsTo: 3 }))).toBe(`2–3${NB}повтора`);
    expect(amountChip(ex({ name: 'x', reps: 1 }))).toBe(`1${NB}повтор`);
    expect(amountChip(ex({ name: 'x', reps: 20, unit: 'm' }))).toBe(`20${NB}м`);
    expect(amountChip(ex({ name: 'x' }))).toBe('');
  });
});

describe('restSec', () => {
  it.each([
    ['2 мин', 120],
    ['30 сек', 30],
    ['90 сек', 90],
    ['1,5 мин', 90],
    ['2–3 мин', 120],
    ['1:30', 90],
    ['45s', 45],
    ['2 min', 120],
    ['45 мин', 1800],
    ['1 мин 30 сек', 90],
    ['1м30с', 90],
    ['2 минуты', 120],
  ])('%s → %s', (s, n) => expect(restSec(s)).toBe(n));

  it.each([[undefined], [''], ['90'], ['отдых'], ['0 сек']])('%s → null', (s) => expect(restSec(s)).toBeNull());
});

describe('kindMinutes', () => {
  const sets = flattenSets(TEMPLATE_A);
  const t0 = 1_000_000;
  const min = (m: number) => t0 + m * 60_000;

  const end = min(70);

  it('вид с отметками — от отметки прошлого вида до своей последней', () => {
    const done = { '0.0.0': min(13), '1.0.0': min(18), '1.2.1': min(59) };
    expect(kindMinutes(TEMPLATE_A, sets, done, t0, end)).toEqual([13, 46, 11]);
  });

  it('по времени, а не по порядку формы: силовая раньше бега — бег от конца силовой, а не от старта', () => {
    const done: Record<string, number> = { '0.0.0': min(61), '2.0.0': min(65) };
    sets.filter((x) => x.ki === 1).forEach((x, j) => (done[x.key] = min(4 + j * 4)));
    expect(kindMinutes(TEMPLATE_A, sets, done, t0, end)).toEqual([21, 40, 4]);
  });

  it('отметили всё разом — время до «Закончить» делится по плану видов, сумма ровно прошедшее', () => {
    const done = Object.fromEntries(sets.map((x, j) => [x.key, min(60) + j * 1000]));
    expect(kindMinutes(TEMPLATE_A, sets, done, t0, end)).toEqual([12, 47, 11]);
    // Отметили в первую минуту, а потом занимались.
    const early = Object.fromEntries(sets.map((x, j) => [x.key, t0 + j * 1000]));
    expect(kindMinutes(TEMPLATE_A, sets, early, t0, min(50))).toEqual([9, 33, 8]);
    // «Закончить» забыли на два часа — до отметок.
    expect(kindMinutes(TEMPLATE_A, sets, done, t0, min(180))).toEqual([11, 39, 10]);
  });

  it('у вида нет минут в форме — его доля по минутам вида по умолчанию, а не одна минута', () => {
    const items = [item('run', 12, null, []), item('strength', 0, null, []), item('boxing', 0, null, [])];
    // 12 : 45 : 30 на 70 минут.
    expect(kindMinutes(items, flattenSets(items), {}, t0, end)).toEqual([10, 36, 24]);
  });

  it('виды через подход: время не считается дважды — 30 + 30 за час, а не 55 + 55', () => {
    const six = (name: string) => [ex({ name, sets: 6, reps: 10 })];
    const items = [item('strength', 45, null, six('Жим')), item('kettlebell', 30, null, six('Махи'))];
    const done = Object.fromEntries([0, 1, 2, 3, 4, 5].flatMap((s) => [[`0.0.${s}`, min(5 + s * 10)], [`1.0.${s}`, min(10 + s * 10)]]));
    expect(kindMinutes(items, flattenSets(items), done, t0, end)).toEqual([30, 30]);
  });

  it('доли минуты не копятся: 10,6 + 10,6 + 10,6 — 32, а не 33', () => {
    const done = { '0.0.0': min(10.6), '1.0.0': min(21.2), '2.0.0': min(31.8) };
    expect(kindMinutes(TEMPLATE_A, sets, done, t0, min(32)).reduce((a, b) => a + b)).toBe(32);
  });

  it('вид, отмеченный пачкой, получает остаток, а не план: силовая 45 мин при тренировке в 18', () => {
    const done = { '0.0.0': min(4), '1.0.0': min(18), '1.0.1': min(18) + 1000 };
    expect(kindMinutes(TEMPLATE_A, sets, done, t0, min(18)).slice(0, 2)).toEqual([4, 14]);
  });

  it('отметка сразу после старта — не меньше минуты', () => {
    expect(kindMinutes(TEMPLATE_A, sets, { '0.0.0': t0 + 5_000 }, t0, end)[0]).toBe(1);
  });

  it('без отметок экран — секундомер: пишется прошедшее время, а не минуты формы', () => {
    const run = [item('run', 30, null, [])];
    expect(kindMinutes(run, flattenSets(run), {}, t0, min(52))).toEqual([52]);
    const stretch = [item('stretch', 0, null, [])];
    expect(kindMinutes(stretch, flattenSets(stretch), {}, t0, min(20))).toEqual([20]);
  });

  it('открыл и сразу закончил или забыл закончить на полдня — минуты формы', () => {
    const run = [item('run', 30, null, [])];
    expect(kindMinutes(run, flattenSets(run), {}, t0, min(2))).toEqual([30]);
    expect(kindMinutes(run, flattenSets(run), {}, t0, min(700))).toEqual([30]);
  });
});

// Находка 2 от 23.12.2026: «готово» на пятой секунде и полчаса занятия — 1
// минута в записи; забыл закончить — 853 минуты и «14,2 ч за месяц».
describe('kindMinutes и finishTimes — забыл закончить, единственный вид, правка', () => {
  const t0 = 1_000_000;
  const min = (m: number) => t0 + m * 60_000;
  const run = [item('run', 30, null, [])];
  const runSets = flattenSets(run);
  const sets = flattenSets(TEMPLATE_A);
  const st = (items: WorkoutTemplateItem[], done: Record<string, number>, endedAt: number, minutes: Record<number, number> = {}) => ({
    items, done, startedAt: t0, endedAt, minutes, km: {} as Record<number, number | null>,
  });

  it('единственный вид без упражнений — до «Закончить», а не до отметки', () => {
    expect(kindMinutes(run, runSets, { '0.k': t0 + 5_000 }, t0, min(30))).toEqual([30]);
    expect(kindMinutes(run, runSets, { '0.k': min(20) }, t0, min(42))).toEqual([42]);
  });

  // «Готово» и «Закончить» в минутах от старта; null — без отметки.
  const treadmill = [item('run', 30, null, [ex({ name: 'Дорожка' })])];
  it.each([
    [5 / 60, 30, 30, false],
    [20, 42, 42, false],
    [4, 4.2, 4, false],
    // Отметке верим через час с лишним после неё, но не той, что нажали на старте.
    [40, 100, 100, false],
    [40, 101, 40, true],
    [40, 180, 40, true],
    [4, 100, 100, false],
    // Дальше пяти часов «Закончить» не верим вовсе.
    [280, 310, 280, true],
    [40, 840, 40, true],
    [null, 840, 30, true],
    [null, 2, 30, false],
  ])('один подход: готово на %s-й, конец на %s-й — %s мин', (mark, finish, want, forgot) => {
    for (const items of [run, treadmill]) {
      const one = flattenSets(items);
      const at = st(items, mark == null ? {} : { [one[0].key]: min(mark) }, min(finish));
      expect(finishTimes(at, one)).toMatchObject({ minutes: [want], forgot, endedAt: forgot ? min(want) : min(finish) });
    }
  });

  it('новая или снятая отметка сбрасывает правку минут только своего вида', () => {
    expect(forgetMinutes({ 0: 12, 1: 40 }, '1.0.2')).toEqual({ 0: 12 });
    expect(forgetMinutes({ 0: 12, 1: 40 }, '0.k')).toEqual({ 1: 40 });
  });

  it('забыл закончить: минуты из формы, конец — старт и сумма минут', () => {
    for (const done of [{}, { '0.k': min(840) }, { '0.k': t0 + 5_000 }] as Record<string, number>[]) {
      expect(finishTimes(st(run, done, min(853)), runSets)).toMatchObject({ minutes: [30], forgot: true, endedAt: min(30) });
    }
  });

  it('последняя отметка давно: виды — по отметкам, без 14 часов в конце; вид дольше пяти часов — из формы', () => {
    const done = { '0.0.0': min(13), '1.0.0': min(18), '1.2.1': min(59) };
    // Бокс не отмечен — в сумму не входит.
    expect(finishTimes(st(TEMPLATE_A, done, min(840)), sets)).toMatchObject({ keep: [true, true, false], minutes: [13, 46, 11], forgot: true, endedAt: min(59) });
    expect(finishTimes(st(TEMPLATE_A, { ...done, '2.0.0': min(840) }, min(841)), sets)).toMatchObject({ minutes: [13, 46, 11], endedAt: min(70) });
  });

  it('виды с отметками, а «Закончить» — больше часа спустя: минуты те же, конец — по ним', () => {
    const done = { '0.0.0': min(13), '1.0.0': min(18), '1.2.1': min(59) };
    expect(finishTimes(st(TEMPLATE_A, done, min(119)), sets)).toMatchObject({ minutes: [13, 46, 11], forgot: false, endedAt: min(119) });
    expect(finishTimes(st(TEMPLATE_A, done, min(130)), sets)).toMatchObject({ minutes: [13, 46, 11], forgot: true, endedAt: min(59) });
  });

  it('ровно пять часов — ещё тренировка, конец — «Закончить»', () => {
    expect(finishTimes(st(run, {}, min(300)), runSets)).toMatchObject({ minutes: [300], forgot: false, endedAt: min(300) });
  });

  it('своя правка — вместо посчитанного; у забытой двигает и конец', () => {
    expect(finishTimes(st(run, {}, min(40), { 0: 25 }), runSets)).toMatchObject({ counted: [40], minutes: [25], endedAt: min(40) });
    expect(finishTimes(st(run, {}, min(840), { 0: 55 }), runSets)).toMatchObject({ counted: [30], minutes: [55], endedAt: min(55) });
  });

  it('километры: нетронутые — из формы, исправленные и убранные — свои', () => {
    const at = st(TEMPLATE_A, {}, min(40));
    expect(finishTimes(at, sets).km).toEqual([2, null, null]);
    expect(finishTimes({ ...at, km: { 0: 3.25 } }, sets).km).toEqual([3.25, null, null]);
    expect(finishTimes({ ...at, km: { 0: null } }, sets).km).toEqual([null, null, null]);
  });

  it('километры из поля — как в форме: запятая и точка, до сотых, пусто и ноль — нет', () => {
    const [bike, other] = [item('bike', 45, 20, []), item('other', 60, 12.5, [])];
    expect(['3,25', '3.25', '3,', '0', ''].map((v) => kmFromText(bike, v))).toEqual([3.25, 3.25, 3, null, null]);
    // В форме км не вписывали — на итоге можно.
    expect(kmFromText(run[0], '5,2')).toBe(5.2);
    // «Другое» с километрами из импорта: у вида дистанции нет, а у записи есть.
    expect(kmFromText(other, '14,1')).toBe(14.1);
  });
});

describe('keptKinds', () => {
  const sets = flattenSets(TEMPLATE_A);
  it('вид без единой отметки в запись не идёт', () => {
    expect(keptKinds(TEMPLATE_A, sets, { '0.0.0': 1, '1.0.0': 2 })).toEqual([true, true, false]);
  });
  it('не отмечено ничего — вся программа формы', () => {
    expect(keptKinds(TEMPLATE_A, sets, {})).toEqual([true, true, true]);
  });
});

describe('doneItem — в запись идёт сделанное, а не план', () => {
  const sets = flattenSets(TEMPLATE_A);
  it('отмечены 2 подхода подтягиваний из 4 — в записи 2, брусьев и шеи нет', () => {
    const got = doneItem(TEMPLATE_A[1], 1, sets, { '1.0.0': 1, '1.0.1': 2 });
    expect(got.exercises).toEqual([{ ...TEMPLATE_A[1].exercises![0], sets: 2 }]);
  });
  it('сделанные — с номером в программе (итог правит их по нему), метка плана цела', () => {
    const it0 = { ...TEMPLATE_A[1], exercises: TEMPLATE_A[1].exercises!.map((e) => ({ ...e, plan: true as const })) };
    expect(doneExercises(it0, 1, sets, { '1.1.0': 1 })).toEqual([{ ei: 1, ex: { ...it0.exercises[1], sets: 1 } }]);
  });
  it('упражнение без подходов остаётся без них; вид без отметок — как в форме', () => {
    expect(doneItem(TEMPLATE_A[0], 0, sets, { '0.0.0': 1 })).toEqual(TEMPLATE_A[0]);
    expect(doneItem(TEMPLATE_A[1], 1, sets, {})).toEqual(TEMPLATE_A[1]);
  });
});

describe('patchExercise — «Вес и повторы» по ходу', () => {
  it('правит одно упражнение: границы по порядку, программа и остальные поля целы', () => {
    const before = structuredClone(TEMPLATE_A);
    const got = patchExercise(TEMPLATE_A, 1, 0, { reps: 8, repsTo: 6, weight: ' +12,5 кг ' });
    expect(got[1].exercises![0]).toEqual({ ...TEMPLATE_A[1].exercises![0], reps: 6, repsTo: 8, weight: '+12,5 кг' });
    expect(got[1].exercises!.slice(1)).toEqual(TEMPLATE_A[1].exercises!.slice(1));
    expect([got[0], got[2]]).toEqual([TEMPLATE_A[0], TEMPLATE_A[2]]);
    expect(flattenSets(got).map((x) => x.key)).toEqual(flattenSets(TEMPLATE_A).map((x) => x.key));
    expect(TEMPLATE_A).toEqual(before);
  });
  it('пустой вес и верхняя граница убираются из записи, единица остаётся', () => {
    expect(patchExercise(TEMPLATE_A, 1, 0, { reps: 6, repsTo: undefined, weight: '' })[1].exercises![0]).toStrictEqual({
      name: 'Подтягивания с поясом', sets: 4, reps: 6, rest: '2 мин', note: 'Разминка 1×5–6',
    });
    expect(patchExercise(TEMPLATE_A, 1, 2, { reps: 20, repsTo: undefined })[1].exercises![2]).toStrictEqual({
      name: 'Изометрия на шею', sets: 2, reps: 20, unit: 'sec', rest: '30 сек',
    });
  });
});

describe('patchExercise — метка плана и единица', () => {
  const one = (e: WorkoutExercise, patch: Parameters<typeof patchExercise>[3]) =>
    patchExercise([item('strength', 0, null, [e])], 0, 0, patch)[0].exercises![0];
  it('«Готово» снимает метку и без изменений', () => {
    const e = ex({ name: 'Подтягивания', sets: 4, reps: 6, repsTo: 8, weight: '+10–15 кг' });
    expect(one({ ...e, plan: true }, { reps: 6, repsTo: 8, weight: '+10–15 кг' })).toStrictEqual(e);
  });
  it('стёр секунды — единица остаётся, и вписанное потом — снова секунды', () => {
    const empty = one(ex({ name: 'Планка', sets: 3, reps: 60, unit: 'sec' }), { reps: null, repsTo: undefined, weight: '' });
    expect(empty).toStrictEqual({ name: 'Планка', sets: 3, reps: null, unit: 'sec' });
    expect(amountChip(empty)).toBe('');
    expect(one(empty, { reps: 45, repsTo: undefined, weight: '' })).toStrictEqual({ name: 'Планка', sets: 3, reps: 45, unit: 'sec' });
  });
});

describe('часы', () => {
  it('общее время: часы без ведущего нуля', () => {
    expect(formatElapsed(270_000)).toBe('04:30');
    expect(formatElapsed(1_120_000)).toBe('18:40');
    expect(formatElapsed(4_360_999)).toBe('1:12:40');
    expect(formatElapsed(-5)).toBe('00:00');
  });

  it('отдых — вверх до секунды', () => {
    expect(formatRest(102_000)).toBe('1:42');
    expect(formatRest(4_001)).toBe('0:05');
    expect(formatRest(0)).toBe('0:00');
  });
});
