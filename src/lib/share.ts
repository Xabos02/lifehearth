import { t } from './i18n';
import { dataUrlToBlob } from './notePhotos';

// «Поделиться» — системное окно телефона.
//
// iPhone открывает его только сразу после нажатия, поэтому файлы собирают заранее,
// а navigator.share зовётся первым делом, до любого ожидания.

/** Текст без адресов записей самого приложения: другому человеку они ничего не откроют.
 *  Раздел в адресе любой — прежний (/life-hub/) тоже свой. */
export const dropOwnLinks = (text: string): string =>
  text.replace(new RegExp(`${location.origin}/[^\\s,;)»]*?[0-9a-f]{8}-[0-9a-f-]{27}[\\w/?#=&-]*`, 'gi'), '');

/** Снимки — файлами. Имя по порядку: номер записи наружу не уходит. Битый снимок
 *  (его и на экране не видно) не мешает остальным. */
export function photoFiles(photos: string[]): File[] {
  const files: File[] = [];
  for (const photo of photos) {
    try {
      // Со страниц снимок приходит и с процентами: «…CACDs%3D». Браузер его показывает.
      // В куски такой не переводим (dataUrlToBlob): прежняя версия заметку с ним не откроет.
      const blob = dataUrlToBlob(decodeURIComponent(photo));
      const name = `${t('Фото')} ${files.length + 1}.${blob.type.slice(6).replace('jpeg', 'jpg')}`;
      files.push(new File([blob], name, { type: blob.type }));
    } catch {
      // пропускаем
    }
  }
  return files;
}

/** Умеет ли это устройство отправлять такие файлы. */
export const canShareFiles = (files: File[]): boolean => files.length > 0 && Boolean(navigator.canShare?.({ files }));

/** Отправить текст и фото. late — сколько фото на это устройство ещё не загрузилось.
 *  Возвращает, что сказать человеку; null — всё ушло или окно закрыли. */
export async function shareOut(text: string, files: File[], late = 0): Promise<string | null> {
  const withFiles = canShareFiles(files);
  if (!text && !withFiles) {
    return files.length
      ? t('Это устройство не умеет отправлять фото')
      : t('Фото ещё не загрузились на это устройство. Попробуйте позже');
  }
  try {
    if (!navigator.share) {
      await navigator.clipboard.writeText(text);
      return files.length || late ? t('Скопирован только текст, без фото') : t('Скопировано');
    }
    await navigator.share({ ...(text && { text }), ...(withFiles && { files }) });
  } catch (e) {
    // Закрыли окно — это ответ, а не сбой; InvalidStateError — окно уже открыто.
    if (['AbortError', 'InvalidStateError'].includes((e as Error)?.name)) return null;
    return t('Не удалось поделиться. Попробуйте ещё раз');
  }
  if (files.length && !withFiles) return t('Фото не ушли: это устройство отправляет только текст');
  return late ? t('Не ушло фото: {n}. Они ещё не загрузились на это устройство', { n: late }) : null;
}
