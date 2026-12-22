/** Порядок блоков экрана: сохранённый человеком поверх обычного.
 *
 *  Блок, которого в сохранённом порядке нет (появился в обновлении), встаёт
 *  сразу за своим обычным соседом сверху, а не в хвост; незнакомые id (копия
 *  с более новой версии) и дубли отбрасываются. */
export function orderBlocks<T extends string>(blocks: readonly T[], saved: readonly string[] | undefined): T[] {
  const out = [...new Set(saved)].filter((id): id is T => (blocks as readonly string[]).includes(id));
  blocks.forEach((id, i) => {
    if (!out.includes(id)) out.splice(i === 0 ? 0 : out.indexOf(blocks[i - 1]) + 1, 0, id);
  });
  return out;
}

/** Поставить блок `id` в зазор `gap` (0…shown.length) среди тех, что человек
 *  видит. Двигается только он: свёрнутые и убранные блоки остаются у своих
 *  соседей. Приём разделов «Ещё» (moveAmongShown — невидимые держат номер
 *  места) здесь не годится: на «Сегодня» невидимые стоят посередине — вечером
 *  свёрнуты энергия и привычки, — и наутро они разворачивались выше задач. */
export function moveBlock<T extends string>(order: T[], shown: T[], id: T, gap: number): T[] {
  const from = shown.indexOf(id);
  const at = gap > from ? gap - 1 : gap;
  if (from === -1 || at === from) return order; // отпустил там же
  const rest = shown.filter((x) => x !== id);
  const next = order.filter((x) => x !== id);
  // Вниз — сразу за тем, через кого перешагнули, вверх — прямо перед ним:
  // невидимые не вклиниваются между ними, когда развернутся.
  next.splice(gap > from ? next.indexOf(rest[at - 1]) + 1 : next.indexOf(rest[at]), 0, id);
  return next;
}
