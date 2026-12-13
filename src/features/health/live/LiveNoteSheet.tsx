import { useRef, useState } from 'react';
import { Sheet } from '../../../components/ui/Sheet';
import { Button } from '../../../components/ui/Button';
import { Textarea } from '../../../components/ui/Input';
import { GFaClock } from '../../../components/ui/glyphs';
import { ICON } from '../../../components/ui/icons';
import { confirmAction } from '../../../components/ui/confirmStore';
import { t } from '../../../lib/i18n';
import { formatElapsed, noteSetIndex, whereLabel } from './liveProgram';
import { useLiveWorkout } from './liveWorkout';
import type { LiveNote } from './liveState';

/** Строка заметки: «04:30 · Дорожка» и текст. */
export function LiveNoteRow({ note, first }: { note: LiveNote; first: boolean }) {
  return (
    <div className={`py-2.5 ${first ? '' : 'border-t border-lh-border'}`}>
      <p className="text-xs tabular-nums text-lh-text-secondary">
        {[formatElapsed(note.at), note.where].filter(Boolean).join(' · ')}
      </p>
      <p className="text-sm break-words">{note.text}</p>
    </div>
  );
}

/** «Заметка» по ходу: время от старта и подход цепляются сами. Шторка после
 *  «Добавить» остаётся — записать следом ещё одну. */
export function LiveNoteSheet({ open, onClose, openedAt }: { open: boolean; onClose: () => void; openedAt: number }) {
  // Набранное не пропадает молча (PROTOCOL §5.5) — как в форме тренировки.
  const dirty = useRef(false);
  const close = async () => {
    if (dirty.current && !(await confirmAction({ title: t('Закрыть без сохранения?'), confirmLabel: t('Закрыть без сохранения') }))) return;
    dirty.current = false;
    onClose();
  };
  return (
    <Sheet open={open} onClose={() => void close()} title={t('Заметка')}>
      <NoteForm
        openedAt={openedAt}
        onDirty={(d) => {
          dirty.current = d;
        }}
      />
    </Sheet>
  );
}

function NoteForm({ openedAt, onDirty }: { openedAt: number; onDirty: (d: boolean) => void }) {
  const { live, sets, addNote } = useLiveWorkout();
  const [text, setText] = useState('');
  // Метка «сейчас» — на открытии и на каждом «Добавить», без тика: поле не
  // должно перерисовываться раз в секунду, пока в него пишут.
  const [stamp, setStamp] = useState(openedAt);
  if (!live) return null;
  const at = noteSetIndex(sets, live.done, live.rest != null);
  const chip = [formatElapsed(stamp - live.startedAt), at >= 0 ? whereLabel(sets[at]) : ''].filter(Boolean).join(' · ');
  const notes = [...live.notes].reverse();

  const add = () => {
    if (!text.trim()) return;
    addNote(text, stamp);
    setText('');
    onDirty(false);
    setStamp(Date.now());
  };

  return (
    <div className="flex flex-col gap-3 pb-2">
      <span className="inline-flex h-7 items-center gap-1.5 self-start rounded-full bg-lh-surface-2 px-2.5 text-xs tabular-nums">
        <GFaClock size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
        {chip}
      </span>
      <Textarea
        rows={4}
        value={text}
        aria-label={t('Текст заметки')}
        onChange={(e) => {
          setText(e.target.value);
          onDirty(e.target.value.trim().length > 0);
        }}
      />
      <Button className="w-full" disabled={!text.trim()} onClick={add}>
        {t('Добавить')}
      </Button>
      {notes.length > 0 && (
        <div className="mt-2">
          <p className="lh-section">{t('Уже записано · {n}', { n: notes.length })}</p>
          <div className="mt-1">
            {notes.map((n, i) => (
              <LiveNoteRow key={notes.length - i} note={n} first={i === 0} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
