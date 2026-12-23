import { useEffect, useRef, useState } from 'react';
import { isNameless } from './exercises';
import type { Item } from './workoutItem';

/** Упражнение с числами, но без названия раньше исчезало при сохранении молча
 *  (поиск 23.12.2026, №7). Общая проверка формы тренировки и шаблона: `refuse`
 *  зовётся перед сохранением или стартом; true — сохранять нельзя, поле
 *  названия подсвечено и в фокусе. `box` — контейнер формы. */
export function useNameCheck(items: Item[]) {
  const box = useRef<HTMLDivElement>(null);
  const [tries, setTries] = useState(0);
  const missing = items.some((it) => it.exercises.some(isNameless));
  useEffect(() => {
    if (tries > 0) box.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [tries]);
  const refuse = () => {
    if (missing) setTries((n) => n + 1);
    return missing;
  };
  return { box, missing, checkNames: tries > 0, refuse };
}
