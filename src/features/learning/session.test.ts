import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../db/db';
import { alive, create } from '../../db/repo';
import type { LearningItem } from '../../db/types';
import { editSession, logSession } from './session';

// Занятия за один день складываются, а не заменяют друг друга.
//
// Это то место, где тихая ошибка стоит дороже всего: заменяющая запись съела
// бы половину рабочего дня, а заметить это можно было бы только через неделю
// по осевшему темпу — и списать на себя, а не на приложение.

async function seedItem(): Promise<LearningItem> {
  return create(db.learningItems, {
    title: 'Курс',
    author: '',
    kind: 'course',
    status: 'inProgress',
    goalId: null,
    progressUnit: 'hours',
    progressTarget: 200,
    progressCurrent: 12,
    notes: '',
    startedAt: null,
    finishedAt: null,
    dueDate: '2027-06-01',
  });
}

const logsOf = async (itemId: string) =>
  alive(await db.learningLogs.where('itemId').equals(itemId).toArray());

describe('запись занятия', () => {
  beforeEach(async () => {
    await db.learningLogs.clear();
    await db.learningItems.clear();
  });

  it('первая запись за день создаётся', async () => {
    const item = await seedItem();
    await logSession(item, 90, 'Тема 6', '2026-09-11');
    const logs = await logsOf(item.id);
    expect(logs).toHaveLength(1);
    expect(logs[0].minutes).toBe(90);
    expect(logs[0].note).toBe('Тема 6');
  });

  it('вторая запись за тот же день прибавляется к первой', async () => {
    const item = await seedItem();
    await logSession(item, 60, 'Утро', '2026-09-11');
    await logSession(item, 120, '', '2026-09-11');
    const logs = await logsOf(item.id);
    expect(logs).toHaveLength(1);
    expect(logs[0].minutes).toBe(180);
  });

  it('пустая заметка не затирает прежнюю', async () => {
    const item = await seedItem();
    await logSession(item, 60, 'Лекция 5', '2026-09-11');
    await logSession(item, 30, '   ', '2026-09-11');
    expect((await logsOf(item.id))[0].note).toBe('Лекция 5');
  });

  it('новая заметка заменяет прежнюю', async () => {
    const item = await seedItem();
    await logSession(item, 60, 'Лекция 5', '2026-09-11');
    await logSession(item, 30, 'Лекция 6', '2026-09-11');
    expect((await logsOf(item.id))[0].note).toBe('Лекция 6');
  });

  it('разные дни — разные записи', async () => {
    const item = await seedItem();
    await logSession(item, 60, '', '2026-09-10');
    await logSession(item, 60, '', '2026-09-11');
    expect(await logsOf(item.id)).toHaveLength(2);
  });

  it('запись хранит прогресс материала на этот день', async () => {
    const item = await seedItem();
    await logSession(item, 60, '', '2026-09-11');
    expect((await logsOf(item.id))[0].value).toBe(12);
  });

  it('нулевое и отрицательное время не записывается', async () => {
    const item = await seedItem();
    await logSession(item, 0, '', '2026-09-11');
    await logSession(item, -30, '', '2026-09-11');
    await logSession(item, Number.NaN, '', '2026-09-11');
    expect(await logsOf(item.id)).toHaveLength(0);
  });

  it('удалённая запись за тот же день не мешает создать новую', async () => {
    const item = await seedItem();
    await logSession(item, 60, '', '2026-09-11');
    const [log] = await logsOf(item.id);
    await db.learningLogs.update(log.id, { deletedAt: new Date().toISOString() });
    await logSession(item, 45, '', '2026-09-11');
    const live = await logsOf(item.id);
    expect(live).toHaveLength(1);
    expect(live[0].minutes).toBe(45);
  });
});

// Шаг прогресса («+» на экране материала) пишет в тот же день свою строку без
// минут. Занятие прилипало к ней, и удалить ошибочное занятие значило бы
// стереть вместе с ним историю прогресса.
describe('занятие и шаг прогресса за один день', () => {
  it('занятие не прилипает к строке прогресса', async () => {
    const item = await seedItem();
    const step = await create(db.learningLogs, { itemId: item.id, date: '2026-09-11', value: 13 });
    await logSession(item, 60, '', '2026-09-11');
    await logSession(item, 30, '', '2026-09-11');
    const logs = await logsOf(item.id);
    expect(logs).toHaveLength(2);
    expect(logs.find((l) => l.id === step.id)?.minutes).toBeUndefined();
    expect(logs.find((l) => l.id !== step.id)?.minutes).toBe(90);
  });
});

describe('правка занятия', () => {
  const seedLog = async (minutes = 180, date = '2026-09-11') => {
    const item = await seedItem();
    await logSession(item, minutes, 'Тема 6', date);
    return { item, log: (await logsOf(item.id))[0] };
  };

  it('время, заметка и день заменяются, а не складываются', async () => {
    const { item, log } = await seedLog();
    await editSession(log, { minutes: 30, note: ' Тема 7 ', date: '2026-09-10' });
    const logs = await logsOf(item.id);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ id: log.id, minutes: 30, note: 'Тема 7', date: '2026-09-10', value: 12 });
  });

  it('заметку можно стереть', async () => {
    const { item, log } = await seedLog();
    await editSession(log, { minutes: 180, note: '', date: log.date });
    expect((await logsOf(item.id))[0].note).toBe('');
  });

  it('перенос на день, где занятие уже есть, не съедает ни одно из двух', async () => {
    const { item, log } = await seedLog(60, '2026-09-11');
    await logSession(item, 45, 'Утро', '2026-09-10');
    await editSession(log, { minutes: 60, note: 'Тема 6', date: '2026-09-10' });
    const logs = await logsOf(item.id);
    expect(logs.map((l) => [l.date, l.minutes, l.note]).sort()).toEqual([
      ['2026-09-10', 45, 'Утро'],
      ['2026-09-10', 60, 'Тема 6'],
    ]);
  });

  it('пока форма открыта, минуты с другого устройства не затираются правкой заметки', async () => {
    const { item, log } = await seedLog(60);
    await logSession(item, 30, '', log.date);
    await editSession(log, { minutes: 60, note: 'Тема 7', date: log.date });
    expect((await logsOf(item.id))[0]).toMatchObject({ minutes: 90, note: 'Тема 7' });
  });

  it('сохранили без правок — запись не тронута', async () => {
    const { item, log } = await seedLog();
    // Свежая метка времени у нетронутой записи перебила бы чужую правку.
    await db.learningLogs.update(log.id, { updatedAt: '2026-09-11T10:00:00.000Z' });
    await editSession(log, { minutes: 180, note: 'Тема 6', date: log.date });
    expect((await logsOf(item.id))[0].updatedAt).toBe('2026-09-11T10:00:00.000Z');
  });

  it('нулевое время и несуществующий день не записываются', async () => {
    const { item, log } = await seedLog();
    await editSession(log, { minutes: 0, note: '', date: log.date });
    await editSession(log, { minutes: Number.NaN, note: '', date: log.date });
    await editSession(log, { minutes: 30, note: '', date: '' });
    await editSession(log, { minutes: 30, note: '', date: '2026-02-31' });
    expect((await logsOf(item.id))[0]).toMatchObject({ minutes: 180, note: 'Тема 6', date: '2026-09-11' });
  });
});
