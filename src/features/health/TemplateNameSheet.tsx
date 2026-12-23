import { useState, type ChangeEvent } from 'react';
import { Sheet } from '../../components/ui/Sheet';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Input';
import { t } from '../../lib/i18n';
import { useTemplates } from './templateRepo';

/** «Сделать из этого набора шаблон» → как назвать. Раньше спрашивал системный
 *  prompt: он молча заводил второй шаблон с тем же именем, и чипы «Тренировка А»
 *  в карточке дня было не отличить. `initial` — имя шаблона из заголовка формы. */
export function TemplateNameSheet({
  open,
  initial,
  onClose,
  onSave,
}: {
  open: boolean;
  initial: string;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={t('Новый шаблон')}>
      {open && <NameForm initial={initial} onSave={onSave} />}
    </Sheet>
  );
}

const nameKey = (name: string) => name.trim().toLowerCase();

function NameForm({ initial, onSave }: { initial: string; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState(initial);
  const [saving, setSaving] = useState(false);
  const templates = useTemplates();
  const taken = !!templates?.some((tpl) => nameKey(tpl.name) === nameKey(name));
  return (
    <form
      className="space-y-4 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        setSaving(true);
        void onSave(name.trim()).finally(() => setSaving(false));
      }}
    >
      <div>
        <Field label={t('Название')}>
          <Input
            value={name}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
            placeholder={t('Например, «День ног»')}
            maxLength={60}
            autoFocus
          />
        </Field>
        {/* Место под строкой занято всегда: кнопка не прыгает, пока печатают. */}
        <p className="mt-1.5 min-h-6 px-1 text-sm text-danger" role="status">
          {taken && t('Шаблон с таким названием уже есть')}
        </p>
      </div>
      <Button type="submit" className="w-full" disabled={!name.trim() || !templates || taken || saving}>
        {t('Сохранить шаблон')}
      </Button>
    </form>
  );
}
