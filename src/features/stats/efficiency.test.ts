import { describe, expect, it } from 'vitest';
import type { Task } from '../../db/types';
import { efficiency } from './efficiency';

// den-10: завтрашние дела и дела без срока считались проваленными — три дела,
// два из них на завтра, давали «0 из 3». Процент — только по тому, что уже
// сделано или чей срок подошёл, и только за последние 30 дней.

const TODAY = '2026-12-27';

/** Метка времени в местном поясе: «сделано в этот день, в этот час». */
const at = (day: string, time = '12:00') => new Date(`${day}T${time}:00`).toISOString();

const task = (over: Partial<Task> = {}): Task =>
  ({
    id: Math.random().toString(36), createdAt: at('2026-01-01'), updatedAt: at('2026-01-01'), deletedAt: null, title: 'Дело',
    notes: '', projectId: null, goalId: null, priority: 0, dueDate: null, dueTime: null, duration: null,
    remindBefore: null, completedAt: null, checklist: [], recurrence: null, tags: [], sortOrder: 0, ...over,
  }) as Task;

const done = (day: string, over: Partial<Task> = {}) => task({ completedAt: at(day), ...over });
const due = (dueDate: string | null, over: Partial<Task> = {}) => task({ dueDate, ...over });

describe('«Эффективность» за 30 дней', () => {
  it('одно дело сделано, два на завтра — 100 %, а не 33', () => {
    const e = efficiency([done(TODAY), due('2026-12-28'), due('2026-12-28')], TODAY);
    expect(e).toMatchObject({ done: 1, total: 1, rate: 100, later: 2 });
  });

  it('открытые: в счёте срок сегодня и раньше; без срока и на будущее — отдельно', () => {
    const e = efficiency([done(TODAY), due(TODAY), due('2026-12-20'), due(null), due(null), due('2027-01-10')], TODAY);
    expect(e).toEqual({ done: 1, total: 3, rate: 33, noDate: 2, later: 1, older: 0, frozen: 0 });
  });

  it('граница окна — 30 дней вместе с сегодняшним', () => {
    // 28 ноября — тридцатый день, 27-е — уже за окном.
    expect(efficiency([due('2026-11-28'), done('2026-11-28')], TODAY)).toMatchObject({ done: 1, total: 2, older: 0 });
    expect(efficiency([due('2026-11-27'), done('2026-11-27')], TODAY)).toMatchObject({ done: 0, total: 0, older: 1 });
  });

  it('день сделанного — по местным часам: закрытое в первый час окна считается', () => {
    const e = efficiency([task({ completedAt: at('2026-11-28', '00:10') }), task({ completedAt: at('2026-11-27', '23:50') })], TODAY);
    expect(e.done).toBe(1);
  });

  it('сделано заранее, до окна, а срок пришёлся на него — сделанное, а не пропавшее', () => {
    expect(efficiency([done('2026-11-01', { dueDate: '2026-12-20' })], TODAY)).toMatchObject({ done: 1, total: 1 });
  });

  it('считать нечего — процента нет, а не ноль', () => {
    expect(efficiency([due('2026-12-28'), due(null)], TODAY)).toMatchObject({ total: 0, rate: null });
    expect(efficiency([], TODAY).rate).toBeNull();
  });

  it('замороженные вне процента, отдельным числом; сделанное остаётся сделанным', () => {
    const frozenAt = at('2026-12-01');
    const e = efficiency([due('2026-12-20', { frozenAt }), due(null, { frozenAt }), done(TODAY, { frozenAt })], TODAY);
    expect(e).toEqual({ done: 1, total: 1, rate: 100, noDate: 0, later: 0, older: 0, frozen: 2 });
  });

  it('100 % — только когда сделано всё: 299 из 300 — 99', () => {
    const e = efficiency([...Array.from({ length: 299 }, () => done(TODAY)), due(TODAY)], TODAY);
    expect(e.rate).toBe(99);
  });
});
