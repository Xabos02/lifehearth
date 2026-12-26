// Набранное в заметке, которое не успело лечь в базу до выгрузки страницы.
//
// Запись в IndexedDB, начатая уходящей страницей (перезагрузка, закрытое окно),
// обрывается вместе с ней: терялось всё с последней паузы, а новая заметка —
// целиком. localStorage пишется синхронно и успевает. Живёт копия мгновение:
// удавшаяся запись её стирает, а если не удалась — её подбирает следующее
// открытие раздела.

import { db } from '../../db/db';
import { create, now, update } from '../../db/repo';

const KEY = 'life-hub-unsaved-note';

export interface UnsavedNote {
  /** null — новая заметка, в базе её ещё нет. */
  id: string | null;
  title: string;
  content: string;
  pinned: boolean;
  folderId: string | null;
}

export function keepUnsaved(note: UnsavedNote): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...note, at: now() }));
  } catch {
    /* не влезла (много фото) — остаётся обычная запись, она могла и успеть */
  }
}

export function dropUnsaved(): void {
  localStorage.removeItem(KEY);
}

/** Дописать спасённое в базу. Возвращает id, если это была новая заметка. */
export async function recoverUnsaved(): Promise<string | null> {
  let kept: (UnsavedNote & { at: string }) | null;
  try {
    kept = JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    // Битую копию не прочитать и в следующий раз, а открытие любой заметки
    // ждёт этой функции — без стирания все открывались бы пустыми.
    dropUnsaved();
    return null;
  }
  if (!kept) return null;
  const { id, at, ...note } = kept;
  // Транзакция — чтобы два захода подряд не создали заметку дважды.
  try {
    const created = await db.transaction('rw', db.notes, async () => {
      if (id) {
        const cur = await db.notes.get(id);
        // Записалась сама или её позже поправили на другом устройстве — не трогаем.
        if (cur && cur.updatedAt < at) {
          await update(db.notes, id, { title: note.title, content: note.content, pinned: note.pinned, deletedAt: null });
        }
        return null;
      }
      // Запись новой заметки могла и успеть — тогда она лежит с тем же текстом.
      const since = new Date(Date.parse(at) - 60_000).toISOString();
      const same = await db.notes.filter((n) => n.createdAt > since && n.content === note.content).first();
      return (same ?? (await create(db.notes, { ...note, tags: [] }))).id;
    });
    dropUnsaved();
    return created;
  } catch {
    return null; // база не пишет (кончилось место) — копия цела до следующего раза
  }
}
