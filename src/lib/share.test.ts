import { afterEach, describe, expect, it, vi } from 'vitest';
import { dropOwnLinks, photoFiles, shareOut } from './share';

const PHOTO = `data:image/jpeg;base64,${btoa('снимок'.replace(/./g, 'x'))}`;
const fail = (name: string) => async () => {
  throw new DOMException('нет', name);
};
const phone = (nav: object) => vi.stubGlobal('navigator', nav);

afterEach(() => vi.unstubAllGlobals());

describe('«Поделиться»', () => {
  it('текст и фото уходят вместе, имена файлов — по порядку', async () => {
    const share = vi.fn(async () => undefined);
    phone({ share, canShare: () => true });
    const files = photoFiles([PHOTO, PHOTO.replace('jpeg', 'png')]);
    expect(files.map((f) => [f.name, f.type, f.size])).toEqual([
      ['Фото 1.jpg', 'image/jpeg', 6],
      ['Фото 2.png', 'image/png', 6],
    ]);
    expect(await shareOut('Дача', files)).toBeNull();
    expect(share).toHaveBeenCalledWith({ text: 'Дача', files });
  });

  it('снимок с процентами в адресе — файл как все, битый остальным не мешает', () => {
    const files = photoFiles(['data:image/png;base64,%', PHOTO.replace(/=*$/, ''), 'data:image/gif;base64,%2Bw%3D%3D']);
    expect(files.map((f) => [f.name, f.size])).toEqual([['Фото 1.jpg', 6], ['Фото 2.gif', 1]]);
  });

  it('адреса своих записей из текста уходят, прежний раздел сайта тоже; чужие и общие — на месте', () => {
    phone({});
    vi.stubGlobal('location', { origin: 'https://app.example' });
    const id = '0f9d8c7b-1111-4222-8333-444455556666';
    expect(dropOwnLinks(`Смета: https://app.example/old/notes/${id}, чек: https://app.example/new/?open=${id}#x.`)).toBe('Смета: , чек: .');
    for (const text of [`https://shop.example/${id}`, 'https://app.example/new/', `https://app.example/,${id}`]) {
      expect(dropOwnLinks(text)).toBe(text);
    }
  });

  it('окно открывается в том же нажатии — до любого ожидания', () => {
    const share = vi.fn(async () => undefined);
    phone({ share, canShare: () => true });
    void shareOut('Дача', photoFiles([PHOTO]));
    expect(share).toHaveBeenCalledTimes(1);
  });

  it('закрыл окно или нажал второй раз — молчим, сбой — говорим', async () => {
    for (const name of ['AbortError', 'InvalidStateError']) {
      phone({ share: fail(name), canShare: () => false });
      expect(await shareOut('Дача', photoFiles([PHOTO]))).toBeNull();
    }
    phone({ share: fail('NotAllowedError') });
    expect(await shareOut('Дача', [])).toBe('Не удалось поделиться. Попробуйте ещё раз');
  });

  it('файлы отправлять не умеет — уходит текст, и об этом сказано', async () => {
    const share = vi.fn(async () => undefined);
    for (const nav of [{ share }, { share, canShare: () => false }]) {
      phone(nav);
      expect(await shareOut('Дача', photoFiles([PHOTO]))).toBe('Фото не ушли: это устройство отправляет только текст');
      expect(share).toHaveBeenLastCalledWith({ text: 'Дача' });
    }
    share.mockClear();
    expect(await shareOut('', photoFiles([PHOTO]))).toBe('Это устройство не умеет отправлять фото');
    expect(share).not.toHaveBeenCalled();
  });

  it('фото ещё не загрузились — уходит остальное, и об этом сказано', async () => {
    const share = vi.fn(async () => undefined);
    phone({ share, canShare: () => true });
    expect(await shareOut('Дача', photoFiles([PHOTO]), 2)).toBe('Не ушло фото: 2. Они ещё не загрузились на это устройство');
    share.mockClear();
    expect(await shareOut('', [], 1)).toBe('Фото ещё не загрузились на это устройство. Попробуйте позже');
    expect(share).not.toHaveBeenCalled();
  });

  it('окна «Поделиться» нет — текст в буфере', async () => {
    const writeText = vi.fn(async () => undefined);
    phone({ clipboard: { writeText } });
    expect(await shareOut('Дача', [])).toBe('Скопировано');
    expect(await shareOut('Дача', photoFiles([PHOTO]))).toBe('Скопирован только текст, без фото');
    expect(writeText).toHaveBeenLastCalledWith('Дача');
  });
});
