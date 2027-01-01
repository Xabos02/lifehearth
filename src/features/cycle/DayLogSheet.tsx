import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { GFaTrashCan } from '../../components/ui/glyphs';
import { Sheet } from '../../components/ui/Sheet';
import { Button } from '../../components/ui/Button';
import { Haptic } from '../../components/ui/Haptic';
import { Field, Input, Textarea } from '../../components/ui/Input';
import { db } from '../../db/db';
import type { BleedingLevel, Severity, SymptomEntry } from '../../db/cycleTypes';
import { addCustomSymptom, deleteDay, putDay } from '../../lib/cycle/cycleRepo';
import { findSymptom, SYMPTOM_GROUP_LABELS, SYMPTOM_LABEL_MAX, symptomLabel } from '../../lib/cycle/symptoms';
import { formatRu } from '../../lib/dates';
import { LEVELS } from './levels';
import { t } from '../../lib/i18n';
import { ICON } from '../../components/ui/icons';
import { chooseAction, confirmAction } from '../../components/ui/confirmStore';
import { startsCycleEarly } from '../../lib/cycle/predict';

const SEVERITY_LABELS: Record<Severity, string> = { 1: 'слабо', 2: 'средне', 3: 'сильно' };

/** Заголовок + набор кнопок. Не Field: тот оборачивает содержимое в <label>,
 *  и скринридер читает всю группу как одну кнопку с подписью из всех вариантов
 *  подряд. role="group" с aria-labelledby даёт правильную структуру. */
function Group({ label, children }: { label: string; children: React.ReactNode }) {
  const id = 'grp-' + label.replace(/\s+/g, '-').toLowerCase();
  return (
    <div role="group" aria-labelledby={id}>
      <span id={id} className="mb-1.5 block text-sm font-medium text-lh-text-secondary">
        {label}
      </span>
      {children}
    </div>
  );
}

interface Props {
  open: boolean;
  date: string | null;
  onClose: () => void;
}

export function DayLogSheet({ open, date, onClose }: Props) {
  // Форма монтируется заново на каждое открытие: состояние инициализируется
  // из props, поэтому сброс через эффект не нужен.
  if (!open || date === null) return null;
  return <DayLogForm key={date} date={date} onClose={onClose} />;
}

function DayLogForm({ date, onClose }: { date: string; onClose: () => void }) {
  const existing = useLiveQuery(() => db.cycleDays.get(date), [date]);
  const symptomDefs = useLiveQuery(() => db.cycleSymptoms.toArray(), []);

  const [bleeding, setBleeding] = useState<BleedingLevel | undefined>(undefined);
  const [symptoms, setSymptoms] = useState<SymptomEntry[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Название своего симптома; null — поле свёрнуто в кнопку. */
  const [ownLabel, setOwnLabel] = useState<string | null>(null);

  // Пока Dexie не ответил, показываем то, что уже есть в форме; после ответа —
  // сохранённое, если человек ещё ничего не менял. undefined у bleeding значит
  // «не трогали», а не «не было»: эти состояния в модели различаются.
  const currentBleeding = bleeding ?? existing?.bleeding;
  const currentSymptoms = symptoms ?? existing?.symptoms ?? [];
  const currentNote = note ?? existing?.note ?? '';

  // Убранный симптом виден в том дне, где он отмечен: иначе старую отметку не
  // увидеть и не снять, хотя в отчёт для врача она идёт.
  const visible = (symptomDefs ?? [])
    .filter((s) => s.enabled || existing?.symptomKeys?.includes(s.key))
    .sort((a, b) => a.order - b.order);
  // «Свои» — всегда: в этой группе стоит кнопка, которой заводят первый.
  const groups = [...new Set([...visible.map((s) => s.group), 'custom' as const])];

  const entryFor = (key: string): SymptomEntry | undefined =>
    currentSymptoms.find((s) => s.key === key);

  function toggleSymptom(key: string, scale: 'presence' | 'severity') {
    const next = [...currentSymptoms];
    const i = next.findIndex((s) => s.key === key);
    if (i >= 0) {
      const cur = next[i];
      // Для шкалы со степенью повторный тап повышает её, а с третьего — снимает:
      // так один и тот же жест и ставит, и уточняет, и убирает.
      if (scale === 'severity' && (cur.severity ?? 1) < 3) {
        next[i] = { ...cur, severity: ((cur.severity ?? 1) + 1) as Severity };
      } else {
        next.splice(i, 1);
      }
    } else {
      next.push(scale === 'severity' ? { key, severity: 1 } : { key });
    }
    setSymptoms(next);
  }

  /** Заводит набранный симптом и сразу отмечает его в этом дне. */
  async function addOwn(): Promise<SymptomEntry[]> {
    if (!ownLabel?.trim()) return currentSymptoms;
    const { key, scale } = await addCustomSymptom(ownLabel);
    const mark = (list: SymptomEntry[]) =>
      list.some((s) => s.key === key) ? list : [...list, scale === 'severity' ? { key, severity: 1 as const } : { key }];
    setSymptoms((prev) => mark(prev ?? currentSymptoms));
    setOwnLabel(null);
    return mark(currentSymptoms);
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      // «Скудно» задолго до срока — чаще выделения в середине цикла, чем ранняя
      // менструация. Молча оно начинало новый цикл и сбивало счёт дней и
      // прогноз. Спрашиваем, только когда уровень выбран сейчас: у дня с
      // заметкой, дописанной позже, ответ уже есть.
      let level = currentBleeding;
      if (
        bleeding === 'light' &&
        startsCycleEarly(
          {
            days: await db.cycleDays.toArray(),
            overrides: await db.cycleOverrides.toArray(),
            episodes: await db.cycleEpisodes.toArray(),
          },
          date,
        )
      ) {
        const started = await chooseAction({
          title: t('Это начало менструации?'),
          message: t('Если да, с этого дня пойдёт новый цикл. Если нет, день запишется как «Мазня», и счёт не собьётся.'),
          confirmLabel: t('Да, началась'),
          cancelLabel: t('Нет, мазня'),
          danger: false,
        });
        if (started === null) return;
        if (!started) level = 'spotting';
      }
      // Набрали название и нажали сразу «Сохранить» — симптом тоже записан.
      const withOwn = await addOwn();
      await putDay(date, {
        ...(level !== undefined ? { bleeding: level } : {}),
        symptoms: withOwn,
        note: currentNote.trim() || undefined,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function clear() {
    if (!(await confirmAction(t('Удалить все отметки за {date}?', { date: formatRu(date) })))) return;
    await deleteDay(date);
    onClose();
  }

  return (
    <Sheet
      open
      dirty={bleeding !== undefined || symptoms !== null || note !== null || Boolean(ownLabel?.trim())}
      onClose={onClose}
      title={formatRu(date, 'd MMMM')}
    >
      <div className="flex flex-col gap-5 pb-2">
        <Group label={t('Кровотечение')}>
          {/* Число колонок растёт с шириной. На 320px даже три колонки режут
              подпись: под текст остаётся 79px, а «Умеренно» требует 88.
              Две колонки дают 139px — с запасом. Пять в ряд — только от 420px,
              где на кнопку приходится больше 44px тач-таргета. */}
          <div className="grid grid-cols-2 gap-2 min-[360px]:grid-cols-3 min-[420px]:grid-cols-5">
            {LEVELS.map((l) => {
              const active = currentBleeding === l.value;
              return (
                <button
                  key={l.value}
                  type="button"
                  onClick={() => setBleeding(l.value)}
                  aria-pressed={active}
                  className={`flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-xl border px-1 py-2 text-2xs transition-colors ${
                    active
                      ? 'border-cycle-period bg-cycle-period-dim font-semibold text-cycle-period'
                      : 'border-lh-border bg-lh-surface-2 text-lh-text-secondary'
                  }`}
                >
                  <span aria-hidden className="flex h-1.5 items-center gap-0.5">
                    {l.value === 'spotting' ? (
                      <span className="size-1.5 rounded-full border border-current" />
                    ) : (
                      Array.from({ length: l.dots }, (_, k) => (
                        <span key={k} className="size-1.5 rounded-full bg-current" />
                      ))
                    )}
                  </span>
                  <span className="max-w-full truncate">{t(l.label)}</span>
                  {/* Выбор щёлкает (PROTOCOL §6.4); повторный тап ничего не меняет. */}
                  <Haptic off={active} />
                </button>
              );
            })}
          </div>
        </Group>

        {groups.map((g) => (
          <Group key={g} label={t(SYMPTOM_GROUP_LABELS[g])}>
            <div className="flex flex-wrap gap-2">
              {visible
                .filter((s) => s.group === g)
                .map((s) => {
                  const e = entryFor(s.key);
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => toggleSymptom(s.key, s.scale)}
                      aria-pressed={Boolean(e)}
                      className={`min-h-11 max-w-full rounded-xl border px-3 py-2 text-sm wrap-anywhere transition-colors ${
                        e
                          ? 'border-lh-accent bg-lh-accent-dim font-medium text-lh-accent'
                          : 'border-lh-border bg-lh-surface-2 text-lh-text-secondary'
                      }`}
                    >
                      {symptomLabel(s)}
                      {e?.severity !== undefined && (
                        // Без opacity: золото на своей подложке подобрано ровно
                        // под 4.5, и /80 опускало «слабо» до 3.2 (тёмная — 3.98).
                        // Подпись тише за счёт кегля.
                        <span className="ml-1.5 text-xs">
                          {t(SEVERITY_LABELS[e.severity])}
                        </span>
                      )}
                      {/* Каждый тап меняет отметку (степень, снятие) — щёлкает, §6.4. */}
                      <Haptic />
                    </button>
                  );
                })}
              {g === 'custom' && ownLabel === null && (
                <button
                  type="button"
                  onClick={() => setOwnLabel('')}
                  className="min-h-11 rounded-xl border border-dashed border-lh-border-strong px-3 py-2 text-sm text-lh-text-secondary active:opacity-60"
                >
                  {t('+ Свой симптом')}
                </button>
              )}
            </div>
            {g === 'custom' && ownLabel !== null && (
              <form
                className="mt-2 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void addOwn();
                }}
              >
                <Input
                  autoFocus
                  value={ownLabel}
                  onChange={(e) => setOwnLabel(e.target.value)}
                  aria-label={t('Название симптома')}
                  placeholder={t('Например, озноб')}
                  maxLength={SYMPTOM_LABEL_MAX}
                  className="min-w-0 flex-1"
                />
                <Button type="submit" variant="secondary" disabled={!ownLabel.trim()}>
                  {t('Добавить')}
                </Button>
              </form>
            )}
            {/* Встроенный отметится в своей группе выше, за краем экрана: без
                строки «Добавить» выглядело бы как потерянное название. */}
            {g === 'custom' && ownLabel && findSymptom(symptomDefs ?? [], ownLabel)?.enabled && (
              <p className="mt-1.5 px-1 text-sm text-lh-text-secondary" role="status">
                {t('Такой симптом уже есть в списке выше')}
              </p>
            )}
          </Group>
        ))}

        <Field label={t('Заметка')}>
          <Textarea
            value={currentNote}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('Что стоит запомнить об этом дне')}
            className="min-h-20"
          />
        </Field>

        <div className="flex flex-col gap-2 min-[400px]:flex-row">
          <Button onClick={() => void save()} disabled={saving} className="min-[400px]:flex-1">
            {t('Сохранить')}
          </Button>
          {existing && (
            <Button variant="ghost" onClick={() => void clear()} className="border-danger! text-danger!">
              <GFaTrashCan size={ICON.inline} /> {t('Очистить день')}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
