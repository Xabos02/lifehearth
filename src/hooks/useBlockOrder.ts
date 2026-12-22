import { createContext, useState } from 'react';
import { useToast } from '../components/ui/toastContext';
import { db } from '../db/db';
import { moveBlock, orderBlocks } from '../lib/blockOrder';
import { useConsent } from '../lib/consent';
import { buzz } from '../lib/feedback';
import { t } from '../lib/i18n';
import { useNavLayout } from './useNavLayout';
import { updateSettings, useSettings } from './useSettings';

/** Записать порядок блоков экрана, не тронув порядок других экранов. */
const saveOrder = (screen: string, ids: string[]) =>
  db.transaction('rw', db.settings, async () => {
    const cur = (await db.settings.get('app'))?.blockOrder;
    await updateSettings({ blockOrder: { ...cur, [screen]: ids } });
  });

/** На какой вкладке живёт погода: перенесённая — в blockOrder.tasks. Место в
 *  порядке «Сегодня» за ней остаётся, туда она и возвращается. Спрятан раздел
 *  «Задачи» — погода снова на «Сегодня», а не пропадает вместе с ним. */
export function useWeatherTab(): 'today' | 'tasks' {
  const moved = useSettings().blockOrder?.tasks?.includes('weather');
  const { hidden } = useNavLayout();
  return moved && !hidden.includes('tasks') ? 'tasks' : 'today';
}

export const setWeatherTab = (tab: 'today' | 'tasks') => saveOrder('tasks', tab === 'tasks' ? ['weather'] : []);

/** Рисовать ли погоду на этой вкладке: стоит здесь, не убрана удержанием и
 *  согласие есть (погода — внешнее: Open-Meteo видит место до ~11 км и IP). */
export function useWeatherOn(tab: 'today' | 'tasks'): boolean {
  const here = useWeatherTab() === tab;
  const removed = useSettings().todayHidden?.includes('weather');
  return useConsent() && here && !removed;
}

/** Переставить погоду на другую вкладку: с этого экрана она уходит, поэтому
 *  тост говорит, куда, и возвращает одним нажатием. */
export function useMoveWeather() {
  const toast = useToast();
  return (to: 'today' | 'tasks') => {
    buzz(); // «положил» — только Android
    void setWeatherTab(to).then(() =>
      toast(to === 'tasks' ? t('Погода теперь в «Задачах»') : t('Погода теперь на «Сегодня»'), {
        action: { label: t('Вернуть'), onClick: () => void setWeatherTab(to === 'tasks' ? 'today' : 'tasks') },
      }),
    );
  };
}

/** Блок, внутри которого мы лежим, едет за пальцем: меню плашки гаснет. */
export const BlockDragging = createContext(false);

/** Порядок блоков экрана из настроек и его перестановка. `screen` — ключ в
 *  settings.blockOrder. */
export function useBlockOrder<T extends string>(screen: string, blocks: readonly T[]) {
  const base = orderBlocks(blocks, useSettings().blockOrder?.[screen]);
  const key = base.join();
  // Новый порядок — в том же кадре, что снимает линию, до ответа базы
  // (PROTOCOL §6.3): накладка действует, пока в базе порядок, от которого она
  // построена. Тот же приём, что у разделов на «Ещё».
  const [pending, setPending] = useState<{ base: string; ids: T[] } | null>(null);
  const order = pending?.base === key ? pending.ids : base;

  /** Поставить блок в зазор `gap` среди `shown` — тех, что человек видит. */
  const move = (id: T, gap: number, shown: T[]) => {
    const next = moveBlock(order, shown, id, gap);
    if (next.join() === order.join()) return; // отпустил там же
    buzz(); // «положил» — только Android, не на отмене и не на «там же»
    setPending({ base: key, ids: next });
    // Запись не легла — накладку снять, иначе экран показывал бы порядок,
    // которого в базе нет; ошибка уходит дальше.
    saveOrder(screen, next).catch((err: unknown) => {
      setPending(null);
      throw err;
    });
  };

  return { order, move };
}
