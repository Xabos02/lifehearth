import { useRef, useState, type ChangeEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { AutoGrowTextarea, Field } from '../../components/ui/Input';
import { Sheet } from '../../components/ui/Sheet';
import { db } from '../../db/db';
import { create, remove, update } from '../../db/repo';
import type { LearningItem, LearningPart } from '../../db/types';
import { formatNum } from '../../lib/finance';
import { t } from '../../lib/i18n';
import { editedPlan } from '../../lib/learningPace';
import { parsePlan, planToText } from './plan';
import { useUnsaved } from '../../components/ui/unsaved';

interface Props {
  open: boolean;
  onClose: () => void;
  item: LearningItem;
  parts: LearningPart[];
}

export function PartsSheet({ open, onClose, item, parts }: Props) {
  return (
    <Sheet open={open} onClose={onClose} title={t('План материала')}>
      <PlanForm item={item} parts={parts} onClose={onClose} />
    </Sheet>
  );
}

function PlanForm({
  item,
  parts,
  onClose,
}: {
  item: LearningItem;
  parts: LearningPart[];
  onClose: () => void;
}) {
  // Правим план, с которым форму открыли: часть, дописанную тем временем на
  // другом устройстве, в тексте не видно, и по живому списку сохранение
  // сочло бы её стёртой.
  const [opened] = useState(parts);
  const [text, setText] = useState(() => planToText(opened));
  useUnsaved(text);
  const savingRef = useRef(false);
  const parsed = parsePlan(text);
  const totalEstimate = parsed.reduce((s, p) => s + p.estimate, 0);

  const handleSave = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      // Совпавшие по порядку части обновляем на месте, а не пересоздаём:
      // иначе отметки «сделано» слетали бы при каждой правке плана.
      for (let i = 0; i < Math.max(parsed.length, opened.length); i += 1) {
        const next = parsed[i];
        const prev = opened[i];
        if (next && prev) {
          await update(db.learningParts, prev.id, {
            title: next.title,
            section: next.section,
            estimate: next.estimate,
            sortOrder: i,
            deletedAt: null, // строка в тексте есть — часть остаётся, даже если её стёрли на другом устройстве
          });
        } else if (next) {
          await create(db.learningParts, {
            itemId: item.id,
            title: next.title,
            section: next.section,
            estimate: next.estimate,
            doneAt: null,
            sortOrder: i,
          });
        } else if (prev) {
          await remove(db.learningParts, prev.id);
        }
      }
      // Цель и прогресс — по правилам плана (editedPlan): оценки меняют цель,
      // прогресс, добавленный руками, правка плана не трогает. Отметки
      // переезжают по порядку, как и части выше.
      const saved = parsed.map((p, i) => ({
        estimate: p.estimate,
        doneAt: parts.find((x) => x.id === opened[i]?.id)?.doneAt ?? null,
      }));
      const arrived = parts.filter((p) => !opened.some((x) => x.id === p.id));
      const next = editedPlan(item, parts, [...saved, ...arrived]);
      if (next) {
        await update(db.learningItems, item.id, {
          progressTarget: next.target,
          progressCurrent: next.current,
        });
      }
      onClose();
    } finally {
      savingRef.current = false;
    }
  };

  return (
    <div className="space-y-4 pb-2">
      <Field label={t('Одна строка — одна часть')}>
        <AutoGrowTextarea
          value={text}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setText(e.target.value)}
          placeholder={'# Модуль 1\nВведение — 3\nПрактический кейс — 2'}
          className="min-h-[9rem] font-mono text-sm"
        />
      </Field>
      <p className="px-1 text-xs leading-relaxed text-lh-text-secondary">
        {t(
          'Строка с # — раздел плана. Число после тире — сколько это займёт; можно не ставить.',
        )}
      </p>
      {parsed.length > 0 && (
        <p className="px-1 text-xs text-lh-text-secondary">
          {t('Получится частей: {n}', { n: parsed.length })}
          {totalEstimate > 0 && t(', всего {n}', { n: formatNum(totalEstimate) })}
        </p>
      )}
      <Button className="w-full" onClick={() => void handleSave()}>
        {t('Сохранить план')}
      </Button>
    </div>
  );
}
