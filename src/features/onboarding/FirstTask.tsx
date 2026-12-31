import { useMemo, useRef, useState } from 'react';
import { Input } from '../../components/ui/Input';
import { db } from '../../db/db';
import { create } from '../../db/repo';
import { addDaysKey, todayKey } from '../../lib/dates';
import { getLang, t } from '../../lib/i18n';
import { describeParsed, parseQuickTask } from '../../lib/nlDate';
import { newTaskSortOrder } from '../tasks/taskActions';

/**
 * Первое живое действие сразу после слайдов: одно дело (канва
 * design/onboarding-short, вариант А). Показывает OnboardingOverlay — и только
 * тому, у кого дел ещё нет.
 *
 * Поле и кнопки стоят вверху: внизу их закрыла бы клавиатура.
 */
export function FirstTask({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [tomorrow, setTomorrow] = useState(false);
  const saving = useRef(false);
  const parsed = useMemo(() => (text.trim() ? parseQuickTask(text) : null), [text]);
  const hint = parsed && describeParsed(parsed);

  const save = async () => {
    if (!parsed || saving.current) return;
    saving.current = true; // второй тап не заводит второе дело, и после записи тоже
    try {
      await create(db.tasks, {
        title: parsed.title,
        notes: '',
        projectId: null,
        goalId: null,
        priority: parsed.priority,
        dueDate: parsed.dueDate ?? addDaysKey(todayKey(), tomorrow ? 1 : 0),
        startDate: parsed.startDate,
        dueTime: parsed.dueTime,
        duration: null,
        remindBefore: null,
        completedAt: null,
        checklist: [],
        recurrence: parsed.recurrence,
        tags: parsed.tags,
        sortOrder: await newTaskSortOrder(null, parsed.priority),
      });
      onDone();
    } catch (e) {
      saving.current = false; // не записалось — набранное на месте, можно ещё раз
      throw e;
    }
  };

  // Тап по кнопке не прячет клавиатуру: экран не прыгает под пальцем.
  const keepFocus = { onPointerDown: (e: React.PointerEvent) => e.preventDefault() };

  return (
    <div className="fixed inset-0 z-[80] overflow-y-auto bg-lh-bg">
      <div className="mx-auto w-full max-w-md px-6 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
        <div className="flex h-12 shrink-0 items-center justify-between">
          <span className="text-sm text-lh-text-secondary">{t('Первое дело')}</span>
          <button type="button" onClick={onDone} className="-mr-3 flex h-11 items-center px-3 text-sm text-lh-text-secondary active:opacity-60">
            {t('Пропустить')}
          </button>
        </div>
        <h2 className="mt-6 text-[30px] font-light leading-[1.15] tracking-[-.6px]">{t('Запишите одно дело')}</h2>
        <p className="mt-2.5 text-base leading-normal text-lh-text-secondary">{t('Что крутится в\u00A0голове прямо сейчас?')}</p>
        <div className="mt-6">
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
            enterKeyHint="done"
            aria-label={t('Первое дело')}
            placeholder={t('Например, позвонить маме')}
          />
        </div>
        {/* Понятое из текста; срок назван словами — кнопки со сроком не нужны. */}
        {hint && <p className="mt-3 flex min-h-11 items-center text-sm text-lh-accent">{hint}</p>}
        {!parsed?.dueDate && (
          <div role="radiogroup" aria-label={t('Когда')} className="mt-3 flex gap-3">
            {[false, true].map((next) => (
              <button
                key={String(next)}
                type="button"
                role="radio"
                aria-checked={tomorrow === next}
                onClick={() => setTomorrow(next)}
                {...keepFocus}
                className={`h-11 flex-1 rounded-xl border text-sm ${
                  tomorrow === next ? 'border-lh-accent bg-lh-accent-dim font-semibold' : 'border-lh-border bg-lh-surface text-lh-text-secondary'
                }`}
              >
                {next ? t('Завтра') : t('Сегодня')}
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
            className="flex h-[52px] flex-1 items-center justify-center rounded-xl bg-lh-accent text-base font-semibold text-lh-bg active:opacity-80 disabled:opacity-40"
          >
            {/* Своя ветка: «Записать» в словаре — «Log», это про занятия и замеры. */}
            {getLang() === 'en' ? 'Save' : 'Записать'}
          </button>
        </div>
      </div>
    </div>
  );
}
