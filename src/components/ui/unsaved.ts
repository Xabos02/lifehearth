import { createContext, useContext, useEffect, useState, type RefObject } from 'react';

/** Шторка спрашивает у формы внутри, есть ли что терять (Sheet.tsx). */
export const UnsavedContext = createContext<RefObject<boolean> | null>(null);

let dirtyForms = 0;
/** Открыта форма, в которой есть что терять: уводить с экрана нельзя. */
export const hasUnsaved = () => dirtyForms > 0;

/** Форма считает «есть что терять» сама (шторка с `dirty`, тренировка, шаблон). */
export function useDirtyForm(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    dirtyForms++;
    return () => {
      dirtyForms--;
    };
  }, [dirty]);
}

/** Поля формы внутри шторки. Отличаются от тех, с которыми форма открылась, —
 *  крестик, свайп и тап мимо сначала спросят «Закрыть без сохранения?».
 *  «Сохранить» и «Удалить» зовут onClose формы напрямую, их не спрашивают.
 *  Форма, которая рисует <Sheet> сама, стоит снаружи контекста — она отдаёт
 *  ответ шторке пропом `dirty`. */
export function useUnsaved(values: unknown): boolean {
  const guardRef = useContext(UnsavedContext);
  const now = JSON.stringify(values);
  const [initial] = useState(now);
  const dirty = now !== initial;
  useDirtyForm(dirty);
  useEffect(() => {
    if (!guardRef) return;
    guardRef.current = dirty;
    return () => {
      guardRef.current = false;
    };
  }, [guardRef, dirty]);
  return dirty;
}
