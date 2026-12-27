import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { Sheet } from '../../components/ui/Sheet';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Input';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import type { LucideIcon } from 'lucide-react';
import { ICON } from '../../components/ui/icons';
import { GFaChevronRight, GFaGaugeSimple, GFaHeart, GFaMoon, GFaPlus, GFaWeightScale } from '../../components/ui/glyphs';
import { getLang, t } from '../../lib/i18n';
import { formatRu, isDateKey, todayKey } from '../../lib/dates';
import { parseDecimal, parseHoursMinutes, splitHours } from '../../lib/decimal';
import type { MetricLog } from '../../db/types';
import { useLoaded } from '../../hooks/useLoaded';
import { MeasureHistory } from './MeasureHistory';
import {
  MEASURES,
  dayText,
  formatMeasure,
  goalOf,
  goalText,
  logMeasure,
  measureDef,
  measureNow,
  measureOn,
  measureText,
  measureTitle,
  measureTrend,
  measureUnit,
  ownMeasures,
  removeMeasure,
  removeOwnMeasure,
  saveOwnMeasure,
  setMeasureGoal,
  signed,
  type MeasureDef,
  type MeasureGoal,
  type MeasureKey,
  type MeasureTrend,
} from './measures';
import { confirmAction } from '../../components/ui/confirmStore';
import { useUnsaved } from '../../components/ui/unsaved';

/** Форма поверх вкладки: замер (day — правка известного дня), цель показателя,
 *  свой показатель (id — null: новый). */
type Form = { kind: 'entry'; id: string; day?: string } | { kind: 'goal'; id: string } | { kind: 'own'; id: string | null };

/** Вкладка «Здоровье»: замеры с трендом за 30 дней, анализы и свои показатели;
 *  тап по карточке — история за месяц, полгода и год. Дневник, не диагностика:
 *  числа и линия, без выводов. Давление — две метрики в одной карточке: верхнее
 *  и нижнее вводятся вместе, показываются через дробь. */
export function MeasuresTab() {
  const today = todayKey();
  // Порядок «день месяц» — по языку (PROTOCOL §7.7): с фиксированным 'd MMM'
  // английский показывал «16 Sep» вместо «Sep 16».
  const ru = getLang() === 'ru';
  const logs = useLiveQuery(() => db.metricLogs.toArray(), []);
  const metrics = useLiveQuery(() => db.metrics.toArray(), []);
  const loaded = useLoaded(logs, metrics);
  // История и форма — разные шторки: правка из списка возвращает в него же.
  const [history, setHistory] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);

  const byMetric = useMemo(() => {
    const m = new Map<string, MetricLog[]>();
    for (const l of logs ?? []) m.set(l.metricId, [...(m.get(l.metricId) ?? []), l]);
    return m;
  }, [logs]);
  const trendOf = (def: MeasureDef) => measureTrend(byMetric.get(def.id) ?? [], today);
  const trend = (key: MeasureKey) => trendOf(measureDef(key));
  const add = (id: string) => setForm({ kind: 'entry', id });

  const own = ownMeasures(metrics ?? []);
  // Показатель, удалённый на другом устройстве, закрывает и свои шторки.
  const find = (id: string | null | undefined) => [...MEASURES, ...own].find((d) => d.id === id);
  const historyDef = find(history);
  const formDef = find(form?.id);
  const goalFor = (def: MeasureDef) => goalOf(metrics ?? [], def.id);
  /** Подпись карточки и, если цель стоит, сколько до неё осталось. */
  const withGoal = (sub: string, def: MeasureDef, tr: MeasureTrend) => {
    const goal = goalFor(def);
    const now = measureNow(def, tr);
    return goal && now !== null ? `${sub} · ${goalText(def, goal, now)}` : sub;
  };

  const weight = trend('weight');
  const weightGoal = goalFor(measureDef('weight'));
  const sleep = trend('sleep');
  const pulse = trend('pulse');
  const sys = trend('bpSys');
  const dia = trend('bpDia');

  const labRow = (def: MeasureDef) => {
    const tr = trendOf(def);
    return (
      <LabRow
        key={def.id}
        def={def}
        value={tr.last ? formatMeasure(tr.last.value, def) : null}
        sub={
          tr.last
            ? withGoal(
                tr.deltaPrev !== null
                  ? t('{d} к прошлому · {when}', {
                      d: delta(tr.deltaPrev, def),
                      when: formatRu(tr.last.date, ru ? 'd MMM yyyy' : 'MMM d, yyyy'),
                    })
                  : formatRu(tr.last.date, ru ? 'd MMMM yyyy' : 'MMMM d, yyyy'),
                def,
                tr,
              )
            : t('Замеров пока нет')
        }
        onOpen={() => setHistory(def.id)}
        onAdd={() => add(def.id)}
      />
    );
  };

  const closeForm = () => setForm(null);

  // До ответа базы — ничего: иначе на первом кадре мелькает «Замеров пока нет».
  if (!loaded) return null;

  return (
    <div className="space-y-3">
      <MeasureCard
        icon={GFaWeightScale}
        def={measureDef('weight')}
        value={weight.last ? formatMeasure(weight.last.value, measureDef('weight')) : null}
        sub={
          weight.last
            ? [
                weight.delta30 !== null ? t('{d} за 30 дней', { d: delta(weight.delta30, measureDef('weight')) }) : null,
                weight.avg7 !== null ? t('среднее за неделю {v}', { v: formatMeasure(weight.avg7, measureDef('weight')) }) : null,
                weightGoal && goalText(measureDef('weight'), weightGoal, weight.last.value),
              ]
                .filter(Boolean)
                .join(' · ')
            : t('Замеров пока нет')
        }
        series={weight.series.map((p) => p.value)}
        onOpen={() => setHistory(measureDef('weight').id)}
        onAdd={() => add(measureDef('weight').id)}
      />
      <MeasureCard
        icon={GFaMoon}
        def={measureDef('sleep')}
        value={sleep.avg7 !== null ? measureText(sleep.avg7, measureDef('sleep')) : null}
        unitOverride=""
        sub={
          sleep.last
            ? withGoal(
                t('среднее за неделю · последний {when}: {v}', {
                  when: formatRu(sleep.last.date, ru ? 'd MMM' : 'MMM d'),
                  v: measureText(sleep.last.value, measureDef('sleep')),
                }),
                measureDef('sleep'),
                sleep,
              )
            : t('Замеров пока нет')
        }
        series={sleep.series.map((p) => p.value)}
        onOpen={() => setHistory(measureDef('sleep').id)}
        onAdd={() => add(measureDef('sleep').id)}
      />
      <div className="grid grid-cols-2 gap-3">
      <MeasureCard
        compact
        icon={GFaHeart}
        def={measureDef('pulse')}
        value={pulse.last ? formatMeasure(pulse.last.value, measureDef('pulse')) : null}
        sub={
          pulse.last
            ? withGoal(
                pulse.delta30 !== null
                  ? t('{d} за 30 дней · утром, до кофе', { d: delta(pulse.delta30, measureDef('pulse')) })
                  : t('утром, до кофе'),
                measureDef('pulse'),
                pulse,
              )
            : t('Замеров пока нет')
        }
        series={pulse.series.map((p) => p.value)}
        onOpen={() => setHistory(measureDef('pulse').id)}
        onAdd={() => add(measureDef('pulse').id)}
      />
      <MeasureCard
        compact
        icon={GFaGaugeSimple}
        def={measureDef('bpSys')}
        value={sys.last && dia.last ? `${Math.round(sys.last.value)} / ${Math.round(dia.last.value)}` : null}
        sub={sys.last ? formatRu(sys.last.date) : t('Замеров пока нет')}
        series={sys.series.map((p) => p.value)}
        onOpen={() => setHistory(measureDef('bpSys').id)}
        onAdd={() => add(measureDef('bpSys').id)}
      />
      </div>
      <h2 className="px-1 pt-3 lh-section">{t('Из анализов')}</h2>
      <div className="card divide-y divide-lh-border">{[measureDef('hemoglobin'), measureDef('ferritin')].map(labRow)}</div>
      <h2 className="px-1 pt-3 lh-section">{t('Свои показатели')}</h2>
      <div className="card divide-y divide-lh-border" data-testid="own-measures">
        {own.map(labRow)}
        <button
          type="button"
          onClick={() => setForm({ kind: 'own', id: null })}
          className="flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left active:opacity-70"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-lh-accent">{t('Добавить показатель')}</span>
            {own.length === 0 && <span className="block text-xs text-lh-text-secondary">{t('Талия, сахар, шаги — что угодно, в своих единицах')}</span>}
          </span>
        </button>
      </div>
      <p className="px-1 text-xs leading-snug text-lh-text-secondary">
        {t('Замеры вводятся руками: Apple Health веб-приложению закрыт. Второй замер за день заменяет первый. Норм приложение не знает — их сверяйте с бланком лаборатории.')}
      </p>

      <Sheet open={historyDef !== undefined} onClose={() => setHistory(null)} title={historyDef && cardTitle(historyDef)}>
        {historyDef && (
          <MeasureHistory
            key={historyDef.id}
            title={cardTitle(historyDef)}
            parts={partsOf(historyDef).map((def) => ({ def, logs: byMetric.get(def.id) ?? [] }))}
            goal={goalFor(historyDef)}
            onEdit={(day) => setForm({ kind: 'entry', id: historyDef.id, day })}
            onAdd={() => add(historyDef.id)}
            onGoal={() => setForm({ kind: 'goal', id: historyDef.id })}
            onRename={historyDef.own && (() => setForm({ kind: 'own', id: historyDef.id }))}
          />
        )}
      </Sheet>

      <Sheet
        open={form !== null && (formDef !== undefined || form.id === null)}
        onClose={closeForm}
        title={
          form?.kind === 'goal'
            ? t('Цель')
            : form?.kind === 'own'
              ? form.id
                ? t('Изменить показатель')
                : t('Новый показатель')
              : formDef && cardTitle(formDef)
        }
        subtitle={form?.kind === 'goal' ? formDef && cardTitle(formDef) : form?.kind === 'entry' && form.day ? dayText(form.day) : undefined}
      >
        {form?.kind === 'entry' && formDef && <MeasureForm key={formDef.id} def={formDef} fixedDay={form.day} onClose={closeForm} />}
        {form?.kind === 'goal' && formDef && (
          <GoalForm key={formDef.id} def={formDef} goal={goalFor(formDef)} trend={trendOf(formDef)} onClose={closeForm} />
        )}
        {form?.kind === 'own' && (form.id === null || formDef) && <OwnForm key={form.id} def={formDef} onClose={closeForm} />}
      </Sheet>
    </div>
  );
}

/** У давления одна карточка на две метрики — и имя у неё своё. */
const partsOf = (def: MeasureDef) => (def.key === 'bpSys' ? [def, measureDef('bpDia')] : [def]);
const cardTitle = (def: MeasureDef) => (def.key === 'bpSys' ? t('Давление') : measureTitle(def));
const delta = (n: number, def: MeasureDef) => signed(n, formatMeasure(Math.abs(n), def));

/** Нажимается вся карточка: зона кнопки в заголовке растянута на неё, «+ замер»
 *  лежит выше своим z-10. Кнопкой саму карточку не сделать — кнопка внутри
 *  кнопки. */
const WHOLE_CARD = "after:absolute after:inset-0 after:content-['']";
const PRESSED = 'has-[h2_button:active]:opacity-70';

function MeasureCard({
  def,
  icon: Icon,
  value,
  unitOverride,
  sub,
  series,
  onOpen,
  onAdd,
  compact = false,
}: {
  def: MeasureDef;
  icon: LucideIcon;
  value: string | null;
  unitOverride?: string;
  sub: string;
  series: number[];
  onOpen: () => void;
  onAdd: () => void;
  compact?: boolean;
}) {
  const unit = unitOverride ?? def.unit;
  const addButton = (
    <button
      type="button"
      onClick={onAdd}
      aria-label={`${t('+ замер')}: ${cardTitle(def)}`}
      className={`relative z-10 inline-flex h-11 shrink-0 items-center justify-center rounded-xl bg-lh-surface-2 px-3.5 text-sm text-lh-accent active:opacity-60 ${compact ? 'mt-3 w-full' : ''}`}
    >
      {t('+ замер')}
    </button>
  );
  const head = (
    <>
      <h2 className="text-xs text-lh-text-secondary">
        <button type="button" onClick={onOpen} className={`flex max-w-full items-center gap-2 text-left ${WHOLE_CARD}`}>
          <Icon size={ICON.inline} className="shrink-0" />
          <span className="min-w-0">{cardTitle(def)}</span>
          <GFaChevronRight size={ICON.inline} className="shrink-0" />
        </button>
      </h2>
      <p className={`mt-1 font-light leading-tight tabular-nums ${compact ? 'text-2xl' : 'text-3xl'}`}>
        {value ?? '—'}
        {value && unit ? <span className="ml-1 text-sm text-lh-text-secondary">{t(unit)}</span> : null}
      </p>
    </>
  );

  if (compact) {
    return (
      <section className={`card relative flex min-w-0 flex-col p-4 ${PRESSED}`} data-testid={`measure-${def.key}`}>
        {head}
        <p className="mt-1.5 text-2xs leading-snug text-lh-text-secondary">{sub}</p>
        <div className="mt-auto">
          {series.length >= 2 && <Sparkline values={series} className="mt-3 h-7 w-full" />}
          {addButton}
        </div>
      </section>
    );
  }

  return (
    <section className={`card relative p-4 ${PRESSED}`} data-testid={`measure-${def.key}`}>
      <div className="flex items-start justify-between gap-3">
        {/* Тесно («10 ч 45 м» на 320px) — уже становится линия, а не число. */}
        <div className="max-w-full shrink-0">{head}</div>
        {series.length >= 2 && <Sparkline values={series} dot className="mt-1 h-12 w-[120px] min-w-0" />}
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 border-t border-lh-border pt-3">
        <p className="min-w-0 text-xs text-lh-text-secondary">{sub}</p>
        {addButton}
      </div>
    </section>
  );
}

/** Показатель строкой — анализы и свои: значение справа, тап — история, «+» —
 *  новый замер. */
function LabRow({
  def,
  value,
  sub,
  onOpen,
  onAdd,
}: {
  def: MeasureDef;
  value: string | null;
  sub: string;
  onOpen: () => void;
  onAdd: () => void;
}) {
  const unit = measureUnit(def);
  return (
    <div className="flex items-center gap-1 pr-2" data-testid={`measure-${def.key}`}>
      <button type="button" onClick={onOpen} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 py-2 pl-4 text-left active:opacity-70">
        <span className="min-w-0 flex-1">
          <span className="block wrap-anywhere">{measureTitle(def)}</span>
          <span className="block text-xs text-lh-text-secondary">{sub}</span>
        </span>
        <span className="max-w-[55%] text-right tabular-nums">
          {value ?? '—'}
          {/* Не влезла рядом с числом — уходит под него целиком, а не рвётся посередине. */}
          {value && unit ? <span className="ml-1 inline-block max-w-full text-xs text-lh-text-secondary wrap-anywhere">{unit}</span> : null}
        </span>
      </button>
      <button
        type="button"
        onClick={onAdd}
        aria-label={`${t('+ замер')}: ${cardTitle(def)}`}
        className="flex size-11 shrink-0 items-center justify-center rounded-xl text-lh-accent active:opacity-60"
      >
        <GFaPlus size={ICON.inline} />
      </button>
    </div>
  );
}

/** Линия тренда без осей: достаточно увидеть направление. Цвет — золото
 *  интерфейса, точка отмечает последний замер. */
function Sparkline({ values, className, dot = false }: { values: number[]; className: string; dot?: boolean }) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const xy = values.map((v, i) => [(i / (values.length - 1)) * 120, 44 - ((v - min) / span) * 40] as const);
  const pts = xy.map(([x, y]) => `${x},${y}`).join(' ');
  const [lx, ly] = xy[xy.length - 1];
  return (
    <svg viewBox="-3 0 126 48" preserveAspectRatio="none" className={className} aria-hidden>
      <polyline
        fill="none"
        stroke="var(--lh-accent)"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        points={pts}
      />
      {dot && <circle cx={lx} cy={ly} r="2.5" fill="var(--lh-accent)" />}
    </svg>
  );
}

/** Что набрано в полях показателя → число; NaN — ещё не число. */
const typed = (def: MeasureDef, raw: string, raw2: string) => (def.key === 'sleep' ? parseHoursMinutes(raw, raw2) : parseDecimal(raw));
const inRange = (v: number, d: MeasureDef) => Number.isFinite(v) && v >= d.min && v <= d.max;

/** Записанное значение — в поля: у сна часы и минуты, у остальных одно. */
function asFields(v: number | null | undefined, def: MeasureDef): [string, string] {
  if (v == null) return ['', ''];
  if (def.key !== 'sleep') return [asInput(v, def), ''];
  const [h, m] = splitHours(v);
  return [String(h), m ? String(m) : ''];
}

/** Поля значения: сон — часы и минуты (на цифровой клавиатуре iPhone двоеточия
 *  нет), давление — верхнее и нижнее, у остальных — одно. */
function ValueFields({
  def,
  label,
  raw,
  raw2,
  onRaw,
  onRaw2,
}: {
  def: MeasureDef;
  label: string;
  raw: string;
  raw2: string;
  onRaw: (v: string) => void;
  onRaw2: (v: string) => void;
}) {
  const sleep = def.key === 'sleep';
  const bp = def.key === 'bpSys';
  const digits = (e: ChangeEvent<HTMLInputElement>) => e.target.value.replace(/\D/g, '');
  // Знаки, от которых меняется число, не стираем: «7:30» стало бы 730, «1,5» —
  // 15 часами, «−2,5» — 2,5. Не прочиталось — «Сохранить» просто не нажать.
  const typedText = (e: ChangeEvent<HTMLInputElement>) => e.target.value.replace(sleep ? /[^\d.,:]/g : /[^\d.,\p{Pd}−]/gu, '');
  const unit = measureUnit(def);
  return (
    <div className={sleep || bp ? 'flex gap-3' : ''}>
      <Field label={sleep ? t('Часы') : bp ? t('Верхнее') : unit ? `${label}, ${unit}` : label} className={sleep || bp ? 'flex-1' : ''}>
        <Input
          inputMode={sleep || bp ? 'numeric' : 'decimal'}
          autoFocus
          value={raw}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            const next = bp ? digits(e) : typedText(e);
            onRaw(next);
            // «7:30» одним полем: подставленные минуты больше ни при чём.
            if (sleep && /\D/.test(next)) onRaw2('');
          }}
          onClear={() => onRaw('')}
          placeholder={def.placeholder === undefined ? '' : String(def.placeholder)}
        />
      </Field>
      {(sleep || bp) && (
        <Field label={sleep ? t('Минуты') : t('Нижнее')} className="flex-1">
          <Input
            inputMode="numeric"
            value={raw2}
            onChange={(e: ChangeEvent<HTMLInputElement>) => onRaw2(digits(e))}
            onClear={() => onRaw2('')}
            placeholder={sleep ? '00' : String(measureDef('bpDia').placeholder)}
          />
        </Field>
      )}
    </div>
  );
}

const DANGER_ROW = 'flex w-full items-center justify-center rounded-2xl border border-lh-border-strong py-3 text-center font-medium text-danger active:opacity-70';

/** fixedDay — правка из истории: день известен и стоит в шапке шторки. */
function MeasureForm({ def, fixedDay, onClose }: { def: MeasureDef; fixedDay?: string; onClose: () => void }) {
  const isBp = def.key === 'bpSys';
  const [day, setDay] = useState(fixedDay ?? todayKey());
  const [raw, setRaw] = useState('');
  const [raw2, setRaw2] = useState('');
  const v1 = typed(def, raw, raw2);
  const v2 = parseDecimal(raw2);
  const canSave = inRange(v1, def) && (!isBp || inRange(v2, measureDef('bpDia'))) && isDateKey(day) && day <= todayKey();
  // Замер за выбранный день уже есть — его можно удалить (ошибочный «784»).
  // null — замера нет, undefined — база ещё не ответила.
  const existing = useLiveQuery(() => measureOn(def.id, day), [def.id, day]);
  const existing2 = useLiveQuery(async () => (isBp ? measureOn(measureDef('bpDia').id, day) : null), [isBp, day]);
  const hasExisting = Boolean(existing || existing2);
  // Записанное за день — в поле (аудит 1.64.0, H3): иначе ошибочный замер не
  // видно и не поправить. Только пока человек ничего не набрал сам:
  // подставленное меняется вместе с днём, набранное — нет.
  const [filled, setFilled] = useState({ v1: '', v2: '' });
  if (existing !== undefined && existing2 !== undefined && raw === filled.v1 && raw2 === filled.v2) {
    const [a, b] = asFields(existing?.value, def);
    const next = { v1: a, v2: isBp ? asFields(existing2?.value, measureDef('bpDia'))[0] : b };
    if (next.v1 !== filled.v1 || next.v2 !== filled.v2) {
      setFilled(next);
      setRaw(next.v1);
      setRaw2(next.v2);
    }
  }
  // Подставленное из базы — не набранное: спрашиваем только о своём.
  useUnsaved([raw !== filled.v1, raw2 !== filled.v2]);
  // Защита от дабл-тапа: второй тап по «Сохранить» до записи создавал второй лог.
  const savingRef = useRef(false);

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      await logMeasure(def, day, v1);
      if (isBp) await logMeasure('bpDia', day, v2);
      onClose();
    } finally {
      savingRef.current = false;
    }
  };

  const del = async () => {
    if (!(await confirmAction(t('Удалить замер за этот день?')))) return;
    for (const d of partsOf(def)) await removeMeasure(d.id, day);
    onClose();
  };

  return (
    <div className="space-y-4 pb-2">
      {!fixedDay && (
        <Field label={t('Когда')}>
          <Input type="date" value={day} max={todayKey()} onChange={(e: ChangeEvent<HTMLInputElement>) => setDay(e.target.value)} />
        </Field>
      )}
      <ValueFields def={def} label={measureTitle(def)} raw={raw} raw2={raw2} onRaw={setRaw} onRaw2={setRaw2} />
      <Button className="w-full" disabled={!canSave} onClick={() => void save()}>
        {t('Сохранить')}
      </Button>
      {hasExisting && (
        <button type="button" onClick={() => void del()} className={DANGER_ROW}>
          {t('Удалить замер за этот день')}
        </button>
      )}
    </div>
  );
}

type Side = 'min' | 'max';

/** Цель показателя. Сторона подставляется по нынешнему числу (сон — всегда «не
 *  меньше»), пока человек не выбрал сам. */
function GoalForm({ def, goal, trend, onClose }: { def: MeasureDef; goal: MeasureGoal | null; trend: MeasureTrend; onClose: () => void }) {
  const [[was, was2]] = useState(() => asFields(goal?.target, def));
  const [raw, setRaw] = useState(was);
  const [raw2, setRaw2] = useState(was2);
  const [side, setSide] = useState<Side | null>(null);
  useUnsaved([raw, raw2, side]);
  const target = typed(def, raw, raw2);
  const now = measureNow(def, trend) ?? trend.last?.value ?? 0;
  const same = goal !== null && raw === was && raw2 === was2;
  const atLeast = side ? side === 'min' : same ? goal.atLeast : def.key === 'sleep' || target > now;
  const set = async (next: MeasureGoal | null) => {
    await setMeasureGoal(def.id, next);
    onClose();
  };
  return (
    <div className="space-y-4 pb-2">
      <ValueFields def={def} label={t('Цель')} raw={raw} raw2={raw2} onRaw={setRaw} onRaw2={setRaw2} />
      <SegmentedControl<Side>
        options={[
          { value: 'min', label: t('Не меньше') },
          { value: 'max', label: t('Не больше') },
        ]}
        value={atLeast ? 'min' : 'max'}
        onChange={setSide}
      />
      <Button className="w-full" disabled={!inRange(target, def)} onClick={() => void set({ target, atLeast })}>
        {t('Сохранить')}
      </Button>
      {goal && (
        <button type="button" onClick={() => void set(null)} className={DANGER_ROW}>
          {t('Убрать цель')}
        </button>
      )}
    </div>
  );
}

/** Свой показатель: название и единица. */
function OwnForm({ def, onClose }: { def?: MeasureDef; onClose: () => void }) {
  const [title, setTitle] = useState(def?.title ?? '');
  const [unit, setUnit] = useState(def?.unit ?? '');
  useUnsaved([title, unit]);
  const savingRef = useRef(false); // двойной тап завёл бы два показателя
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      await saveOwnMeasure(def?.id ?? null, title.trim(), unit.trim());
      onClose();
    } finally {
      savingRef.current = false;
    }
  };
  const del = async () => {
    if (
      !(await confirmAction({
        title: t('Удалить показатель «{name}»?', { name: def!.title }),
        message: t('Его замеры и график пропадут со всех ваших устройств. Вернуть их будет нельзя'),
        confirmLabel: t('Удалить'),
      }))
    )
      return;
    await removeOwnMeasure(def!.id);
    onClose();
  };
  return (
    <div className="space-y-4 pb-2">
      <Field label={t('Название')}>
        <Input autoFocus value={title} onChange={(e: ChangeEvent<HTMLInputElement>) => setTitle(e.target.value)} onClear={() => setTitle('')} placeholder={t('Талия')} />
      </Field>
      <Field label={t('Единица, если есть')}>
        <Input value={unit} onChange={(e: ChangeEvent<HTMLInputElement>) => setUnit(e.target.value)} onClear={() => setUnit('')} placeholder={t('см')} />
      </Field>
      <Button className="w-full" disabled={!title.trim()} onClick={() => void save()}>
        {t('Сохранить')}
      </Button>
      {def && (
        <button type="button" onClick={() => void del()} className={DANGER_ROW}>
          {t('Удалить показатель')}
        </button>
      )}
    </div>
  );
}

/** Записанное значение — в поле ввода: без хвостовых нулей («7,5», а не
 *  «7,50» — у сна это читалось бы как 7 ч 50 мин), разделитель по языку. */
function asInput(v: number, d: MeasureDef): string {
  const s = String(Number(v.toFixed(d.decimals)));
  return getLang() === 'ru' ? s.replace('.', ',') : s;
}
