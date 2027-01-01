import type { ReactNode } from 'react';
import { matchRanges } from '../../lib/searchText';

/** Подсветка найденного (matchRanges). q — searchQuery. */
export function Highlight({ text, q }: { text: string; q: string }) {
  const parts: ReactNode[] = [];
  let i = 0;
  for (const [from, to] of matchRanges(text, q)) {
    if (from > i) parts.push(text.slice(i, from));
    parts.push(
      // Подложка акцента — токен, текст на ней — основным цветом (§1.2, §1.7):
      // унаследованный серый на золоте давал 2.8–3.8:1.
      <mark key={from} className="rounded-sm bg-lh-accent-dim text-lh-text-primary">
        {text.slice(from, to)}
      </mark>,
    );
    i = to;
  }
  if (i < text.length) parts.push(text.slice(i));
  return <>{parts}</>;
}
