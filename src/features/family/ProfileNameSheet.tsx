import { useState } from 'react';
import { Sheet } from '../../components/ui/Sheet';
import { Field, Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';
import { upsertSelfMember } from '../../lib/family/familyRepo';
import { t } from '../../lib/i18n';

interface Props {
  familyId: string;
  open: boolean;
  currentName: string;
  onClose: () => void;
}

/** Изменить своё имя в группе. */
export function ProfileNameSheet({ familyId, open, currentName, onClose }: Props) {
  // null — ещё не правили: тогда поле показывает и имя, пришедшее позже.
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? currentName;

  async function save() {
    if (!name.trim()) return;
    await upsertSelfMember(familyId, name);
    onClose();
  }

  return (
    <Sheet open={open} onClose={onClose} title={t('Имя в группе')}>
      <div className="space-y-4">
        <Field label={t('Имя в группе')}>
          <Input value={name} onChange={(e) => setDraft(e.target.value)} placeholder={t('Например, Влад')} autoFocus />
        </Field>
        <Button className="w-full" disabled={!name.trim()} onClick={() => void save()}>
          {t('Сохранить')}
        </Button>
      </div>
    </Sheet>
  );
}
