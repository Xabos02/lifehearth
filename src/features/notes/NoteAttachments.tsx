// Файлы-вложения под текстом заметки: PDF, архивы, таблицы. Картинки живут в
// самом тексте; сюда попадает лишь снимок, ссылку на который текст потерял
// (правка на прежней версии), — иначе он остался бы в базе невидимым.

import {
  GFaFile,
  GFaFileExcel,
  GFaFileLines,
  GFaFilePdf,
  GFaFileZipper,
  GFaXmark,
} from '../../components/ui/glyphs';
import type { NoteAttachment } from '../../lib/noteFiles';
import { fileKindLabel, formatFileSize } from '../../lib/noteFiles';
import { t } from '../../lib/i18n';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { ICON } from '../../components/ui/icons';

/** Иконка по короткой подписи из fileKindLabel — та же раскладка, что у
 *  карточки файла в семейном чате (там она локальна для фичи, а общий дом ей
 *  выбрать негде: lib без React, а иконки — React-компоненты). */
function iconFor(kindLabel: string) {
  if (kindLabel === 'Архив') return GFaFileZipper;
  if (kindLabel === 'Таблица') return GFaFileExcel;
  if (kindLabel === 'Документ PDF') return GFaFilePdf;
  if (kindLabel === 'Текст') return GFaFileLines;
  return GFaFile;
}

/** Скачивание по тапу: программный <a download> — как в чате. */
function download(a: NoteAttachment) {
  if (!a.data) return;
  const el = document.createElement('a');
  el.href = a.data;
  el.download = a.name;
  document.body.appendChild(el);
  el.click();
  el.remove();
}

export function NoteAttachments({
  files,
  onDelete,
}: {
  files: NoteAttachment[];
  onDelete: (fileId: string) => void;
}) {
  if (files.length === 0) return null;
  // Облик Abacus, макет 05: плашка h-14 на surface с рамкой, плитка 36 со
  // значком-контуром, имя 15 и размер 13, справа «Скачать» золотом. Тот же
  // компонент — у файлов в форме задачи (TaskEditSheet), поэтому отступ сверху
  // прежний mt-4, а не 24px макета. first:mt-0 — для неё же: у задачи без фото
  // файлы идут первыми в блоке, и отступ там уже есть.
  return (
    <div className="mt-4 space-y-2 first:mt-0" data-testid="note-attachments">
      {files.map((f) => {
        const Icon = iconFor(fileKindLabel(f.mime, f.name));
        const ready = Boolean(f.data);
        return (
          <div
            key={f.fileId}
            className="flex h-14 items-center gap-3 rounded-xl border border-lh-border bg-lh-surface px-3.5"
          >
            {/* Вся плашка до крестика — одна кнопка скачивания: и по «Скачать»,
                и по имени. Две кнопки с одним действием диктор читал бы
                дважды. */}
            <button
              type="button"
              className="flex h-full min-w-0 flex-1 items-center gap-3 text-left active:opacity-60"
              onClick={() => download(f)}
              disabled={!ready}
              aria-label={t('Скачать {name}', { name: f.name })}
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lh-sm bg-lh-surface-2 text-lh-text-secondary">
                <Icon size={ICON.action} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{f.name}</span>
                <span className="block text-xs tabular-nums text-lh-text-secondary">
                  {/* Чанки ещё едут синком с другого устройства — честное
                      «получение», а не карточка, притворяющаяся готовой.
                      Тип файла словом больше не пишем (макет 05): его
                      показывает значок в плитке. */}
                  {ready ? formatFileSize(f.size) : t('Получение…')}
                </span>
              </span>
              {ready && <span className="shrink-0 text-sm text-lh-accent">{t('Скачать')}</span>}
            </button>
            {/* Удаление вложения в макете не нарисовано, а другого пути убрать
                файл нет — тихий крестик остаётся последним в плашке. */}
            <button
              type="button"
              aria-label={t('Удалить {name}', { name: f.name })}
              className={`-mr-1.5 flex size-8 shrink-0 items-center justify-center rounded-full text-lh-text-secondary active:bg-lh-surface-2 ${HIT_SLOP_44}`}
              onClick={() => onDelete(f.fileId)}
            >
              <GFaXmark size={ICON.inline} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
