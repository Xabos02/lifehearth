import { useRef, useState, type PointerEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { differenceInCalendarDays } from 'date-fns';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { GFaChevronRight, GFaPen } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { addDaysKey, formatRu, fromKey, todayKey } from '../../lib/dates';
import { getLang, t } from '../../lib/i18n';
import type { MetricLog } from '../../db/types';
import {
  dayText,
  formatMeasure,
  goalText,
  lineRuns,
  measureAverage,
  measureDays,
  measureNow,
  measureText,
  measureTrend,
  signed,
  type MeasureDef,
  type MeasureGoal,
} from './measures';

type Span = 'month' | 'half' | 'year';
const DAYS: Record<Span, number> = { month: 30, half: 182, year: 365 };
/** Строк списка сразу и за одно «Показать ещё»: ежедневных замеров за год сотни. */
const STEP = 60;

interface Props {
  title: string;
  /** Показатель и его замеры; у давления — два, верхнее и нижнее. */
  parts: { def: MeasureDef; logs: MetricLog[] }[];
  goal: MeasureGoal | null;
  onEdit: (date: string) => void;
  onAdd: () => void;
  onGoal: () => void;
  /** Только у своего показателя. */
  onRename?: () => void;
}

/** Замеры за месяц, полгода и год: график с числами, цель и список, где любой
 *  день открывается на правку. Содержимое шторки — открывается с карточки. */
export function MeasureHistory({ title, parts, goal, onEdit, onAdd, onGoal, onRename }: Props) {
  const today = todayKey();
  const [{ def }] = parts;
  const pair = parts.length > 1;
  const trendsFor = (s: Span) => parts.map((p) => measureTrend(p.logs, today, DAYS[s]));

  // Анализы сдают раз в полгода: месяц у них почти всегда пуст. Открываем самый
  // короткий срок, где замеров хотя бы два.
  const [span, setSpan] = useState<Span>(() => (['month', 'half'] as const).find((s) => trendsFor(s)[0].series.length > 1) ?? 'year');
  const [picked, setPicked] = useState<string | null>(null);
  const [shown, setShown] = useState(STEP);

  const byDay = parts.map((p) => new Map(measureDays(p.logs, today).map((l) => [l.date, l.value])));
  const dates = [...new Set(byDay.flatMap((m) => [...m.keys()]))].sort().reverse();
  /** «78,4 кг»; у давления «120 / 80», прочерк на месте незаписанного. */
  const text = (values: (number | null | undefined)[]) =>
    pair ? values.map((v, i) => (v == null ? '—' : formatMeasure(v, parts[i].def))).join(' / ') : measureText(values[0]!, def);
  const dayValue = (date: string) => text(byDay.map((m) => m.get(date)));

  const trends = trendsFor(span);
  const from = addDaysKey(today, 1 - DAYS[span]);
  const inSpan = dates.filter((d) => d >= from);
  // Тронутый день держится, пока он на графике; иначе — последний замер.
  const point = picked && inSpan.includes(picked) ? picked : inSpan[0];

  const change = pair ? null : trends[0].delta30;
  const summary =
    point &&
    [
      t('среднее {v}', {
        v: text(trends.map(({ series }, i) => (series.length ? measureAverage(series, parts[i].def) : null))),
      }),
      change !== null && t('{d} за это время', { d: signed(change, measureText(Math.abs(change), def)) }),
      t('замеров: {n}', { n: inSpan.length }),
    ]
      .filter(Boolean)
      .join(' · ');
  const now = measureNow(def, trends[0]);

  return (
    <div className="space-y-4 pb-2">
      {dates.length > 0 && (
        <SegmentedControl<Span>
          options={[
            { value: 'month', label: t('Месяц') },
            { value: 'half', label: t('Полгода') },
            { value: 'year', label: t('Год') },
          ]}
          value={span}
          onChange={setSpan}
        />
      )}

      {point ? (
        <div>
          <button
            type="button"
            onClick={() => onEdit(point)}
            aria-label={t('Исправить: {day}, {v}', { day: dayText(point), v: dayValue(point) })}
            className="flex min-h-11 w-full items-center justify-between gap-3 text-left active:opacity-70"
            data-testid="measure-point"
          >
            <span className="min-w-0">
              <span className="block text-2xl font-light tabular-nums wrap-anywhere">{dayValue(point)}</span>
              <span className="block text-xs text-lh-text-secondary">{dayText(point)}</span>
            </span>
            <GFaPen size={ICON.inline} className="shrink-0 text-lh-accent" />
          </button>
          <Chart
            series={trends.map((x) => x.series)}
            label={(v) => (def.key === 'sleep' ? measureText(v, def) : formatMeasure(v, def))}
            title={`${title}: ${summary}`}
            from={from}
            today={today}
            goal={goal?.target ?? null}
            picked={point}
            onPick={setPicked}
          />
          <p className="mt-3 text-xs text-lh-text-secondary">{summary}</p>
          {pair && (
            <p className="mt-1.5 flex flex-wrap gap-x-4 text-xs text-lh-text-secondary">
              {[t('Верхнее'), t('Нижнее')].map((name, i) => (
                <span key={name} className="flex items-center gap-2">
                  <span className="h-0.5 w-4 rounded-full" style={{ backgroundColor: LINE[i] }} />
                  {name}
                </span>
              ))}
            </p>
          )}
        </div>
      ) : (
        <p className="py-3 text-sm text-lh-text-secondary">{dates.length ? t('За это время замеров нет') : t('Замеров пока нет')}</p>
      )}
      {dates.length === 0 && (
        <Button className="w-full" onClick={onAdd}>
          {t('+ замер')}
        </Button>
      )}

      {/* Цель — после первого замера: без него не видно, в какую сторону к ней идти. */}
      <div className="divide-y divide-lh-border">
        {!pair && dates.length > 0 && (
          <button type="button" onClick={onGoal} className={ROW}>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                {goal && (
                  <svg viewBox="0 0 20 2" className="h-0.5 w-5 shrink-0" aria-hidden>
                    <line x1="0" y1="1" x2="20" y2="1" {...GOAL_LINE} />
                  </svg>
                )}
                {t('Цель')}
              </span>
              {goal && now !== null && <span className="block text-xs text-lh-text-secondary">{goalText(def, goal, now)}</span>}
            </span>
            <span className={`max-w-[55%] text-right tabular-nums wrap-anywhere ${goal ? '' : 'text-lh-accent'}`}>{goal ? measureText(goal.target, def) : t('Поставить')}</span>
            <Chevron />
          </button>
        )}
        {onRename && (
          <button type="button" onClick={onRename} className={ROW}>
            <span className="min-w-0 flex-1">{t('Название и единица')}</span>
            <Chevron />
          </button>
        )}
      </div>

      {dates.length > 0 && (
        <section>
          <h3 className="lh-section">{t('Все замеры')}</h3>
          <div className="divide-y divide-lh-border" data-testid="measure-list">
            {dates.slice(0, shown).map((date) => (
              <button key={date} type="button" onClick={() => onEdit(date)} className={ROW}>
                <span className="shrink-0 text-sm text-lh-text-secondary">{dayText(date)}</span>
                <span className="min-w-0 flex-1 text-right tabular-nums wrap-anywhere">{dayValue(date)}</span>
                <Chevron />
              </button>
            ))}
          </div>
          {dates.length > shown && (
            <button type="button" onClick={() => setShown(shown + STEP)} className="min-h-11 w-full text-sm text-lh-accent active:opacity-60">
              {t('Показать ещё')}
            </button>
          )}
        </section>
      )}
    </div>
  );
}

const ROW = 'flex min-h-11 w-full items-center gap-3 py-2 text-left active:opacity-70';

function Chevron() {
  return <GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />;
}

const LINE = ['var(--lh-accent)', 'var(--lh-text-secondary)'];
const GOAL_LINE = { stroke: 'var(--lh-text-secondary)', strokeWidth: 1.5, strokeDasharray: '4 5', vectorEffect: 'non-scaling-stroke' } as const;

const W = 320;
/** Высота в пикселях (h-36): по вертикали viewBox и экран совпадают, и подписи
 *  встают HTML-ом на высоту своих линий. */
const H = 144;
const PAD = 8;

/** График по дням. Подписаны наибольшее и наименьшее — настоящие числа, а не
 *  круглые деления. Касание показывает ближайший замер.
 *
 *  SVG растянут по ширине (preserveAspectRatio="none"), поэтому круг стал бы
 *  эллипсом: точка — отрезок нулевой длины с круглым концом. */
function Chart({
  series,
  label,
  title,
  from,
  today,
  goal,
  picked,
  onPick,
}: {
  series: { date: string; value: number }[][];
  label: (v: number) => string;
  title: string;
  from: string;
  today: string;
  goal: number | null;
  picked: string;
  onPick: (date: string) => void;
}) {
  const days = differenceInCalendarDays(fromKey(today), fromKey(from));
  const lines = series.map((s) => s.map((p) => ({ ...p, x: (differenceInCalendarDays(fromKey(p.date), fromKey(from)) / days) * W })));
  const values = lines.flat().map((p) => p.value);
  const max = Math.max(...values);
  const min = Math.min(...values);
  const hi = Math.max(max, goal ?? max);
  const lo = Math.min(min, goal ?? min);
  const y = (v: number) => (hi === lo ? H / 2 : PAD + ((hi - v) / (hi - lo)) * (H - 2 * PAD));
  // Две подписи ближе строки налезли бы друг на друга: остаётся одна.
  const marks = y(min) - y(max) >= 16 ? [max, min] : [max];
  const dots = (points: { x: number; value: number }[]) => points.map((p) => `M${p.x} ${y(p.value)}h.01`).join('');
  // Дыра до двух недель — ещё линия: взвешиваются и раз в неделю. На длинном
  // сроке просвет короче шестой части графика глазом не прочесть.
  const gap = Math.max(14, Math.round(days / 6));

  // Палец повёл вверх — это прокрутка шторки: браузер забирает касание
  // (pointercancel), и день возвращается прежний.
  const before = useRef(picked);
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = ((e.clientX - box.left) / box.width) * W;
    onPick(lines.flat().reduce((a, b) => (Math.abs(b.x - at) < Math.abs(a.x - at) ? b : a)).date);
  };
  const day = (key: string) => {
    const year = key.slice(0, 4) !== today.slice(0, 4);
    return formatRu(key, getLang() === 'ru' ? `d MMM${year ? ' yyyy' : ''}` : `MMM d${year ? ', yyyy' : ''}`);
  };

  return (
    <div className="mt-3 flex gap-2">
      <div className="min-w-0 flex-1">
        <div
          className="touch-pan-y"
          data-testid="measure-chart"
          onPointerDown={(e) => {
            before.current = picked;
            pick(e);
          }}
          onPointerCancel={() => onPick(before.current)}
          onPointerMove={(e) => e.buttons > 0 && pick(e)}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-36 w-full overflow-visible" role="img" aria-label={title}>
            {marks.map((v) => (
              <line key={v} x1="0" y1={y(v)} x2={W} y2={y(v)} stroke="var(--app-hairline)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            ))}
            {goal !== null && <line x1="0" y1={y(goal)} x2={W} y2={y(goal)} {...GOAL_LINE} data-testid="measure-goal-line" />}
            {lines.map((s, i) => {
              const at = s.find((p) => p.date === picked);
              const runs = lineRuns(s, gap);
              return (
                <g key={i} fill="none" stroke={LINE[i]} strokeLinecap="round" strokeLinejoin="round">
                  <path d={runs.map((r) => `M${r.map((p) => `${p.x} ${y(p.value)}`).join('L')}`).join('')} strokeWidth="2" vectorEffect="non-scaling-stroke" />
                  <path d={dots(s.length > 31 ? runs.filter((r) => r.length === 1).flat() : s)} strokeWidth="5" vectorEffect="non-scaling-stroke" />
                  {at && (
                    <>
                      <line x1={at.x} y1="0" x2={at.x} y2={H} stroke="var(--app-hairline)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                      <path d={dots([at])} stroke="var(--lh-surface)" strokeWidth="13" vectorEffect="non-scaling-stroke" />
                      <path d={dots([at])} strokeWidth="9" vectorEffect="non-scaling-stroke" />
                    </>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
        {/* Три равные колонки: средняя подпись стоит ровно на середине срока. */}
        <p className="mt-1.5 grid grid-cols-3 text-2xs text-lh-text-secondary" aria-hidden>
          <span>{day(from)}</span>
          <span className="text-center">{day(addDaysKey(from, Math.round(days / 2)))}</span>
          <span className="text-right">{t('Сегодня')}</span>
        </p>
      </div>
      <div className="relative shrink-0 text-2xs text-lh-text-secondary tabular-nums" aria-hidden>
        {marks.map((v) => (
          <span key={v} className="block h-0 whitespace-nowrap">
            {/* Невидимая копия держит ширину столбца, видимая стоит у своей линии. */}
            <span className="invisible">{label(v)}</span>
            <span className="absolute left-0 -translate-y-1/2" style={{ top: y(v) }}>
              {label(v)}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}
