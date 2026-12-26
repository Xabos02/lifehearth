import { Fragment, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { format } from 'date-fns';
import { db } from '../../db/db';
import { EmptyState } from '../../components/ui/EmptyState';
import { GFaChevronDown, GFaChevronRight as ChevronRight, GFaFileImport, GFaMinus, GFaPersonRunning, GFaPlus } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { Haptic } from '../../components/ui/Haptic';
import { useToast } from '../../components/ui/toastContext';
import { toneVars } from '../../lib/colors';
import { t, tPlural } from '../../lib/i18n';
import { addDaysKey, dateLocale, dayMonthFormat, fromKey, todayKey, weekStartKey } from '../../lib/dates';
import { formatDuration } from '../../lib/duration';
import { updateSettings, useSettings } from '../../hooks/useSettings';
import type { Workout, WorkoutTemplate } from '../../db/types';
import { DEFAULT_WEEKLY_GOAL, PACE_TYPES, resolveKind, workoutColor } from './workouts';
import {
  avgIntervalDays,
  byType,
  formatHours,
  formatMinutes,
  paceMinPerKm,
  sessionCount,
  todayAdvice,
  totals,
  weekProgress,
  weekStreak,
  withGoalChange,
} from './workoutStats';
import { adviceTitle, decimal, effortText, formatKm, kindLabel, lastLine, sessionNotes } from './workoutText';
import { formatExercises } from './exercises';
import { sessions, type Session } from './sessions';
import { SessionSheet } from './SessionSheet';
import { WorkoutCalendar, type Scale } from './WorkoutCalendar';
import { decodeCsv, minuteFixes, parseWorkoutsCsv, withoutDuplicates } from './importWorkouts';
import { importParsed, undoImport } from './workoutRepo';
import { useTemplates } from './templateRepo';
import { chooseAction, confirmAction } from '../../components/ui/confirmStore';

interface Props {
  workouts: Workout[];
  selected: string;
  onSelect: (date: string) => void;
  onEdit: (w: Workout) => void;
  onAddFor: (date: string) => void;
  /** Тренировка по шаблону на выбранный день — чип в карточке дня. */
  onTemplate: (tpl: WorkoutTemplate) => void;
  /** Открыть список шаблонов: выбрать, изменить, завести новый. */
  onTemplates: () => void;
  scale: Scale;
  onScale: (scale: Scale) => void;
}

/** «Недавние»: столько занятий сразу и столько добавляет «Показать ещё». */
const RECENT = 6;
const RECENT_STEP = 10;

/** Вкладка «Спорт»: что сегодня по ритму, календарь, сводки, недавние. */
export function SportTab({ workouts, selected, onSelect, onEdit, onAddFor, onTemplate, onTemplates, scale, onScale }: Props) {
  const today = todayKey();
  const settings = useSettings();
  const goal = settings.workoutWeeklyGoal ?? DEFAULT_WEEKLY_GOAL;
  const color = workoutColor(settings.workoutColor);
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const templates = useTemplates();

  const advice = todayAdvice(workouts, today, goal);
  const week = weekProgress(workouts, today, goal);
  const monthFrom = today.slice(0, 8) + '01';
  const month = totals(workouts, monthFrom, today);
  // Занятия, а не отдельные виды: силовая + растяжка одним занятием — одна
  // тренировка к счётчику, а не две.
  const monthSessions = sessionCount(workouts, monthFrom, today);
  const days30From = addDaysKey(today, -29);
  const kinds = byType(workouts, days30From, today);
  const interval = avgIntervalDays(workouts, addDaysKey(today, -59), today);
  const streak = weekStreak(workouts, today, goal, settings.workoutGoalHistory);
  const setGoal = (next: number) => {
    if (next === goal) return;
    void updateSettings({
      workoutWeeklyGoal: next,
      workoutGoalHistory: withGoalChange(settings.workoutGoalHistory, weekStartKey(today), goal, next),
    });
  };
  const maxKindMinutes = kinds[0]?.minutes ?? 0;
  // Ни у одного вида нет минут (одни упражнения) — полосы по числу занятий, как подпись.
  const maxKindCount = Math.max(1, ...kinds.map((k) => k.count));

  const all = useMemo(() => sessions(workouts), [workouts]);
  // В карточке дня — в порядке ввода, а в «Недавних» свежие первыми.
  const daySessions = useMemo(() => all.filter((s) => s.date === selected).reverse(), [all, selected]);
  const [shown, setShown] = useState(RECENT);
  // Открытое занятие — ключом, а не снимком: правка вида видна сразу.
  const [opened, setOpened] = useState<string | null>(null);

  const importCsv = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = decodeCsv(await file.arrayBuffer());
    let parsed = parseWorkoutsCsv(text);
    if (parsed.ask) {
      const { column, sample, start } = parsed.ask;
      const [a, b] = sample.split(':').map(Number);
      // Два ответа — две кнопки; закрыли мимо — импорта нет.
      const hours = await chooseAction({
        title: t('«{sample}» в колонке «{column}» — это сколько?', { sample, column }),
        message: [
          t('По файлу не понять: часы с минутами или минуты с секундами.'),
          start && t('Если это время начала, закройте окно: нужна колонка с длительностью.'),
        ]
          .filter(Boolean)
          .join(' '),
        confirmLabel: formatDuration(a * 60 + b),
        cancelLabel: t('{m}\u00A0мин {s}\u00A0сек', { m: a, s: b }),
        danger: false,
      });
      if (hours === null) return;
      parsed = parseWorkoutsCsv(text, undefined, hours ? 'hm' : 'ms');
    }
    // Сверка со ВСЕЙ таблицей, включая удалённые: иначе удалённая рукой
    // запись воскресала при следующем импорте той же выгрузки.
    const known = await db.workouts.toArray();
    const fresh = withoutDuplicates(parsed.rows, known);
    const fixes = minuteFixes(parsed.rows, known);
    if (parsed.rows.length === 0) {
      // Колонки есть, но ни одна строка не подошла (дата, которой нет, или
      // позже сегодня) — говорим это, а не «нужны колонки».
      toast(
        parsed.skipped > 0
          ? t('Ни одна строка из {n} не разобрана: проверьте дату и длительность.', { n: parsed.skipped })
          : t('В файле не нашлось тренировок: нужны колонки с датой и длительностью.'),
      );
      return;
    }
    const msg = t('Найдено записей: {n}, новых: {fresh}, не разобрано строк: {skipped}. Добавить новые?', {
      n: parsed.rows.length,
      fresh: fresh.length,
      skipped: parsed.skipped,
    });
    if (fresh.length === 0 && fixes.length === 0) {
      toast(t('Все записи из файла уже есть.'));
      return;
    }
    if (fresh.length > 0 && !(await confirmAction({ title: msg, confirmLabel: t('Добавить'), danger: false }))) return;
    const added = await importParsed(fresh, fixes);
    const n = added.ids.length;
    // Ошибочную пачку — одной кнопкой, а не по записи (аудит 1.64.0, H14).
    toast(
      [
        n > 0 && t('Добавлено: {n} {what}', { n, what: tPlural(n, ['тренировка', 'тренировки', 'тренировок']) }),
        // Записи есть, но прошлая версия прочла их время неверно.
        fixes.length > 0 && t('Минуты исправлены по файлу: {n}', { n: fixes.length }),
      ]
        .filter(Boolean)
        .join('. '),
      { action: { label: t('Вернуть'), onClick: () => void undoImport(added) } },
    );
  };

  return (
    <div className="space-y-6">
      <section className="card p-4" data-testid="sport-status">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-lh-text-secondary">{t('Цель на неделю')}</p>
            {/* «1/3» одним текстом: число и цель стоят рядом, e2e читает их
                вместе, а цель отдельно — по data-testid. */}
            <p className="text-2xl font-light leading-tight tabular-nums">
              {week.done}
              <span className="text-lh-text-secondary">/</span>
              <span data-testid="weekly-goal">{goal}</span>
              <span className="ml-1.5 text-base text-lh-text-secondary">
                {tPlural(goal, ['день', 'дня', 'дней'])}
              </span>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <StepButton label={t('Цель: меньше')} onClick={() => setGoal(Math.max(1, goal - 1))}>
              <GFaMinus size={ICON.inline} />
              {/* Шаг «−/+» щёлкает (PROTOCOL §6.4); на краю 1–7 шаг ничего не
                  меняет — накладка пропускает тап. */}
              <Haptic off={goal <= 1} />
            </StepButton>
            <StepButton label={t('Цель: больше')} onClick={() => setGoal(Math.min(7, goal + 1))}>
              <GFaPlus size={ICON.inline} />
              <Haptic off={goal >= 7} />
            </StepButton>
          </div>
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-lh-surface-2" aria-hidden>
          <div
            className="h-full rounded-full bg-lh-accent transition-[width] duration-300"
            style={{ width: `${Math.min(100, (week.done / Math.max(1, week.goal)) * 100)}%` }}
          />
        </div>
        <div className="mt-4 border-t border-lh-border pt-3">
          <p className="leading-snug">{adviceTitle(advice)}</p>
          <p className="mt-0.5 text-xs leading-snug text-lh-text-secondary">{lastLine(all.find((s) => s.date <= today), today)}</p>
        </div>
      </section>

      <WorkoutCalendar workouts={workouts} selected={selected} onSelect={onSelect} scale={scale} onScale={onScale} />

      <section>
        <div className="mb-2.5 flex items-center justify-between gap-3 px-1">
          <h2 className="lh-section">
            {selected === today ? t('Сегодня') : format(fromKey(selected), 'd MMMM, EEEE', { locale: dateLocale() })}
          </h2>
          <button
            type="button"
            onClick={() => onAddFor(selected)}
            className="relative -my-3 min-h-11 text-xs text-lh-accent active:opacity-60"
          >
            {t('+ Тренировка')}
          </button>
        </div>
        <div className="card">
        {daySessions.length === 0 ? (
          <p className="px-4 py-3.5 text-sm text-lh-text-secondary">{t('Тренировок не отмечено.')}</p>
        ) : (
          <div className="divide-y divide-lh-border">
            {daySessions.map((s) => (
              <Fragment key={s.key}>
                {/* Занятие целиком — своей строкой над видами; у одного вида без
                    шаблона оно и есть этот вид. */}
                {(s.templateName || s.items.length > 1) && (
                  <button
                    type="button"
                    onClick={() => setOpened(s.key)}
                    className="flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left active:opacity-70"
                  >
                    <span className="min-w-0 flex-1 leading-snug wrap-anywhere">
                      <span className="font-semibold">{s.templateName ?? t('Тренировка')}</span>
                      {s.minutes > 0 && <span className="text-lh-text-secondary">{` · ${formatDuration(s.minutes)}`}</span>}
                    </span>
                    <ChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
                  </button>
                )}
                {s.items.map((w) => (
                  <Row key={w.id} title={kindLabel(w)} sub={workoutSub(w)} items={[w]} color={color} onClick={() => onEdit(w)} />
                ))}
              </Fragment>
            ))}
          </div>
        )}
        {/* Шаблоны — там же, где день (канва design/sport-templates): чип
            открывает запись на выбранный день уже заполненной. Раньше до них
            было три касания через «Новую тренировку». */}
        {templates && (
        <div className="border-t border-lh-border px-4 pb-3 pt-1" data-testid="day-templates">
          <div className="flex min-h-11 items-center justify-between">
            <span className="text-sm text-lh-text-secondary">{templates.length > 0 ? t('По шаблону') : t('Шаблонов пока нет.')}</span>
            <button type="button" onClick={onTemplates} className="flex min-h-11 items-center gap-0.5 text-sm font-medium text-lh-accent active:opacity-60">
              {t('Шаблоны')}
              <ChevronRight size={ICON.inline} />
            </button>
          </div>
          {templates.length > 0 && (
            <div className="flex flex-wrap gap-2 pb-1">
              {templates.map((tpl) => (
                // Высота 44 самой кнопкой, а не невидимой зоной: зону обрезал
                // бы overflow, которым длинное название режется многоточием.
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => onTemplate(tpl)}
                  aria-label={t('По шаблону: {name}', { name: tpl.name })}
                  className="flex min-h-11 max-w-full items-center rounded-full border border-lh-border-strong bg-lh-surface-2 px-3.5 text-sm font-medium text-lh-text-primary active:scale-95"
                >
                  <span className="truncate">{tpl.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        )}
        </div>
      </section>

      <section className="grid grid-cols-2 gap-3">
        <Stat value={String(monthSessions)} label={t('тренировок за месяц')} />
        <Stat value={formatHours(month.minutes, t)} label={t('часов за месяц')} />
        <Stat value={interval === null ? '—' : decimal(interval, 1)} label={t('дней между тренировками')} />
        <Stat value={String(streak)} label={t('недель подряд с целью')} accent={streak > 0} />
      </section>

      {kinds.length > 0 && (
        <section>
          <h2 className="mb-2.5 px-1 lh-section">{t('За 30 дней по видам')}</h2>
          <div className="card space-y-3.5 p-4">
            {kinds.map((k) => {
              const kind = resolveKind(k);
              return (
                <div key={`${k.type}-${k.customLabel ?? ''}`}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate">{k.type === 'custom' ? kind.label : t(kind.label)}</span>
                    <span className="shrink-0 tabular-nums text-lh-text-secondary">
                      {/* Вид без времени (одни упражнения) — числом занятий, а не
                          «0 мин»; первое число — минуты, по ним и полоса. */}
                      {k.minutes > 0 ? formatMinutes(k.minutes, t) : `${k.count} ${tPlural(k.count, ['раз', 'раза', 'раз'])}`}
                      {kind.hasDistance && k.distanceKm > 0 ? ` · ${formatKm(k.distanceKm)}` : ''}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-lh-surface-2">
                    <div
                      className="h-full rounded-full bg-lh-accent"
                      style={{
                        width: `${Math.max(4, maxKindMinutes > 0 ? (k.minutes / maxKindMinutes) * 100 : (k.count / maxKindCount) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-2.5 px-1 lh-section">{t('Недавние')}</h2>
        {all.length === 0 ? (
          <div className="card">
            <EmptyState icon={GFaPersonRunning} title={t('Пока пусто')} hint={t('Нажмите «+», чтобы отметить тренировку.')} />
          </div>
        ) : (
          <div className="card divide-y divide-lh-border">
            {all.slice(0, shown).map((s) => (
              // Один вид без упражнений читать нечего — сразу правка, как раньше.
              <SessionRow
                key={s.key}
                s={s}
                color={color}
                onClick={() => (s.items.length === 1 && !s.items[0].exercises?.length ? onEdit(s.items[0]) : setOpened(s.key))}
              />
            ))}
          </div>
        )}
        {all.length > shown && (
          <button
            type="button"
            onClick={() => setShown((n) => n + RECENT_STEP)}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lh-btn border border-dashed border-lh-border-strong py-3 text-sm font-semibold text-lh-text-secondary active:opacity-70"
          >
            {t('Показать ещё')}
            <GFaChevronDown size={ICON.inline} />
          </button>
        )}
      </section>

      <section className="card">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="flex w-full items-center gap-3 px-4 py-3.5 text-left active:opacity-80"
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-lh-surface-2 text-lh-text-secondary">
            <GFaFileImport size={ICON.inline} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block">{t('Из других приложений')}</span>
            <span className="block text-xs text-lh-text-secondary">{t('Импорт из CSV — Strava, Garmin или своя таблица')}</span>
          </span>
          <ChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
        </button>
        <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void importCsv(e)} data-testid="workout-csv" />
      </section>

      <SessionSheet
        session={all.find((s) => s.key === opened) ?? null}
        workouts={workouts}
        onClose={() => setOpened(null)}
        onEdit={(w) => {
          setOpened(null);
          onEdit(w);
        }}
      />
    </div>
  );
}

function StepButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex size-11 items-center justify-center rounded-full border border-lh-border-strong text-lh-text-secondary active:scale-95"
    >
      {children}
    </button>
  );
}

function Stat({ value, label, accent = false }: { value: string; label: string; accent?: boolean }) {
  return (
    <div className="card min-w-0 p-4">
      <p className={`text-2xl font-light leading-none tabular-nums ${accent ? 'text-lh-accent' : ''}`}>{value}</p>
      <p className="mt-2 text-xs leading-snug text-lh-text-secondary">{label}</p>
    </div>
  );
}

// Пробел перед точкой неразрывный: при переносе она остаётся в конце строки, а
// не начинает следующую.
const DOT = '\u00A0· ';

/** Подпись вида: темп, упражнения, «как прошло», заметка. */
function workoutSub(w: Workout): string {
  // Темп для бега и ходьбы: прогресс на 3–5 км — это темп, а не минуты.
  const pace = PACE_TYPES.has(w.type) ? paceMinPerKm(w.minutes, w.distanceKm) : null;
  // Без невидимого соединителя подпись рвалась посреди единицы: «6:09 /» и «км».
  return [pace && `${pace}\u00A0/\u2060${t('км')}`, formatExercises(w.exercises), effortText([w]), w.note].filter(Boolean).join(DOT);
}

/** Занятие в «Недавних»: по шаблону — его имя и виды; виды уже в заголовке —
 *  «как прошло» и заметка; один вид — его обычная подпись. */
function SessionRow({ s, color, onClick }: { s: Session; color: string; onClick: () => void }) {
  const names = [...new Set(s.items.map(kindLabel))].join(', ');
  const sub = s.templateName
    ? names
    : s.items.length === 1
      ? workoutSub(s.items[0])
      : [effortText(s.items), ...sessionNotes(s.items)].filter(Boolean).join(DOT);
  // EEEEEE — «вс», а не «вск»: у date-fns/ru трёхбуквенные «вск, птн, срд» —
  // формы, которых в русской традиции нет.
  const date = format(fromKey(s.date), `EEEEEE, ${dayMonthFormat()}`, { locale: dateLocale() });
  return <Row title={s.templateName ?? names} sub={[date, sub].filter(Boolean).join(DOT)} items={s.items} color={color} onClick={onClick} wrap />;
}

/** Строка записи или занятия: точка, название с подписью, справа время и км.
 *  wrap — до двух строк: рядом с датой виды занятия в одну не помещаются. */
function Row({ title, sub, items, color, onClick, wrap = false }: { title: string; sub: string; items: Workout[]; color: string; onClick: () => void; wrap?: boolean }) {
  const minutes = items.reduce((sum, w) => sum + w.minutes, 0);
  const km = items.reduce((sum, w) => sum + (w.distanceKm ?? 0), 0);
  const fit = wrap ? 'line-clamp-2 wrap-anywhere' : 'block truncate';
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-70"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-lh-surface-2" aria-hidden>
        <span className="user-tone size-2.5 rounded-full" style={{ ...toneVars(color), background: 'var(--tone)' }} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={fit}>{title}</span>
        {sub && <span className={`${fit} text-xs text-lh-text-secondary`}>{sub}</span>}
      </span>
      <span className="shrink-0 text-right text-sm tabular-nums">
        {minutes > 0 && formatMinutes(minutes, t)}
        {km > 0 && <span className="block text-xs text-lh-text-secondary">{formatKm(km)}</span>}
      </span>
      <ChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
    </button>
  );
}
