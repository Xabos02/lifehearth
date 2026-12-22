import { describe, expect, it } from 'vitest';
import { moveBlock, orderBlocks } from './blockOrder';

const BLOCKS = ['weather', 'tasks', 'energy', 'habits'] as const;

describe('порядок блоков экрана', () => {
  it('ничего не сохранено — обычный порядок', () => {
    expect(orderBlocks(BLOCKS, undefined)).toEqual([...BLOCKS]);
  });

  it('сохранённый порядок важнее обычного', () => {
    const saved = ['habits', 'tasks', 'weather', 'energy'];
    expect(orderBlocks(BLOCKS, saved)).toEqual(saved);
  });

  it('новый блок из обновления встаёт за своим обычным соседом, а не в хвост', () => {
    expect(orderBlocks(BLOCKS, ['habits', 'tasks', 'weather'])).toEqual(['habits', 'tasks', 'energy', 'weather']);
    expect(orderBlocks(BLOCKS, ['habits', 'tasks', 'energy'])).toEqual(['weather', 'habits', 'tasks', 'energy']);
  });

  it('незнакомые id и дубли не ломают экран', () => {
    expect(orderBlocks(BLOCKS, ['x', 'habits', 'habits', 'tasks', 'weather', 'energy'])).toEqual([
      'habits',
      'tasks',
      'weather',
      'energy',
    ]);
  });
});

describe('moveBlock', () => {
  const all = ['weather', 'tasks', 'energy', 'habits', 'reminders'];

  it('двигает только взятый: свёрнутые вечером блоки остаются за задачами', () => {
    // Энергия и привычки свёрнуты — человек видит три блока.
    const shown = ['weather', 'tasks', 'reminders'];
    expect(moveBlock(all, shown, 'reminders', 1)).toEqual(['weather', 'reminders', 'tasks', 'energy', 'habits']);
    expect(moveBlock(all, shown, 'weather', 2)).toEqual(['tasks', 'weather', 'energy', 'habits', 'reminders']);
    expect(moveBlock(all, shown, 'tasks', 3)).toEqual(['weather', 'energy', 'habits', 'reminders', 'tasks']);
  });

  it('отпустил там же — порядок прежний, и у невидимых соседей тоже', () => {
    const shown = ['weather', 'tasks', 'reminders'];
    expect(moveBlock(all, shown, 'tasks', 1)).toBe(all);
    expect(moveBlock(all, shown, 'tasks', 2)).toBe(all);
    expect(moveBlock(all, shown, 'energy', 0)).toBe(all);
  });
});
