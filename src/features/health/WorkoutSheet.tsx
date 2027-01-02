import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Sheet } from '../../components/ui/Sheet';
import { useDirtyForm } from '../../components/ui/unsaved';
import { Chip } from '../../components/ui/Chip';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Input';
import { GFaPlay, GFaPlus, GFaTrashCan } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { getLang, t } from '../../lib/i18n';
import { todayKey } from '../../lib/dates';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import type { Workout, WorkoutTemplate } from '../../db/types';
import { EFFORT_LABELS } from './workouts';
import { addWorkout, addWorkoutSession, removeWorkouts, sessionMates, updateWithMates, type WorkoutDraft } from './workoutRepo';
import { addTemplate } from './templateRepo';
import { TemplatesSheet } from './TemplatesSheet';
import { TemplateNameSheet } from './TemplateNameSheet';
import { LiveSummary } from './LiveSummary';
import { ItemFields } from './ItemFields';
import { itemFromSaved, kindPending, newItem, newItemLike, planned, savedFromItem, type Item } from './workoutItem';
import { describeWorkout } from './workoutText';
import { useNameCheck } from './useNameCheck';
import { dropUnusedDefs } from './exerciseDefRepo';
import { chooseAction, confirmAction } from '../../components/ui/confirmStore';
import { useToast } from '../../components/ui/toastContext';
import { useLiveWorkout } from './live/liveWorkout';
import { LiveStartSheet } from './live/LiveStartSheet';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Запись для правки; null — новая. */
  workout: Workout | null;
  /** День по умолчанию для новой (выбранный в календаре). */
  date: string;
  /** Новая тренировка сразу по шаблону — чип в карточке дня. */
  template?: WorkoutTemplate | null;
  /** Прошлая тренировка: новая начинается с её вида, а не всегда с бега. */
  last?: Workout | null;
}

/** Форма тренировки. Обязательное — дата и вид (минуты подставляются по
 *  виду, но их можно стереть), остальное по желанию: владелец просил отмечать занятие в два
 *  касания, а не заполнять анкету.
 *
 *  Новая запись — это набор ИЗ ОДНОГО ИЛИ НЕСКОЛЬКИХ видов «в одно целое»:
 *  можно добавить ещё вид кнопкой, загрузить шаблон и убрать из него то, чего
 *  сегодня не делали. Правка уже сохранённой записи — как раньше, один вид. */
export function WorkoutSheet({ open, onClose, workout, date, template = null, last = null }: Props) {
  const formKey = (workout?.id ?? 'new') + date + (template?.id ?? '');
  // Шаблон, загруженный «Из шаблона» уже в открытой форме: его имя встаёт в
  // заголовок так же, как у чипа. Помним его вместе с ключом формы: форма,
  // собранная заново (полночь на «Сегодня», другой чип при открытой шторке),
  // его уже не содержит — и заголовок о нём забывает. Закрытая шторка — тоже.
  const [picked, setPicked] = useState<{ key: string; tpl: WorkoutTemplate } | null>(null);
  if (!open && picked) setPicked(null);
  // Название шаблона не пропадает на входе (Влад, 17.11; канва
  // design/template-title, А): заголовок — имя, а то, что это новая запись,
  // — строкой под ним.
  const from = workout ? null : picked?.key === formKey ? picked.tpl : template;
  // Свой вид, убранный из списка, новой тренировкой не возвращается: форма
  // открывалась с ним, и «Сохранить» писала его снова.
  const defs = useLiveQuery(() => db.exerciseDefs.toArray(), []);
  const gone = last?.type === 'custom' && !!defs && !alive(defs).some((d) => d.label === last.customLabel);
  // Набранное не пропадает молча (аудит 1.64.0, H20; PROTOCOL §5.5): крестик,
  // свайп и тап мимо спрашивают, как у задачи и шаблона. Сохранение и
  // удаление закрывают мимо вопроса.
  const dirty = useRef(false);
  // Свои виды, заведённые в этой форме.
  const newKinds = useRef<string[]>([]);
  const done = () => {
    dirty.current = false;
    newKinds.current = [];
    onClose();
  };
  const close = async () => {
    if (dirty.current && !(await confirmAction({ title: t('Закрыть без сохранения?'), confirmLabel: t('Закрыть без сохранения') }))) return false;
    void dropUnusedDefs(newKinds.current);
    done();
    return true;
  };
  return (
    <Sheet
      open={open}
      onClose={() => void close()}
      title={workout ? t('Тренировка') : from?.name || t('Новая тренировка')}
      subtitle={from ? t('Новая тренировка по шаблону') : undefined}
    >
      {open && (
        <WorkoutForm
          key={formKey}
          workout={workout}
          date={date}
          template={template}
          title={from?.name ?? null}
          memo={from?.note}
          last={gone ? null : last}
          onTemplate={(tpl) => setPicked({ key: formKey, tpl })}
          onDirty={(d) => {
            dirty.current = d;
          }}
          onNewKind={(id) => newKinds.current.push(id)}
          onClose={done}
          onLeave={close}
        />
      )}
    </Sheet>
  );
}

/** Виды шаблона → строки формы, свёрнутые до заголовков: их читают как
 *  программу. Пустой шаблон — обычная новая форма. */
function itemsFromTemplate(tpl: WorkoutTemplate): Item[] {
  return tpl.items.length ? tpl.items.map((i) => itemFromSaved(planned(i), true)) : [newItem()];
}

function WorkoutForm({
  workout,
  date,
  template,
  title,
  memo,
  last,
  onTemplate,
  onDirty,
  onNewKind,
  onClose,
  onLeave,
}: {
  workout: Workout | null;
  date: string;
  template: WorkoutTemplate | null;
  /** Имя шаблона в заголовке — уходит в запись (templateName) и названием
   *  живой тренировки. */
  title: string | null;
  /** Памятка этого шаблона. */
  memo: string | undefined;
  last: Workout | null;
  onTemplate: (tpl: WorkoutTemplate) => void;
  onDirty: (dirty: boolean) => void;
  onNewKind: (id: string) => void;
  /** Закрыть с вопросом о набранном, как крестиком; true — закрыли. */
  onLeave: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [day, setDay] = useState(workout?.date ?? date);
  const [items, setItems] = useState<Item[]>(() =>
    workout ? [itemFromSaved(workout)] : template ? itemsFromTemplate(template) : [newItemLike(last)],
  );
  const [effort, setEffort] = useState<Workout['effort']>(workout?.effort ?? null);
  const [note, setNote] = useState(workout?.note ?? '');
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [namingOpen, setNamingOpen] = useState(false);
  const toast = useToast();
  const savingRef = useRef(false);
  const { live: running, start: startLive, setView: setLiveView } = useLiveWorkout();
  // Ход живой тренировки лежит в одной записи занятия, а виден из любой.
  const mateLive = useLiveQuery(
    async () => (workout ? (await sessionMates(workout)).find((m) => m.live && m.date === workout.date)?.live : undefined),
    [workout],
  );
  const live = workout?.live ?? mateLive;

  // «Изменено» — по тому, что уйдёт в запись (savedFromItem), а не по
  // касаниям: key у строки каждый раз новый, а раскрыл-свернул — та же
  // тренировка. Загруженный шаблон становится новой точкой отсчёта видов.
  const itemsSnap = JSON.stringify(items.map(savedFromItem));
  const [base, setBase] = useState(() => ({ day, effort, note, items: itemsSnap }));
  const { box, missing, checkNames, refuse } = useNameCheck(items);
  // Упражнение без названия в itemsSnap не попадает, но набрано.
  const itemsTouched = itemsSnap !== base.items || kindPending(items) || missing;
  const dirty = itemsTouched || day !== base.day || effort !== base.effort || note !== base.note;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useDirtyForm(dirty);

  // Минуты по желанию (задача 38): вид без времени — тоже тренировка.
  const validDay = /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= todayKey();
  const pending = kindPending(items);
  const canSave = validDay && items.length > 0 && !pending;
  // Живая тренировка — только новая и только сегодня: прошедшую записывают
  // формой, как раньше (канва design/workout-live, Б).
  const startable = !workout && day === todayKey();

  function updateItem(key: string, patch: Partial<Item>) {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...patch } : it)));
  }

  async function applyTemplate(tpl: WorkoutTemplate) {
    // Шаблон заменяет виды целиком: набранное поверх — только с вопросом
    // (аудит 1.64.0, H13). Заметка и «как прошло» остаются.
    if (itemsTouched && !(await confirmAction({ title: t('Заменить набранное шаблоном?'), confirmLabel: t('Заменить') }))) {
      setTemplatesOpen(false);
      return;
    }
    const next = itemsFromTemplate(tpl);
    setItems(next);
    setBase((b) => ({ ...b, items: JSON.stringify(next.map(savedFromItem)) }));
    onTemplate(tpl);
    setTemplatesOpen(false);
  }

  async function saveAsTemplate(name: string) {
    await addTemplate({ name, items: items.map(savedFromItem) });
    setNamingOpen(false);
    toast(t('Шаблон сохранён'), { tone: 'success' });
  }

  const save = async () => {
    if (savingRef.current || !canSave || refuse()) return;
    savingRef.current = true;
    try {
      const drafts: WorkoutDraft[] = items.map((it) => ({
        ...savedFromItem(it),
        date: day,
        effort,
        note: note.trim(),
        source: workout?.source ?? ('manual' as const),
        // Правка вида оставляет его в занятии: с null исправленные минуты
        // превращали силовую + растяжку в две тренировки за месяц.
        groupId: workout?.groupId ?? null,
        // Имя шаблона — на всех видах занятия; у правки ключа нет вовсе, и
        // записанное раньше остаётся как было.
        ...(!workout && title ? { templateName: title } : {}),
      }));
      if (workout) {
        // Перенос вида занятия на другой день — вопрос про всё занятие
        // (аудит 1.64.0, H2). «Только этот вид» — как раньше: он уходит
        // отдельной тренировкой; не обнулить groupId значило бы одно
        // занятие на двух днях. Тап мимо вопроса — передумал: форма остаётся.
        const mates = await sessionMates(workout);
        const whole =
          day !== workout.date &&
          mates.length > 0 &&
          (await chooseAction({
            title: t('Перенести всё занятие?'),
            message: t('В занятии ещё: {kinds}.', { kinds: mates.map(describeWorkout).join(', ') }),
            confirmLabel: t('Перенести всё'),
            cancelLabel: t('Только этот вид'),
            danger: false,
          }));
        if (whole === null) return;
        await updateWithMates(workout, drafts[0], mates, whole);
      } else if (drafts.length === 1) await addWorkout(drafts[0]);
      else await addWorkoutSession(drafts);
      onClose();
    } finally {
      savingRef.current = false;
    }
  };

  const del = async () => {
    if (!workout) return;
    if (!(await confirmAction(t('Удалить тренировку?')))) return;
    // Вид занятия — следом вопрос, всё ли занятие (аудит 1.64.0, H2).
    // «Только этот вид» — один; тап мимо — передумал, ничего не удаляется.
    const mates = await sessionMates(workout);
    const whole =
      mates.length > 0 &&
      (await chooseAction({
        title: t('Удалить всё занятие?'),
        message: t('В занятии ещё: {kinds}.', { kinds: mates.map(describeWorkout).join(', ') }),
        confirmLabel: t('Удалить всё занятие'),
        cancelLabel: t('Только этот вид'),
      }));
    if (whole === null) return;
    await removeWorkouts(workout, mates, whole);
    onClose();
  };

  return (
    <div ref={box} className="space-y-4 pb-2">
      {startable && (
        <>
          {running ? (
            <Button
              variant="secondary"
              className="w-full"
              onClick={async () => {
                // Набранное в форме в тренировку не уходит — без вопроса оно
                // пропало бы молча (§5.5).
                if (await onLeave()) setLiveView('live');
              }}
            >
              {t('Идёт тренировка — вернуться')}
            </Button>
          ) : (
            <div>
              <Button className="h-13 w-full" disabled={items.length === 0 || pending} onClick={() => !refuse() && setStartOpen(true)}>
                <GFaPlay size={ICON.action} /> {t('Начать тренировку')}
              </Button>
              <p className="mt-2 text-center text-xs text-lh-text-secondary">{t('Таймер, галочки подходов, заметки по ходу')}</p>
            </div>
          )}
          <div className="flex items-center gap-3" aria-hidden>
            <span className="h-px flex-1 bg-lh-border-strong" />
            <span className="text-xs text-lh-text-secondary">{t('или записать прошедшую')}</span>
            <span className="h-px flex-1 bg-lh-border-strong" />
          </div>
        </>
      )}
      <Field label={t('Когда')}>
        <Input type="date" value={day} max={todayKey()} onChange={(e: ChangeEvent<HTMLInputElement>) => setDay(e.target.value)} />
      </Field>

      {memo && <Memo key={memo} text={memo} />}

      {items.map((it) => (
        <ItemFields
          key={it.key}
          item={it}
          removable={!workout && items.length > 1}
          checkNames={checkNames}
          onRemove={() => setItems((prev) => prev.filter((x) => x.key !== it.key))}
          onChange={(patch) => updateItem(it.key, patch)}
          onNewKind={onNewKind}
        />
      ))}

      {!workout && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setItems((prev) => [...prev, newItem()])}
            className={`flex items-center gap-1 rounded-full border border-dashed border-lh-border-strong px-3.5 py-1.5 text-sm font-medium text-lh-accent active:opacity-70 ${HIT_SLOP_44}`}
          >
            <GFaPlus size={ICON.inline} /> {t('Добавить ещё вид')}
          </button>
          <button
            type="button"
            onClick={() => setTemplatesOpen(true)}
            className={`flex items-center gap-1 rounded-full border border-lh-border-strong px-3.5 py-1.5 text-sm font-medium text-lh-text-secondary active:opacity-70 ${HIT_SLOP_44}`}
          >
            {t('Из шаблона')}
          </button>
        </div>
      )}

      {live && <LiveSummary live={live} />}

      <div>
        <p className="mb-1.5 text-sm font-medium text-lh-text-secondary">{t('Как прошло')}</p>
        <div className="flex flex-wrap gap-2">
          {EFFORT_LABELS.map((e) => (
            <Chip key={e.value} active={effort === e.value} onClick={() => setEffort(effort === e.value ? null : e.value)}>
              {t(e.label)}
            </Chip>
          ))}
        </div>
      </div>

      <Field label={t('Заметка')}>
        <Input
          value={note}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setNote(e.target.value)}
          onClear={() => setNote('')}
          placeholder={t('Что делали, как самочувствие…')}
        />
      </Field>

      <Button className="w-full" variant={startable ? 'secondary' : 'primary'} disabled={!canSave} onClick={() => void save()}>
        {t('Сохранить')}
      </Button>
      {!workout && (
        <button
          type="button"
          onClick={() => !refuse() && setNamingOpen(true)}
          disabled={pending}
          className={`w-full text-center text-sm font-medium text-lh-accent active:opacity-70 disabled:opacity-40 ${HIT_SLOP_44}`}
        >
          {t('Сделать из этого набора шаблон')}
        </button>
      )}
      {workout && (
        <button
          type="button"
          onClick={() => void del()}
          className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-lh-border-strong py-3 text-center font-medium text-danger active:opacity-70"
        >
          <GFaTrashCan size={ICON.inline} /> {t('Удалить')}
        </button>
      )}

      <TemplatesSheet open={templatesOpen} onClose={() => setTemplatesOpen(false)} onPick={applyTemplate} />
      <TemplateNameSheet open={namingOpen} initial={title ?? ''} onClose={() => setNamingOpen(false)} onSave={saveAsTemplate} />
      <LiveStartSheet
        open={startOpen}
        onClose={() => setStartOpen(false)}
        onStart={({ feelBefore, waterMl }) => {
          // Старт берёт виды формы как есть: из шаблона что-то убрали — тоже.
          startLive({ items: items.map(savedFromItem), title, date: day, note, effort, feelBefore, waterMl });
          onClose();
        }}
      />
    </div>
  );
}

/** Памятка шаблона над видами: её пишут, чтобы держать перед глазами в зале.
 *  Длинная свёрнута до трёх строк — виды остаются на первом экране формы. */
function Memo({ text }: { text: string }) {
  const [full, setFull] = useState(false);
  const [cut, setCut] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setCut(el.scrollHeight > el.clientHeight);
  }, []);
  return (
    <div className="rounded-lh-btn bg-lh-surface-2 px-3.5 py-2.5" data-testid="template-memo">
      <p className="text-xs text-lh-text-secondary">{t('Памятка')}</p>
      <p ref={ref} className={`mt-0.5 whitespace-pre-line text-sm wrap-anywhere ${full ? '' : 'line-clamp-3'}`}>
        {text}
      </p>
      {cut && (
        <button
          type="button"
          onClick={() => setFull((v) => !v)}
          aria-expanded={full}
          className="-mb-2.5 min-h-11 text-sm font-medium text-lh-accent active:opacity-60"
        >
          {/* «Свернуть» — омоним: в словаре «Minimize» (окно живой тренировки). */}
          {!full ? t('Показать целиком') : getLang() === 'en' ? 'Show less' : 'Свернуть'}
        </button>
      )}
    </div>
  );
}
