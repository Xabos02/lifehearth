import { DragBlock } from '../../components/layout/DragBlock';
import { useMoveWeather, useWeatherOn } from '../../hooks/useBlockOrder';
import { useDragOrder } from '../../hooks/useDragOrder';
import { t } from '../../lib/i18n';
import { DRAG_CANCEL_MOVE } from '../tasks/dragTuning';
import { DayBand } from './DayBand';

/** Погода наверху «Задач» — когда её перенесли сюда с «Сегодня» (канва
 *  design/move-blocks, экран «Погода — на вкладку „Задачи“»). Обратно — тем же
 *  жестом на вкладку «Сегодня»; внутри «Задач» её место одно, первое. */
export function TasksWeather() {
  const here = useWeatherOn('tasks');
  const moveWeather = useMoveWeather();
  const { drag, start, ghost } = useDragOrder<'weather'>({
    rowEl: () => document.querySelector<HTMLElement>('[data-block="weather"]'),
    label: () => t('Погода'),
    onDrop: () => {}, // мимо вкладки — остаётся где стояла
    slop: DRAG_CANCEL_MOVE,
    onTab: () => moveWeather('today'),
  });
  if (!here) return null;
  return (
    <>
      <DragBlock id="weather" onGrab={(at) => start('weather', at, [], 'today')} dimmed={drag?.moved === true} line={null}>
        <DayBand tab="tasks" />
      </DragBlock>
      {drag?.moved && ghost('block-ghost')}
    </>
  );
}
