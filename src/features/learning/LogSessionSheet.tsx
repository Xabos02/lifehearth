import { useRef, useState, type ChangeEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Input';
import { Haptic } from '../../components/ui/Haptic';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Sheet } from '../../components/ui/Sheet';
import { confirmAction } from '../../components/ui/confirmStore';
import { db } from '../../db/db';
import { remove } from '../../db/repo';
import type { LearningItem, LearningLog } from '../../db/types';
import { useDayRollover } from '../../hooks/useDayRollover';
import { addDaysKey, formatDayRange, isDateKey } from '../../lib/dates';
import { formatDuration } from '../../lib/duration';
import { parseDecimal, parseHours } from '../../lib/decimal';
import { t } from '../../lib/i18n';
import { editSession, logSession } from './session';
import { useUnsaved } from '../../components/ui/unsaved';

/** Быстрые кнопки. Своё время вводят редко — почти всегда занятие
 *  укладывается в одну из этих четырёх длительностей. */
const QUICK = [30, 60, 120, 180];

interface Props {
  open: boolean;
  onClose: () => void;
  item: LearningItem;
  /** Записанное занятие — правка; без него форма записывает новое. */
  log?: LearningLog | null;
}

export function LogSessionSheet({ open, onClose, item, log = null }: Props) {
  return (
    <Sheet open={open} onClose={onClose} title={log ? t('Изменить занятие') : t('Сколько занимались?')}>
      <SessionForm key={log?.id ?? item.id} item={item} log={log} onClose={onClose} />
    </Sheet>
  );
}

function SessionForm({ item, log, onClose }: { item: LearningItem; log: LearningLog | null; onClose: () => void }) {
  const [minutes, setMinutes] = useState<number | null>(null);
  // Правка — в минутах, а не в часах: «0:45» на цифровой клавиатуре iPhone не
  // набрать, двоеточия на ней нет.
  const [customStr, setCustomStr] = useState(log ? String(log.minutes ?? '') : '');
  const [note, setNote] = useState(log?.note ?? '');
  const today = useDayRollover();
  const yesterday = addDaysKey(today, -1);
  const [day, setDay] = useState(log?.date ?? today);
  const [picking, setPicking] = useState(false);
  // Из самого дня, а не только из нажатия: форма, пережившая полночь, держит
  // прежний день, и подпись обязана назвать его верно.
  const otherDay = picking || (day !== today && day !== yesterday);
  useUnsaved([customStr, note, day]);
  const savingRef = useRef(false);

  const custom = Math.round(log ? parseDecimal(customStr) : parseHours(customStr) * 60);
  // Своё время побеждает кнопку: если человек начал вводить руками, значит
  // ни одна из четырёх не подошла.
  const total = customStr.trim() && custom > 0 ? custom : minutes;
  // Будущий день не записать, но занятие с таким днём (часовой пояс другого
  // устройства) поправить можно.
  const validDay = isDateKey(day) && (day <= today || day === log?.date);

  const handleSave = async () => {
    if (!total || total <= 0 || !validDay) return;
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      if (log) await editSession(log, { minutes: total, note, date: day });
      else await logSession(item, total, note, day);
      onClose();
    } finally {
      savingRef.current = false;
    }
  };

  const handleDelete = async () => {
    if (!log) return;
    // В «Корзине» занятий нет — вернуть будет неоткуда, поэтому вопрос. День и
    // время в нём названы, потому что занятия одного дня складываются в одну
    // строку: вместе с ошибочным уйдёт и утреннее. Строка — свежая, из базы:
    // пока форма открыта, время могло прибавить другое устройство.
    const { date, minutes: all } = (await db.learningLogs.get(log.id)) ?? log;
    const ok = await confirmAction({
      title: t('Удалить занятие за {date}?', {
        date: formatDayRange(date, date, { year: date <= addDaysKey(today, -365) }),
      }),
      message: t('Сотрётся всё его время — {time}. Вернуть будет нельзя', { time: formatDuration(all ?? 0) }),
    });
    if (!ok) return;
    await remove(db.learningLogs, log.id);
    onClose();
  };

  return (
    <div className="space-y-4 pb-2">
      <div className="flex gap-2">
        {QUICK.map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={total === m}
            onClick={() => {
              if (log) return setCustomStr(String(m));
              setMinutes(m);
              setCustomStr('');
            }}
            className={`h-11 flex-1 rounded-xl text-base font-semibold tabular-nums transition-all duration-200 ${
              total === m
                ? 'bg-lh-accent text-lh-bg shadow-[0_2px_10px_-3px_var(--lh-accent-border)]'
                : 'bg-lh-surface-2 text-lh-text-secondary active:text-lh-text-primary'
            }`}
          >
            {formatDuration(m)}
            {/* Выбор длительности щёлкает (PROTOCOL §6.4); выбранная — нет. */}
            <Haptic off={total === m} />
          </button>
        ))}
      </div>

      <Field label={log ? t('Минуты') : t('Или своё время, часов')}>
        <Input
          inputMode={log ? 'numeric' : 'decimal'}
          value={customStr}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setCustomStr(e.target.value)}
          placeholder={log ? t('Например, 40') : t('Например, 2,5')}
        />
      </Field>

      <div className="space-y-2">
        <Field label={t('Когда')}>
          <SegmentedControl<'today' | 'yesterday' | 'other'>
            options={[
              { value: 'today', label: t('Сегодня') },
              { value: 'yesterday', label: t('Вчера') },
              { value: 'other', label: t('Другой день') },
            ]}
            value={otherDay ? 'other' : day === today ? 'today' : 'yesterday'}
            onChange={(v) => {
              // Повторный тап по выбранному выбранную дату не стирает.
              if (v === 'other' && otherDay) return;
              setPicking(v === 'other');
              // «Другой день» ждёт выбора: с сегодняшним числом в поле занятие
              // молча записалось бы на сегодня.
              setDay(v === 'today' ? today : v === 'yesterday' ? yesterday : '');
            }}
          />
        </Field>
        {otherDay && (
          <Input
            type="date"
            aria-label={t('Дата')}
            value={day}
            max={today}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              // Набор с клавиатуры проходит и через вчерашнее число — поле не
              // должно исчезать под руками.
              setPicking(true);
              setDay(e.target.value);
            }}
          />
        )}
      </div>

      <Field label={t('Над чем работали')}>
        <Input
          value={note}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setNote(e.target.value)}
          placeholder={t('Необязательно')}
        />
      </Field>

      <div className="flex gap-2">
        {log && (
          <Button variant="danger" onClick={() => void handleDelete()}>
            {t('Удалить')}
          </Button>
        )}
        <Button className="flex-1" disabled={!total || total <= 0 || !validDay} onClick={() => void handleSave()}>
          {log
            ? t('Сохранить')
            : total && total > 0
              ? t('Записать {time}', { time: formatDuration(total) })
              : t('Записать')}
        </Button>
      </div>
    </div>
  );
}
