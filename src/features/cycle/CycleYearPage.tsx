import { useMemo, useState, useSyncExternalStore } from 'react';
import { Screen } from '../../components/layout/Screen';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { FIELD_CAPTION } from '../../components/ui/Input';
import { Sheet } from '../../components/ui/Sheet';
import type { CycleEpisode, CycleExcludeReason } from '../../db/cycleTypes';
import { addDaysKey, formatRu } from '../../lib/dates';
import { t, tPlur } from '../../lib/i18n';
import { putOverride } from '../../lib/cycle/cycleRepo';
import { overlapsEpisode } from '../../lib/cycle/derive';
import { EXCLUDE_REASON_LABELS } from '../../lib/cycle/report';
import { buildYearOverview, type YearCycleSummary, type YearDayCell } from '../../lib/cycle/yearView';
import { useCycleData } from './useCycleData';
import { CycleLock } from './CycleLock';
import { isUnlocked, subscribeLock } from './lockState';
import { stateLabel } from './states';

/** Годовой обзор: 12 месяцев ретроспективы одним экраном.
 *
 *  Карточка «сейчас» на главном экране раздела намеренно усредняет — иначе
 *  прогноз некому было бы показать. Но у нерегулярного цикла среднее как раз
 *  и есть проблема: оно одно и то же что при разбросе 26–34, что при ровных
 *  29–30, хотя это очень разный опыт. Здесь усреднения нет — только то, что
 *  было по датам, месяц за месяцем, чтобы разброс стало видно глазами, а не
 *  верить одной цифре. Подтверждённый запрос: issue #786 у drip, где годами
 *  просят именно такую сетку вместо помесячного календаря. */
export function CycleYearPage() {
  const data = useCycleData();
  const { settings } = data;

  const open = useSyncExternalStore(subscribeLock, isUnlocked, () => false);
  const locked = settings.lock === 'pin' && settings.pin !== undefined && !open;

  // useMemo здесь не ради экономии (12×31 клеток — копейки), а чтобы объект
  // не пересоздавался при каждом ререндере замка/шапки без причины.
  const view = useMemo(
    () => buildYearOverview(data.dayByDate, data.cycles, data.today),
    [data.dayByDate, data.cycles, data.today],
  );
  const [picked, setPicked] = useState<string | null>(null);
  const pickedCycle = view.cycles.find((c) => c.startDate === picked);
  /** После чего счёт начат заново, если этот цикл был раньше. */
  const beforeRestart = (c: YearCycleSummary): string | undefined =>
    data.ended && c.startDate <= data.ended.endDate! ? stateLabel(data.ended.kind) : undefined;

  return (
    <Screen title={t('Год')} backTo="/more/cycle">
      {locked ? (
        <CycleLock settings={settings} onUnlock={() => undefined} />
      ) : (
        <div className="space-y-5">
          <div className="card p-4">
            <div className="space-y-4">
              {view.months.map((month) => (
                <div key={month.key}>
                  <p className="mb-1 px-0.5 text-xs font-medium text-lh-text-secondary">{month.label}</p>
                  <div className="flex gap-px">
                    {month.days.map((cell) => (
                      <DayCell key={cell.day} cell={cell} />
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Обозначения обязательны рядом с сеткой: без них форма клетки
                («заливка снизу» против «кольцо точки») ничего не сообщает
                тому, кто открыл экран впервые. */}
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-2xs text-lh-text-secondary">
              <span className="flex items-center gap-1">
                <span className="h-3 w-1.5 rounded-[2px] bg-cycle-period" /> {t('менструация')}
              </span>
              <span className="flex items-center gap-1">
                <span className="size-1.5 rounded-full border border-cycle-period" /> {t('мазня')}
              </span>
              <span className="flex items-center gap-1">
                <span className="size-2.5 rounded-[2px] ring-1 ring-inset ring-lh-accent" />{' '}
                {t('начало цикла')}
              </span>
            </div>
          </div>

          <section>
            <h2 className="mb-1.5 px-1 lh-section">{t('Циклы за период')}</h2>
            {view.cycles.length === 0 ? (
              <p className="px-1 text-sm text-lh-text-secondary">
                {t('За эти 12 месяцев ещё нет ни одного завершённого цикла.')}
              </p>
            ) : (
              <>
                <div className="card divide-y divide-lh-border">
                  {view.cycles.map((c) => (
                    <button
                      key={c.startDate}
                      type="button"
                      onClick={() => setPicked(c.startDate)}
                      className="block w-full px-4 py-3 text-left active:opacity-70"
                      data-testid="year-cycle"
                    >
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="shrink-0 font-medium">{formatRu(c.startDate)}</span>
                        <span className="text-right text-sm tabular-nums text-lh-text-secondary">{cycleDays(c)}</span>
                      </span>
                      {/* Не скрываем исключённые циклы — прячем только их вклад
                          в статистику, а не сам факт, что цикл был. То же для
                          выпавших из выборки прогноза (длина искажена пропуском
                          отметок, выброс по длине): раньше такой цикл молча
                          уходил из прогноза, а «в среднем» при этом раздувал.
                          Годный, но старше последних 12, — с причиной: при
                          коротких циклах в году их 13–14, и обычный цикл с
                          голым «не учитывается» выглядел бы ошибкой. */}
                      {c.excluded || !data.eligible.has(c.startDate) ? (
                        <span className="mt-0.5 block text-xs text-lh-text-secondary">
                          {c.excluded
                            ? t('не учитывается — {reason}', { reason: excludeReason(c) })
                            : beforeRestart(c)
                              ? t('не учитывается — счёт начат заново после записи «{state}»', { state: beforeRestart(c)! })
                              : data.doubtful.has(c.startDate)
                                ? t('не учитывается — {reason}', { reason: t('длина под вопросом') })
                                : t('не учитывается')}
                        </span>
                      ) : (
                        !data.counted.has(c.startDate) && (
                          <span className="mt-0.5 block text-xs text-lh-text-secondary">
                            {t('не учитывается — в расчёт идут последние 12 циклов')}
                          </span>
                        )
                      )}
                    </button>
                  ))}
                </div>
                <p className="mt-2 px-1 text-xs leading-snug text-lh-text-secondary">
                  {t('Сбившийся цикл можно не считать — нажмите на него')}
                </p>
              </>
            )}
          </section>

          {pickedCycle && (
            <CycleSheet
              cycle={pickedCycle}
              eligible={data.eligible.has(pickedCycle.startDate)}
              restart={beforeRestart(pickedCycle)}
              within={overlapsEpisode(
                pickedCycle.startDate,
                addDaysKey(pickedCycle.startDate, pickedCycle.lengthDays - 1),
                data.episodes,
              )}
              latest={data.episodes[data.episodes.length - 1]}
              doubtful={data.doubtful.has(pickedCycle.startDate)}
              counted={data.counted.has(pickedCycle.startDate)}
              onClose={() => setPicked(null)}
            />
          )}
        </div>
      )}
    </Screen>
  );
}

const cycleDays = (c: YearCycleSummary): string =>
  tPlur(c.lengthDays, ['день', 'дня', 'дней']) +
  (c.periodLengthDays !== undefined
    ? t(', менструация {n}', { n: tPlur(c.periodLengthDays, ['день', 'дня', 'дней']) })
    : '');

const excludeReason = (c: YearCycleSummary): string => t(EXCLUDE_REASON_LABELS[c.excludeReason ?? 'user']);

/** Причина — по желанию: она нужна отчёту для врача, а не расчёту. Не выбрана —
 *  «исключён вручную». Беременности, кормления и таблеток здесь нет намеренно:
 *  это не случай одного цикла, а период, и для него в данных свой CycleEpisode. */
const REASON_OPTIONS: { value: CycleExcludeReason; label: string }[] = [
  { value: 'illness', label: 'Болезнь' },
  { value: 'data_gaps', label: 'Пропущены отметки' },
  { value: 'emergency_contraception', label: 'Экстренная контрацепция' },
];

function CycleSheet({
  cycle,
  eligible,
  restart,
  within,
  latest,
  doubtful,
  counted,
  onClose,
}: {
  cycle: YearCycleSummary;
  eligible: boolean;
  restart?: string;
  /** Беременность или другая запись «Что сейчас», на которую пришёлся цикл. */
  within?: CycleEpisode;
  latest?: CycleEpisode;
  doubtful: boolean;
  counted: boolean;
  onClose: () => void;
}) {
  const [reason, setReason] = useState<CycleExcludeReason | undefined>(undefined);

  async function save(excluded: boolean) {
    // Сначала закрыть: пока пересчёт идёт, на месте кнопки уже стоит обратная,
    // и второй быстрый тап отменял бы первый.
    onClose();
    // «Снова считать» — это «решения нет», а не «считать всегда»: undefined
    // возвращает цикл под общие правила.
    await putOverride(cycle.startDate, {
      excluded: excluded ? 1 : undefined,
      excludeReason: excluded ? (reason ?? 'user') : undefined,
    });
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={t('Цикл с {date}', { date: formatRu(cycle.startDate) })}
      subtitle={cycleDays(cycle)}
    >
      <div className="space-y-4 pb-2">
        {cycle.excluded ? (
          <>
            <p className="text-sm leading-snug text-lh-text-secondary">
              {t('Цикл не учитывается: {reason}. Отметки остались на месте.', { reason: excludeReason(cycle) })}
            </p>
            {/* Цикл внутри беременности кнопкой не вернуть: его убрал не человек. */}
            {within ? (
              // Поправить можно только последнюю запись (stateChange).
              within.id === latest?.id && (
                <p className="text-sm leading-snug text-lh-text-secondary">
                  {t('Если дата неверна, поправьте её в «Женских днях», строка «Что сейчас».')}
                </p>
              )
            ) : (
              <Button className="w-full" onClick={() => void save(false)}>
                {t('Снова считать')}
              </Button>
            )}
          </>
        ) : (
          <>
            <p className="text-sm leading-snug text-lh-text-secondary">
              {counted
                ? t('Прогноз, «Статистика» и средние числа в «Отчёте для врача» посчитаются без этого цикла. Отметки останутся на месте.')
                : eligible
                  ? t('Прогноз и «Статистика» его и так не берут: в расчёт идут последние 12 циклов. Можно убрать его и из средних чисел «Отчёта для врача».')
                  : doubtful
                    ? t('Пока не считается: возможно, посреди этого цикла не отмечена менструация. Ответить можно в «Женских днях».')
                  : restart
                    ? t('Прогноз и «Статистика» его и так не берут: после записи «{state}» счёт начат заново. Можно убрать его и из средних чисел «Отчёта для врача».', { state: restart })
                    : t('Прогноз и «Статистика» его и так не берут: длина сильно выбивается, часто — из-за пропущенных отметок. Можно убрать его и из средних чисел «Отчёта для врача».')}
            </p>
            <div role="group" aria-labelledby="cycle-reason">
              <span id="cycle-reason" className={FIELD_CAPTION}>
                {t('Причина — по желанию, попадёт в «Отчёт для врача»')}
              </span>
              {/* gap-y-3: зоны 44 у чипов 34px выступают вверх и вниз. */}
              <div className="flex flex-wrap gap-x-2 gap-y-3">
                {REASON_OPTIONS.map((o) => (
                  <Chip
                    key={o.value}
                    active={reason === o.value}
                    onClick={() => setReason(reason === o.value ? undefined : o.value)}
                  >
                    {t(o.label)}
                  </Chip>
                ))}
              </div>
            </div>
            <Button className="w-full" onClick={() => void save(true)}>
              {t('Не считать этот цикл')}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** Высота и насыщенность заливки идут вместе, но обильность видна и без
 *  цвета — по одной только высоте столбика. Мазня — точка другой формы, а не
 *  тонкая версия того же столбика: спутать «было чуть-чуть» с «было мало, но
 *  это менструация» нельзя, у них разный медицинский смысл. */
const BLEEDING_HEIGHT: Record<'light' | 'medium' | 'heavy', string> = {
  light: 'h-1.5 opacity-70',
  medium: 'h-3.5 opacity-80',
  heavy: 'h-full opacity-100',
};

function DayCell({ cell }: { cell: YearDayCell }) {
  // День, которого в этом месяце не существует (30 февраля и т.п.) — пустая
  // колонка без рамки: цвет ячейки сигналил бы «сюда есть что смотреть», а
  // смотреть здесь нечего в принципе, не «пока нет данных».
  if (!cell.date) return <div className="h-6 flex-1" aria-hidden />;

  const isSpotting = cell.bleeding === 'spotting';
  const heightClass =
    cell.bleeding && cell.bleeding !== 'spotting' ? BLEEDING_HEIGHT[cell.bleeding] : undefined;

  return (
    <div
      role={cell.ariaLabel ? 'img' : undefined}
      aria-label={cell.ariaLabel}
      aria-hidden={cell.ariaLabel ? undefined : true}
      className={`relative h-6 flex-1 overflow-hidden rounded-[2px] ${
        cell.future ? 'bg-transparent' : 'bg-lh-surface-2'
      } ${cell.isCycleStart ? 'ring-1 ring-inset ring-lh-accent' : ''}`}
    >
      {heightClass && (
        <span aria-hidden className={`absolute inset-x-0 bottom-0 w-full rounded-t-[1px] bg-cycle-period ${heightClass}`} />
      )}
      {isSpotting && (
        <span aria-hidden className="absolute inset-0 flex items-center justify-center">
          <span className="size-1 rounded-full border border-cycle-period" />
        </span>
      )}
    </div>
  );
}
