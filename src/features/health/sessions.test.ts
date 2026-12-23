import { describe, expect, it } from 'vitest';
import type { Workout, WorkoutTemplate } from '../../db/types';
import { exerciseHistory, nextTemplate, sessions } from './sessions';

let n = 0;
const w = (date: string, p: Partial<Workout> = {}): Workout => {
  const ts = new Date(Date.parse(`${date}T12:00:00Z`) + ++n).toISOString();
  return {
    id: `w${n}`, createdAt: ts, updatedAt: ts, deletedAt: null, date, type: 'strength', minutes: 30, distanceKm: null,
    effort: null, note: '', source: 'manual', groupId: null, customLabel: null, customColor: null, ...p,
  };
};
const tpl = (name: string) => ({ id: name, name, items: [] }) as unknown as WorkoutTemplate;

describe('sessions', () => {
  it('виды одного занятия — одна строка, свежие первыми, имя шаблона и сумма минут', () => {
    const a = w('2026-12-19', { groupId: 'g', type: 'run', minutes: 12, templateName: 'Тренировка А' });
    const b = w('2026-12-19', { groupId: 'g', minutes: 45, templateName: 'Тренировка А' });
    const c = w('2026-12-21', { type: 'boxing' });
    const got = sessions([b, c, a]);
    expect(got.map((s) => [s.date, s.templateName, s.minutes, s.items.map((x) => x.type)])).toEqual([
      ['2026-12-21', null, 30, ['boxing']],
      ['2026-12-19', 'Тренировка А', 57, ['run', 'strength']],
    ]);
  });
  it('занятие, разорванное старым переносом, — две строки на своих днях', () => {
    expect(sessions([w('2026-12-19', { groupId: 'g' }), w('2026-12-20', { groupId: 'g' })])).toHaveLength(2);
  });
});

describe('exerciseHistory', () => {
  it('свежее первым, имя без учёта регистра и пробелов, чужих нет', () => {
    const up = (weight: string, name = 'Подтягивания') => ({ exercises: [{ name, sets: 4, reps: 6, weight }] });
    const rows = [w('2026-12-01', up('+5 кг')), w('2026-12-15', up('+10 кг', ' подтягивания ')), w('2026-12-20', up('60 кг', 'Тяга')), w('2026-12-21')];
    expect(exerciseHistory(rows, 'Подтягивания').map((p) => [p.date, p.exercise.weight])).toEqual([
      ['2026-12-15', '+10 кг'],
      ['2026-12-01', '+5 кг'],
    ]);
  });
  it('упражнение без названия из синка не роняет и ни с чем не совпадает', () => {
    const rows = [w('2026-12-01', { exercises: [{ sets: 3, reps: 10 } as never, { name: 'Тяга', sets: 4, reps: 8 }] })];
    expect(exerciseHistory(rows, 'Тяга')).toHaveLength(1);
    expect(exerciseHistory(rows, ' ')).toEqual([]);
  });
});

describe('nextTemplate', () => {
  const [A, B, C] = ['А', 'Б', 'В'].map(tpl);
  const today = '2026-12-23';
  const did = (name: string, date: string) => w(date, { templateName: name });
  it('через раз: после А — Б, после Б — А; третий, которым не пользуются, не лезет', () => {
    const rows = [did('А', '2026-12-19'), did('Б', '2026-12-21')];
    expect(nextTemplate([A, B, C], rows, today)?.name).toBe('А');
    expect(nextTemplate([A, B, C], [...rows, did('А', '2026-12-22')], today)?.name).toBe('Б');
  });
  it('пробовали один — следующий по списку из непробованных; ни одного — первый', () => {
    expect(nextTemplate([A, B, C], [did('А', '2026-12-21')], today)?.name).toBe('Б');
    expect(nextTemplate([A, B], [], today)?.name).toBe('А');
    expect(nextTemplate([], [], today)).toBeNull();
  });
  it('запись старше четырёх недель ходовым шаблон не делает', () => {
    expect(nextTemplate([A, B, C], [did('А', '2026-12-21'), did('В', '2026-10-01')], today)?.name).toBe('Б');
  });

  // У записей до 23.12.2026 имени шаблона нет, а переименованный шаблон своих
  // занятий по имени не находит — совет всегда был «первый шаблон».
  const full = (name: string, ...exercises: string[]) =>
    ({ id: name, name, items: [{ type: 'strength', exercises: exercises.map((n) => ({ name: n, sets: 3, reps: 8 })) }] }) as unknown as WorkoutTemplate;
  const [X, Y] = [full('А', 'Подтягивания', 'Брусья', 'Шея'), full('Б', 'Присед', 'Жим', 'Брусья')];
  const old = (names: string[], p: Partial<Workout> = {}) => w('2026-12-22', { exercises: names.map((name) => ({ name, sets: 3, reps: 8 })), ...p });
  it.each([
    ['два общих', ['подтягивания ', 'Брусья'], {}, 'Б'],
    ['имя старое, упражнения те же', ['Подтягивания', 'Шея', 'Планка'], { templateName: 'День 1' }, 'Б'],
    ['одно общее из одного', ['Шея'], {}, 'Б'],
    ['одно общее из двух — мало', ['Шея', 'Планка'], {}, 'А'],
    ['ничья — не угадывать', ['Брусья'], {}, 'А'],
    ['своё имя важнее упражнений', ['Присед', 'Жим'], { templateName: 'А' }, 'Б'],
    ['без упражнений', [], {}, 'А'],
  ])('занятие без имени шаблона — по упражнениям: %s', (_, names, p, want) => {
    expect(nextTemplate([X, Y], [old(names, p)], today)?.name).toBe(want);
  });
  it('упражнения занятия — со всех его видов', () => {
    const rows = [old(['Шея', 'Планка'], { groupId: 'g' }), old(['Подтягивания', 'Мост'], { groupId: 'g', type: 'stretch' })];
    expect(nextTemplate([X, Y], rows, today)?.name).toBe('Б');
  });
});
