import { useRef, useState, type ChangeEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Input';
import { ProgressRing } from '../../components/ui/ProgressRing';
import { Sheet } from '../../components/ui/Sheet';
import { Haptic } from '../../components/ui/Haptic';
import { parseDecimal } from '../../lib/decimal';
import { formatHeaderDate, fromKey, todayKey } from '../../lib/dates';
import { t } from '../../lib/i18n';
import { decimal } from '../health/workoutText';
import { setHabitValue } from './habitRepo';
import type { Habit } from '../../db/types';
import { useUnsaved } from '../../components/ui/unsaved';

interface Props {
  open: boolean;
  onClose: () => void;
  habit: Habit | null;
  date: string;
  currentValue: number;
}

/** Ввод значения количественной привычки за день (счётчик: 30 раз, 5 км…). */
export function HabitLogSheet({ open, onClose, habit, date, currentValue }: Props) {
  const past = date !== todayKey();
  return (
    <Sheet open={open} onClose={onClose} title={habit?.name ?? ''} subtitle={past ? formatHeaderDate(fromKey(date)) : undefined}>
      {habit && (
        <LogForm
          // Без значения в ключе: отметка с другого устройства пересоздавала
          // форму и стирала набранное. Закрытая шторка и так размонтирует её.
          key={habit.id + date}
          habit={habit}
          date={date}
          currentValue={currentValue}
          past={past}
          onClose={onClose}
        />
      )}
    </Sheet>
  );
}

function LogForm({
  habit,
  date,
  currentValue,
  past,
  onClose,
}: {
  habit: Habit;
  date: string;
  currentValue: number;
  past: boolean;
  onClose: () => void;
}) {
  // raw-строка, а не number — иначе контролируемый number-инпут ломает ввод «5.» → «5».
  const [raw, setRaw] = useState(currentValue ? decimal(currentValue, 3) : '');
  // Синхронное зеркало актуального значения: «Сохранить» читает его напрямую,
  // не дожидаясь ре-рендера (иначе быстрый тап «Сохранить» сразу после ввода
  // сохранил бы прежнее значение из замыкания).
  const rawRef = useRef(raw);
  useUnsaved(raw);
  const set = (v: string) => {
    rawRef.current = v;
    setRaw(v);
  };

  const val = parseDecimal(raw) || 0;
  // Пустое поле — снять отметку, а нечитаемое («2-3») её стирать не должно.
  const unread = raw.trim() !== '' && Number.isNaN(parseDecimal(raw));
  const target = habit.target ?? 0;
  const pct = target > 0 ? Math.min(100, (val / target) * 100) : 0;

  const save = async () => {
    await setHabitValue(habit.id, date, parseDecimal(rawRef.current) || 0);
    onClose();
  };

  return (
    <div className="space-y-4 pb-2">
      <div className="flex justify-center pt-1">
        <ProgressRing
          value={pct}
          size={104}
          strokeWidth={8}
          color={habit.color}
          label={`${decimal(val, 3)}/${decimal(target, 3)}`}
        />
      </div>
      <Field
        label={
          past
            ? habit.unit
              ? t('Сколько было ({unit})', { unit: habit.unit })
              : t('Сколько было')
            : habit.unit
              ? t('Сколько сегодня ({unit})', { unit: habit.unit })
              : t('Сколько сегодня')
        }
      >
        <Input
          inputMode="decimal"
          value={raw}
          onChange={(e: ChangeEvent<HTMLInputElement>) => set(e.target.value)}
          onClear={() => set('')}
          placeholder="0"
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        {[1, 5, 10].map((inc) => (
          <Button
            key={inc}
            variant="secondary"
            onClick={() => set(decimal((parseDecimal(rawRef.current) || 0) + inc, 3))}
          >
            +{inc}
            {/* Шаг щёлкает, как «−/+» в «Фокусе» и обучении (PROTOCOL §6.4). */}
            <Haptic />
          </Button>
        ))}
        <Button variant="secondary" onClick={() => set(decimal(target, 3))}>
          {t('= цель')}
        </Button>
        <Button variant="secondary" onClick={() => set('')}>
          {t('Сброс')}
        </Button>
      </div>
      <Button className="w-full" disabled={unread} onClick={() => void save()}>
        {t('Сохранить')}
      </Button>
    </div>
  );
}
