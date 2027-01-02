import { useMemo } from 'react';
import { PushOff } from '../../components/PushOff';
import { GFaArrowUpFromBracket } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { useToast } from '../../components/ui/toastContext';
import { db } from '../../db/db';
import { remove } from '../../db/repo';
import type { Task } from '../../db/types';
import { usePush } from '../../hooks/usePush';
import { captureOne } from '../../lib/captureSplit';
import { t, tPlur } from '../../lib/i18n';
import { describeParsed } from '../../lib/nlDate';
import { noteLink, withNoteLink } from '../../lib/noteLink';
import { autoRemind, cancelReminders, remindsAhead, scheduleReminders } from '../../lib/push';
import { SECTION_BY_ID } from '../../lib/sections';
import { canShareFiles, photoFiles, shareOut } from '../../lib/share';
import { ItemText } from '../share/ItemText';
import { createTasks } from '../tasks/taskActions';
import type { NoteOut } from './noteText';

const TasksIcon = SECTION_BY_ID.get('tasks')!.icon;

const ROW = 'flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-80';

/** Пункты меню «⋯», которые выносят заметку наружу: «Поделиться» и «Сделать
 *  задачей». Что уйдёт и какое дело выйдет, видно до нажатия. */
export function NoteOutRows({
  out,
  photos,
  cards,
  saveNote,
  onClose,
}: {
  out: NoteOut;
  /** Полные снимки тяжёлой заметки: в её тексте — только превью. */
  photos: Map<string, string>;
  /** Сколько файлов под текстом: они не уходят. */
  cards: number;
  /** id заметки — новая к этому мигу могла ещё не записаться. */
  saveNote: () => Promise<string | null>;
  onClose: () => void;
}) {
  const toast = useToast();
  const push = usePush();

  // Файлы готовы до нажатия: iPhone ждать их после него не даёт.
  const [files, late] = useMemo(() => {
    const full = out.photos.map((p) => (p.id ? photos.get(p.id) : p.src));
    const here = full.filter((src) => src !== undefined);
    return [photoFiles(here), full.length - here.length];
  }, [out, photos]);
  const withFiles = canShareFiles(files);
  const why = [
    files.length > 0 && !withFiles && t('без фото'),
    late > 0 && t('ещё не загрузилось фото: {n}', { n: late }),
    cards > 0 && t('без файлов'),
  ].filter(Boolean);
  const pics = withFiles && tPlur(files.length, ['фото', 'фото', 'фото']);
  const going = [pics ? (out.text ? t('Текст и {photos}', { photos: pics }) : pics) : out.text && why.length > 0 && t('Только текст'), ...why]
    .filter(Boolean)
    .join(' · ');

  const share = async () => {
    onClose();
    const said = await shareOut(out.text, files, late);
    if (said) toast(said);
  };

  const item = captureOne(out.picked);

  const undo = async (made: Task[], sent: Promise<void>) => {
    try {
      await remove(db.tasks, made[0].id);
      void cancelReminders(made, sent);
    } catch {
      toast(t('Не удалось вернуть. Попробуйте ещё раз'), {
        action: { label: t('Вернуть'), onClick: () => void undo(made, sent) },
      });
    }
  };

  const toTask = async () => {
    onClose();
    // Ещё раз: «через 30 минут» считается от нажатия, а не от открытия меню.
    const now = captureOne(out.picked);
    try {
      const id = await saveNote();
      if (!id) return;
      const made = await createTasks([{ ...now, notes: withNoteLink(now.notes, noteLink(id, out.title)) }]);
      const sent = scheduleReminders(made);
      const date = describeParsed({ ...now, priority: 0, tags: [] });
      toast(date ? t('Задача добавлена: {when}', { when: date }) : t('Задача добавлена'), {
        tone: 'success',
        action: { label: t('Вернуть'), onClick: () => void undo(made, sent) },
      });
    } catch {
      toast(t('Не удалось создать задачу. Попробуйте ещё раз'));
    }
  };

  return (
    <>
      {(out.text || out.photos.length > 0) && (
        <button type="button" onClick={() => void share()} className={ROW}>
          <GFaArrowUpFromBracket size={ICON.inline} className="shrink-0 text-lh-accent" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{t('Поделиться')}</span>
            {going && <span className="block text-xs text-lh-text-secondary first-letter:uppercase">{going}</span>}
          </span>
        </button>
      )}
      {out.picked && (
        <div>
          <button type="button" onClick={() => void toTask()} className={ROW}>
            <TasksIcon size={ICON.inline} className="shrink-0 text-lh-accent" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{t('Сделать задачей')}</span>
              <span className="line-clamp-2 text-sm wrap-anywhere text-lh-text-secondary">{item.title}</span>
              <ItemText item={item} reminds={push.on} title={false} />
            </span>
          </button>
          {!push.on && remindsAhead({ ...item, remindBefore: autoRemind(item.dueTime) }) && (
            <PushOff onEnable={push.enable} className="pr-4 pb-1 pl-10" />
          )}
        </div>
      )}
    </>
  );
}
