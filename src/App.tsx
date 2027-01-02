import { Component, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { LucideProvider } from 'lucide-react';
import { db } from './db/db';
import { t } from './lib/i18n';
import { cycleAllowed } from './lib/sections';
import { enterScreen, type NavState } from './lib/ui/motion';
import { ICON, STROKE } from './components/ui/icons';
import { GFaArrowRotateRight, GFaTriangleExclamation } from './components/ui/glyphs';
import { InstallBanner } from './components/layout/InstallBanner';
import { ReloadPrompt } from './components/layout/ReloadPrompt';
import { SyncRunner } from './components/SyncRunner';
import { BackupRunner } from './components/BackupRunner';
import { PhotoMigrationRunner } from './components/PhotoMigrationRunner';
import { FamilyRunner } from './components/FamilyRunner';
import { CallRunner } from './components/CallRunner';
import { SwNavBridge } from './components/SwNavBridge';
import { TabBar } from './components/layout/TabBar';
import { ToastProvider } from './components/ui/Toast';
import { ConfirmHost } from './components/ui/ConfirmHost';
import { useSettings } from './hooks/useSettings';
import { TodayPage } from './features/today/TodayPage';
import { TasksPage } from './features/tasks/TasksPage';
import { GoalsPage } from './features/goals/GoalsPage';
import { GoalDetailPage } from './features/goals/GoalDetailPage';
import { HomePage } from './features/home/HomePage';
import { ProfilePage } from './features/home/ProfilePage';
import { NotesPage } from './features/notes/NotesPage';
import { NoteEditorPage } from './features/notes/NoteEditorPage';
import { LearningPage } from './features/learning/LearningPage';
import { LearningItemPage } from './features/learning/LearningItemPage';
import { FinancePage } from './features/finance/FinancePage';
import { EnergyPage } from './features/energy/EnergyPage';
import { HealthPage } from './features/health/HealthPage';
import { HabitsPage } from './features/habits/HabitsPage';
import { PlacesPage } from './features/places/PlacesPage';
import { SearchPage } from './features/search/SearchPage';
import { SharePage } from './features/share/SharePage';
import { StatsPage } from './features/stats/StatsPage';
import { WeekPage } from './features/stats/WeekPage';
import { NotFoundPage } from './features/NotFoundPage';
import { CalendarPage } from './features/calendar/CalendarPage';
import { CyclePage } from './features/cycle/CyclePage';
import { CycleSettingsPage } from './features/cycle/CycleSettingsPage';
import { CycleYearPage } from './features/cycle/CycleYearPage';
import { CycleReportPage } from './features/cycle/CycleReportPage';
import { TrashPage } from './features/trash/TrashPage';
import { SettingsPage } from './features/settings/SettingsPage';
import { InstallInstructionsPage } from './features/settings/InstallInstructionsPage';
import { BackupPage } from './features/settings/BackupPage';
import { SectionsSettingsPage } from './features/settings/SectionsSettingsPage';
import { FocusPage } from './features/focus/FocusPage';
import { FamilyPage } from './features/family/FamilyPage';
import { AiPage } from './features/ai/AiPage';
import { PomodoroProvider } from './features/focus/PomodoroProvider';
import { MiniTimer } from './features/focus/MiniTimer';
import { LiveWorkoutProvider } from './features/health/live/LiveWorkoutProvider';
import { LiveWorkoutScreen } from './features/health/live/LiveWorkoutScreen';
import { LiveMiniBar } from './features/health/live/LiveMiniBar';
import { GenderGate } from './features/onboarding/GenderGate';
import { OnboardingOverlay } from './features/onboarding/OnboardingOverlay';
import { SectionsPriorityGate } from './features/onboarding/SectionsPriorityGate';
import { ReinstallNotice } from './features/onboarding/ReinstallNotice';
import { ConsentGate } from './features/onboarding/ConsentGate';
import { WhatsNew } from './features/onboarding/WhatsNew';

/** Маршруты раздела «Женские дни» существуют только в женском профиле. Прямой
 *  адрес (закладка, история браузера, ссылка из уведомления) у мужского — не
 *  ошибка 404, а тихий уход на «Главную»: сам факт «здесь что-то было» —
 *  информация, которую не надо показывать. Пока настройки не загружены, не
 *  рендерим ничего — иначе страница мигнёт до ответа Dexie. */
function RequireFemale({ children }: { children: ReactNode }) {
  const settings = useLiveQuery(() => db.settings.get('app'), []);
  if (settings === undefined) return null;
  if (!cycleAllowed(settings?.gender)) return <Navigate to="/home" replace />;
  return children;
}

/** Сбрасывает прокрутку контейнера наверх при смене маршрута — иначе открытая
 *  после прокрутки страница (например «Главная») показывалась не с начала. */
function ScrollReset() {
  const { pathname } = useLocation();
  const prev = useRef(pathname);
  useEffect(() => {
    const was = prev.current;
    prev.current = pathname;
    // Первое автосохранение новой заметки подменяет адрес /notes/new на
    // /notes/<id> — экран тот же, и сбрасывать прокрутку к началу нельзя:
    // каретка уезжала за нижний край посреди набора.
    if (was === '/notes/new' && /^\/notes\/[^/]+$/.test(pathname)) return;
    document.getElementById('app-scroll')?.scrollTo({ top: 0 });
  }, [pathname]);
  return null;
}

/** Обёртка экрана: на переходе новый экран встаёт на место с той стороны, куда
 *  человек идёт, — глубже справа, назад слева.
 *
 *  Едет только переход, сделанный в самом приложении. Системное «назад» (POP) —
 *  нет: на iPhone это жест от края, и его уже анимирует сам Safari — экран
 *  проехал бы дважды. Подмена адреса (REPLACE) едет, только если человека увели
 *  наверх (удалили материал — открылся список): автосохранение новой заметки
 *  меняет адрес под тем же экраном, а с мёртвого адреса уводит само, следом за
 *  «назад» или пушем, — это не второй переход. */
function ScreenEntrance({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { pathname, search, state } = useLocation();
  const type = useNavigationType();
  const here = pathname + search;
  const prev = useRef({ here, type });
  // Layout-эффект: первый кадр нового экрана — уже со сдвигом, а не на месте.
  useLayoutEffect(() => {
    const was = prev.current;
    prev.current = { here, type };
    const nav = (state as NavState | null)?.nav;
    // Наверх ведёт не только стрелка: «Закрыть», удаление заметки, плитка «Чат»
    // в карточке группы. Адрес родителя — начало адреса ребёнка.
    const back = nav === 'back' || was.here.startsWith(here);
    if (was.here === here || nav === 'tab' || type === 'POP') return;
    if (type === 'REPLACE' && (!back || was.type === 'POP' || ref.current!.getAnimations().length > 0)) return;
    enterScreen(ref.current!, back);
  }, [here, state, type]);
  return (
    <div ref={ref} className="flex min-h-0 flex-1 flex-col">
      {children}
    </div>
  );
}

function ThemeApplier() {
  const { theme } = useSettings();
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const light = theme === 'light' || (theme === 'system' && mq.matches);
      document.documentElement.classList.toggle('light', light);
    };
    apply();
    if (theme === 'system') {
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [theme]);
  return null;
}

/** Ловит throw при рендере любой страницы — вместо белого экрана показывает
 *  fallback с кнопкой перезагрузки. Данные в IndexedDB при этом целы. */
class ErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        // Карточка по макету: иконка-предупреждение, заголовок, пояснение и
        // кнопка на всю ширину. Глифы — свои, без зависимостей от страниц:
        // экран ошибки обязан отрисоваться, даже если упало что-то общее.
        <div role="alert" className="flex min-h-dvh items-center justify-center bg-lh-bg p-4">
          <article className="card w-full max-w-sm p-5">
            <div className="flex gap-3.5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-lh-surface-2 text-warning">
                <GFaTriangleExclamation size={ICON.action} />
              </span>
              <div className="min-w-0">
                <p className="text-base font-semibold">{t('Что-то пошло не так')}</p>
                <p className="mt-1 text-sm text-lh-text-secondary">
                  {t('Перезагрузите приложение — данные сохранены на устройстве.')}
                </p>
              </div>
            </div>
            <button
              onClick={() => window.location.reload()}
              className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-[12px] bg-lh-surface-2 text-sm text-lh-text-primary active:opacity-80"
            >
              <GFaArrowRotateRight size={ICON.inline} className="text-lh-accent" />
              {t('Перезагрузить')}
            </button>
          </article>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      {/* absoluteStrokeWidth делит вес на размер иконки, поэтому STROKE — это
          настоящие пиксели штриха, одинаковые и на 14px, и на 40px. Без него
          один и тот же вес давал разброс почти втрое (см. ui/icons.ts). */}
      <LucideProvider absoluteStrokeWidth strokeWidth={STROKE}>
      <ToastProvider>
        <ThemeApplier />
        <ScrollReset />
        <SyncRunner />
        <BackupRunner />
        <PhotoMigrationRunner />
        <FamilyRunner />
        <CallRunner />
        <PomodoroProvider>
        <LiveWorkoutProvider>
        <ErrorBoundary>
          {/* Каркас прибит ко ВСЕМ четырём краям (inset-0) — гарантированно
              покрывает весь экран в standalone-PWA, без полосы-пустоты внизу
              (h-dvh с top-0 на iPhone до низа не доставал). Скроллится только
              контент; таб-бар — обычный flex-элемент в самом низу. bg-lh-bg
              заливает весь каркас, включая safe-area под таб-баром. */}
          <div id="app-frame" className="fixed inset-0 flex flex-col overflow-hidden bg-lh-bg">
            {/* Полоса под плавающую кнопку — ВНУТРЕННИМ отступом ленты, а не
                внешним. Переменную выставляет сама кнопка (Fab.tsx), на
                экранах без неё полоса нулевая.

                С 22 августа здесь стоял margin: лента физически укорачивалась
                на 68px, и под кнопкой оставался голый фон каркаса — чтобы
                кнопка не воровала тапы у того, что под неё попало (на
                «Сегодня» это были «отправить», микрофон, крестик подсказки).
                Лечение оказалось заметнее болезни. Восьмая часть экрана
                телефона стала пустотой: между концом ленты и таб-баром висел
                тёмный прямоугольник, которого владелец не заказывал, а строки
                списка обрезались его краем на полуслове — замерено, низ ленты
                668 при верхе таб-бара 736. Владелец: «это тёмное поле нужно
                убрать вообще, его не было».

                Теперь лента идёт до таб-бара, а место под кнопку держит
                нижний отступ самого экрана (Screen.tsx): фон непрерывен,
                ничего не обрезается, а в конце прокрутки контент по-прежнему
                заканчивается выше кнопки — последняя строка достижима. Ни
                padding у скроллера, ни распорка после обёртки не работают:
                контент экрана выше своей обёртки и вылезает из неё вниз. На промежуточных позициях под кнопкой проезжает
                контент, и это обычное поведение плавающей кнопки: чтобы
                нажать то, что под ней, человек прокручивает. */}
            <div
              id="app-scroll"
              // data-app-scroll: по этой метке Sheet находит контейнер, чтобы
              // заморозить прокрутку под открытой формой.
              data-app-scroll
              className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto"
              style={{ overscrollBehavior: 'contain' }}
            >
              {/* Баннер установки — первый элемент ЛЕНТЫ, а не каркаса. Стоя над
                  таб-баром, он занимал до 150px и на столько же поднимал
                  плавающую кнопку — та садилась в середину экрана и накрывала
                  всё, до чего доскроллили (замеры: сегмент «Год» в Финансах 66%,
                  карандаш раздела 93%). Уезжая вместе с лентой, он не отнимает
                  места ни у кнопки, ни у контента; при смене маршрута лента и
                  так кидается наверх (ScrollReset), так что баннер виден. */}
              <InstallBanner />
              {/* Обёртка забирает ровно ОСТАТОК высоты после баннера. Без неё
                  экран «во весь рост» (чат) брал h-full от всей ленты, не
                  вычитая баннер, — и поле ввода уезжало за нижний край: с
                  показанным баннером написать сообщение было нельзя вовсе.
                  min-h-0 обязателен: без него обёртка растёт по содержимому
                  ленты, и h-full внутри снова оказывается больше экрана. */}
              <ScreenEntrance>
              <Routes>
                <Route path="/" element={<TodayPage />} />
                <Route path="/search" element={<SearchPage />} />
                <Route path="/share" element={<SharePage />} />
                <Route path="/stats" element={<StatsPage />} />
                <Route path="/stats/week" element={<WeekPage />} />
                <Route path="/calendar" element={<CalendarPage />} />
                <Route path="/tasks" element={<TasksPage />} />
                <Route path="/more/trash" element={<TrashPage />} />
                <Route path="/notes" element={<NotesPage />} />
                <Route path="/notes/:id" element={<NoteEditorPage />} />
                <Route path="/goals" element={<GoalsPage />} />
                <Route path="/goals/:id" element={<GoalDetailPage />} />
                <Route path="/home" element={<HomePage />} />
                <Route path="/home/profile" element={<ProfilePage />} />
                {/* Старый адрес «Ещё» ведёт на «Главную». Подразделы остаются на
                    /more/*: этот префикс зашит в push-sw.js
                    (/life-hub/more/family), и у всех, кто не обновил service
                    worker, переход по уведомлению сломался бы. Разнородные
                    адреса — цена за несломанные уведомления и закладки. */}
                <Route path="/more" element={<Navigate to="/home" replace />} />
                <Route path="/more/family" element={<FamilyPage />} />
                <Route path="/more/ai" element={<AiPage />} />
                <Route path="/more/focus" element={<FocusPage />} />
                <Route path="/more/learning" element={<LearningPage />} />
                <Route path="/more/learning/:id" element={<LearningItemPage />} />
                <Route path="/more/finance" element={<FinancePage />} />
                <Route path="/more/energy" element={<EnergyPage />} />
                <Route path="/more/health" element={<HealthPage />} />
                <Route path="/more/habits" element={<HabitsPage />} />
                <Route path="/more/cycle" element={<RequireFemale><CyclePage /></RequireFemale>} />
                <Route path="/more/cycle/settings" element={<RequireFemale><CycleSettingsPage /></RequireFemale>} />
                <Route path="/more/cycle/year" element={<RequireFemale><CycleYearPage /></RequireFemale>} />
                <Route path="/more/cycle/report" element={<RequireFemale><CycleReportPage /></RequireFemale>} />
                <Route path="/more/places" element={<PlacesPage />} />
                <Route path="/more/settings" element={<SettingsPage />} />
                <Route path="/more/settings/install" element={<InstallInstructionsPage />} />
                <Route path="/more/settings/backup" element={<BackupPage />} />
                <Route path="/more/settings/sections" element={<SectionsSettingsPage />} />
                {/* Неизвестный адрес (битый дип-линк из пуша, старая закладка)
                    рендерил немую пустоту — ни шапки, ни объяснения. Честный
                    экран с выходом лучше молчания. */}
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
              </ScreenEntrance>
            </div>
            <ReloadPrompt />
            <MiniTimer />
            <LiveMiniBar />
            <TabBar />
            {/* Идущая тренировка — слоем ВНУТРИ каркаса, как «На весь экран»
                «Фокуса»: шторки (портал в body), вопросы и тосты встают поверх
                него — «Заметка», «Вся программа», «Отменить тренировку?». */}
            <LiveWorkoutScreen />
          </div>
          {/* Внутри «Фокуса»: из карточки напоминания открывается форма задачи. */}
          <SwNavBridge />
          {/* Обязательный выбор пола — первым делом, раньше тура и остальных
              окон: он стоит в DOM ПОСЛЕ них и тем же z-[80] перекрывает всё,
              пока выбор не сделан. Порядок именно такой, а не условный рендер
              соседей: тур и «что нового» должны показаться сразу после выбора,
              не дожидаясь перезагрузки. */}
          {/* Вводный тур для нового пользователя — поверх всего, пока не пройден. */}
          <OnboardingOverlay />
          {/* Сразу после тура — обязательная расстановка приоритета разделов,
              без кнопки «Пропустить» (см. сам компонент). Ниже тура (80) и
              выше окон об обновлении: те не должны встревать между обучением
              и этим шагом. */}
          <SectionsPriorityGate />
          {/* Одноразовое окно о смене имени/значка — только «старым» пользователям. */}
          <ReinstallNotice />
          {/* Окно «Что уходит с телефона» (задача 34): одно согласие на всё
              внешнее. Само — после тура и расстановки разделов у нового
              человека и один раз после обновления у остальных; потом — по
              попытке включить внешнее. z-84: выше шитов и «Что нового» (у
              обновившегося они открываются в одном кадре — сначала ответ про
              согласие, под ним уже ждёт список изменений), ниже окна о
              переустановке (85) и выбора пола (90). */}
          <ConsentGate />
          {/* Что изменилось в этом обновлении. Обновление ставится тихо, и без
              этого окна человек не узнаёт ни что версия сменилась, ни чем. */}
          <WhatsNew />
          <GenderGate />
          {/* Подтверждения действий (шит вместо window.confirm) — последним,
              чтобы вопрос вставал поверх шита, из которого его задали. */}
          <ConfirmHost />
        </ErrorBoundary>
        </LiveWorkoutProvider>
        </PomodoroProvider>
      </ToastProvider>
      </LucideProvider>
    </BrowserRouter>
  );
}
