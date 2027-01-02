import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { format } from 'date-fns';
import { Sheet } from '../../components/ui/Sheet';
import { Button } from '../../components/ui/Button';
import { Haptic } from '../../components/ui/Haptic';
import { GFaCheck } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { useToast } from '../../components/ui/toastContext';
import { db } from '../../db/db';
import { update } from '../../db/repo';
import type { Task } from '../../db/types';
import { askConsent, hasConsent } from '../../lib/consent';
import { dayInPhrase, formatDueDate, toKey, todayKey } from '../../lib/dates';
import { toggleFamilyTask, updateFamilyTask } from '../../lib/family/familyRepo';
import { t } from '../../lib/i18n';
import { splitNoteLink } from '../../lib/noteLink';
import { pushEndpoint, reminderFireAt, snoozeAt, snoozeReminder, type Snooze } from '../../lib/push';
import { formatDueRange, toTomorrow, withMove } from '../../lib/taskDates';
import { TaskEditSheet } from './TaskEditSheet';
import { toggleTask } from './taskActions';

const time = (at: number) => format(at, 'HH:mm');
const isPast = (at: number) => at <= Date.now();

/** Карточка напоминания: тап по уведомлению открывает саму задачу — отметить
 *  или отложить в одно касание. Задача личная или семейная: id у напоминаний
 *  общий, таблицы разные. top — открыта последней: прежняя уступает ей место, а не
 *  ждёт под ней — второй тап двойного касания по «Готово» отметил бы и ту
 *  задачу. Остаётся только открытая из карточки форма: в ней могли печатать. */
export function ReminderCard({ id, top, onClose }: { id: string; top: boolean; onClose: () => void }) {
  const task = useLiveQuery(async () => (await db.tasks.get(id)) ?? (await db.familyTasks.get(id)) ?? null, [id]);
  const [editing, setEditing] = useState<Task | null>(null);
  const [now, setNow] = useState(Date.now);
  const toast = useToast();
  const navigate = useNavigate();
  const finished = useRef(false);

  // Время на кнопках — от нынешней минуты: карточку могли оставить открытой.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  // Уведомление живёт в центре дольше задачи: её могли удалить, отметить на
  // другом устройстве или заморозить. Открытую форму это не закрывает.
  const over = editing || task === undefined
    ? null
    : !task || task.deletedAt
      ? t('Этой задачи уже нет')
      : task.completedAt
        ? t('Задача уже сделана')
        : 'frozenAt' in task && task.frozenAt
          ? t('Задача заморожена')
          : null;
  const replaced = !top && !editing;
  useEffect(() => {
    if (over) toast(over);
    if (over || replaced) onClose();
  }, [over, replaced, toast, onClose]);

  if (editing) return <TaskEditSheet open task={editing} onClose={onClose} />;
  if (!task || over || replaced) return null;

  const family = 'familyId' in task ? task : null;
  const personal = 'familyId' in task ? null : task;

  // «Завтра» у сегодняшней и просроченной задачи переносит и сам срок, как
  // свайп в списке. Срок ещё впереди («за неделю») — только напоминание.
  // Считается заново при нажатии: карточка могла простоять через полночь.
  const datesFor = (kind: Snooze) =>
    kind === 'tomorrow' && task.dueDate && task.dueDate <= todayKey() ? toTomorrow(personal ?? {}) : null;
  const laterAt = (kind: Snooze) => snoozeAt(kind, { ...task, ...datesFor(kind) }, now);
  // Откладывать есть что, только если на этом телефоне включены уведомления и
  // напоминание уже пришло: у задачи, которую с тех пор перенесли вперёд, стоит
  // новое. Минута запаса — сервер шлёт чуть раньше срока.
  const fired = reminderFireAt(task);
  const kinds: Snooze[] =
    pushEndpoint() && fired != null && fired <= now + 60_000
      ? // «Вечером» — пока оно позже, чем «Через час».
        laterAt('evening') > laterAt('hour') ? ['hour', 'evening', 'tomorrow'] : ['hour', 'tomorrow']
      : [];
  const label = { hour: t('Через час'), evening: t('Вечером'), tomorrow: t('Завтра') };

  const finish = async () => {
    onClose();
    const next = personal && (await toggleTask(personal));
    if (family) await toggleFamilyTask(family.familyId, family);
    toast(next ? t('Повторится {date}', { date: dayInPhrase(next) }) : t('Сделано'), {
      tone: 'success',
      // Строки с галочкой на экране нет — промах по большой кнопке вернуть больше нечем.
      action: {
        label: t('Вернуть'),
        onClick: () =>
          void (async () => {
            const [mine, shared] = await Promise.all([db.tasks.get(id), db.familyTasks.get(id)]);
            if (mine?.completedAt) await toggleTask(mine);
            else if (shared?.completedAt) await toggleFamilyTask(shared.familyId, shared);
          })(),
      },
    });
  };

  const later = async (kind: Snooze) => {
    if (finished.current) return;
    // Согласие отозвано — напоминание на сервер не уйдёт: сначала окно.
    if (!hasConsent() && !(await askConsent('push'))) return;
    const dates = datesFor(kind);
    const next = { ...task, ...dates };
    const at = snoozeAt(kind, next);
    // «Вечером» на простоявшей карточке уже прошло — перерисовать без него.
    if (isPast(at)) return setNow(Date.now);
    onClose();
    // Ответа ждём до пяти секунд, а под пальцем уже лежит «Вернуть» прежней
    // задачи: второе касание сняло бы с неё отметку. Плашка без кнопки её сменяет.
    toast(dates ? t('Перенесено на завтра') : t('Откладываем…'));
    const sent = await snoozeReminder(
      next,
      at,
      dates
        ? () =>
            family
              ? updateFamilyTask(family.familyId, id, { dueDate: dates.dueDate })
              : update(db.tasks, id, withMove(task, dates))
        : undefined,
    );
    toast(
      dates
        ? sent
          ? t('Перенесено на завтра · напоминание в {time}', { time: time(at) })
          : t('Перенесено на завтра, но без напоминания. Откройте приложение, когда будет связь')
        : sent
          ? t('Отложено · {day} в {time}', { day: dayInPhrase(toKey(new Date(at))), time: time(at) })
          : t('Не удалось отложить напоминание. Откройте приложение, когда будет связь'),
    );
  };

  const notes = splitNoteLink(task.notes ?? '').text;
  const due = personal?.startDate && task.dueDate ? formatDueRange(personal.startDate, task.dueDate) : task.dueDate && formatDueDate(task.dueDate);

  return (
    <Sheet open onClose={onClose} title={task.title} subtitle={[family && t('Семья'), due, task.dueTime].filter(Boolean).join(' · ')}>
      <div data-over-toast className="space-y-2">
        {notes && (
          <p className="mb-4 line-clamp-4 text-sm wrap-anywhere whitespace-pre-line text-lh-text-secondary">{notes}</p>
        )}
        <Button
          className="min-h-14 w-full"
          onClick={() => {
            // Приложение только проснулось и занято — касания доходят разом: второе
            // «Готово» завело бы повторяющейся два следующих круга, а «Через час» —
            // напоминание о сделанном.
            if (finished.current) return;
            finished.current = true;
            // setTimeout — ради щелчка: он звучит после обработчика, а карточка
            // закрывается им же (Haptic.tsx).
            setTimeout(() => void finish());
          }}
        >
          <GFaCheck size={ICON.action} />
          {t('Готово')}
          <Haptic />
        </Button>
        {kinds.length > 0 && (
          <div className="grid auto-cols-fr grid-flow-col gap-2">
            {kinds.map((kind) => (
              <Button key={kind} variant="secondary" className="min-h-14 flex-col gap-0! px-1! max-[359px]:text-sm" onClick={() => void later(kind)}>
                {label[kind]}
                <span className="text-xs font-normal text-lh-text-secondary tabular-nums">{time(laterAt(kind))}</span>
              </Button>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => {
            if (personal) return setEditing(personal);
            onClose();
            navigate(`/more/family?g=${family!.familyId}&t=tasks`);
          }}
          className="min-h-11 w-full text-sm font-medium text-lh-accent active:opacity-60"
        >
          {t('Открыть задачу')}
        </button>
      </div>
    </Sheet>
  );
}
