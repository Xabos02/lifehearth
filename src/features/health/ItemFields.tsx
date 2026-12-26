import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import { Chip } from '../../components/ui/Chip';
import { Button } from '../../components/ui/Button';
import { AutoGrowTextarea, Field, Input } from '../../components/ui/Input';
import { Sheet } from '../../components/ui/Sheet';
import { GFaChevronDown, GFaPlus, GFaTrashCan, GFaXmark } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { toneVars } from '../../lib/colors';
import { getLang, t } from '../../lib/i18n';
import type { ExerciseDef, WorkoutExercise, WorkoutType } from '../../db/types';
import { builtinKind, WORKOUT_KINDS, workoutColor } from './workouts';
import { useSettings } from '../../hooks/useSettings';
import { addExerciseDef, removeExerciseDef } from './exerciseDefRepo';
import { confirmAction } from '../../components/ui/confirmStore';
import { cleanExercises, exerciseSuggestions, formatAmount, isNameless, UNIT_OPTIONS } from './exercises';
import { exerciseRow, kindOfItem, plannedExercise, savedFromItem, type ExerciseRow, type Item } from './workoutItem';
import { formatDuration } from '../../lib/duration';

// Один вид внутри формы тренировки и шаблона: вид, минуты, км, упражнения.
// Общий для обеих шторок: до задачи 38 у шаблона был свой урезанный
// конструктор — без своих упражнений, с обязательными минутами, а строку без
// минут он молча выкидывал при сохранении.
//
// С 15.11.2026 (канва design/sport-templates, вариант Б) всё, что уже
// заполнено, читается как программа: вид — заголовком, упражнение — строкой
// «название · 4 × 6–8 · вес · отдых · пометка». Тап раскрывает для правки.
// Шаблон в зале читают чаще, чем правят, а стена полей с обрезанными
// названиями («Подтягива…») читалась плохо.

/** Целое число: вставка «12,5» — это 12, а не 125 (разделитель раньше
 *  вырезался, и цифры склеивались). */
const digits = (v: string, max: number) => v.replace(/[.,].*$/, '').replace(/[^\d]/g, '').slice(0, max);
/** Дробное число: до 4 цифр, один разделитель и до 2 знаков после — как
 *  хранится. Второй разделитель («5,2,1») поле принимало, а запись выходила
 *  без километров — молча; без предела 400 цифр записывались как Infinity.
 *  Минуты — тоже дробью: сохранение её округляет, а `digits` вырезал
 *  разделитель и склеивал «30.5» в 305 минут. */
const decimal = (v: string) => {
  const s = v.replace(/[^\d.,]/g, '');
  const i = s.search(/[.,]/);
  if (i < 0) return s.slice(0, 4);
  return s.slice(0, Math.min(i, 4)) + s[i] + s.slice(i + 1).replace(/[.,]/g, '').slice(0, 2);
};

const NUM =
  'h-11 w-14 shrink-0 rounded-lh-btn border border-lh-border bg-lh-surface-2 text-center tabular-nums text-lh-text-primary outline-none transition-[border-color,box-shadow] placeholder:text-lh-text-secondary focus:border-lh-accent-border focus:ring-2 focus:ring-lh-accent-dim';

export function ItemFields({
  item,
  removable,
  checkNames,
  onRemove,
  onChange,
  onNewKind,
}: {
  item: Item;
  removable: boolean;
  /** Сохранить не вышло: у упражнений без названия — подсказать (useNameCheck). */
  checkNames: boolean;
  onRemove: () => void;
  onChange: (patch: Partial<Item>) => void;
  /** Завели свой вид: закрытая без сохранения форма его уберёт. */
  onNewKind: (id: string) => void;
}) {
  const defs = useLiveQuery(() => db.exerciseDefs.toArray(), []) ?? [];
  const aliveDefs = defs.filter((d) => !d.deletedAt);
  // Откуда подсказки упражнений: последние записи (свежие первыми) и шаблоны.
  // ponytail: 200 последних записей — дальше в прошлое за именами не ходим.
  const sources =
    useLiveQuery(async () => {
      const [ws, tpls] = await Promise.all([
        db.workouts.orderBy('date').reverse().limit(200).toArray(),
        db.workoutTemplates.toArray(),
      ]);
      // Две тренировки за день: индекс по дате их не упорядочивает — свежая
      // по времени записи первой, иначе подсказка брала подходы с ранней.
      ws.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
      return [...alive(ws), ...alive(tpls).flatMap((tpl) => tpl.items)];
    }, []) ?? [];
  const kind = kindOfItem(item);
  const dotColor = workoutColor(useSettings().workoutColor);
  // Своё название — данные человека: не переводим.
  const kindName = item.type === 'custom' ? kind.label : t(kind.label);
  const hasDistance = kind.hasDistance || item.keepsDistance;
  // Минуты — те, что уйдут в запись: «30,5» читается как 31, а не пропадает.
  const minutes = savedFromItem(item).minutes;
  const summary = [
    // «45 мин», а не «45 м»: в той же карточке «м» — метры («Сани 4 × 20 м»).
    minutes > 0 ? formatDuration(minutes) : null,
    hasDistance && item.distance ? `${item.distance} ${t('км')}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const suggestions = exerciseSuggestions(sources, item, item.exercises.map((e) => e.name));

  function pickType(type: WorkoutType, customLabel: string | null = null, customColor: string | null = null) {
    // Тап по уже выбранному чипу — не смена вида: без этого он снимал
    // keepsDistance и стирал километры импортированной записи.
    if (type === item.type && customLabel === item.customLabel) return;
    // Сменили вид — километры чужого вида больше не держим.
    const patch: Partial<Item> = { type, customLabel, customColor, keepsDistance: false };
    if (!item.minutesTouched) patch.minutes = String(kindOfItem({ type, customLabel }).defaultMinutes);
    onChange(patch);
  }

  async function confirmCustom() {
    const name = item.newKind?.trim();
    if (!name) return;
    // Название встроенного вида — это он и есть: «+ Своё: бег» заводил второй
    // «бег» рядом с встроенным, без дистанции и своей строкой в сводках
    // (аудит 1.64.0, H12).
    const builtin = builtinKind(name);
    if (builtin) {
      onChange({ newKind: null });
      pickType(builtin);
      return;
    }
    const def = await addExerciseDef(name);
    if (!aliveDefs.some((d) => d.id === def.id)) onNewKind(def.id);
    pickType('custom', def.label, def.color);
    onChange({ newKind: null });
  }

  /** Свой вид с опечаткой иначе висел бы чипом всегда. Записи хранят название
   *  сами (customLabel), поэтому и они, и эта форма остаются как есть. */
  async function removeKind(d: ExerciseDef) {
    const ok = await confirmAction({
      title: t('Убрать вид «{name}»?', { name: d.label }),
      message: t('Записи с ним останутся.'),
      // «Убрать» — омоним, как у крестика вида: английская ветка явная.
      confirmLabel: getLang() === 'en' ? 'Remove' : 'Убрать',
    });
    if (ok) await removeExerciseDef(d.id);
  }

  // Строка, только что свёрнутая кнопкой «Готово»: фокус возвращается на неё.
  // Иначе кнопка исчезала вместе с редактором, и фокус клавиатуры и читалки
  // падал на начало страницы.
  const [refocus, setRefocus] = useState<string | null>(null);
  const setRows = (exercises: ExerciseRow[]) => onChange({ exercises });
  const setExercise = (key: string, patch: Partial<ExerciseRow>) =>
    setRows(item.exercises.map((e) => (e.key === key ? { ...e, ...patch } : e)));
  /** Раскрыта одна строка: остальные дописанные сворачиваются обратно в
   *  текст. Строка без названия остаётся открытой — она ещё не упражнение. */
  const foldOthers = (rows: ExerciseRow[], key: string) =>
    rows.map((e) => (e.key === key ? { ...e, open: true } : e.open && e.name.trim() ? { ...e, open: false } : e));
  const openExercise = (key: string) => {
    setRefocus(null);
    setRows(foldOthers(item.exercises, key));
  };
  // Подсказки — за «+ Упражнение», шторкой (Влад, 21.12.2026; канва
  // design/exercise-picker, Б): пять чипов под каждым видом занимали полкарточки.
  const [picking, setPicking] = useState(false);
  function addExercise(e?: WorkoutExercise) {
    setPicking(false);
    // Подсказка с диапазоном — план, как из шаблона: «6–8» ещё никто не сделал.
    const row = exerciseRow(e && plannedExercise(e));
    setRows(row.open ? foldOthers([...item.exercises, row], row.key) : [...item.exercises, row]);
  }
  function moveExercise(key: string, by: -1 | 1) {
    const i = item.exercises.findIndex((e) => e.key === key);
    const j = i + by;
    if (i < 0 || j < 0 || j >= item.exercises.length) return;
    const rows = [...item.exercises];
    [rows[i], rows[j]] = [rows[j], rows[i]];
    setRows(rows);
  }

  return (
    <div className="rounded-2xl border border-lh-border-strong px-3 pb-3 pt-0.5" data-testid="workout-kind">
      <div className="flex items-center gap-2">
        <button
          type="button"
          // Свернули вид — поле «+ Своё» закрывается вместе с набранным: скрытый
          // текст держал бы «Сохранить» выключенной без видимой причины.
          onClick={() => onChange(item.collapsed ? { collapsed: false } : { collapsed: true, newKind: null })}
          aria-expanded={!item.collapsed}
          // Имя с приставкой: голое «Силовая» совпадало бы с чипом вида ниже.
          aria-label={[t('Вид: {name}', { name: kindName }), summary].filter(Boolean).join(', ')}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left active:opacity-70"
        >
          <span className="user-tone size-2.5 shrink-0 rounded-full" style={{ ...toneVars(dotColor), background: 'var(--tone)' }} aria-hidden />
          <span className="truncate font-semibold">{kindName}</span>
          <GFaChevronDown
            size={ICON.inline}
            className={`shrink-0 text-lh-text-secondary transition-transform ${item.collapsed ? '' : 'rotate-180'}`}
          />
          {item.collapsed && summary && (
            <span className="ml-auto shrink-0 whitespace-nowrap text-sm tabular-nums text-lh-text-secondary">{summary}</span>
          )}
        </button>
        {/* «Убрать» — омоним: в словаре «Clear» (снять срок задачи), здесь
            убирается весь вид — английская ветка явная. */}
        {removable && (
          <button type="button" onClick={onRemove} className={`p-1.5 text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44}`} aria-label={getLang() === 'en' ? 'Remove' : 'Убрать'}>
            <GFaXmark size={ICON.action} />
          </button>
        )}
      </div>

      {!item.collapsed && (
        <div className="space-y-3 pb-3 pt-1">
          {/* Вид — единственный выбор: тап по выбранному ничего не меняет
              (pickType выходит сразу) и не щёлкает (PROTOCOL §6.4). */}
          <div className="flex flex-wrap gap-2">
            {WORKOUT_KINDS.map((k) => (
              <Chip key={k.value} active={item.type === k.value} hapticOff={item.type === k.value} onClick={() => pickType(k.value)}>
                {t(k.label)}
              </Chip>
            ))}
            {aliveDefs.map((d) => {
              const on = item.type === 'custom' && item.customLabel === d.label;
              return (
                <Chip key={d.id} active={on} hapticOff={on} onClick={() => pickType('custom', d.label, d.color)}>
                  {d.label}
                </Chip>
              );
            })}
            {/* Закрыли поле — передумали: набранное уходит вместе с ним, иначе
                скрытый текст держал бы «Сохранить» выключенной. */}
            <Chip active={item.newKind !== null} onClick={() => onChange({ newKind: item.newKind === null ? '' : null })}>
              + {t('Своё')}
            </Chip>
          </div>
          {item.newKind !== null && (
            <div className="flex gap-2">
              <Input
                value={item.newKind}
                onChange={(e: ChangeEvent<HTMLInputElement>) => onChange({ newKind: e.target.value })}
                onClear={() => onChange({ newKind: '' })}
                // «Своё» — новый вид, а не упражнение внутри вида: подписи не путать.
                placeholder={t('Название вида')}
                // Чип вида — в одну строку: длинное название уводило его за край шторки.
                maxLength={40}
              />
              <Button className="shrink-0" disabled={!item.newKind.trim()} onClick={() => void confirmCustom()}>
                {t('Добавить')}
              </Button>
            </div>
          )}
          {item.newKind !== null && aliveDefs.length > 0 && (
            <div data-testid="own-kinds">
              <p className="px-1 text-xs text-lh-text-secondary">{t('Свои виды')}</p>
              <ul className="divide-y divide-lh-border">
                {aliveDefs.map((d) => (
                  <li key={d.id} className="flex items-center gap-2 pl-1">
                    <span className="min-w-0 flex-1 wrap-anywhere">{d.label}</span>
                    <button
                      type="button"
                      onClick={() => void removeKind(d)}
                      aria-label={t('Убрать вид «{name}»', { name: d.label })}
                      className="flex size-11 shrink-0 items-center justify-center text-lh-text-secondary active:opacity-60"
                    >
                      <GFaTrashCan size={ICON.action} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex gap-3">
            <Field label={t('Минут')} className="flex-1">
              <Input
                inputMode="numeric"
                value={item.minutes}
                onChange={(e: ChangeEvent<HTMLInputElement>) => onChange({ minutes: decimal(e.target.value), minutesTouched: true })}
                onClear={() => onChange({ minutes: '', minutesTouched: true })}
                placeholder={t('по желанию')}
              />
            </Field>
            {hasDistance && (
              <Field label={t('Дистанция, км')} className="flex-1">
                <Input
                  inputMode="decimal"
                  value={item.distance}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => onChange({ distance: decimal(e.target.value) })}
                  onClear={() => onChange({ distance: '' })}
                  placeholder={t('по желанию')}
                />
              </Field>
            )}
          </div>
        </div>
      )}

      {item.exercises.map((ex, i) => {
        const invalid = checkNames && isNameless(ex);
        // Свёрнутая строка без названия (так приходила битая запись) — раскрыта:
        // иначе просьба вписать его не видна.
        return ex.open || invalid ? (
          <ExerciseEditor
            key={ex.key}
            ex={ex}
            invalid={invalid}
            first={i === 0}
            last={i === item.exercises.length - 1}
            onChange={(patch) => {
              if (patch.open === false) setRefocus(ex.key);
              setExercise(ex.key, { open: true, ...patch });
            }}
            onMove={(by) => moveExercise(ex.key, by)}
            onRemove={() => setRows(item.exercises.filter((e) => e.key !== ex.key))}
          />
        ) : (
          <ExerciseLine key={ex.key} ex={ex} focus={refocus === ex.key} onOpen={() => openExercise(ex.key)} />
        );
      })}

      {/* Под свёрнутым видом без упражнений — зазор: иначе невидимая зона
          «+ Упражнение» налезала на заголовок вида (так стоит новый шаблон). */}
      <div className={`flex ${item.exercises.length > 0 ? 'border-t border-lh-border pt-3' : item.collapsed ? 'pt-2' : ''}`}>
        <button
          type="button"
          // Подсказать нечего — сразу пустая строка, без шторки из одного пункта.
          onClick={() => (suggestions.length > 0 ? setPicking(true) : addExercise())}
          className={`flex items-center gap-1 rounded-full border border-dashed border-lh-border-strong px-3.5 py-1.5 text-sm font-medium text-lh-accent active:opacity-70 ${HIT_SLOP_44}`}
        >
          <GFaPlus size={ICON.inline} /> {t('Упражнение')}
        </button>
      </div>
      <Sheet open={picking} onClose={() => setPicking(false)} title={t('Добавить упражнение')}>
        <div className="divide-y divide-lh-border">
          <button
            type="button"
            onClick={() => addExercise()}
            className="flex min-h-11 w-full items-center gap-2 py-2.5 text-left font-medium text-lh-accent active:opacity-70"
          >
            <GFaPlus size={ICON.inline} /> {t('Новое упражнение')}
          </button>
          {suggestions.map((s) => (
            <button
              key={s.name}
              type="button"
              onClick={() => addExercise(s)}
              className="block min-h-11 w-full py-2.5 text-left leading-snug wrap-anywhere active:opacity-70"
            >
              {s.name}
            </button>
          ))}
        </div>
      </Sheet>
    </div>
  );
}

/** Упражнение строкой, как в программе: название целиком, справа «4 × 6–8»,
 *  ниже вес и отдых, ещё ниже пометка. Тап раскрывает для правки. */
function ExerciseLine({ ex, focus, onOpen }: { ex: ExerciseRow; focus: boolean; onOpen: () => void }) {
  // Число строкой собирает та же чистка, что и при сохранении: «8–6» в полях
  // читается как «6–8» уже здесь, а не после записи.
  const amount = formatAmount(cleanExercises([{ ...ex, name: ex.name || '·' }])[0], ' × ');
  const weight = ex.weight.trim();
  const rest = ex.rest.trim();
  const note = ex.note.trim();
  return (
    <button
      type="button"
      onClick={onOpen}
      // Строка — свёрнутый редактор: читалка слышит «свёрнуто».
      aria-expanded={false}
      autoFocus={focus}
      data-testid="exercise-row"
      className="block min-h-11 w-full border-t border-lh-border py-2.5 text-left active:opacity-70"
    >
      <span className="flex items-baseline gap-3">
        <span className="min-w-0 flex-1 font-medium leading-snug wrap-anywhere">{ex.name.trim() || t('Без названия')}</span>
        {amount && <span className="shrink-0 whitespace-nowrap tabular-nums">{amount}</span>}
      </span>
      {(weight || rest) && (
        <span className="mt-0.5 block text-sm leading-snug wrap-anywhere">
          {weight}
          {rest && <span className="text-lh-text-secondary">{`${weight ? ' · ' : ''}${t('отдых {rest}', { rest })}`}</span>}
        </span>
      )}
      {note && <span className="mt-0.5 block whitespace-pre-line text-sm leading-snug text-lh-text-secondary wrap-anywhere">{note}</span>}
    </button>
  );
}

/** Раскрытое упражнение: числа — с цифровой клавиатуры, диапазон — двумя
 *  полями (на цифровой клавиатуре iPhone нет тире), единицы — чипами, вес и
 *  отдых — словами человека («+10–15 кг», «90 сек»). */
function ExerciseEditor({
  ex,
  invalid,
  first,
  last,
  onChange,
  onMove,
  onRemove,
}: {
  ex: ExerciseRow;
  /** Сохранить не вышло: числа есть, а названия нет. */
  invalid: boolean;
  first: boolean;
  last: boolean;
  onChange: (patch: Partial<ExerciseRow>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const unit = UNIT_OPTIONS.find((u) => u.value === ex.unit) ?? UNIT_OPTIONS[0];
  // Сначала главное — название и «4 × 6–8». Единицы, вес, отдых и заметка —
  // по «Подробнее» (канва design/template-steps, А): все разом давали 17
  // контролов в одном упражнении. Заполненные раскрыты сразу, иначе их не найти.
  const [more, setMore] = useState(() => !!(ex.unit || ex.weight.trim() || ex.rest.trim() || ex.note.trim()));
  // Раскрыли готовую строку — фокус на сам редактор (не в поле: на iPhone оно
  // подняло бы клавиатуру поверх упражнения, которое собирались читать).
  // Новая пустая строка берёт фокус в поле названия сама (autoFocus ниже).
  const box = useRef<HTMLDivElement>(null);
  const named = useRef(ex.name !== '');
  useEffect(() => {
    if (named.current) box.current?.focus({ preventScroll: true });
  }, []);
  const id = useId();
  // «90» — секунды или минуты, таймер живой тренировки не гадает (restSec).
  const bareRest = /^\s*\d+([.,]\d+)?(\s*[-–—]\s*\d+([.,]\d+)?)?\s*$/.test(ex.rest);
  const caption = 'mb-1 block text-xs text-lh-text-secondary';
  const sign = 'flex h-11 items-center text-lh-text-secondary';
  const arrow =
    'flex size-11 shrink-0 items-center justify-center rounded-lh-btn border border-lh-border-strong text-lh-text-secondary active:scale-95 aria-disabled:opacity-40 aria-disabled:active:scale-100';
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label={ex.name.trim() || t('Упражнение')}
      className="my-2 space-y-3 rounded-lh-btn border border-lh-accent-border p-3 outline-none"
      data-testid="exercise-editor"
    >
      <div>
        <Input
          value={ex.name}
          onChange={(e: ChangeEvent<HTMLInputElement>) => onChange({ name: e.target.value })}
          placeholder={t('Упражнение')}
          aria-label={t('Название упражнения')}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-name` : undefined}
          className="aria-invalid:border-danger"
          maxLength={80}
          // Новая пустая строка — сразу с курсором: её открыли, чтобы писать.
          autoFocus={!ex.name}
        />
        {invalid && (
          <p id={`${id}-name`} className="mt-1.5 px-1 text-sm text-danger" role="alert">
            {t('Впишите название упражнения')}
          </p>
        )}
      </div>
      <div className="flex items-end gap-2">
        {/* Подпись — настоящий label: читалка и голосовое управление слышат
            то слово, что на экране («Секунды», а не «Повторов»). */}
        <label>
          <span className={caption}>{t('Подходы')}</span>
          <input inputMode="numeric" value={ex.sets} onChange={(e) => onChange({ sets: digits(e.target.value, 2) })} placeholder="—" className={NUM} />
        </label>
        <span className={sign} aria-hidden>
          ×
        </span>
        <label>
          <span className={caption}>{t(unit.field)}</span>
          <input inputMode="numeric" value={ex.reps} onChange={(e) => onChange({ reps: digits(e.target.value, 4) })} placeholder="—" className={NUM} />
        </label>
        <span className={sign} aria-hidden>
          –
        </span>
        <label>
          <span className={caption} aria-hidden>
            {t('до')}
          </span>
          {/* Одно «до» читалке ничего не говорит — имя полное: «Повторы, до». */}
          <input
            inputMode="numeric"
            value={ex.repsTo}
            onChange={(e) => onChange({ repsTo: digits(e.target.value, 4) })}
            placeholder="—"
            aria-label={`${t(unit.field)}, ${t('до')}`}
            className={NUM}
          />
        </label>
      </div>
      <button
        type="button"
        onClick={() => setMore((v) => !v)}
        aria-expanded={more}
        className="flex min-h-11 items-center gap-1.5 text-sm font-medium text-lh-text-secondary active:opacity-60"
      >
        {t('Подробнее')}
        {!more && <span className="font-normal">{t('вес, отдых, заметка')}</span>}
        <GFaChevronDown size={ICON.inline} className={`shrink-0 transition-transform ${more ? 'rotate-180' : ''}`} />
      </button>
      {more && (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('В чём считать')}>
            {UNIT_OPTIONS.map((u) => (
              <Chip key={u.chip} active={ex.unit === u.value} hapticOff={ex.unit === u.value} onClick={() => onChange({ unit: u.value })}>
                {t(u.chip)}
              </Chip>
            ))}
          </div>
          <div className="flex gap-2">
            <Field label={t('Вес')} className="min-w-0 flex-1">
              <Input value={ex.weight} onChange={(e: ChangeEvent<HTMLInputElement>) => onChange({ weight: e.target.value })} placeholder={t('+10 кг')} maxLength={40} />
            </Field>
            <Field label={t('Отдых')} className="min-w-0 flex-1">
              <Input
                value={ex.rest}
                onChange={(e: ChangeEvent<HTMLInputElement>) => onChange({ rest: e.target.value })}
                placeholder={t('2 мин')}
                aria-describedby={bareRest ? `${id}-rest` : undefined}
                maxLength={24}
              />
            </Field>
          </div>
          {bareRest && (
            <p id={`${id}-rest`} className="-mt-1.5 px-1 text-xs leading-snug text-lh-text-secondary">
              {t('Добавьте „сек“ или „мин“, тогда включится таймер отдыха.')}
            </p>
          )}
          <Field label={t('Заметка')}>
            <AutoGrowTextarea
              value={ex.note}
              onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange({ note: e.target.value })}
              placeholder={t('Техника, разминочный подход…')}
              maxLength={600}
            />
          </Field>
        </>
      )}
      <div className="flex items-center gap-2">
        {/* У края — aria-disabled, а не disabled: выключенная кнопка теряла бы
            фокус (он уходил на body), и стрелки с клавиатуры обрывались.
            Одно упражнение двигать некуда — стрелок нет вовсе. */}
        {!(first && last) && (
          <>
            <button type="button" onClick={() => !first && onMove(-1)} aria-disabled={first} aria-label={t('Поднять упражнение')} className={arrow}>
              <GFaChevronDown size={ICON.inline} className="rotate-180" />
            </button>
            <button type="button" onClick={() => !last && onMove(1)} aria-disabled={last} aria-label={t('Опустить упражнение')} className={arrow}>
              <GFaChevronDown size={ICON.inline} />
            </button>
          </>
        )}
        {/* «Убрать» — омоним, как у вида: английская ветка явная. */}
        <button type="button" onClick={onRemove} aria-label={t('Убрать упражнение')} className="min-h-11 px-2 text-sm font-medium text-lh-text-secondary active:opacity-60">
          {getLang() === 'en' ? 'Remove' : 'Убрать'}
        </button>
        {/* Без названия строка не упражнение: свернуть её нельзя, только убрать. */}
        <Button className="ml-auto" disabled={!ex.name.trim()} onClick={() => onChange({ open: false })}>
          {t('Готово')}
        </Button>
      </div>
    </div>
  );
}
