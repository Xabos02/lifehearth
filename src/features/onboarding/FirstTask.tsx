import { useMemo, useRef, useState } from 'react';
import { GFaCheck } from '../../components/ui/glyphs';
import { Haptic } from '../../components/ui/Haptic';
import { ICON } from '../../components/ui/icons';
import { Input } from '../../components/ui/Input';
import { db } from '../../db/db';
import { create } from '../../db/repo';
import { addDaysKey, todayKey } from '../../lib/dates';
import { getLang, t } from '../../lib/i18n';
import { describeParsed, parseQuickTask } from '../../lib/nlDate';
import { autoRemind, scheduleReminders } from '../../lib/push';
import { newTaskSortOrder } from '../tasks/taskActions';

type Draft = { text: string; tomorrow: boolean };

// Время без дня разбор сам ставит на сегодня («в 10», «вечером»). День при этом не
// назван, и решают кнопки. ponytail: «через час» и сегодняшняя дата числом тоже
// сойдут за неназванный, если нажать «Завтра» (подсказка это покажет); точнее —
// признак из nlDate.
const TODAY_WORD = /(^|\s)(сегодня|today|tonight|this\s(?:morning|afternoon|evening))(?![\p{L}\d])/iu;
const parse = (text: string) => {
  const p = parseQuickTask(text);
  const timeOnly = p.dueDate === todayKey() && !!p.dueTime && !p.startDate && !p.recurrence && !TODAY_WORD.test(text);
  return { ...p, dayNamed: !!p.dueDate && !timeOnly };
};

/**
 * Первое живое действие сразу после слайдов: одно дело (канва
 * design/onboarding-short, вариант А). Показывает OnboardingOverlay — и только
 * тому, у кого дел ещё нет.
 *
 * Поле и кнопки стоят вверху: внизу их закрыла бы клавиатура.
 */
export function FirstTask({ draft, setDraft, onBack, onDone }: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  onBack: () => void;
  onDone: () => void;
}) {
  const { text, tomorrow } = draft;
  const saving = useRef(false);
  const [saved, setSaved] = useState(false);
  const parsed = useMemo(() => (text.trim() ? parse(text) : null), [text]);
  const due = () => (parsed?.dayNamed ? parsed.dueDate : addDaysKey(todayKey(), tomorrow ? 1 : 0));
  const hint = parsed && describeParsed({ ...parsed, dueDate: parsed.dueDate && due() });

  const save = async () => {
    if (!parsed || saving.current) return;
    saving.current = true; // второй тап не заводит второе дело, и после записи тоже
    try {
      const created = await create(db.tasks, {
        title: parsed.title,
        notes: '',
        projectId: null,
        goalId: null,
        priority: parsed.priority,
        dueDate: due(),
        startDate: parsed.startDate,
        dueTime: parsed.dueTime,
        duration: null,
        remindBefore: autoRemind(parsed.dueTime),
        completedAt: null,
        checklist: [],
        recurrence: parsed.recurrence,
        tags: parsed.tags,
        sortOrder: await newTaskSortOrder(null, parsed.priority),
      });
      void scheduleReminders([created]);
      // Пауза с «Записано»: на месте кнопки сейчас встанут стрелки порядка
      // разделов, и второй тап двойного касания переставил бы их.
      setSaved(true);
      setTimeout(onDone, 400);
    } catch (e) {
      saving.current = false; // не записалось — набранное на месте, можно ещё раз
      throw e;
    }
  };

  // Тап по кнопке не прячет клавиатуру: экран не прыгает под пальцем.
  const keepFocus = { onPointerDown: (e: React.PointerEvent) => e.preventDefault() };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="first-task-title" className="fixed inset-0 z-[80] overflow-y-auto bg-lh-bg">
      <div className="mx-auto w-full max-w-md px-6 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
        <div className="flex h-12 shrink-0 items-center justify-between">
          <span className="text-sm text-lh-text-secondary">{t('Первое дело')}</span>
          <button type="button" onClick={onDone} className="-mr-3 flex h-11 items-center px-3 text-sm text-lh-text-secondary active:opacity-60">
            {t('Пропустить')}
          </button>
        </div>
        <h2 id="first-task-title" className="mt-6 text-[30px] font-light leading-[1.15] tracking-[-.6px]">{t('Запишите одно дело')}</h2>
        <p className="mt-2.5 text-base leading-normal text-lh-text-secondary">{t('Что крутится в\u00A0голове прямо сейчас?')}</p>
        <div className="mt-6">
          <Input
            value={text}
            onChange={(e) => setDraft({ text: e.target.value, tomorrow })}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
            enterKeyHint="done"
            aria-label={t('Первое дело')}
            placeholder={t('Например, позвонить маме')}
          />
        </div>
        {/* Понятое из текста; день назван словами — кнопки с днём не нужны. */}
        {hint && <p className={`mt-3 text-sm text-lh-accent ${parsed.dayNamed ? 'flex min-h-11 items-center' : ''}`}>{hint}</p>}
        {!parsed?.dayNamed && (
          <div role="radiogroup" aria-label={t('Когда')} className="mt-3 flex gap-3">
            {[false, true].map((next) => (
              <button
                key={String(next)}
                type="button"
                role="radio"
                aria-checked={tomorrow === next}
                onClick={() => setDraft({ text, tomorrow: next })}
                {...keepFocus}
                className={`h-11 flex-1 rounded-xl border text-sm ${
                  tomorrow === next ? 'border-lh-accent bg-lh-accent-dim font-semibold' : 'border-lh-border bg-lh-surface text-lh-text-secondary'
                }`}
              >
                {next ? t('Завтра') : t('Сегодня')}
                <Haptic off={tomorrow === next} />
              </button>
            ))}
          </div>
        )}
        <div className="mt-4 flex gap-3">
          <button
            type="button"
            onClick={onBack}
            className="h-[52px] shrink-0 rounded-xl border border-lh-border bg-lh-surface px-6 text-base active:opacity-70"
          >
            {t('Назад')}
          </button>
          <button
            type="button"
            disabled={!parsed}
            onClick={() => void save()}
            {...keepFocus}
            className="flex h-[52px] flex-1 items-center justify-center gap-2 rounded-xl bg-lh-accent text-base font-semibold text-lh-bg active:opacity-80 disabled:opacity-40"
          >
            {saved && <GFaCheck size={ICON.action} />}
            {/* Своя ветка: «Записать» в словаре — «Log», это про занятия и замеры. */}
            {saved ? t('Записано') : getLang() === 'en' ? 'Save' : 'Записать'}
          </button>
        </div>
      </div>
    </div>
  );
}
