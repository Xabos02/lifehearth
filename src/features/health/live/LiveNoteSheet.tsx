import { useRef, useState } from 'react';
import { Sheet } from '../../../components/ui/Sheet';
import { Button } from '../../../components/ui/Button';
import { Textarea } from '../../../components/ui/Input';
import { GFaClock, GFaPen } from '../../../components/ui/glyphs';
import { ICON } from '../../../components/ui/icons';
import { confirmAction } from '../../../components/ui/confirmStore';
import { useToast } from '../../../components/ui/toastContext';
import { t } from '../../../lib/i18n';
import { formatElapsed, noteSetIndex, whereLabel } from './liveProgram';
import { useLiveWorkout } from './liveWorkout';
import type { LiveNote } from './liveState';

const stampText = (at: number, where: string) => [formatElapsed(at), where].filter(Boolean).join(' · ');

/** Строка заметки: «04:30 · Дорожка» и текст; тап — исправить или удалить. */
export function LiveNoteRow({ note, first, onClick }: { note: LiveNote; first: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-3 py-2.5 text-left active:opacity-70 ${first ? '' : 'border-t border-lh-border'}`}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-xs tabular-nums text-lh-text-secondary">{stampText(note.at, note.where)}</span>
        <span className="block text-sm break-words">{note.text}</span>
      </span>
      <GFaPen size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
    </button>
  );
}

/** «Заметка» по ходу: время от старта и подход цепляются сами. Шторка после
 *  «Добавить» остаётся — записать следом ещё одну. `note` — номер записанной:
 *  так её открывает итог, чтобы исправить или удалить. */
export function LiveNoteSheet({
  open,
  onClose,
  openedAt,
  note = null,
}: {
  open: boolean;
  onClose: () => void;
  openedAt: number;
  note?: number | null;
}) {
  // Набранное не пропадает молча (PROTOCOL §5.5) — как в форме тренировки.
  const dirty = useRef(false);
  const leave = () => {
    dirty.current = false;
    onClose();
  };
  const close = async () => {
    if (dirty.current && !(await confirmAction({ title: t('Закрыть без сохранения?'), confirmLabel: t('Закрыть без сохранения') }))) return;
    leave();
  };
  return (
    <Sheet open={open} onClose={() => void close()} title={t('Заметка')}>
      <NoteForm
        openedAt={openedAt}
        opened={note}
        onDirty={(d) => {
          dirty.current = d;
        }}
        onClose={leave}
      />
    </Sheet>
  );
}

function Stamp({ text }: { text: string }) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 self-start rounded-full bg-lh-surface-2 px-2.5 text-xs tabular-nums">
      <GFaClock size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
      {text}
    </span>
  );
}

function NoteForm({
  openedAt,
  opened,
  onDirty,
  onClose,
}: {
  openedAt: number;
  opened: number | null;
  onDirty: (d: boolean) => void;
  onClose: () => void;
}) {
  const { live, sets, addNote, setNotes } = useLiveWorkout();
  const toast = useToast();
  const [text, setText] = useState('');
  // Метка «сейчас» — на открытии и на каждом «Добавить», без тика: поле не
  // должно перерисовываться раз в секунду, пока в него пишут.
  const [stamp, setStamp] = useState(openedAt);
  const [edit, setEdit] = useState(opened);
  if (!live) return null;

  const old = edit === null ? undefined : live.notes[edit];
  if (old) {
    // Набранная, но не добавленная заметка ждёт здесь же, в text.
    const back = () => {
      if (opened !== null) return onClose();
      setEdit(null);
      onDirty(text.trim().length > 0);
    };
    return (
      <NoteEdit
        note={old}
        onDirty={(d) => onDirty(d || text.trim().length > 0)}
        onSave={(body) => {
          setNotes((list) => list.map((n, i) => (i === edit ? { ...n, text: body } : n)));
          back();
        }}
        onRemove={() => {
          setNotes((list) => list.filter((_, i) => i !== edit));
          toast(t('Заметка удалена'), {
            action: { label: t('Вернуть'), onClick: () => setNotes((list) => [...list, old].sort((a, b) => a.at - b.at)) },
          });
          back();
        }}
      />
    );
  }

  const at = noteSetIndex(sets, live.done, live.rest != null);
  const notes = live.notes.map((note, i) => ({ note, i })).reverse();

  const add = () => {
    if (!text.trim()) return;
    addNote(text, stamp);
    setText('');
    onDirty(false);
    setStamp(Date.now());
  };

  return (
    <div className="flex flex-col gap-3 pb-2">
      <Stamp text={stampText(stamp - live.startedAt, at >= 0 ? whereLabel(sets[at]) : '')} />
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
            {notes.map(({ note, i }, k) => (
              <LiveNoteRow key={i} note={note} first={k === 0} onClick={() => setEdit(i)} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Записанная заметка на правке: время и подход остаются, как были. */
function NoteEdit({
  note,
  onDirty,
  onSave,
  onRemove,
}: {
  note: LiveNote;
  onDirty: (d: boolean) => void;
  onSave: (text: string) => void;
  onRemove: () => void;
}) {
  const [text, setText] = useState(note.text);
  return (
    <div className="flex flex-col gap-3 pb-2">
      <Stamp text={stampText(note.at, note.where)} />
      <Textarea
        rows={4}
        value={text}
        aria-label={t('Текст заметки')}
        onChange={(e) => {
          setText(e.target.value);
          onDirty(e.target.value.trim() !== note.text);
        }}
      />
      <div className="flex gap-2">
        <Button variant="danger" onClick={onRemove}>
          {t('Удалить')}
        </Button>
        <Button className="flex-1" disabled={!text.trim()} onClick={() => onSave(text.trim())}>
          {t('Сохранить')}
        </Button>
      </div>
    </div>
  );
}
