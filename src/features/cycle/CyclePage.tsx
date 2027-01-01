import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import { GFaChevronRight, GFaLightbulb, GFaPlus, GFaSliders } from '../../components/ui/glyphs';
import { Screen } from '../../components/layout/Screen';
import { EmptyState } from '../../components/ui/EmptyState';
import { Button } from '../../components/ui/Button';
import { ensureCycleSetup, putOverride } from '../../lib/cycle/cycleRepo';
import type { Cycle } from '../../db/cycleTypes';
import { addDaysKey, formatDayRange, formatRu } from '../../lib/dates';
import { getLang, t, tPlural } from '../../lib/i18n';
import { CycleCalendar } from './CycleCalendar';
import { CycleEnergyCard, CycleHabitsCard } from './CycleHabitsCard';
import { DayLogSheet } from './DayLogSheet';
import { useCycleData } from './useCycleData';
import { CycleLock } from './CycleLock';
import { isUnlocked, subscribeLock } from './lockState';
import { IconButton } from '../../components/ui/IconButton';
import { ICON } from '../../components/ui/icons';
import { buildPhases } from './phases';
import { predictionText } from './forecast';
import { CycleStateSheet } from './CycleStateSheet';
import { stateLabel } from './states';
import { SECTION_BY_ID } from '../../lib/sections';

const CycleIcon = SECTION_BY_ID.get('cycle')!.icon;

export function CyclePage() {
  const data = useCycleData();
  const { today } = data;
  const [month, setMonth] = useState(() => monthOf(today));
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);

  // Месяц, стоявший на нынешнем, уходит вместе со сменой суток: открытый с
  // вечера 31-го раздел утром показывал прошлый месяц.
  const [shownToday, setShownToday] = useState(today);
  if (shownToday !== today) {
    setShownToday(today);
    if (month === monthOf(shownToday)) setMonth(monthOf(today));
  }

  // Справочник симптомов и настройки заводятся при первом открытии раздела, а
  // не при старте приложения: человек, который сюда не заходит, не должен
  // получить в базе таблицы, которые ему не нужны.
  useEffect(() => {
    void ensureCycleSetup();
  }, []);

  const { prediction, currentDay, stats, anomalies, settings, episode } = data;
  const forecast = settings.predictionsEnabled ? predictionText(prediction, today) : null;

  // Состояние замка живёт в модуле, а не в компоненте: раздел должен
  // оставаться открытым при переходе на его же настройки и обратно, но
  // закрываться при перезагрузке страницы.
  const open = useSyncExternalStore(subscribeLock, isUnlocked, () => false);
  const locked = settings.lock === 'pin' && settings.pin !== undefined && !open;

  // Полоса фаз строится по средней длине цикла: менструация — по факту
  // текущего цикла (среднее дорисовывает только её продолжение, phases.ts),
  // фертильные дни — те же, что в календаре (fertileDays). Без
  // среднего полосу не рисуем: «где я в цикле» без длины цикла — выдумка.
  const cycleLen = stats.averageLength !== undefined ? Math.round(stats.averageLength) : undefined;
  const start = currentDay !== undefined ? addDaysKey(today, 1 - currentDay) : undefined;
  const phases =
    start !== undefined && cycleLen !== undefined && cycleLen > 0
      ? buildPhases(
          cycleLen,
          data.cycles.find((c) => c.startDate === start)?.periodLengthDays ?? 0,
          // Продолжение менструации вперёд — тоже прогноз: выключен — не рисуем.
          settings.predictionsEnabled ? Math.round(stats.averagePeriodLength ?? 5) : 0,
          start,
          data.fertile,
          currentDay,
        )
      : null;
  const yesterday = addDaysKey(today, -1);
  const showStats = data.cycles.some((c) => c.lengthDays !== undefined);

  // Тихой строкой: меняют это раз в годы, но искать в настройках, когда
  // беременность уже началась, не должны.
  const stateRow = (
    <button
      type="button"
      onClick={() => setChoosing(true)}
      className="flex min-h-12 w-full items-center justify-between gap-3 px-5 text-left text-[15px] active:opacity-60"
    >
      <span className="text-lh-text-secondary">{t('Что сейчас')}</span>
      <span className="flex min-w-0 items-center gap-2 text-lh-accent">
        <span className="min-w-0 truncate">{episode ? t('Изменить') : stateLabel(null)}</span>
        <GFaChevronRight size={ICON.inline} aria-hidden className="shrink-0" />
      </span>
    </button>
  );

  return (
    <Screen
      title={t('Женские дни')}
      backTo="/home"
      right={
        locked ? undefined : (
          <IconButton
            icon={GFaSliders}
            size={ICON.action}
            label={t('Настройки раздела')}
            to="/more/cycle/settings"
            tone="muted"
          />
        )
      }
    >
      {locked ? (
        <CycleLock settings={settings} onUnlock={() => undefined} />
      ) : (
      <div className="space-y-6">
        {!data.hasAnyData && !data.loading ? (
          <>
            <EmptyState
              icon={CycleIcon}
              title={t('Пока нет ни одной отметки')}
              hint={t(
                'Отметьте дни последней менструации — и появится календарь. Прогноз включится, когда наберётся хотя бы один полный цикл.',
              )}
            />
            <div className="card">{stateRow}</div>
          </>
        ) : (
          <>
            {/* Карточка «сейчас». Факт (день цикла) и оценка (прогноз) —
                раздельно и разными по весу: факт крупно, оценка мелко и с
                оговоркой. Смешивать их нельзя — человек запомнит оценку как факт. */}
            <section className="card p-5">
              <div className="flex items-end justify-between gap-3">
                {episode ? (
                  <div className="min-w-0">
                    <p className="text-sm text-lh-text-secondary">
                      {t('С {date}', {
                        date: formatDayRange(episode.startDate, episode.startDate, {
                          year: episode.startDate.slice(0, 4) !== today.slice(0, 4),
                        }),
                      })}
                    </p>
                    <p className="mt-1 text-2xl font-light">{stateLabel(episode.kind)}</p>
                  </div>
                ) : (
                  <div className="min-w-0">
                    <p className="text-sm text-lh-text-secondary">
                      {currentDay !== undefined ? t('День цикла') : t('Цикл')}
                    </p>
                    <p className="mt-1 text-5xl font-light tabular-nums">
                      {currentDay ?? '—'}
                    </p>
                  </div>
                )}
                {!episode && stats.n > 0 && stats.averageLength !== undefined && (
                  <p className="shrink-0 text-right text-sm text-lh-text-secondary tabular-nums">
                    {t('Цикл в среднем')}
                    <br />
                    <span className="text-[17px] text-lh-text-primary">{formatDays(stats.averageLength)}</span>
                  </p>
                )}
              </div>

              {phases && (
                <div aria-hidden className="mt-5">
                  <div className="flex h-2 gap-[2px] overflow-hidden rounded-full">
                    {phases.runs.map((r, i) => (
                      <i
                        key={i}
                        data-phase={r.kind}
                        className={`flex h-full items-center ${
                          r.kind === 'period' ? 'bg-cycle-period' : r.kind === 'likely' ? 'bg-cycle-fertile' : 'bg-lh-surface-2'
                        }`}
                        style={{ width: `${(r.days / phases.total) * 100}%` }}
                      >
                        {/* «Возможно» — пунктиром, как в календаре ниже. */}
                        {r.kind === 'possible' && (
                          <b className="w-full border-t-[3px] border-dotted border-cycle-fertile" />
                        )}
                      </i>
                    ))}
                  </div>
                  <div className="relative h-3">
                    <i
                      className="absolute -top-[14px] h-5 w-[3px] -translate-x-1/2 rounded-full bg-lh-text-primary"
                      style={{ left: `${phases.marker}%` }}
                    />
                  </div>
                </div>
              )}

              {forecast && (
                <div className={`${phases ? '' : 'mt-4'} border-t border-lh-border pt-3`}>
                  <p className="text-sm text-lh-text-secondary">{t('Следующая менструация')}</p>
                  <p className="mt-0.5 text-lg font-light">{forecast.title}</p>
                  {forecast.note && (
                    <p className="mt-1 text-xs leading-snug text-lh-text-secondary">{forecast.note}</p>
                  )}
                </div>
              )}
              {settings.predictionsEnabled && data.noForecast && (
                <p className="mt-3 text-sm leading-snug text-lh-text-secondary">{data.noForecast}</p>
              )}
              <div className="-mx-5 -mb-5 mt-4 border-t border-lh-border">{stateRow}</div>
            </section>

            <CycleCalendar
              data={data}
              month={month}
              onMonth={setMonth}
              onPick={(d) => setPickedDate(d)}
            />

            {data.missed && !episode && <MissedPeriodCard cycle={data.missed} />}

            {anomalies.length > 0 && (
              <section aria-label={t('Стоит обратить внимание')}>
                <div className="card divide-y divide-lh-border">
                  {anomalies.map((a) => (
                    <div key={a.kind} className="flex gap-3 px-4 py-3.5">
                      <GFaLightbulb size={ICON.inline} className="mt-0.5 shrink-0 text-lh-accent" />
                      <div className="min-w-0 flex-1 text-sm leading-[1.45]">
                        <p className="font-semibold">{a.title}</p>
                        <p className="mt-0.5 text-lh-text-secondary">{a.detail}</p>
                      </div>
                    </div>
                  ))}
                </div>
                {/* Оговорка обязательна и стоит рядом с наблюдениями, а не в
                    настройках: приложение считает по введённым отметкам и не
                    ставит диагнозов. */}
                <p className="mt-2 px-1 text-xs leading-snug text-lh-text-secondary">
                  {t(
                    'Это наблюдения по вашим отметкам, а не диагноз. Приложение ничего не измеряет — только считает то, что вы отметили.',
                  )}
                </p>
              </section>
            )}

            {/* Секция — пока есть хоть один завершённый цикл, даже если в
                выборку прогноза не вошёл ни один (stats.n = 0): иначе с ней
                пропадала бы и ссылка на «Обзор за год», где выпавший цикл
                помечен «не учитывается», а исключённый возвращают в расчёт. */}
            {showStats && (
              <section>
                <h2 className="mb-2.5 px-1 lh-section">{t('Статистика')}</h2>
                <div className="card divide-y divide-lh-border">
                  <Row label={t('Циклов учтено')} value={String(stats.n)} />
                  {stats.medianLength !== undefined && (
                    <Row label={t('Обычная длина')} value={formatDays(stats.medianLength)} />
                  )}
                  {stats.shortestLength !== undefined && stats.longestLength !== undefined && (
                    <Row
                      label={t('Самый короткий и длинный')}
                      value={t('{min} и {max}', {
                        min: stats.shortestLength,
                        max: formatDays(stats.longestLength),
                      })}
                    />
                  )}
                  {stats.variability !== undefined && (
                    <Row
                      label={t('Разница между соседними')}
                      value={formatDays(stats.variability)}
                    />
                  )}
                  {stats.averagePeriodLength !== undefined && (
                    <Row label={t('Менструация')} value={formatDays(stats.averagePeriodLength)} />
                  )}
                  {/* Точность прогноза — то, чего не показывает ни один
                      конкурент. Цифра может оказаться неприятной; смягчать её
                      нельзя, можно только объяснить, что разброс биологический. */}
                  {data.accuracy.n >= 3 && (
                    <Row
                      label={t('Прогноз сбывался')}
                      value={
                        data.accuracy.mae === undefined
                          ? t('{done} из {total}', { done: data.accuracy.hits ?? 0, total: data.accuracy.n })
                          : t('{done} из {total}, ошибка {mae}', {
                              done: data.accuracy.hits ?? 0,
                              total: data.accuracy.n,
                              mae: formatDays(data.accuracy.mae),
                            })
                      }
                    />
                  )}
                  <LinkRow to="/more/cycle/year" label={t('Обзор за год')} />
                  <LinkRow to="/more/cycle/report" label={t('Отчёт для врача')} />
                </div>

                {/* Систематический сдвиг — отдельно от MAE: он говорит не
                    «насколько промахивается», а «в какую сторону». Знак bias —
                    daysBetween(predicted, actual): положительный, когда факт
                    наступил ПОЗЖЕ прогноза. */}
                {data.accuracy.n >= 3 &&
                  data.accuracy.bias !== undefined &&
                  Math.abs(data.accuracy.bias) >= 1 && (
                    <p className="mt-2 px-1 text-xs leading-snug text-lh-text-secondary">
                      {t(
                        data.accuracy.bias > 0
                          ? 'Прогноз в среднем на {bias} раньше факта.'
                          : 'Прогноз в среднем на {bias} позже факта.',
                        { bias: formatDays(Math.abs(data.accuracy.bias)) },
                      )}
                    </p>
                  )}

                {data.accuracy.n >= 3 && (
                  <p className="mt-1 px-1 text-xs leading-snug text-lh-text-secondary">
                    {t(
                      'Точность прогноза считается по вашим циклам: обещанный диапазон против факта. Разброс — биологический, а не ошибка программы.',
                    )}
                  </p>
                )}
              </section>
            )}

            {/* Монтируем только при включённом тумблере: у того, кто связку не
                просил, не должно быть даже запроса к таблицам привычек и сил
                из этого раздела. */}
            {settings.integrations.energyCorrelation && (
              // Те же циклы, что в «Статистике» выше: в цикле с пропущенной
              // менструацией её дни ушли бы в «Остальные».
              <CycleEnergyCard cycles={data.cycles.filter((c) => data.eligible.has(c.startDate))} />
            )}
            {settings.integrations.habitsCorrelation && (
              <CycleHabitsCard cycles={data.cycles} />
            )}
          </>
        )}

        <div className="space-y-2">
          <div className="flex gap-2">
            {/* Утром отмечают вчерашний вечер. Отмечено — кнопка уходит. */}
            {!data.loading && !data.dayByDate.has(yesterday) && (
              <Button
                variant="secondary"
                className="h-[52px] !px-3"
                aria-label={t('Отметить вчера')}
                onClick={() => setPickedDate(yesterday)}
              >
                {t('Вчера')}
              </Button>
            )}
            <button
              type="button"
              onClick={() => setPickedDate(today)}
              className="flex h-[52px] min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-lh-accent text-base font-semibold text-lh-bg active:opacity-80"
            >
              <GFaPlus size={ICON.inline} /> {t('Отметить сегодня')}
            </button>
          </div>
          {/* Обещание проверяется privacy.test.ts: таблицы раздела не входят
              в синхронизацию и не видны семье. */}
          <p className="px-6 text-center text-xs text-lh-text-secondary">
            {t('Данные раздела не синхронизируются и никому не видны')}
          </p>
        </div>
      </div>

      )}

      <DayLogSheet
        open={pickedDate !== null && !locked}
        date={pickedDate}
        onClose={() => setPickedDate(null)}
      />
      {choosing && !locked && (
        <CycleStateSheet episodes={data.episodes} cycles={data.cycles} onClose={() => setChoosing(false)} />
      )}
    </Screen>
  );
}

const monthOf = (date: string): string => date.slice(0, 7) + '-01';

/** Длинный цикл, пока обычных не больше: скорее забыли отметить, чем он такой.
 *  Молча выбросить его нельзя — у кого циклы и правда длинные, тот остался бы
 *  без прогноза и без причины. */
function MissedPeriodCard({ cycle }: { cycle: Cycle }) {
  return (
    <section className="card p-4" aria-label={t('Похоже, одна менструация не отмечена')}>
      <div className="flex gap-3">
        <GFaLightbulb size={ICON.inline} className="mt-0.5 shrink-0 text-lh-accent" />
        <div className="min-w-0 flex-1 text-sm leading-[1.45]">
          <p className="font-semibold">{t('Похоже, одна менструация не отмечена')}</p>
          <p className="mt-0.5 text-lh-text-secondary">
            {t('От менструации {from} до следующей, {to}, — {n}. Если между ними была ещё одна, отметьте её дни в календаре. До ответа такие длинные циклы не учитываются.', {
              from: formatRu(cycle.startDate),
              to: formatRu(addDaysKey(cycle.startDate, cycle.lengthDays!)),
              n: formatDays(cycle.lengthDays!),
            })}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-col gap-2 min-[400px]:flex-row">
        <Button
          variant="secondary"
          className="min-[400px]:flex-1"
          onClick={() => void putOverride(cycle.startDate, { excluded: 1, excludeReason: 'missed_period' })}
        >
          {t('Была, не помню когда')}
        </Button>
        <Button
          variant="secondary"
          className="min-[400px]:flex-1"
          onClick={() => void putOverride(cycle.startDate, { startConfirmed: 1 })}
        >
          {t('Её не было')}
        </Button>
      </div>
    </section>
  );
}

/** «28 дней», но «28,4 дня»: при дробном числе русский требует родительного
 *  падежа единственного числа, и обычная плюрализация по последней цифре здесь
 *  даёт «28.4 дней». Заодно переводим точку в запятую. */
function formatDays(v: number): string {
  const isFraction = !Number.isInteger(v);
  const ru = getLang() === 'ru';
  const text = ru ? String(v).replace('.', ',') : String(v);
  return `${text}\u00A0${isFraction && ru ? 'дня' : tPlural(v, ['день', 'дня', 'дней'])}`;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 px-4 py-2.5 text-[15px]">
      {/* Пол ширины подписи: без него длинное значение ужимает её до буквы. */}
      <span className="min-w-[6rem] flex-1">{label}</span>
      <span className="shrink-0 text-right text-lh-text-secondary tabular-nums">{value}</span>
    </div>
  );
}

function LinkRow({ to, label }: { to: string; label: string }) {
  return (
    // state — откуда пришли: по нему «Отчёт для врача» ведёт «Назад» сюда, а
    // не в настройки раздела, куда ведёт вход из них (CycleReportPage).
    <Link
      to={to}
      state={{ from: '/more/cycle' }}
      className="flex min-h-12 items-center justify-between gap-3 px-4 text-[15px] text-lh-accent active:opacity-60"
    >
      <span>{label}</span>
      <GFaChevronRight size={ICON.inline} aria-hidden className="shrink-0" />
    </Link>
  );
}
