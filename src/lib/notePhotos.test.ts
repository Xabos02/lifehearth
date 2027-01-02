// Фото тяжёлой заметки переезжают из текста в куски. Проверяется прежде всего
// обратное: что ни одно не пропало и что обрыв на любом шаге не трогает заметку.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import { assembleFile } from './family/fileTransfer';
import { lightenNote, photoLinks } from './notePhotos';

// Холста в Node нет: превью — короткая строка, своя у каждого снимка.
vi.mock('./image', () => ({
  compressImage: async (f: Blob) => {
    const s = await f.text();
    if (s.startsWith('битое')) throw new Error('не открыть');
    return `data:image/jpeg;base64,${Buffer.from(s.slice(0, 9)).toString('base64')}`;
  },
}));

const T = '2026-12-01T10:00:00.000Z';
const b64 = (s: string) => Buffer.from(s).toString('base64');
/** Снимок: метка, по которой его узнать, и вес. */
const shot = (mark: string, size = 150_000) => `data:image/jpeg;base64,${b64(mark.padEnd(9, '_') + 'x'.repeat(size))}`;
const img = (src: string) => `<img src="${src}" alt="">`;
const ten = Array.from({ length: 10 }, (_, i) => shot(`фото${i}`));
const TEN = `Дача${ten.map((s, i) => `<div>подпись ${i}</div>${img(s)}`).join('')}<div>строка после фото</div>`;

const put = (content: string) =>
  db.notes.put({ id: 'n1', title: 'Дача', content, tags: ['дом'], pinned: true, folderId: 'f1', createdAt: T, updatedAt: T, deletedAt: null });
const lighten = () => lightenNote('n1', T);

/** Заметка, какой её соберёт редактор: на месте ссылок — полные снимки из базы. */
async function whole(): Promise<string> {
  let html = (await db.notes.get('n1'))!.content;
  for (const id of photoLinks(html)) {
    const rows = await db.noteFiles.where('fileId').equals(id).toArray();
    const full = assembleFile(rows, rows[0].total);
    html = html.replace(new RegExp(`src="[^"]*" data-photo="${id}"`, 'g'), `src="${full}"`);
  }
  return html;
}

const broken: (() => void)[] = [];
beforeEach(async () => {
  await db.open();
  await Promise.all(db.tables.map((t) => t.clear()));
  await db.sync.put({ id: 'config', accountId: 'acc', enabled: true, lastPushAt: '2026-12-20T00:00:00.000Z' } as never);
});
afterEach(() => broken.splice(0).forEach((off) => off()));

describe('тяжёлая заметка: фото переезжают в куски', () => {
  it('десять фото, их порядок и текст между ними — те же до знака, а сама заметка лёгкая', async () => {
    await put(TEN);
    const moved = (await lighten())!;
    const note = (await db.notes.get('n1'))!;
    expect(note.content.length).toBeLessThan(5000);
    expect(photoLinks(note.content).size).toBe(10);
    expect(await whole()).toBe(TEN);
    expect(moved).toMatchObject({ at: note.updatedAt, content: note.content });
    expect(moved.photos.map((p) => p.full)).toEqual(ten);
    // Остальное в заметке не тронуто; время — сразу за прежней версией.
    expect(note).toMatchObject({ title: 'Дача', tags: ['дом'], pinned: true, folderId: 'f1', updatedAt: '2026-12-01T10:00:00.001Z' });
    // В окно отправки такое время не попадает — едет поимённо.
    expect((await db.sync.get('config'))!.resend).toEqual([{ table: 'notes', id: 'n1', at: note.updatedAt }]);
    const [file] = await db.noteFiles.where('fileId').equals(moved.photos[2].id).toArray();
    expect(file).toMatchObject({ noteId: 'n1', idx: 0, name: 'Фото 3.jpg', mime: 'image/jpeg', size: Buffer.from(ten[2].split(',')[1], 'base64').length });
  });

  it('заметка легче порога не меняется вовсе', async () => {
    await put(`Дача${img(ten[0])}${img(ten[1])}`);
    const before = await db.notes.get('n1');
    expect(await lighten()).toBeNull();
    expect(await db.notes.get('n1')).toEqual(before);
    expect(await db.noteFiles.count()).toBe(0);
  });

  it('кириллица весит вдвое больше знаков — порог по весу, как у сервера', async () => {
    await put(`${'ы'.repeat(400_000)}${img(ten[0])}`);
    expect((await lighten())!.photos).toHaveLength(1);
  });

  it('фото, которое не открыть, и картинка мельче превью остаются в тексте', async () => {
    const bad = shot('битое', 900_000);
    const icon = 'data:image/png;base64,AAAA';
    await put(`Дача${img(bad)}${img(icon)}${img(ten[0])}`);
    expect((await lighten())!.photos.map((p) => p.full)).toEqual([ten[0]]);
    expect((await db.notes.get('n1'))!.content).toContain(img(bad) + img(icon));
  });

  it('снимок со страницы с процентами в записи остаётся в тексте: прежняя версия его кусок не откроет', async () => {
    const [head, body] = shot('сайт', 150_001).split(',');
    const site = `${head},${encodeURIComponent(body)}`;
    expect(site).toContain('%3D');
    await put(`Дача${img(site)}${ten.map(img).join('')}`);
    expect((await lighten())!.photos.map((p) => p.full)).toEqual(ten);
    expect((await db.notes.get('n1'))!.content).toContain(img(site));
  });

  it('подпись с «>» не сбивает разбор, а уже переведённое второй раз не переезжает', async () => {
    await put(TEN.replace('alt=""', 'alt="а > б"'));
    const first = (await lighten())!;
    const heavy = first.content + ten.map((_, i) => img(shot(`ещё${i}`))).join('');
    await db.notes.update('n1', { content: heavy, updatedAt: T });
    const second = (await lighten())!;
    expect(second.photos).toHaveLength(10);
    expect(second.content.startsWith(first.content)).toBe(true);
    expect(photoLinks(second.content).size).toBe(20);
  });

  it('то же фото, вернувшееся в текст, свои куски не переписывает и заново не шлёт', async () => {
    await put(TEN);
    await lighten();
    const before = await db.noteFiles.toArray();
    await put(TEN);
    await lighten();
    expect(await db.noteFiles.toArray()).toEqual(before);
  });
});

describe('обрыв при переводе', () => {
  const untouched = async () => {
    expect(await db.notes.get('n1')).toMatchObject({ content: TEN, updatedAt: T });
    expect(await db.noteFiles.count()).toBe(0);
    expect((await db.sync.get('config'))!.resend).toBeUndefined();
  };

  it('место кончилось на любом из шагов — прежняя заметка цела, обрывков нет, следующая попытка удаётся', async () => {
    await put(TEN);
    for (let at = 1; at <= 12; at++) {
      let n = 0;
      const stop = () => {
        if (++n === at) throw new DOMException('full', 'QuotaExceededError');
      };
      const table = [db.noteFiles, db.notes, db.sync] as const;
      const hooks = table.flatMap((t) => (['creating', 'updating'] as const).map((e) => [t, e] as const));
      for (const [t, e] of hooks) t.hook(e as 'creating', stop as never);
      const done = await lighten().then(
        () => true,
        () => false,
      );
      for (const [t, e] of hooks) t.hook(e as 'creating').unsubscribe(stop as never);
      expect(done, `шаг ${at} не сорвался — проверять нечего`).toBe(false);
      await untouched();
    }
    await lighten();
    expect(await whole()).toBe(TEN);
  });

  it('кусок записался не таким — заметка не тронута', async () => {
    await put(TEN);
    const spoil = (_: unknown, row: { data: string; name: string }) => {
      if (row.name.startsWith('Фото 7')) row.data = row.data.slice(0, -4);
    };
    db.noteFiles.hook('creating', spoil as never);
    broken.push(() => db.noteFiles.hook('creating').unsubscribe(spoil as never));
    await expect(lighten()).rejects.toThrow();
    await untouched();
  });

  it('заметку изменили, пока готовились превью, — новая версия цела', async () => {
    await put(TEN);
    const going = lighten();
    await db.notes.update('n1', { content: 'правка с телефона', updatedAt: '2026-12-02T10:00:00.000Z' });
    expect(await going).toBeNull();
    expect(await db.notes.get('n1')).toMatchObject({ content: 'правка с телефона' });
    expect(await db.noteFiles.count()).toBe(0);
  });
});
