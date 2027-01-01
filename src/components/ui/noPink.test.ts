import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Красный сквозь белое — розовый, а розового в оформлении нет (решение
// 01.01.2027, канва design/delete-buttons). Поэтому бледный danger/NN живёт
// только в тёмной теме, а рядом, в той же строке, стоит замена для светлой.
// «Семья» и «Женские дни» пока не здесь: их оформление правят отдельно.
const SRC = join(import.meta.dirname, '../..');
const LATER = /^features\/(family|cycle)\//;

describe('бледно-красный фон и рамка', () => {
  it('в светлой теме у каждого есть замена', () => {
    const bare: string[] = [];
    for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.tsx') || LATER.test(file)) continue;
      readFileSync(join(SRC, file), 'utf8').split('\n').forEach((line, i) => {
        for (const [cls, kind] of line.matchAll(/(?<![:\w-])(bg|border)-danger\/\d+/g)) {
          if (!line.includes(`light:${kind}-`)) bare.push(`${file}:${i + 1} ${cls}`);
        }
      });
    }
    expect(bare).toEqual([]);
  });
});
