import { useRef, useState, useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useNavigate } from 'react-router';
import { GFaCheck, GFaChevronRight, GFaFileLines } from '../../components/ui/glyphs';
import { Screen } from '../../components/layout/Screen';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Input';
import { Haptic } from '../../components/ui/Haptic';
import { Sheet } from '../../components/ui/Sheet';
import { hashPin } from '../../lib/crypto';
import { isUnlocked, lockCycleSection, subscribeLock } from './lockState';
import { CycleLock } from './CycleLock';
import { LEVELS } from './levels';
import { db } from '../../db/db';
import type { CycleSettings, SymptomDef } from '../../db/cycleTypes';
import {
  DEFAULT_CYCLE_SETTINGS,
  putDay,
  renameSymptom,
  setSymptomEnabled,
  updateCycleSettings,
  wipeCycleData,
} from '../../lib/cycle/cycleRepo';
import { findSymptom, SYMPTOM_LABEL_MAX } from '../../lib/cycle/symptoms';
import { parseCycleCsv, type ImportReport } from '../../lib/cycle/importCsv';
import { formatRu } from '../../lib/dates';
import { AUTO_TASK_TEMPLATES, MAX_ACTIVE_AUTO_TASKS } from '../../lib/cycle/autoTasks';
import { ICON } from '../../components/ui/icons';
import { t } from '../../lib/i18n';
import { confirmAction } from '../../components/ui/confirmStore';

/** Переключатель строкой. Своя реализация вместо нативного checkbox: нужен
 *  крупный тач-таргет на всю строку и подпись под заголовком, а нативный
 *  input этого не даёт без обёрток, которые всё равно пришлось бы писать. */
function ToggleRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group flex w-full items-start gap-3 py-3.5 text-left"
    >
      {/* Пол ширины подписи: без него длинный заголовок ужимает саму галочку. */}
      <span className="min-w-0 flex-1">
        <span className="block font-medium group-disabled:opacity-40">{label}</span>
        {/* Подпись не гаснет: у выключенной строки она и есть причина. */}
        {hint && <span className="mt-0.5 block text-sm leading-snug text-lh-text-secondary">{hint}</span>}
      </span>
      <span
        aria-hidden
        className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-[6px] border transition-colors group-disabled:opacity-40 ${
          checked ? 'border-lh-accent bg-lh-accent text-lh-bg' : 'border-lh-text-secondary bg-lh-surface-2'
        }`}
      >
        {checked && <GFaCheck size={ICON.inline} />}
      </span>
      {/* Щёлкает, как общий Switch (PROTOCOL §6.4); у выключенной строки тап
          ничего не меняет — накладки нет. */}
      {!disabled && <Haptic />}
    </button>
  );
}

/** Код доступа к разделу. Отдельным блоком, потому что это единственное место
 *  в приложении, где что-то закрывается кодом, и правила тут свои. */
function PinSection({ settings }: { settings: CycleSettings }) {
  const [pin, setPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const has = settings.lock === 'pin' && settings.pin !== undefined;

  async function save() {
    if (pin.length < 4 || pin !== repeat || busy) return;
    setBusy(true);
    try {
      await updateCycleSettings({ lock: 'pin', pin: await hashPin(pin) });
      setPin('');
      setRepeat('');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!(await confirmAction({ title: t('Убрать код? Раздел будет открываться без него.'), confirmLabel: t('Убрать код'), danger: false }))) return;
    await updateCycleSettings({ lock: 'none', pin: undefined });
    lockCycleSection();
  }

  return (
    <section>
      <h2 className="mb-1.5 px-1 lh-section">{t('Код доступа')}</h2>
      <div className="card space-y-3 p-4">
        {has ? (
          <>
            <p className="text-sm text-lh-text-secondary">
              {t('Раздел закрыт кодом. Он спрашивается при каждом открытии приложения.')}
            </p>
            <Button variant="secondary" className="w-full" onClick={() => void remove()}>
              {t('Убрать код')}
            </Button>
          </>
        ) : (
          <>
            {/* Столбик, а не два поля в ряд: на 320px пара полей по 4-8 цифр
                ужимается до нечитаемого, а поля кода набирают вслепую. */}
            <Field label={t('Код (4–8 цифр)')}>
              <Input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
              />
            </Field>
            <Field label={t('Ещё раз')}>
              <Input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                value={repeat}
                onChange={(e) => setRepeat(e.target.value.replace(/\D/g, '').slice(0, 8))}
              />
            </Field>
            {repeat.length > 0 && pin !== repeat && (
              <p className="text-sm text-danger">{t('Коды не совпадают')}</p>
            )}
            <Button
              className="w-full"
              disabled={pin.length < 4 || pin !== repeat || busy}
              onClick={() => void save()}
            >
              {t('Установить код')}
            </Button>
          </>
        )}
        {/* Прямо о границах защиты. Обещать больше, чем код даёт, — хуже, чем
            не иметь кода: человек станет полагаться на то, чего нет. До 1.70.0
            здесь стояло «обойти сможет только тот, кто разбирается в
            устройстве телефона», а «Копии → Сохранить в файл» отдавала записи
            за два тапа без кода (ST4 аудита 1.64.0). */}
        <p className="text-xs leading-snug text-lh-text-secondary">
          {t(
            'Код закрывает раздел от посторонних глаз и спрашивается перед сохранением копии в файл. Но записи он не шифрует: в сохранённом файле они открытым текстом, а тот, кто умеет открыть хранилище браузера, прочитает их и на телефоне в обход кода. Шифровать данные кодом мы не стали сознательно — забытый код означал бы потерю всей истории, а восстановить её неоткуда. Сам код нигде не хранится, сверяется только его отпечаток.',
          )}
        </p>
      </div>
    </section>
  );
}

/** Перенос истории из другого приложения.
 *
 *  Разбор терпим к формату и НЕ подогнан под конкретный трекер: точных схем
 *  выгрузки у меня нет, а «парсер Flo», написанный по догадкам об именах
 *  колонок, не заработал бы ни с одним настоящим файлом. Колонки определяются
 *  по смыслу, а результат показывается до записи — человек видит, что именно
 *  распозналось, и решает сам. */
function ImportSection() {
  const [report, setReport] = useState<ImportReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  async function pick(file: File) {
    setDone(0);
    setReport(parseCycleCsv(await file.text()));
  }

  async function apply() {
    if (!report || busy) return;
    setBusy(true);
    try {
      for (const d of report.days) {
        // Через putDay, а не прямой записью: он же держит в синхроне
        // денормализованные ключи и пересчитывает циклы.
        await putDay(d.date, { bleeding: d.bleeding });
      }
      setDone(report.days.length);
      setReport(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2 className="mb-1.5 px-1 lh-section">
        {t('Перенос из другого приложения')}
      </h2>
      <div className="card p-4">
        <p className="mb-3 text-sm leading-snug text-lh-text-secondary">
          {t(
            'Выгрузите историю из прежнего трекера в CSV и выберите файл здесь. Нужны колонки с датой и отметкой выделений — как они называются, приложение разберётся само.',
          )}
        </p>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv,text/plain"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void pick(f);
            e.target.value = ''; // тот же файл можно выбрать повторно
          }}
        />
        <Button variant="secondary" className="w-full" onClick={() => fileRef.current?.click()}>
          {t('Выбрать файл')}
        </Button>

        {done > 0 && (
          <p className="mt-3 text-sm text-success">
            {t('Перенесено дней: {n}. Прогноз пересчитан.', { n: done })}
          </p>
        )}

        {report && (
          <div className="mt-4 space-y-2 text-sm leading-snug">
            {report.days.length === 0 ? (
              <p className="text-danger">
                {!report.dateColumn
                  ? t('Не нашлась колонка с датой. Проверьте, что выгрузка сохранена в CSV.')
                  : report.skippedNoDate === report.rows
                    ? t('Даты в файле не прочитались. Нужен вид «2026-12-25» или «25.12.2026».')
                  : report.skippedFuture > 0
                    ? t('Переносить нечего: отмеченные дни ещё не наступили.')
                    : t(
                        'Даты нашлись, а отметок выделений — нет. Проверьте, что в файле есть колонка с ними.',
                      )}
              </p>
            ) : (
              <>
                <p>
                  {t('Распознано дней:')} <span className="font-semibold">{report.days.length}</span>
                  {report.from && report.to && (
                    <> — {t('с {from} по {to}', { from: formatRu(report.from), to: formatRu(report.to) })}</>
                  )}
                </p>
                {/* Показываем, ЧТО именно взято за дату и за выделения: человек
                    должен убедиться, что разобрано то, что он думает, а не
                    соседняя колонка. */}
                <p className="text-lh-text-secondary">
                  {t('Колонка с датой: «{col}»', { col: report.dateColumn ?? '' })}
                  {report.flowColumn
                    ? t(', выделения: «{col}»', { col: report.flowColumn })
                    : t(', выделения — по содержимому строк')}
                </p>
                {/* Разбивка по уровням — чтобы неверно прочитанное «No flow» было
                    видно до записи: отменить перенос нельзя. */}
                <p className="text-lh-text-secondary">
                  {LEVELS.map((l) => ({ ...l, n: report.days.filter((d) => d.bleeding === l.value).length }))
                    .filter((l) => l.n > 0)
                    .map((l) => `${t(l.label)}: ${l.n}`)
                    .join(', ')}
                </p>
                {report.skippedNoDate + report.skippedNoFlow + report.skippedFuture > 0 && (
                  <p className="text-warning">
                    {t('Пропущено строк: {n}', { n: report.skippedNoDate + report.skippedNoFlow + report.skippedFuture })}
                    {report.skippedNoDate > 0 && t(' (без даты: {n})', { n: report.skippedNoDate })}
                    {report.skippedNoFlow > 0 && t(' (без отметки: {n})', { n: report.skippedNoFlow })}
                    {report.skippedFuture > 0 && t(' (ещё не наступили: {n})', { n: report.skippedFuture })}
                  </p>
                )}
                <p className="text-lh-text-secondary">
                  {t(
                    'Записи за те же дни будут заменены. Отменить перенос нельзя — если история уже есть, сделайте резервную копию заранее.',
                  )}
                </p>
                <Button className="w-full" disabled={busy} onClick={() => void apply()}>
                  {busy ? t('Переносим…') : t('Перенести {n}', { n: report.days.length })}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** Свои симптомы: исправить название или убрать из отметок дня. Добавляют их
 *  там, где отмечают, поэтому пустого раздела с одной кнопкой здесь нет. */
function OwnSymptomsSection() {
  const defs = useLiveQuery(() => db.cycleSymptoms.toArray(), []) ?? [];
  const [picked, setPicked] = useState<SymptomDef | null>(null);
  const own = defs.filter((s) => !s.builtIn && s.enabled).sort((a, b) => a.order - b.order);
  if (own.length === 0) return null;

  return (
    <section>
      <h2 className="mb-1.5 px-1 lh-section">{t('Свои симптомы')}</h2>
      <div className="card divide-y divide-lh-border">
        {own.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => setPicked(s)}
            className="block min-h-12 w-full px-4 py-2.5 text-left font-medium wrap-anywhere active:opacity-70"
          >
            {s.label}
          </button>
        ))}
      </div>
      {picked && <SymptomSheet symptom={picked} defs={defs} onClose={() => setPicked(null)} />}
    </section>
  );
}

function SymptomSheet({
  symptom,
  defs,
  onClose,
}: {
  symptom: SymptomDef;
  defs: SymptomDef[];
  onClose: () => void;
}) {
  const [label, setLabel] = useState(symptom.label);
  const same = findSymptom(defs, label);
  const taken = same !== undefined && same.key !== symptom.key;

  async function save() {
    await renameSymptom(symptom.key, label);
    onClose();
  }

  async function hide() {
    const ok = await confirmAction({
      title: t('Убрать «{name}» из отметок дня?', { name: symptom.label }),
      message: t('Прошлые отметки останутся — и в днях, и в «Отчёте для врача». Чтобы вернуть, добавьте симптом с тем же названием'),
      confirmLabel: t('Убрать симптом'),
    });
    if (!ok) return;
    await setSymptomEnabled(symptom.key, false);
    onClose();
  }

  return (
    <Sheet open onClose={onClose} title={t('Изменить симптом')}>
      <form
        className="space-y-4 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div>
          <Field label={t('Название')}>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={SYMPTOM_LABEL_MAX} />
          </Field>
          {/* Место под строкой занято всегда: кнопка не прыгает, пока печатают. */}
          <p className="mt-1.5 min-h-6 px-1 text-sm text-danger" role="status">
            {taken &&
              (same.enabled
                ? t('Такой симптом уже есть')
                : t('Такой симптом убран раньше. Вернуть — в отметках дня, «+ Свой симптом»'))}
          </p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="danger" onClick={() => void hide()}>
            {t('Убрать симптом')}
          </Button>
          <Button type="submit" className="flex-1" disabled={!label.trim() || taken}>
            {t('Сохранить')}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

export function CycleSettingsPage() {
  const navigate = useNavigate();
  const row = useLiveQuery(() => db.cycleSettings.get('app'), []);
  const s: CycleSettings = row ?? { ...DEFAULT_CYCLE_SETTINGS, updatedAt: '' };
  // Тот же замок, что у остальных экранов раздела: настройки открывались по
  // прямому адресу в обход кода, и «Убрать код» снимал замок без ввода кода.
  const open = useSyncExternalStore(subscribeLock, isUnlocked, () => false);
  const locked = s.lock === 'pin' && s.pin !== undefined && !open;

  const setIntegration = (key: keyof CycleSettings['integrations'], value: boolean) =>
    void updateCycleSettings({ integrations: { ...s.integrations, [key]: value } });

  async function wipe() {
    const ok = await confirmAction({
      title: t('Стереть все записи раздела?'),
      message: t(
        'Уйдут отметки дней, симптомы, заметки, записи «Что сейчас», настройки и код доступа. Задачи раздела, которые вы не меняли, — в «Корзину», остальные останутся в списке. Вернуть записи можно будет только из резервной копии. В уже сохранённых копиях они останутся: облачную замените в «Резервных копиях», файлы удалите сами.',
      ),
      confirmLabel: t('Стереть'),
    });
    if (!ok) return;
    await wipeCycleData();
    navigate('/more/cycle', { replace: true });
  }

  if (locked) {
    return (
      <Screen title={t('Настройки раздела')} backTo="/more/cycle">
        <CycleLock settings={s} onUnlock={() => undefined} />
      </Screen>
    );
  }

  return (
    <Screen title={t('Настройки раздела')} backTo="/more/cycle">
      <div className="space-y-5">
        <section>
          <h2 className="mb-1.5 px-1 lh-section">{t('Прогноз')}</h2>
          <div className="card divide-y divide-lh-border px-4">
            <ToggleRow
              label={t('Показывать прогноз')}
              hint={t('Когда выключено, раздел ведёт только календарь — без оценок и диапазонов.')}
              checked={s.predictionsEnabled}
              onChange={(v) => void updateCycleSettings({ predictionsEnabled: v })}
            />
            <ToggleRow
              label={t('Фертильные дни')}
              hint={t(
                s.predictionsEnabled
                  ? 'Оценка окна зачатия по датам. Она приблизительная и для предохранения не подходит, а на гормональной контрацепции, при беременности и после родов неверна.'
                  : 'Считаются по прогнозу: сначала включите «Показывать прогноз».',
              )}
              checked={s.predictionsEnabled && s.fertilityDisplay !== 'off'}
              disabled={!s.predictionsEnabled}
              onChange={(v) =>
                void updateCycleSettings({ fertilityDisplay: v ? 'probability_map' : 'off' })
              }
            />
          </div>
        </section>

        <section>
          <h2 className="mb-1.5 px-1 lh-section">{t('Связь с приложением')}</h2>
          <div className="card divide-y divide-lh-border px-4">
            <ToggleRow
              label={t('Задачи по циклу')}
              hint={t(
                'Приложение само поставит «{title}» перед ожидаемой менструацией и напомнит о плановом визите к врачу. Не больше {n} задач одновременно.',
                { title: t(AUTO_TASK_TEMPLATES.supplies.title), n: MAX_ACTIVE_AUTO_TASKS },
              )}
              checked={s.integrations.autoTasks}
              onChange={(v) => setIntegration('autoTasks', v)}
            />
            <ToggleRow
              label={t('Строка на экране «Сегодня»')}
              hint={t('День цикла и, если включён прогноз, ожидаемые даты.')}
              checked={s.integrations.todayCard}
              onChange={(v) => setIntegration('todayCard', v)}
            />
            <ToggleRow
              label={t('Отметки в календаре')}
              hint={t('Отмеченные дни менструации в общем календаре приложения. Прогноза там нет.')}
              checked={s.integrations.calendarMarks}
              onChange={(v) => setIntegration('calendarMarks', v)}
            />
            {/* Числа видны только внутри раздела, за его кодом: «Энергия»,
                «Статистика» и отчёт о цикле не знают (privacy.test.ts). */}
            <ToggleRow
              label={t('Силы по дням цикла')}
              hint={t(
                'Средняя отметка сил в дни менструации, перед ней и в остальные дни. Только ваши числа, без выводов и советов.',
              )}
              checked={s.integrations.energyCorrelation}
              onChange={(v) => setIntegration('energyCorrelation', v)}
            />
            <ToggleRow
              label={t('Привычки по дням цикла')}
              hint={t(
                'Доля выполненных привычек в дни менструации, перед ней и в остальные дни. Только ваши числа, без выводов и советов.',
              )}
              checked={s.integrations.habitsCorrelation}
              onChange={(v) => setIntegration('habitsCorrelation', v)}
            />
          </div>
          {/* Прямая оговорка про то, чего раздел делать не будет. Стоит рядом с
              переключателями, а не в справке: именно здесь человек решает,
              сколько приложению позволено. */}
          <p className="mt-2 px-1 text-xs leading-snug text-lh-text-secondary">
            {t(
              'Приложение не будет подстраивать за вас план дня, тренировки или задачи под фазу цикла. Влияние фазы на работоспособность в исследованиях оказалось незначительным, а советы вроде «сегодня не берись за сложное» вредят больше, чем помогают.',
            )}
          </p>
        </section>

        <section>
          <h2 className="mb-1.5 px-1 lh-section">{t('Формулировки')}</h2>
          <div className="card divide-y divide-lh-border px-4">
            <ToggleRow
              label={t('Нейтральные названия')}
              hint={t(
                'Задачи и уведомления называются обтекаемо: «{title}» вместо «{direct}». Список задач видно с чужого плеча чаще, чем сам раздел.',
                {
                  title: t(AUTO_TASK_TEMPLATES.supplies.title),
                  direct: t(AUTO_TASK_TEMPLATES.supplies.directTitle),
                },
              )}
              checked={s.neutralNotificationText}
              onChange={(v) => void updateCycleSettings({ neutralNotificationText: v })}
            />
          </div>
        </section>

        <OwnSymptomsSection />

        <PinSection settings={s} />

        <section>
          <h2 className="mb-1.5 px-1 lh-section">{t('Врач')}</h2>
          <div className="card">
            <Link to="/more/cycle/report" className="flex items-center gap-3 p-4">
              <GFaFileLines size={ICON.action} className="shrink-0 text-lh-text-secondary" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{t('Отчёт для врача')}</span>
                <span className="mt-0.5 block text-sm leading-snug text-lh-text-secondary">
                  {t('Сводка по циклам за период — для показа или печати на приёме.')}
                </span>
              </span>
              <GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
            </Link>
          </div>
        </section>

        <section>
          <h2 className="mb-1.5 px-1 lh-section">{t('Данные')}</h2>
          <div className="card divide-y divide-lh-border px-4">
            <ToggleRow
              label={t('Синхронизация между устройствами')}
              hint={t(
                'Пока недоступна: записи раздела не передаются между устройствами. В облачную копию они попадают зашифрованными, если включено «Включать в резервную копию».',
              )}
              checked={s.syncEnabled}
              onChange={() => undefined}
              disabled
            />
            <ToggleRow
              label={t('Включать в резервную копию')}
              hint={t(
                'Раздел не синхронизируется, поэтому копия — единственное, что спасёт историю при потере телефона. Если выключить, записи в копию не попадут и восстановить их будет неоткуда.',
              )}
              checked={s.includeInGeneralBackup}
              onChange={(v) => void updateCycleSettings({ includeInGeneralBackup: v })}
            />
          </div>
          <Button variant="danger" className="mt-3 w-full" onClick={() => void wipe()}>
            {t('Стереть раздел')}
          </Button>
        </section>

        <ImportSection />
      </div>
    </Screen>
  );
}
