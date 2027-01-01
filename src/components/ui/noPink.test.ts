import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Красный сквозь белое — розовый, а розового в оформлении нет (решение
// 01.01.2027, канва design/delete-buttons). Поэтому бледный danger/NN живёт
// только в тёмной теме, а рядом, в той же строке, стоит замена для светлой.
// Тени и цвет из style отсюда не видны — их мерит e2e/no-pink.spec.ts.
// «Семья» и «Женские дни» пока не здесь: их оформление правят отдельно.
const SRC = join(import.meta.dirname, '../..');
const LATER = /^features\/(family|cycle)\//;
const PALE = /[\w:-]*?(bg|border|text|ring|outline|from|via|to)-(?:[a-z]+-)?danger(?:-fill)?\/[\w.[\]]+/g;

/** Бледно-красные классы строки, которые в светлой теме остались бы розовыми. */
function pale(line: string): string[] {
  const bare = [...line.matchAll(PALE)]
    .filter(([cls, kind]) => cls.includes('light:') || !line.includes(`light:${kind}-`))
    .map(([cls]) => cls);
  // Полупрозрачное при нажатии и погашенное — тот же розовый. 70% ещё красное.
  if (/text-danger(?![\w/-])/.test(line)) {
    for (const [cls, state] of line.matchAll(/(?<!:)(active|disabled):opacity-[1-6]\d/g)) {
      if (!line.includes(`light:${state}:`)) bare.push(cls);
    }
  }
  // Пульс гасит красное до половины — и розовый, только через раз.
  if (/(?<!:)animate-pulse/.test(line) && line.includes('danger') && !line.includes('light:animate-none')) bare.push('animate-pulse');
  return bare;
}

describe('бледно-красное в светлой теме', () => {
  it('замер видит замену и её отсутствие', () => {
    expect(pale('bg-danger/15 light:bg-lh-surface-2')).toEqual([]);
    expect(pale('bg-danger text-danger border-danger!')).toEqual([]);
    for (const cls of ['bg-danger/15', 'active:bg-danger/10', 'border-l-danger/30', 'bg-danger/[0.08]', 'bg-danger-fill/15', 'text-danger/50', 'light:bg-danger/10']) {
      expect(pale(cls)).toEqual([cls]);
    }
    expect(pale('bg-danger/15 light:bg-danger/10')).toEqual(['light:bg-danger/10']);
    expect(pale('text-danger active:opacity-60')).toEqual(['active:opacity-60']);
    expect(pale('text-danger active:opacity-60 light:active:opacity-80')).toEqual([]);
    expect(pale('animate-pulse text-danger')).toEqual(['animate-pulse']);
  });

  it('у каждого такого класса есть замена', () => {
    const bare: string[] = [];
    for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file) || /\.test\.ts$/.test(file) || LATER.test(file)) continue;
      readFileSync(join(SRC, file), 'utf8').split('\n').forEach((line, i) => {
        for (const cls of pale(line)) bare.push(`${file}:${i + 1} ${cls}`);
      });
    }
    expect(bare).toEqual([]);
  });
});
