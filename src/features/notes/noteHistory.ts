// Отмена и возврат правок заметки — своя история, а не стек браузера.
//
// Стек браузера здесь не годится. WebKit (iPhone) склеивает весь набор за
// заход в один шаг, и одно «Отменить» стирало его целиком. А правки мимо
// execCommand — отметка чек-листа, распознанный адрес, разбор вставки — в него
// не попадают вовсе: «Отменить» после отметки стирало текст, а не отметку.
//
// Шаг — снимок содержимого ДО правки. Набор режется по словам, всё остальное
// (вставка, формат, отметка, фото) — само по себе шаг.
//
// ponytail: снимок — копия всей заметки, шагов не больше LIMIT. Строки
// атрибутов у копий общие, так что фото в заметке память не множат.

const LIMIT = 100;

/** Копии живут в документе без окна: там картинки не грузятся. */
const inert = document.implementation.createHTMLDocument('');

interface Snap {
  nodes: Node[];
  /** Каретка — путь индексами от корня: копия повторяет структуру точно. */
  caret: { path: number[]; offset: number } | null;
}

function takeSnap(root: HTMLElement): Snap {
  const sel = document.getSelection();
  const path: number[] = [];
  let at = sel?.focusNode ?? null;
  while (at && at !== root) {
    path.unshift(Array.prototype.indexOf.call(at.parentNode?.childNodes ?? [], at));
    at = at.parentNode;
  }
  return {
    nodes: Array.from(root.childNodes, (n) => inert.importNode(n, true)),
    caret: at && sel ? { path, offset: sel.focusOffset } : null,
  };
}

/** Вернуть содержимое к снимку. false — оно и так такое.
 *
 *  Меняем только разошедшиеся строки: пересобранное целиком фото моргало бы и
 *  на миг теряло высоту, а лента — место прокрутки. */
function putSnap(root: HTMLElement, { nodes, caret }: Snap): boolean {
  const cur = Array.from(root.childNodes);
  let head = 0;
  while (head < cur.length && head < nodes.length && cur[head].isEqualNode(nodes[head])) head++;
  if (head === cur.length && head === nodes.length) return false;
  let tail = 0;
  while (
    tail < Math.min(cur.length, nodes.length) - head &&
    cur[cur.length - 1 - tail].isEqualNode(nodes[nodes.length - 1 - tail])
  ) {
    tail++;
  }
  const after = cur[cur.length - tail] ?? null;
  for (const n of cur.slice(head, cur.length - tail)) n.remove();
  for (const n of nodes.slice(head, nodes.length - tail)) root.insertBefore(document.importNode(n, true), after);
  // Без фокуса каретку не ставим: выделение внутри редактора вернуло бы фокус
  // и подняло клавиатуру — например, после отмены отметки пальцем.
  if (caret && document.activeElement === root) {
    let at: Node = root;
    for (const i of caret.path) at = at.childNodes[i];
    document.getSelection()?.collapse(at, caret.offset);
  }
  return true;
}

export class NoteHistory {
  private past: Snap[] = [];
  private future: Snap[] = [];
  /** Чем была последняя правка с клавиатуры: шаг длится, пока род правки тот
   *  же, каретка там, где её оставили, и не началось новое слово. */
  private kind = '';
  private spaced = false;
  private at: { node: Node | null; offset: number } | null = null;

  /** Запомнить содержимое перед правкой: с неё начинается новый шаг. */
  mark(root: HTMLElement): void {
    this.past.push(takeSnap(root));
    if (this.past.length > LIMIT) this.past.shift();
    this.future = [];
    this.kind = '';
  }

  /** Перед каждой правкой с клавиатуры (beforeinput). */
  beforeInput(root: HTMLElement, { inputType, data }: InputEvent): void {
    const kind = /^insert(Text|CompositionText|ReplacementText|Paragraph|LineBreak)$/.test(inputType)
      ? 'type'
      : inputType.startsWith('delete')
        ? 'delete'
        : inputType;
    const spaced = !data || /\s$/.test(data); // перенос строки приходит без data
    const sel = document.getSelection();
    const goesOn =
      kind === this.kind &&
      // Автозамена — отдельный шаг: её отменяют чаще всего.
      inputType !== 'insertReplacementText' &&
      !(kind === 'type' && this.spaced && !spaced) &&
      Boolean(sel?.isCollapsed) &&
      sel?.focusNode === this.at?.node &&
      sel?.focusOffset === this.at?.offset;
    if (!goesOn) this.mark(root);
    this.kind = kind;
    this.spaced = spaced;
  }

  /** После каждой правки: где осталась каретка. Уйдёт сама — начнётся новый шаг. */
  settle(): void {
    const sel = document.getSelection();
    this.at = { node: sel?.focusNode ?? null, offset: sel?.focusOffset ?? 0 };
  }

  /** false — отменять нечего, содержимое не тронуто. */
  undo(root: HTMLElement): boolean {
    return this.step(root, this.past, this.future);
  }

  redo(root: HTMLElement): boolean {
    return this.step(root, this.future, this.past);
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** Картинки во всех шагах: фото, переехавшее в куски, меняет вид и здесь —
   *  иначе отмена вернула бы в текст полный снимок. */
  images(): HTMLImageElement[] {
    return [...this.past, ...this.future].flatMap(({ nodes }) =>
      nodes.flatMap((n) => (n instanceof HTMLImageElement ? [n] : n instanceof Element ? [...n.querySelectorAll('img')] : [])),
    );
  }

  /** Содержимое подменили целиком (правка с другого устройства): шаги к
   *  прежнему тексту стёрли бы её. */
  reset(): void {
    this.past = [];
    this.future = [];
    this.kind = '';
  }

  private step(root: HTMLElement, from: Snap[], to: Snap[]): boolean {
    const here = takeSnap(root);
    // Правка могла ничего не изменить (кнопка формата без выделения): такие
    // шаги пропускаем, иначе «Отменить» срабатывало бы вхолостую.
    for (let snap = from.pop(); snap; snap = from.pop()) {
      if (!putSnap(root, snap)) continue;
      to.push(here);
      this.kind = '';
      return true;
    }
    return false;
  }
}
