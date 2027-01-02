import { useRef, useState, type ChangeEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { PushOff } from '../../components/PushOff';
import { Button } from '../../components/ui/Button';
import { AutoGrowTextarea, Field, FIELD_CAPTION, Input } from '../../components/ui/Input';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Sheet } from '../../components/ui/Sheet';
import { db } from '../../db/db';
import { create, now, remove, restore, update } from '../../db/repo';
import { ColorSwatches } from '../../components/ui/ColorSwatches';
import { usePush } from '../../hooks/usePush';
import { PRESET_COLORS } from '../../lib/colors';
import { todayKey, WEEKDAY_LABELS } from '../../lib/dates';
import { parseDecimal } from '../../lib/decimal';
import { remindsHere, setRemindsHere, syncHabitReminders } from '../../lib/habitReminders';
import { isFrozenNow, isQuit, isQuitDate, QUIT_MIN } from '../../lib/habits';
import { t } from '../../lib/i18n';
import { getSyncConfig } from '../../lib/syncState';
import { decimal } from '../health/workoutText';
import { freezeHabit, unfreezeHabit } from './habitRepo';
import type { Habit, HabitSchedule } from '../../db/types';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { useToast } from '../../components/ui/toastContext';
import { Haptic } from '../../components/ui/Haptic';
import { useUnsaved } from '../../components/ui/unsaved';

type SchedType = HabitSchedule['type'];
type Mode = 'check' | 'count' | 'quit';

interface Props {
  open: boolean;
  onClose: () => void;
  item?: Habit | null;
}

export function HabitSheet({ open, onClose, item }: Props) {
  return (
    <Sheet open={open} onClose={onClose} title={item ? t('Привычка') : t('Новая привычка')}>
      {/* Sheet при !open размонтирует содержимое → форма всегда инициализируется
          заново из item (key меняется). */}
      <HabitForm key={item?.id ?? 'new'} item={item ?? null} onClose={onClose} />
    </Sheet>
  );
}

function HabitForm({ item, onClose }: { item: Habit | null; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(item?.name ?? '');
  const [emoji, setEmoji] = useState(item?.emoji ?? '✅');
  const [color, setColor] = useState(item?.color ?? PRESET_COLORS[0]);
  const [schedType, setSchedType] = useState<SchedType>(item?.schedule.type ?? 'daily');
  const [weekdays, setWeekdays] = useState<number[]>(
    item?.schedule.type === 'weekdays' ? item.schedule.weekdays : [1, 2, 3, 4, 5, 6, 7],
  );
  const [times, setTimes] = useState(item?.schedule.type === 'timesPerWeek' ? item.schedule.times : 3);
  const quit = item != null && isQuit(item);
  const [mode, setMode] = useState<Mode>(quit ? 'quit' : item?.target != null ? 'count' : 'check');
  const [quitSince, setQuitSince] = useState(item?.quitSince ?? todayKey());
  const [targetRaw, setTargetRaw] = useState(item?.target != null && !quit ? decimal(item.target, 3) : '');
  const [unit, setUnit] = useState(item?.unit ?? '');
  const [remindAt, setRemindAt] = useState(item?.remindAt ?? '');
  // Час общий для всех устройств, а звонит то, где его поставили.
  const [here, setHere] = useState(!item?.remindAt || remindsHere(item.id));
  const push = usePush();
  const synced = useLiveQuery(() => getSyncConfig())?.enabled;
  useUnsaved([name, emoji, color, schedType, weekdays, times, mode, quitSince, targetRaw, unit, remindAt, here]);

  const toggleDay = (d: number) =>
    setWeekdays((w) =>
      w.includes(d) ? w.filter((x) => x !== d) : [...w, d].sort((a, b) => a - b),
    );

  const targetNum = parseDecimal(targetRaw) || 0;
  const valid =
    Boolean(name.trim()) &&
    (mode === 'quit'
      ? isQuitDate(quitSince) && quitSince <= todayKey()
      : (schedType !== 'weekdays' || weekdays.length > 0) && (mode === 'check' || targetNum > 0));

  const savingRef = useRef(false);
  const handleSave = async () => {
    if (!valid) return;
    if (savingRef.current) return; // защита от дабл-тапа
    savingRef.current = true;
    try {
      const schedule: HabitSchedule =
        schedType === 'weekdays' ? { type: 'weekdays', weekdays } : schedType === 'timesPerWeek' ? { type: 'timesPerWeek', times } : { type: 'daily' };
      const base = {
        name: name.trim(),
        emoji: emoji.trim() || '✅',
        color,
        ...(mode === 'quit'
          ? { schedule: { type: 'weekdays' as const, weekdays: [] }, target: 1, unit: '', quitSince, remindAt: null }
          : { schedule, target: mode === 'count' ? targetNum : null, unit: mode === 'count' ? unit.trim() : '', remindAt: remindAt || null }),
      };
      let id = item?.id;
      if (id) {
        await update(db.habits, id, base);
      } else {
        ({ id } = await create(db.habits, {
          ...base,
          goalId: null,
          archivedAt: null,
          sortOrder: Date.now(),
        }));
      }
      setRemindsHere(id, here && base.remindAt !== null);
      void syncHabitReminders();
      onClose();
    } finally {
      savingRef.current = false;
    }
  };

  const handleArchive = async () => {
    if (!item) return;
    await update(db.habits, item.id, { archivedAt: item.archivedAt ? null : now() });
    onClose();
  };

  // Заморозка — «осознанно отложить без чувства вины», тот же концепт, что и
  // у задач: серия перестаёт планироваться на эти дни и потому не рвётся.
  // Никаких дат-пикеров: интервал открывается сегодняшним днём и закрывается
  // при следующей разморозке — минимализм важнее гибкости здесь.
  const frozen = item ? isFrozenNow(item) : false;
  const handleFreeze = async () => {
    if (!item) return;
    if (frozen) await unfreezeHabit(item.id);
    else await freezeHabit(item.id, 'manual');
    onClose();
  };

  const handleDelete = async () => {
    if (!item) return;
    await remove(db.habits, item.id);
    onClose();
    toast(t('Привычка удалена'), { action: { label: t('Вернуть'), onClick: () => void restore(db.habits, item.id) } });
  };

  return (
    <div className="space-y-4 pb-2">
      <Field label={t('Название')}>
        <AutoGrowTextarea
          value={name}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setName(e.target.value)}
          onClear={() => setName('')}
          placeholder={t('Например, «Отжимания»')}
        />
      </Field>

      <Field label={t('Эмодзи')}>
        <Input
          value={emoji}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setEmoji(e.target.value)}
        />
      </Field>

      {/* В «Бросаю» и обратно не переводим: пропуски стали бы днями без срыва, а
          прежние отметки и цель пропали бы из вида. Кроме той, что уже была «бросаю»
          и стала обычной в прежней версии. */}
      {!quit && (
        <Field label={t('Как отмечать')}>
          <SegmentedControl<Mode>
            options={[
              { value: 'check', label: t('Галочка') },
              { value: 'count', label: t('Счётчик') },
              ...(!item || item.quitSince ? [{ value: 'quit' as const, label: t('Бросаю') }] : []),
            ]}
            value={mode}
            onChange={setMode}
          />
        </Field>
      )}

      {mode === 'quit' && (
        <div>
          <Field label={t('С какого дня')}>
            <Input type="date" value={quitSince} min={QUIT_MIN} max={todayKey()} onChange={(e: ChangeEvent<HTMLInputElement>) => setQuitSince(e.target.value)} />
          </Field>
          <p className="mt-2 px-1 text-xs text-lh-text-secondary">
            {item?.archivedAt
              ? t('Вернёте из архива — дни в нём засчитаются без срыва. Был срыв — отметьте его или поправьте день начала.')
              : t('Дни без срыва считаются сами. Был срыв — откройте привычку и отметьте его.')}
          </p>
        </div>
      )}

      {mode === 'count' && (
        <>
          <Field label={t('Цель за день')}>
            <Input
              inputMode="decimal"
              value={targetRaw}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setTargetRaw(e.target.value)}
              placeholder={t('Например, 30')}
            />
          </Field>
          <Field label={t('Единица')}>
            <Input
              value={unit}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setUnit(e.target.value)}
              placeholder={t('раз, км, л, мин…')}
            />
          </Field>
        </>
      )}

      {mode !== 'quit' && (
        <Field label={t('Как часто')}>
          <SegmentedControl<SchedType>
            columns={2}
            options={[
              { value: 'daily', label: t('Каждый день') },
              { value: 'weekdays', label: t('По дням недели') },
              { value: 'timesPerWeek', label: t('N раз в неделю') },
            ]}
            value={schedType}
            onChange={setSchedType}
          />
        </Field>
      )}

      {mode !== 'quit' && schedType === 'weekdays' && (
        <div className="flex flex-wrap gap-2">
          {WEEKDAY_LABELS.map((label, i) => {
            const d = i + 1; // 1=Пн … 7=Вс
            const active = weekdays.includes(d);
            return (
              <button
                key={d}
                type="button"
                onClick={() => toggleDay(d)}
                className={`size-10 rounded-full border text-sm font-medium transition-colors ${HIT_SLOP_44} ${
                  active
                    ? 'border-transparent bg-lh-accent text-lh-bg'
                    : 'border-lh-border bg-lh-surface-2 text-lh-text-secondary'
                }`}
              >
                {t(label)}
                {/* День-флажок: тап ставит или снимает — щёлкает (PROTOCOL §6.4). */}
                <Haptic />
              </button>
            );
          })}
        </div>
      )}

      {mode !== 'quit' && schedType === 'timesPerWeek' && (
        <div role="group" aria-label={t('Сколько раз в неделю')}>
          <span className={FIELD_CAPTION}>{t('Сколько раз в неделю')}</span>
          <SegmentedControl
            options={['1', '2', '3', '4', '5', '6'].map((n) => ({ value: n, label: n }))}
            value={String(times)}
            onChange={(n) => setTimes(Number(n))}
          />
          <p className="mt-2 px-1 text-xs text-lh-text-secondary">{t('Дни любые, с понедельника по воскресенье. Серия считается неделями.')}</p>
        </div>
      )}

      {mode !== 'quit' && (
        <div>
          <Field label={t('Напомнить в')}>
            <div className="flex items-center gap-2">
              <Input type="time" className="flex-1" value={remindAt} onChange={(e: ChangeEvent<HTMLInputElement>) => setRemindAt(e.target.value)} />
              {remindAt && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault(); // кнопка внутри подписи поля: иначе откроется выбор часа
                    setRemindAt('');
                  }}
                  className="shrink-0 rounded-lh-btn border border-lh-border-strong px-3.5 py-3 text-sm text-lh-text-secondary active:opacity-60"
                >
                  {t('Убрать')}
                </button>
              )}
            </div>
          </Field>
          {!remindAt ? (
            // Safari на Mac рисует в пустом поле бледные «12:30» — говорим словами, что час не выбран.
            <p className="px-1 py-2 text-xs text-lh-text-secondary">{t('Час не выбран, напоминания нет.')}</p>
          ) : here && !push.on ? (
            <PushOff onEnable={push.enable} className="px-1" />
          ) : (
            <div className="flex flex-wrap items-center gap-x-3 px-1">
              <span className="min-w-40 flex-1 py-2 text-xs text-lh-text-secondary">
                {!here
                  ? t('На этом устройстве не\u00A0напомню.')
                  : frozen || item?.archivedAt
                    ? t('Пока привычка заморожена или в архиве, не\u00A0напомню.')
                    : schedType === 'timesPerWeek'
                      ? t('Напомню в дни без отметки, пока норма недели не закрыта.')
                      : t('Напомню, только если ещё не отмечено.')}
              </span>
              {/* Выключить только здесь — когда есть обмен, то есть где звонить ещё. */}
              {(!here || (synced && item?.remindAt)) && (
                <button
                  type="button"
                  onClick={() => {
                    setHere(!here);
                    if (!here && !push.on) void push.enable();
                  }}
                  className="flex h-11 shrink-0 items-center text-sm font-semibold text-lh-accent active:opacity-60"
                >
                  {here ? t('Не напоминать здесь') : t('Напоминать здесь')}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div>
        <span className="mb-1.5 block text-sm font-medium text-lh-text-secondary">{t('Цвет')}</span>
        <ColorSwatches value={color} onChange={setColor} />
      </div>

      {item && (
        <div className="flex gap-2">
          {/* Счётчик дней без срыва идёт по календарю, замораживать нечего. */}
          {!quit && (
            <Button variant="secondary" className="flex-1" onClick={() => void handleFreeze()}>
              {frozen ? t('Разморозить') : t('Заморозить')}
            </Button>
          )}
          <Button variant="secondary" className="flex-1" onClick={() => void handleArchive()}>
            {item.archivedAt ? t('Вернуть из архива') : t('В архив')}
          </Button>
        </div>
      )}

      <div className="flex gap-2">
        {item && (
          <Button variant="danger" onClick={() => void handleDelete()}>
            {t('Удалить')}
          </Button>
        )}
        <Button className="flex-1" disabled={!valid} onClick={() => void handleSave()}>
          {t('Сохранить')}
        </Button>
      </div>
    </div>
  );
}
