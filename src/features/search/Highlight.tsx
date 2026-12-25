import type { ReactNode } from 'react';
import { searchText } from '../../lib/searchText';

/** Подсветка всех вхождений запроса. q — searchQuery. */
export function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const parts: ReactNode[] = [];
  const hay = searchText(text);
  let i = 0;
  for (let at = hay.indexOf(q); at >= 0; at = hay.indexOf(q, at + q.length)) {
    if (at > i) parts.push(text.slice(i, at));
    parts.push(
      // Подложка акцента — токен, текст на ней — основным цветом (§1.2, §1.7):
      // унаследованный серый на золоте давал 2.8–3.8:1.
      <mark key={at} className="rounded-sm bg-lh-accent-dim text-lh-text-primary">
        {text.slice(at, at + q.length)}
      </mark>,
    );
    i = at + q.length;
  }
  if (i < text.length) parts.push(text.slice(i));
  return <>{parts}</>;
}
