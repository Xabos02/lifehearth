// Фото тяжёлой заметки: полные снимки — кусками рядом (noteFiles), в тексте на
// их месте — превью и ссылка.
//
// Заметку сервер берёт одной записью, и с пятым-шестым фото она переставала
// уезжать вместе со всем, что в неё дописывали потом. Лёгких заметок это не
// касается: их вид прежний до знака.
//
// Превью — в src, а ссылка — в data-photo: прежняя версия выбрасывает картинку
// без встроенного снимка (sanitize.ts), и первая же правка там унесла бы фото со
// всех устройств. Так она показывает превью, ссылку сохраняет, а полный снимок
// отдаёт карточкой под заметкой, как любое вложение.

import { db } from '../db/db';
import { createManyWithId, remove, restore, rewrite } from '../db/repo';
import type { NoteFile } from '../db/types';
import { sha256hex } from './crypto';
import { assembleFile } from './family/fileTransfer';
import { t } from './i18n';
import { compressImage } from './image';
import { planNoteFileChunks } from './noteFiles';

/** С какого веса текста фото переезжают. Сервер берёт около 1,2 млн (fitsServer),
 *  запас — на кавычки в JSON и на правки прежней версии. */
const HEAVY_BYTES = 900_000;
/** Длинная сторона превью: столько видно на прежней версии и в списке заметок. */
const PREVIEW_PX = 240;

/** Тег целиком: «>» внутри кавычек (подпись картинки) его не заканчивает. */
const IMG = /<img\b(?:[^>"]|"[^"]*")*>/gi;
const SRC = /\ssrc="(data:image\/[^"]+)"/i;
const LINK = /\sdata-photo="(p-[0-9a-f]{40})"/g;

export interface MovedPhoto {
  /** Он же fileId кусков и data-photo в тексте. */
  id: string;
  full: string;
  preview: string;
}

/** На какие фото из кусков ссылается текст заметки. */
export function photoLinks(html: string): Set<string> {
  return new Set(Array.from(html.matchAll(LINK), (m) => m[1]));
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [head, body] = dataUrl.split(',', 2);
  const bin = atob(body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: /^data:([^;]*)/.exec(head)?.[1] });
}

/** Текст, в котором вместо снимков превью со ссылками, и сами снимки. id — от
 *  содержимого и заметки: повтор даёт те же куски, а одинаковое фото в двух
 *  заметках — разные, и удаление в одной не трогает другую. */
export async function lightenHtml(noteId: string, html: string): Promise<{ content: string; photos: MovedPhoto[] }> {
  const photos = new Map<string, MovedPhoto>();
  for (const [tag] of html.matchAll(IMG)) {
    const full = SRC.exec(tag)?.[1];
    if (!full || photoLinks(tag).size || photos.has(full)) continue;
    // Не открыть или мельче превью — остаётся в тексте как есть. Не открыть и снимок со
    // страницы, записанный с процентами («…%3D»): он не должен держать остальные.
    const preview = await (async () => compressImage(dataUrlToBlob(full) as File, PREVIEW_PX))().catch(() => full);
    if (preview.length >= full.length) continue;
    photos.set(full, { id: `p-${(await sha256hex(`${noteId}\n${full}`)).slice(0, 40)}`, full, preview });
  }
  const content = html.replace(IMG, (tag) => {
    const p = !photoLinks(tag).size && photos.get(SRC.exec(tag)?.[1] ?? '');
    return p ? tag.replace(p.full, `${p.preview}" data-photo="${p.id}`) : tag;
  });
  return { content, photos: [...photos.values()] };
}

/** Перевести фото тяжёлой заметки в куски. at — версия, которую видел зовущий:
 *  сменилась — не трогаем. null — переводить нечего.
 *
 *  Превью и отпечатки считаются заранее, всё остальное — одной транзакцией, и
 *  новый текст пишется последним: только когда куски прочитаны обратно и равны
 *  снимкам знак в знак. Обрыв и кончившееся место оставляют прежнюю заметку. */
export async function lightenNote(
  id: string,
  at: string,
): Promise<{ at: string; content: string; photos: MovedPhoto[] } | null> {
  const note = await db.notes.get(id);
  if (note?.updatedAt !== at || new Blob([note.content]).size <= HEAVY_BYTES) return null;
  const { content, photos } = await lightenHtml(id, note.content);
  if (!photos.length) return null;
  const order = [...photoLinks(content)];
  const items = photos.flatMap((p) => {
    const mime = /^data:([^;]*)/.exec(p.full)![1];
    const name = `${t('Фото')} ${order.indexOf(p.id) + 1}.${mime.slice(6).replace('jpeg', 'jpg')}`;
    return planNoteFileChunks(id, p.id, { name, mime, size: dataUrlToBlob(p.full).size }, p.full).map((data) => ({
      id: `${p.id}_${data.idx}`,
      data,
    }));
  });
  return db.transaction('rw', db.notes, db.noteFiles, db.sync, async () => {
    if ((await db.notes.get(id))?.updatedAt !== at) return null;
    const have = await db.noteFiles.bulkGet(items.map((i) => i.id));
    await createManyWithId(
      db.noteFiles,
      items.filter((i, n) => have[n]?.data !== i.data.data || have[n]?.deletedAt),
    );
    for (const p of photos) {
      const rows = await db.noteFiles.where('fileId').equals(p.id).toArray();
      if (assembleFile(rows, rows[0]?.total ?? 1) !== p.full) throw new Error(`фото ${p.id} записалось не таким`);
    }
    return { at: await rewrite(db.notes, note, { content }), content, photos };
  });
}

/** Заметки, которые сервер не взял по весу, — не дожидаясь, пока их откроют.
 *  Открытую (path) не трогаем: её переведёт сам редактор, иначе он принял бы
 *  перевод за правку с другого устройства. */
export async function lightenStuck(path: string): Promise<void> {
  for (const { table, id } of (await db.sync.get('config'))?.oversized ?? []) {
    const note = table === 'notes' && !path.endsWith(`/notes/${id}`) && (await db.notes.get(id));
    if (note) await lightenNote(id, note.updatedAt);
  }
}

/** Собрать фото из кусков. Помеченные удалёнными — тоже: ссылка в тексте сильнее
 *  пометки (карточку могли убрать на прежней версии, а фото в тексте осталось). */
export function assembleNotePhotos(rows: NoteFile[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of new Set(rows.map((r) => r.fileId))) {
    const own = rows.filter((r) => r.fileId === id);
    const full = id.startsWith('p-') && assembleFile(own, own[0].total);
    if (full) out.set(id, full);
  }
  return out;
}

/** Вставка из буфера: фото другой заметки возвращаем в текст полным. Его куски
 *  принадлежат той заметке и уйдут вместе с ней, а здесь осталось бы превью. */
export async function inlinePhotos(noteId: string | null, html: string): Promise<string> {
  let out = html;
  for (const id of photoLinks(html)) {
    const rows = await db.noteFiles.where('fileId').equals(id).toArray();
    const full = rows.length && rows[0].noteId !== noteId && assembleFile(rows, rows[0].total);
    if (full) out = out.replace(IMG, (tag) => (photoLinks(tag).has(id) ? tag.replace(SRC, ` src="${full}"`).replace(LINK, '') : tag));
  }
  return out;
}

/** Состав фото в тексте изменили в этом редакторе: убранные помечаем удалёнными —
 *  иначе они встали бы карточками под заметкой, — вернувшиеся (отмена, вставка
 *  вырезанного) возвращаем. Сверять с базой нельзя: там может лежать фото,
 *  которое пришло с другого устройства и которого здесь ещё не видели. */
export async function markPhotos(noteId: string, was: Set<string>, now: Set<string>): Promise<void> {
  const changed = [...was].filter((id) => !now.has(id)).concat([...now].filter((id) => !was.has(id)));
  if (!changed.length) return;
  await db.transaction('rw', db.noteFiles, async () => {
    for (const r of await db.noteFiles.where('fileId').anyOf(changed).toArray()) {
      if (r.noteId !== noteId || Boolean(r.deletedAt) !== now.has(r.fileId)) continue;
      await (r.deletedAt ? restore : remove)(db.noteFiles, r.id);
    }
  });
}
