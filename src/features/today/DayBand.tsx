import { useEffect, useState } from 'react';
import { useTodayHabits } from '../habits/useTodayHabits';
import { useWeatherOn } from '../../hooks/useBlockOrder';
import { useNavLayout } from '../../hooks/useNavLayout';
import {
  GFaCloud,
  GFaCloudBolt,
  GFaCloudMoon,
  GFaCloudRain,
  GFaCloudShowersHeavy,
  GFaCloudShowersWater,
  GFaCloudSun,
  GFaMoonSolid,
  GFaSmog,
  GFaSnowflakeSolid,
  GFaSunSolid,
} from '../../components/ui/glyphs';
import { getWeather, weatherLabel, type Weather } from '../../lib/weather';
import { ICON } from '../../components/ui/icons';
import { t } from '../../lib/i18n';
import { SECTION_BY_ID } from '../../lib/sections';
import { useSettings } from '../../hooks/useSettings';
import { TodayPlate } from './TodayPlate';

// Тот же знак, что у раздела «Привычки» в списке разделов.
const HabitsIcon = SECTION_BY_ID.get('habits')!.icon;

// Готовый элемент, а не тип компонента: динамический <Icon/> в рендере ловит
// eslint-правило react-hooks/static-components.
function weatherIcon(code: number, isDay: boolean) {
  const p = { size: ICON.inline };
  if (code === 0) return isDay ? <GFaSunSolid {...p} /> : <GFaMoonSolid {...p} />;
  if (code <= 2) return isDay ? <GFaCloudSun {...p} /> : <GFaCloudMoon {...p} />;
  if (code === 3) return <GFaCloud {...p} />;
  if (code <= 48) return <GFaSmog {...p} />;
  if (code <= 57) return <GFaCloudRain {...p} />;
  if (code <= 67) return <GFaCloudShowersHeavy {...p} />;
  if (code <= 77) return <GFaSnowflakeSolid {...p} />;
  if (code <= 82) return <GFaCloudShowersWater {...p} />;
  if (code <= 86) return <GFaSnowflakeSolid {...p} />;
  return <GFaCloudBolt {...p} />;
}

/** Ячейка полосы: подпись сверху, значение снизу. Кликабельна только там,
 *  где есть что открыть — погода никуда не ведёт и кнопкой не притворяется. */
function Cell({
  icon,
  label,
  value,
  extra,
  wide = false,
  onClick,
  ariaLabel,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  /** Ячейка погоды: ей нужно чуть больше места — три строки и самая длинная
   *  подпись. */
  wide?: boolean;
  /** Третья строка — только у погоды: прогноз на день, ради которого на неё и
   *  смотрят утром. Без неё полоса теряла бы то, что прежняя карточка давала. */
  extra?: string;
  onClick?: () => void;
  ariaLabel?: string;
}) {
  const inner = (
    <>
      <span className="flex items-center gap-1.5 text-xs text-lh-text-secondary">
        {icon}
        <span className="truncate">{label}</span>
      </span>
      <span className="mt-0.5 block truncate text-base font-semibold">{value}</span>
      {extra && <span className="mt-0.5 block truncate text-2xs text-lh-text-secondary">{extra}</span>}
    </>
  );
  // min-h-11: ячейка — зона касания, а не просто текст.
  const cls = `min-w-0 px-3 py-2 text-left min-h-11 ${wide ? 'flex-[1.25]' : 'flex-1'}`;
  return onClick ? (
    <button type="button" onClick={onClick} aria-label={ariaLabel} className={`${cls} active:bg-lh-surface-2`}>
      {inner}
    </button>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

/**
 * Полоса дня: погода и привычки одной строкой из ячеек.
 *
 * Привычки приходят сюда, только когда УЖЕ закрыты: невыполненные остаются
 * списком с галочками — они ставятся одним тапом прямо с «Сегодня», и прятать
 * их в ячейку значило бы менять один жест на два. Закрылись — список сжимается
 * в ячейку, и место уходит задачам; тап по ней возвращает список. Силы живут
 * своей тонкой строкой внизу экрана (EnergyTodayLine), здесь их нет.
 *
 * Погода живёт здесь, пока её не унесли в «Задачи»: она ничего не требует,
 * только сообщает.
 */
export function DayBand({
  tab = 'today',
  showHabits: wantHabits = false,
  onToggleHabits,
}: {
  /** На какой вкладке стоит полоса. Погода рисуется только на своей; в
   *  «Задачах» кроме неё в полосе ничего нет. */
  tab?: 'today' | 'tasks';
  /** Показывать ячейку привычек: решает TodayPage по снимку дня — ровно тогда,
   *  когда свёрнут их список. Иначе значение видно дважды. */
  showHabits?: boolean;
  onToggleHabits?: () => void;
}) {
  const [w, setW] = useState<Weather | null | 'loading'>('loading');
  // Без согласия, убранная удержанием или стоящая на другой вкладке — ни
  // запроса, ни ячейки, ни заглушки под неё; «Принимаю» включает её само.
  const todayHidden = useSettings().todayHidden ?? [];
  const weatherOn = useWeatherOn(tab);
  const wv = weatherOn ? w : null;
  const { hidden } = useNavLayout();
  const { planned, doneCount, allDone } = useTodayHabits();

  useEffect(() => {
    if (!weatherOn) return;
    let live = true;
    void getWeather().then((res) => {
      if (live) setW(res);
    });
    return () => {
      live = false;
    };
  }, [weatherOn]);

  // Убранная с «Сегодня» плашка не возвращается сюда и ячейкой полосы.
  const showHabits = wantHabits && !hidden.includes('habits') && !todayHidden.includes('habits') && allDone;
  const weather = wv !== 'loading' && wv ? wv : null;

  // Полоса без единой ячейки — это пустая карточка: не рисуем ничего.
  if (!weather && !showHabits) {
    // Пока погода едет, держим место под неё — иначе лента дёргается, когда
    // ответ приходит (та же причина, что у прежней заглушки виджета).
    return wv === 'loading' ? <section className="card mb-4 h-[60px] animate-pulse" aria-hidden /> : null;
  }

  // ОДНА ЯЧЕЙКА — ОДНА СТРОКА. Пока привычки не закрыты, в полосе стоит только
  // погода, и три её столбика занимали левую треть,
  // оставляя справа пустоту. На всю ширину та же информация читается лучше:
  // температура крупно слева, прогноз прижат к правому краю. Как только
  // появляется вторая ячейка, обе возвращаются к столбикам — там ширина уже
  // поделена, и выравнивать нечего.
  if (weather && !showHabits) {
    return (
      <TodayPlate id="weather" tab={tab}>
        <section className="card mb-4 flex items-center gap-3 px-3.5 py-2.5" aria-label={t('Сегодня коротко')}>
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl tile-lh text-lh-accent">
            {weatherIcon(weather.code, weather.isDay)}
          </span>
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="text-2xl leading-none font-extralight tracking-tight">{weather.tempC}°</span>
            <span className="truncate text-sm text-lh-text-secondary">{weatherLabel(weather.code)}</span>
          </span>
          <span className="shrink-0 text-right text-xs text-lh-text-secondary">
            <span className="block">{t('ощущается {feels}°', { feels: weather.feelsC })}</span>
            <span className="block tabular-nums">
              {t('↑{max}° ↓{min}°', { max: weather.maxC, min: weather.minC })}
            </span>
          </span>
        </section>
      </TodayPlate>
    );
  }

  // transform-none: у .card свой слой, и меню погоды (fixed, внутри плашки)
  // открывалось бы размером с карточку. Слой нужен строкам со свайпом, здесь их нет.
  return (
    <section className="card transform-none! mb-4 flex items-stretch divide-x divide-lh-border" aria-label={t('Сегодня коротко')}>
      {weather && (
        // Удержание убирает только погоду: привычки в соседней ячейке — своя
        // плашка, её убирают удержанием их блока.
        <TodayPlate id="weather" className="flex min-w-0 flex-[1.25]">
          <Cell
            icon={weatherIcon(weather.code, weather.isDay)}
            label={weatherLabel(weather.code)}
            wide
            value={`${weather.tempC}°`}
            // «Ощущается» словом — по ней решают, что надеть. Сокращение «как
            // 22°» не пробуем: владелец прочитал и спросил, что значит «как».
            extra={t('ощущается {feels}°', { feels: weather.feelsC })}
          />
        </TodayPlate>
      )}
      {showHabits && (
        <Cell
          icon={<HabitsIcon size={ICON.inline} />}
          label={t('Привычки')}
          value={t('{done} из {total}', { done: doneCount, total: planned.length })}
          onClick={onToggleHabits}
          ariaLabel={t('Показать привычки')}
        />
      )}
    </section>
  );
}
