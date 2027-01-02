import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import { logMeasure, ownMeasures, saveOwnMeasure } from '../features/health/measures';
import { setLang } from './i18n';
import { buildReport } from './report';

// den-10: «Отчёт по всем разделам» не содержал привычек, тренировок, замеров и
// отметок сил, а замороженные дела писал открытыми и просроченными.

const TODAY = '2026-12-27';
const base = (id: string, createdAt = '2026-01-01T09:00:00.000Z') => ({ id, createdAt, updatedAt: createdAt, deletedAt: null });

const task = (id: string, over: object = {}) => ({
  ...base(id), title: id, notes: '', projectId: null, goalId: null, priority: 0, dueDate: null, dueTime: null, duration: null,
  remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 0, ...over,
});
const habit = (id: string, over: object = {}) => ({
  ...base(id), name: id, emoji: '', color: '#fff', schedule: { type: 'daily' }, target: null, unit: '', goalId: null,
  archivedAt: null, sortOrder: 0, ...over,
});
const habitLog = (habitId: string, date: string, over: object = {}) => ({ ...base(`${habitId}:${date}`), habitId, date, value: null, ...over });
const workout = (id: string, over: object = {}) => ({
  ...base(id), date: TODAY, type: 'run', minutes: 30, distanceKm: null, effort: null, note: '', source: 'manual',
  groupId: null, customLabel: null, customColor: null, ...over,
});

/** Строки одного раздела отчёта, без заголовка. */
const section = (text: string, title: string) =>
  text.split('\n## ').find((s) => s.startsWith(title))?.split('\n').slice(1).filter(Boolean) ?? null;

describe('отчёт по всем разделам', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${TODAY}T12:00:00`));
    setLang('ru');
    await Promise.all(db.tables.map((t) => t.clear()));
  });
  afterEach(() => {
    vi.useRealTimers();
    setLang('ru');
  });

  it('замороженные дела — не открытые и не просроченные', async () => {
    const frozenAt = '2026-12-01T09:00:00.000Z';
    await db.tasks.bulkPut([
      task('a', { dueDate: '2026-12-20' }),
      task('b', { dueDate: '2026-12-20', frozenAt }),
      task('c', { frozenAt }),
      task('d', { completedAt: '2026-12-20T09:00:00.000Z' }),
    ] as never[]);
    expect(section((await buildReport()).text, 'Задачи')).toEqual(['- Открыто: **1**', '- Просрочено: **1**', '- Выполнено всего: **1**']);
  });

  it('привычки: сделано из запланированных за 30 дней; до создания, в заморозке и сегодня без отметки — не пропуск', async () => {
    await db.habits.bulkPut([
      habit('Вода', { sortOrder: 1 }),
      // Заведена 25-го: в счёте два прожитых дня, а не тридцать.
      habit('Зарядка', { ...base('Зарядка', new Date('2026-12-25T10:00:00').toISOString()), sortOrder: 2 }),
      habit('Чтение', { sortOrder: 3, frozenRanges: [{ from: '2026-11-01', origin: 'manual' }] }),
      habit('Отжимания', { sortOrder: 4, target: 30, unit: 'раз' }),
      habit('Разморожена', { sortOrder: 5, frozenRanges: [{ from: '2026-11-01', to: '2026-12-26', origin: 'section' }] }),
      habit('Архивная', { archivedAt: '2026-12-01T09:00:00.000Z' }),
      habit('Удалённая', { deletedAt: '2026-12-01T09:00:00.000Z' }),
    ] as never[]);
    await db.habitLogs.bulkPut([
      habitLog('Вода', TODAY),
      habitLog('Вода', '2026-12-26'),
      habitLog('Вода', '2026-11-28'),
      habitLog('Вода', '2026-11-27'), // за окном
      habitLog('Вода', '2026-12-10', { deletedAt: '2026-12-10T09:00:00.000Z' }), // отметку сняли
      habitLog('Зарядка', '2026-12-26'),
      habitLog('Разморожена', '2026-10-05'), // отметки были, а считать за окно нечего
      habitLog('Отжимания', '2026-12-26', { value: 30 }),
      habitLog('Отжимания', '2026-12-25', { value: 10 }), // не добрал до цели
    ] as never[]);
    expect(section((await buildReport()).text, 'Привычки (за 30 дней)')).toEqual([
      '- **Вода** — 3 из 30 дней',
      '- **Зарядка** — 1 из 2 дней',
      '- **Чтение** — заморожена с 1 ноября',
      '- **Отжимания** — 1 из 29 дней',
      '- **Разморожена** — считать пока нечего',
    ]);
  });

  it('привычка «N раз в неделю»: сколько раз за 30 дней и норма, без «пропущенных» дней', async () => {
    const schedule = { type: 'timesPerWeek', times: 3 };
    await db.habits.bulkPut([
      habit('Зал', { schedule }),
      habit('Бассейн', { schedule, sortOrder: 1, frozenRanges: [{ from: '2026-12-20', origin: 'manual' }] }),
    ] as never[]);
    await db.habitLogs.bulkPut(['2026-11-27', '2026-12-21', '2026-12-23', '2026-12-26'].map((d) => habitLog('Зал', d)) as never[]);
    expect(section((await buildReport()).text, 'Привычки (за 30 дней)')).toEqual([
      '- **Зал** — 3 раза, норма 3 раза в неделю',
      '- **Бассейн** — 0 раз, норма 3 раза в неделю, заморожена с 20 декабря',
    ]);
  });

  it('«бросаю»: дни без срыва за 30 дней; срыв сегодня уже в счёте', async () => {
    const quit = { schedule: { type: 'weekdays', weekdays: [] }, target: 1 };
    await db.habits.bulkPut([
      habit('Курение', { ...quit, quitSince: '2026-01-10' }),
      habit('Сладкое', { ...quit, quitSince: '2026-12-20', sortOrder: 1 }),
      habit('Кофе', { ...quit, quitSince: TODAY, sortOrder: 2 }),
    ] as never[]);
    await db.habitLogs.bulkPut([habitLog('Курение', '2026-12-10', { value: 0 }), habitLog('Сладкое', TODAY, { value: 0 })] as never[]);
    expect(section((await buildReport()).text, 'Привычки (за 30 дней)')).toEqual([
      '- **Курение** — бросаю с 10 января 2026, 28 из 29 дней без срыва',
      '- **Сладкое** — бросаю с 20 декабря 2026, 7 из 8 дней без срыва',
      '- **Кофе** — бросаю с 27 декабря 2026',
    ]);
    setLang('en');
    expect((await buildReport()).text).toContain('- **Курение** — quitting since January 10, 2026, 28 of 29 days without a slip');
  });

  it('тренировки: занятий и время за 30 дней, строкой на вид; старые и будущие не в счёт', async () => {
    await db.workouts.bulkPut([
      workout('w1', { distanceKm: 5.2 }),
      workout('w2', { date: '2026-12-20', type: 'strength', minutes: 45, groupId: 'g' }),
      workout('w3', { date: '2026-12-20', type: 'custom', customLabel: 'Йога', minutes: 0, groupId: 'g' }),
      workout('w4', { date: '2026-11-27', minutes: 500 }),
      workout('w5', { date: '2027-01-02', minutes: 500 }),
      workout('w6', { date: '2026-02-31', minutes: 500 }), // битый день старого импорта
    ] as never[]);
    expect(section((await buildReport()).text, 'Тренировки (за 30 дней)')).toEqual([
      '- Всего: **2 тренировки** · 1\u00A0ч 15\u00A0мин',
      '- Силовая: 1 раз · 45\u00A0мин',
      '- Бег: 1 раз · 30\u00A0мин · 5,2 км',
      '- Йога: 1 раз',
    ]);
  });

  it('замеры: последний с датой и среднее за 30 дней; давление — парой, сон — часами', async () => {
    await logMeasure('weight', '2026-12-01', 80);
    await logMeasure('weight', '2026-12-26', 78.4);
    await logMeasure('sleep', '2026-12-27', 7.5);
    await logMeasure('bpSys', '2026-08-01', 120);
    await logMeasure('bpDia', '2026-08-01', 80);
    const report = await buildReport();
    expect(section(report.text, 'Замеры')).toEqual([
      '- Вес: **78,4 кг** (26\u00A0декабря\u00A02026), в среднем за 30 дней 79,2 кг',
      '- Сон: **7\u00A0ч 30\u00A0мин** (27\u00A0декабря\u00A02026)',
      '- Давление: **120 / 80 мм рт. ст.** (1\u00A0августа\u00A02026)',
    ]);
    // По этим спискам экран говорит, что внутри, до отправки.
    expect(report.measures).toEqual(['вес', 'сон', 'давление']);
    expect(report.money).toEqual([]);
  });

  it('свои показатели — в том же списке, со своей единицей; о них экран тоже предупредит', async () => {
    await saveOwnMeasure(null, 'Талия', 'см');
    await saveOwnMeasure(null, 'Шаги', '');
    await saveOwnMeasure(null, 'Сахар', 'ммоль/л'); // без замеров — без строки
    await saveOwnMeasure(null, 'Рост', 'см');
    const [waist, steps, , height] = ownMeasures(await db.metrics.toArray());
    await logMeasure('weight', '2026-12-26', 78.4);
    await logMeasure(waist, '2026-12-01', 84);
    await logMeasure(waist, '2026-12-26', 82.5);
    await logMeasure(steps, '2026-12-26', 12500);
    await logMeasure(height, '2025-01-20', 180); // за 30 дней замеров нет — среднего тоже
    const report = await buildReport();
    expect(section(report.text, 'Замеры')).toEqual([
      '- Вес: **78,4 кг** (26\u00A0декабря\u00A02026)',
      '- Талия: **82,5 см** (26\u00A0декабря\u00A02026), в среднем за 30 дней 83,25 см',
      '- Шаги: **12\u00A0500** (26\u00A0декабря\u00A02026)',
      '- Рост: **180 см** (20\u00A0января\u00A02025)',
    ]);
    // Своё название — как написал человек: «ТТГ» строчными не читается.
    expect(report.measures).toEqual(['вес', 'Талия', 'Шаги', 'Рост']);
  });

  it('силы: среднее по отметкам за 30 дней, день без отметки — не ноль', async () => {
    await db.energyLogs.bulkPut([
      { ...base('e1'), date: TODAY, level: 5 },
      { ...base('e2'), date: '2026-12-20', level: 2 },
      { ...base('e3'), date: '2026-10-01', level: 1 },
    ] as never[]);
    expect(section((await buildReport()).text, 'Энергия')).toEqual(['- В среднем за 30 дней: **3,5 из 5** (2 отметки)']);
  });

  it('«Женских дней» в файле нет: ни отметок, ни задач раздела', async () => {
    await db.cycleDays.put({ date: '2026-12-20', bleeding: 'medium' } as never);
    await db.tasks.bulkPut([task('своя'), task('раздела', { origin: 'cycle', dueDate: '2026-12-20' })] as never[]);
    const { text } = await buildReport();
    expect(section(text, 'Задачи')).toEqual(['- Открыто: **1**', '- Просрочено: **0**', '- Выполнено всего: **0**']);
    expect(text).not.toMatch(/женск|цикл|менструа/i);
  });

  it('цель считает и привязанную к ней задачу раздела — как экран цели', async () => {
    await db.goals.put({ ...base('g'), title: 'Обследование', status: 'active', progressMode: 'tasks' } as never);
    await db.tasks.bulkPut([
      task('своя', { goalId: 'g', completedAt: '2026-12-20T09:00:00.000Z' }),
      task('раздела', { goalId: 'g', origin: 'cycle' }),
    ] as never[]);
    const { text } = await buildReport();
    expect(section(text, 'Цели')).toEqual(['- **Обследование** — 1 из 2 задач (50%)']);
    expect(text).not.toContain('раздела');
  });

  it('заметки — числом, накопления — суммой без закрытых копилок', async () => {
    const goal = (id: string, over: object = {}) => ({ ...base(id), title: id, targetAmount: 1000, targetDate: null, archivedAt: null, ...over });
    const deposit = (goalId: string, amount: number) => ({ ...base(`${goalId}${amount}`), goalId, amount, date: TODAY, note: '' });
    await db.notes.bulkPut([{ ...base('n1') }, { ...base('n2'), deletedAt: '2026-12-01T09:00:00.000Z' }] as never[]);
    await db.savingsGoals.bulkPut([goal('g1'), goal('g2', { archivedAt: '2026-12-01T09:00:00.000Z' })] as never[]);
    await db.savingsDeposits.bulkPut([deposit('g1', 700), deposit('g1', -200), deposit('g2', 9000)] as never[]);
    const report = await buildReport();
    expect(section(report.text, 'Прочее')).toEqual(['- Заметок: 1', '- Всего накоплено: 500\u00A0₽']);
    expect(report.money).toEqual(['Накопления']);
  });

  it('деньги в файле названы поимённо: доходы — только когда они есть', async () => {
    const item = (id: string, kind: string) => ({ ...base(id), title: id, amount: 100, kind, category: '', recurrence: 'monthly', dayOfMonth: null, notes: '', active: true, sortOrder: 0 });
    await db.expenseItems.put(item('аренда', 'expense') as never);
    expect((await buildReport()).money).toEqual(['Расходы', 'Баланс']);
    await db.expenseItems.put(item('зарплата', 'income') as never);
    expect((await buildReport()).money).toEqual(['Расходы', 'Доходы', 'Баланс']);
  });

  it.each([
    ['₽', true], ['тыс. ₽', true], ['рублей', true], ['руб.', true], ['р.', true], ['$', true], ['EUR', true],
    ['книг', false], ['км', false], ['рубашек', false], ['', false],
  ])('цель в «%s»: сумма внутри — %s', async (unitLabel, isMoney) => {
    await db.goals.put({ ...base('g'), title: 'Отпуск', status: 'active', progressMode: 'numeric', currentValue: 50, targetValue: 200, unitLabel } as never);
    expect((await buildReport()).money).toEqual(isMoney ? ['Суммы в целях'] : []);
  });

  it('пустых разделов в отчёте нет, и предупреждать не о чем', async () => {
    const report = await buildReport();
    expect(report).toMatchObject({ measures: [], money: [] });
    expect(report.text.match(/^## .*/gm)).toEqual(['## Задачи']);
  });

  it('по-английски — без русских слов', async () => {
    setLang('en');
    await db.habits.put(habit('Water') as never);
    await db.habitLogs.put(habitLog('Water', TODAY) as never);
    await db.workouts.put(workout('w1', { distanceKm: 5.2 }) as never);
    await db.energyLogs.put({ ...base('e1'), date: TODAY, level: 4 } as never);
    await logMeasure('weight', TODAY, 78.4);
    await logMeasure('bpSys', TODAY, 120);
    await logMeasure('bpDia', TODAY, 80);
    await db.notes.put(base('n1') as never);
    expect((await buildReport()).text).not.toMatch(/[а-яё]/i);
  });
});
