import { useState } from 'react';
import { useToast } from '../../components/ui/toastContext';
import type { Task } from '../../db/types';
import { todayKey } from '../../lib/dates';
import { t } from '../../lib/i18n';
import { moveToDay, repeatsByRule } from './taskActions';

/** «Перенести всё»: на сегодня или на понедельник, плашка с «Вернуть». Пока
 *  переносим и ещё 0,6 с карточка нажатий не берёт (still): под пальцем вместо
 *  кнопки встаёт чужое дело, и второй тап двойного касания его отмечал. */
export function useMoveAll() {
  const toast = useToast();
  const [still, setStill] = useState(false);

  async function moveAll(tasks: Task[], day = todayKey()) {
    const n = tasks.filter((task) => !repeatsByRule(task)).length;
    setStill(true);
    try {
      const undo = await moveToDay(tasks, day);
      toast(day === todayKey() ? t('Перенесено на сегодня: {n}', { n }) : t('Перенесено на понедельник:\u00A0{n}', { n }), {
        action: { label: t('Вернуть'), onClick: () => void undo() },
      });
    } finally {
      setTimeout(() => setStill(false), 600);
    }
  }
  return { still, moveAll };
}
