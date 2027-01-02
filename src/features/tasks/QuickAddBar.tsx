import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { isIOS } from '../../hooks/useSpeechInput';
import { isTouch } from '../../lib/platform';
import { db } from '../../db/db';
import { create } from '../../db/repo';
import { newTaskSortOrder } from './taskActions';
import { Input } from '../../components/ui/Input';
import { MicButton } from '../../components/ui/MicButton';
import { HIT_SLOP_44 } from '../../components/ui/Checkbox';
import { Hint } from '../../components/ui/Hint';
import { PushOff } from '../../components/PushOff';
import { useToast } from '../../components/ui/toastContext';
import { dismissHintOnUse } from '../../hooks/useHint';
import { usePush } from '../../hooks/usePush';
import { loadDraft, saveDraft } from '../../lib/family/draft';
import { todayKey } from '../../lib/dates';
import { describeParsed, parseQuickTask } from '../../lib/nlDate';
import { autoRemind, remindNote, remindsAhead, scheduleReminders } from '../../lib/push';
import { t } from '../../lib/i18n';
import { ICON } from '../../components/ui/icons';
import {
  GFaArrowUp,
  GFaCircleXmarkSolid,
  GFaKeyboard,
  GFaLightbulb,
  GFaPlus,
} from '../../components/ui/glyphs';


/**
 * Быстрый ввод задачи в стиле TickTick: одна строка без открытия формы.
 * Текст разбирается parseQuickTask — естественная дата/время уходят в поля,
 * остальное остаётся заголовком. Полная форма (Fab/тап) не затрагивается.
 */
export function QuickAddBar({
  defaultDueDate,
  defaultProjectId,
  onCreated,
  plate = false,
}: {
  /** Срок, если в тексте его нет, — считается на отправке, а не при
   *  отрисовке: «Сегодня» до минуты после полуночи ещё прежняя, а задача
   *  должна уйти на новые сутки (аудит 1.64.0, NEW-H-1). */
  defaultDueDate?: () => string | null;
  defaultProjectId?: string | null;
  /** Задача создана — родитель может прокрутить к ней: строка быстрого
   *  ввода бывает прокручена от «Без проекта», куда ложится новая. */
  onCreated?: (id: string) => void;
  /** Поле стоит плашкой «Сегодня», которую убирают удержанием (TodayPlate).
   *  Удержание на <input> iPhone забирает себе — лупа и «Вставить», — поэтому
   *  пустое поле без курсора отдаёт касания плашке, а курсор ставит тап. С
   *  курсором или с текстом поле обычное. */
  plate?: boolean;
}) {
  // Недописанное лежит черновиком: перезагрузка, уход с экрана или убранная
  // плашка его не стирают. У «Сегодня» и «Задач» черновики свои.
  const draftKey = plate ? 'today-quick-add' : 'tasks-quick-add';
  const [text, setText] = useState(() => loadDraft(draftKey)?.text ?? '');
  const toast = useToast();
  const wrapRef = useRef<HTMLDivElement>(null);
  const focusInput = () => wrapRef.current?.querySelector('input')?.focus();

  useEffect(() => {
    saveDraft(draftKey, { text });
  }, [draftKey, text]);

  const parsed = useMemo(() => (text.trim() ? parseQuickTask(text) : null), [text]);
  const push = usePush();
  const hint = parsed && [describeParsed(parsed), remindNote(parsed, push.on)].filter(Boolean).join(' · ');

  async function submit() {
    const raw = text.trim();
    if (!raw) return;
    // Поле пустеет до записи, а не после: быстрый двойной тап по стрелке не
    // создаёт вторую задачу, а набранное сразу за Enter не стирается.
    setText('');
    const p = parseQuickTask(raw);
    const dueDate = p.dueDate ?? defaultDueDate?.() ?? null;
    let created;
    try {
      created = await create(db.tasks, {
        title: p.title,
        notes: '',
        projectId: defaultProjectId ?? null,
        goalId: null,
        priority: p.priority,
        dueDate,
        startDate: p.startDate,
        dueTime: p.dueTime,
        duration: null,
        remindBefore: autoRemind(p.dueTime),
        completedAt: null,
        checklist: [],
        recurrence: p.recurrence,
        tags: p.tags,
        sortOrder: await newTaskSortOrder(defaultProjectId ?? null, p.priority),
      });
    } catch (e) {
      // Не записалось (кончилось место) — набранное возвращается в поле.
      setText((cur) => (cur ? `${raw} ${cur}` : raw));
      throw e;
    }
    void scheduleReminders([created]);
    // Поле «Сегодня» — внизу экрана, список — наверху, а задача на другой день
    // сюда и вовсе не попадёт: без ответа непонятно, куда она делась.
    if (plate) {
      toast(
        dueDate === todayKey()
          ? t('Задача добавлена на сегодня')
          : t('Задача добавлена: {when}', { when: describeParsed({ ...p, priority: 0, tags: [] }) ?? '' }),
      );
    }
    // Задача добавлена этой строкой — значит подсказка про неё свою работу
    // сделала и больше не занимает 165px над списком. Ключ — тот же литерал,
    // что у <Hint id> ниже: реестр подсказок (useHint.test.ts) ищет его в
    // разметке строкой — константу он не видит, а useHint с этим ключом,
    // через который его находил, ушёл из TasksPage вместе с карточкой жестов.
    void dismissHintOnUse('tasks-quick-add');
    focusInput();
    onCreated?.(created.id);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    }
  }

  const canSend = text.trim().length > 0;

  return (
    <div className={plate ? '' : 'mb-4'}>
      {/* Макет 02: строка ввода r12 на втором уровне поверхности, «+» слева
          серым, микрофон справа серым — без карточки вокруг. «Отправить» в
          макете нет, у нас она остаётся (Enter на телефоне не у всех под
          рукой): той же ступени, что микрофон, серая до первой буквы. */}
      <div
        ref={wrapRef}
        onClick={plate ? (e) => !(e.target as Element).closest('button, input') && focusInput() : undefined}
        // На «Сегодня» — тонкая строка без рамки, в колонку со строкой «Энергии»
        // под ней (просьба Влада 24.12.2026, канва design/today-bottom, А).
        className={plate ? 'pr-1 pl-1' : 'rounded-xl border border-lh-border bg-lh-surface-2 py-1 pr-1.5 pl-4'}
      >
        {/* gap-3 (12.75px), а не gap-2: микрофон и «отправить» — по 37px,
            их зоны 44x44 вылезают на 3.5px в каждую сторону, поэтому при зазоре
            4.25px зоны перекрывались на 2.75px. Верх по DOM — «отправить», и
            промах мимо микрофона вправо создавал задачу вместо диктовки. При
            8.5px между зонами остаётся 1.5px чистого зазора. Поле ужимается на
            8.5px (на 320px остаётся 167.5px) — это только обрезка плейсхолдера,
            min-w-0 у обёртки Input не даёт строке уехать за карточку. */}
        <div className="flex min-h-11 items-center gap-3">
          <GFaPlus size={ICON.inline} className="shrink-0 text-lh-text-secondary" aria-hidden />
          <Input
            value={text}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onClear={() => setText('')}
            placeholder={t('Что нужно сделать?')}
            className={`border-0! bg-transparent px-1 py-2 focus:ring-0! ${
              plate ? 'not-focus:placeholder-shown:pointer-events-none' : ''
            }`}
          />
          {/* На iPhone кнопка умеет только подсказать про микрофон клавиатуры —
              в тонкой строке «Сегодня» ей места нет. */}
          {!(plate && isIOS()) && (
            <MicButton
              onText={(spoken) => setText((cur) => (cur ? `${cur} ${spoken}` : spoken))}
              className={HIT_SLOP_44}
            />
          )}
          {(canSend || !plate) && (
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!canSend}
            aria-label={t('Добавить задачу')}
            // p-2.5: бокс 36, как у микрофона, — зона 44 вылезает на 4px и не
            // ложится на его зону (при p-2 и глифе 16 вылезала на 6 и налезала).
            className={`shrink-0 rounded-full p-2.5 transition-transform active:scale-90 ${HIT_SLOP_44} ${
              canSend ? 'text-lh-accent' : 'text-lh-text-secondary opacity-40'
            }`}
          >
            <GFaArrowUp size={ICON.action} />
          </button>
          )}
        </div>
        {hint && <p className={`pt-0.5 pb-1 text-xs text-lh-accent ${plate ? 'pl-10' : 'px-1'}`}>{hint}</p>}
        {parsed && !push.on && remindsAhead({ ...parsed, remindBefore: autoRemind(parsed.dueTime) }) && (
          <PushOff onEnable={push.enable} className={plate ? 'pl-10' : 'px-1'} />
        )}
      </div>
      {!plate && <Hint
        id="tasks-quick-add"
        title={t('Быстрое добавление')}
        className="mt-2"
        items={[
          { icon: GFaLightbulb, text: <>{t('Пишите естественно: «завтра в 10 позвонить маме» — дата и время подставятся сами')}</> },
          isTouch
            ? { icon: GFaArrowUp, text: <>{t('Стрелка справа — добавить задачу')}</> }
            : { icon: GFaKeyboard, text: <>{t('Enter — добавить задачу')}</> },
          { icon: GFaCircleXmarkSolid, text: <>{t('Крестик слева стирает всё написанное')}</> },
        ]}
      />}
    </div>
  );
}
