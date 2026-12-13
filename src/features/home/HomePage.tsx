import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  GFaChevronDown,
  GFaChevronRight,
  GFaCloud,
  GFaCloudArrowUp,
  GFaMagnifyingGlass,
  GFaUserSolid,
} from '../../components/ui/glyphs';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Screen } from '../../components/layout/Screen';
import { db } from '../../db/db';
import { isBackupDue } from '../../db/backup';
import { alive } from '../../db/repo';
import { useNavLayout } from '../../hooks/useNavLayout';
import { updateSettings } from '../../hooks/useSettings';
import { formatRu, toKey } from '../../lib/dates';
import { ageFrom, yearsLabel } from '../../lib/profile';
import { ANCHOR_ID, HOME_VISIBLE_STEP, SECTION_BY_ID, type Section, type SectionId } from '../../lib/sections';
import { moveAmongShown } from '../../lib/navLayout';
import { getLang, t } from '../../lib/i18n';
import { ICON } from '../../components/ui/icons';
import { useConsent } from '../../lib/consent';
import { IconButton } from '../../components/ui/IconButton';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { useHoldToReorder } from '../tasks/useHoldToReorder';
import { DRAG_START_THRESHOLD, DROP_HYSTERESIS, getScrollParent, lockPageScroll, placeGhost } from '../tasks/dragTuning';
import { autoScrollStep } from '../tasks/autoScroll';
import { buzz } from '../../lib/feedback';

type At = { x: number; y: number; pointerId: number };

interface MenuCardProps {
  to: string;
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  subtitleWarning?: boolean;
  badge?: boolean;
  /** Строки «Разделов»: удержание берёт раздел для переноса. */
  sectionId?: SectionId;
  onReorderStart?: (at: At) => void;
  /** Раздел у пальца — на старом месте строка гаснет. */
  dimmed?: boolean;
  /** Линия «встанет сюда» — у верхнего или нижнего края этой строки. */
  line?: 'top' | 'bottom' | null;
}

function MenuCard({
  to,
  icon: Icon,
  title,
  subtitle,
  subtitleWarning,
  badge,
  sectionId,
  onReorderStart,
  dimmed,
  line,
}: MenuCardProps) {
  // Тап ведёт в раздел (переход делает сама ссылка), удержание без движения
  // 400 мс берёт раздел — та же машина, что у шаблонов тренировок и папок
  // заметок. Клик после удержания хук гасит сам.
  const { headerProps } = useHoldToReorder<HTMLAnchorElement>(onReorderStart);
  return (
    <Link
      to={to}
      {...headerProps}
      // Узел строки для замера при переносе ищется по атрибуту: ref ссылки
      // уже принадлежит хуку.
      data-section-id={sectionId}
      // Ссылку браузер иначе тащит сам: мышью — системным перетаскиванием
      // адреса (оно обрывает жест pointercancel), на iPhone — поднимает её
      // после удержания. Выноска iOS и выделение текста — тоже мимо.
      draggable={false}
      // Долгое нажатие на ссылку в Chrome на Android открывает меню ссылки
      // поверх переноса (выноску iOS гасит класс ниже, Android его не знает).
      // Карточке «Настройки» меню оставляем — её не переставляют.
      onContextMenu={onReorderStart ? (e) => e.preventDefault() : undefined}
      className={`relative flex items-stretch gap-3 pl-4 active:bg-lh-surface-2 ${
        onReorderStart ? 'select-none [-webkit-touch-callout:none] [-webkit-user-drag:none] [-webkit-user-select:none]' : ''
      }`}
    >
      {/* Линия — поверх строк и без своей высоты: список под пальцем не
          сдвигается (PROTOCOL §6.3). Внутри строки, а не на стыке: карточка
          режет всё, что выступает за её край (overflow-hidden). Первым
          ребёнком — правило рамки родителя ищет текстовую колонку как
          последний div. */}
      {line && (
        <span
          aria-hidden
          data-testid="section-drop-line"
          className={`pointer-events-none absolute inset-x-4 z-[1] h-1 rounded-full bg-lh-accent ${line === 'top' ? 'top-0' : 'bottom-0'}`}
        />
      )}
      {/* Гаснет содержимое, а не вся ссылка: линия «встанет сюда» бывает и на
          самой взятой строке (отпустить там же) и должна оставаться яркой —
          на 40% её контраст падал до 2.3:1 (ревью 13.12). */}
      <div className={`relative my-3 flex size-9 shrink-0 items-center justify-center rounded-xl tile-lh text-lh-accent ${dimmed ? 'opacity-40' : ''}`}>
        <Icon size={ICON.action} />
        {badge && (
          <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-warning" />
        )}
      </div>
      {/* Разделитель живёт ЗДЕСЬ, а не на всей строке: линия во всю ширину
          режет строку под знаком, а начатая от текстовой колонки читается как
          в системных списках. Первой строке границу снимает родитель. */}
      <div className={`flex min-w-0 flex-1 items-center gap-3 border-t border-lh-border py-3 pr-4 ${dimmed ? 'opacity-40' : ''}`}>
        {/* min-w-0 обязателен: иначе длинная подпись не даёт колонке сжаться и
            выдавливает стрелку за край карточки. */}
        <div className="min-w-0 flex-1">
        <p>{title}</p>
        {/* Две строки вместо многоточия: на 320px под подпись остаётся 158px,
            а «Общие задачи, чат и звонки» требует 299 — обрезка съедала
            половину фразы. Карточка от второй строки подрастает, но список
            всё равно вертикальный, и читаемость важнее ровной высоты. */}
        {subtitle && (
          <p
            className={`line-clamp-2 text-xs leading-snug ${
              subtitleWarning ? 'text-warning' : 'text-lh-text-secondary'
            }`}
          >
            {subtitle}
          </p>
        )}
        </div>
        <GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
      </div>
    </Link>
  );
}

/** Инициалы для аватара без фото: «Владислав Ковалёв» → «ВК». */
function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

/** Карточка профиля. Ведёт на экран редактирования; пока ничего не заполнено —
 *  зовёт заполнить, а не показывает пустые поля. */
function ProfileCard() {
  const settings = useLiveQuery(() => db.settings.get('app'), []);
  const p = settings?.profile;
  const hasAny = Boolean(p?.name || p?.avatar || p?.heightCm || p?.weightKg);

  // Возраст, а не дата рождения: «28 лет» отвечает на вопрос, который человек
  // задаёт себе, глядя на карточку, а «29 июня 1998» заставляет считать в уме.
  // Порядок тот же, что в шапке самого профиля, — карточка и экран за ней
  // должны говорить одно и то же одними словами.
  const age = ageFrom(p?.birthDate);
  const facts = [
    age != null ? yearsLabel(age) : null,
    p?.heightCm ? t('{n}\u00A0см', { n: p.heightCm }) : null,
    p?.weightKg
      ? t('{n}\u00A0кг', { n: getLang() === 'en' ? String(p.weightKg) : String(p.weightKg).replace('.', ',') })
      : null,
  ].filter(Boolean);

  return (
    <Link
      to="/home/profile"
      className="flex items-center gap-3.5 p-4 active:opacity-80"
    >
      {p?.avatar ? (
        <img
          src={p.avatar}
          alt=""
          className="size-14 shrink-0 rounded-full object-cover"
          width={56}
          height={56}
        />
      ) : p?.name?.trim() ? (
        <div className="flex size-14 shrink-0 items-center justify-center rounded-full border border-lh-accent/40 bg-lh-accent-dim text-lg font-light text-lh-accent">
          {initials(p.name.trim())}
        </div>
      ) : (
        <div className="flex size-14 shrink-0 items-center justify-center rounded-full bg-lh-surface-2 text-lh-text-secondary">
          <GFaUserSolid size={ICON.accent} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className={`text-base font-semibold ${p?.name?.trim() ? 'break-words' : 'leading-tight'}`}>
          {p?.name?.trim() || (hasAny ? t('Без имени') : t('Заполнить профиль'))}
        </p>
        <p className="text-xs leading-snug text-lh-text-secondary">
          {facts.length > 0 ? facts.join(' · ') : t('Имя, фото, рост и вес')}
        </p>
      </div>
      <GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
    </Link>
  );
}

/** Состояние данных: синхронизация и свежесть копии.
 *
 *  Стоит на «Главной», а не в настройках, по одной причине: это единственное
 *  место, где человек узнаёт, что его данные под угрозой, не заходя специально
 *  в настройки. Потеря данных — самая частая претензия к приложениям этой
 *  категории, и она почти всегда следует из того, что человек не знал. */
function DataStatusCard() {
  const syncCfg = useLiveQuery(() => db.sync.get('config').then((c) => c ?? null), []);
  // Оранжевая строка о копии — по тому же правилу, что точка на вкладке и
  // «Пора сделать резервную копию» у «Настроек» (isBackupDue): копии нет или
  // она старше недели — и есть что сохранять. На только что созданном профиле
  // строка горела оранжевым по своему правилу, пока остальная «Главная» уже
  // молчала (прогон 13–17.09). В запросе, а не в рендере: после копии строка
  // гаснет сразу.
  const status = useLiveQuery(async () => {
    const s = await db.settings.get('app');
    return { last: s?.lastBackupAt ?? null, due: await isBackupDue() };
  }, []);
  // Синк включён, но без согласия на внешнее стоит на паузе (задача 34) —
  // «Данные синхронизируются» было бы неправдой.
  const consent = useConsent();
  if (syncCfg === undefined || status === undefined) return null;

  const syncOn = Boolean(syncCfg?.enabled) && consent;
  const paused = Boolean(syncCfg?.enabled) && !consent;
  const { last, due } = status;

  return (
    <Link
      to="/more/settings"
      className="flex items-center gap-3 border-t border-lh-border p-4 active:opacity-80"
    >
      <div
        className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${
          syncOn ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning'
        }`}
      >
        {syncOn ? <GFaCloud size={ICON.inline} /> : <GFaCloudArrowUp size={ICON.inline} />}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm">
          {syncOn ? t('Данные синхронизируются') : paused ? t('Синхронизация на паузе') : t('Не синхронизируется')}
        </p>
        {/* Без truncate по той же причине, что и в MenuCard: «Копию ещё не
            делали» на 320px не влезает в 158px и обрывалось на «не дел…» —
            ровно то предупреждение, которое обязано читаться целиком. */}
        <p className={`text-xs leading-snug ${due ? 'text-warning' : 'text-lh-text-secondary'}`}>
          {last ? t('Копия: {date}', { date: formatRu(toKey(new Date(last)), 'd MMMM') }) : t('Резервную копию ещё не делали')}
        </p>
      </div>
      <GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
    </Link>
  );
}

/** Записать новый порядок «Ещё». Панель и спрятанное — как были: если
 *  раскладку ещё ни разу не сохраняли, их берём из того, что сейчас на экране
 *  (это раскладка по умолчанию). */
async function saveMoreOrder(more: SectionId[], current: { bottom: SectionId[]; hidden: string[] }) {
  const cur = (await db.settings.get('app'))?.navConfig;
  await updateSettings({
    navConfig: { ...(cur ?? { bottom: current.bottom.filter((id) => id !== ANCHOR_ID), hidden: current.hidden }), more },
  });
}

export function HomePage() {
  // Список разделов и их порядок — из раскладки «под себя»: то, что вынесено в
  // нижнюю панель или спрятано, здесь не повторяется.
  const { bottom, more, hidden } = useNavLayout();
  // Новый порядок — в том же кадре, что снимает линию, до ответа базы
  // (PROTOCOL §6.3). Накладка помнит порядок, от которого построена, и
  // сверяет его по содержимому, а не по ссылке: строку настроек раз в минуту
  // переписывает синк (отметка неудачи), и новый массив с тем же порядком
  // снимал бы накладку раньше ответа базы — список мигал старым порядком.
  // Пришёл другой порядок (ответ базы, чужая правка по синку) — накладка
  // больше не действует.
  const [pending, setPending] = useState<{ base: string; ids: SectionId[] } | null>(null);
  const moreKey = more.map((s) => s.id).join();
  const ordered = pending?.base === moreKey ? pending.ids.map((id) => SECTION_BY_ID.get(id)!) : more;
  // Показываем не всё сразу: длинный список плиток на «Главной» выглядит
  // перегруженным, а порядок и так задан приоритетом человека (см. «Настроить
  // разделы») — первые HOME_VISIBLE_STEP и есть самые ходовые для него.
  // Остальные — за «Показать ещё», по столько же за раз.
  const [visibleCount, setVisibleCount] = useState(HOME_VISIBLE_STEP);
  const learning = useLiveQuery(
    () => db.learningItems.where('status').equals('inProgress').toArray(),
    [],
  );
  // Date.now() внутри запроса, а не в рендере: пересчитывается при изменении
  // настроек, поэтому бейдж гаснет сразу после копии. Правило одно с точкой на
  // вкладке (isBackupDue): нечего сохранять — не зовём.
  const backupDue = useLiveQuery(() => isBackupDue(), []) ?? false;

  const learningCount = alive(learning ?? []).length;
  // Настройки показываем отдельной карточкой внизу, поэтому из общего списка
  // убираем — иначе они встретятся дважды.
  const sections = ordered.filter((s) => s.id !== 'settings');
  const shown = sections.slice(0, visibleCount);
  const settingsSection = SECTION_BY_ID.get('settings');

  // Перенос раздела удержанием (как у шаблонов тренировок — канва
  // design/template-order, вариант А): строка гаснет на старом месте, линия
  // «встанет сюда» лежит поверх строк, у пальца — плашка с названием. Двигаются
  // только видимые строки; порядок пишется в тот же navConfig.more, что и
  // «Настроить разделы».
  const [drag, setDrag] = useState<{ id: SectionId; label: string; insert: number | null } | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const ptr = useRef({ x: 0, y: 0 });
  // Снять идущий жест: слушатели окна, цикл кадров, запрет прокрутки. Зовётся
  // и при уходе с экрана посреди жеста.
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const startReorder = (sec: Section, at: At) => {
    if (stop.current) return; // один жест за раз: второй палец не ведёт свой
    buzz(); // «взял» — только Android (PROTOCOL §6.4)
    const base = moreKey;
    const all = ordered.map((s) => s.id);
    const rows = shown.map((s) => s.id);
    ptr.current = { x: at.x, y: at.y };
    let insert: number | null = null;
    let moved = false;
    let raf = 0;
    const rowEl = (id: string) => document.querySelector<HTMLElement>(`[data-section-id="${id}"]`);
    const scroller = getScrollParent(rowEl(sec.id));
    // Сколько строк серединой выше пальца = перед какой встанет. Люфт у
    // середины (DROP_HYSTERESIS): дрожь пальца на границе не перекидывает линию.
    const indexAt = (y: number) => {
      let idx = 0;
      rows.forEach((id, i) => {
        const el = rowEl(id);
        if (!el) return;
        const r = el.getBoundingClientRect();
        const lag = insert == null ? 0 : i < insert ? -DROP_HYSTERESIS : DROP_HYSTERESIS;
        if (y > r.top + r.height / 2 + lag) idx++;
      });
      return idx;
    };
    const aim = () => {
      const idx = indexAt(ptr.current.y);
      if (idx === insert) return;
      insert = idx;
      setDrag({ id: sec.id, label: t(sec.label), insert: idx });
    };
    // Развёрнутый список выше экрана: у краёв лента докручивается сама —
    // прокрутка пальцем на время жеста заблокирована. Верх зоны — под липкой
    // шапкой экрана, как у переноса в «Задачах».
    const tick = () => {
      if (moved && scroller) {
        const r = scroller.getBoundingClientRect();
        const header = document.querySelector('header');
        const step = autoScrollStep(ptr.current.y, Math.max(r.top, header?.getBoundingClientRect().bottom ?? r.top), r.bottom);
        if (step) {
          scroller.scrollTop += step;
          aim();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== at.pointerId) return;
      e.preventDefault();
      ptr.current = { x: e.clientX, y: e.clientY };
      placeGhost(ghostRef.current, e.clientX, e.clientY);
      if (!moved && Math.hypot(e.clientX - at.x, e.clientY - at.y) < DRAG_START_THRESHOLD) return;
      moved = true;
      aim();
    };
    let unlock = () => {};
    const end = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      unlock();
      stop.current = null;
      setDrag(null);
    };
    const finish = (e: PointerEvent) => {
      if (e.pointerId !== at.pointerId) return;
      end();
      if (insert == null) return; // удержание без движения — ничего
      const next = moveAmongShown(all, rows, sec.id, insert);
      if (next.every((id, i) => id === all[i])) return; // отпустил там же
      buzz(); // «положил» — только Android, не на отмене и не на «там же»
      setPending({ base, ids: next });
      // Запись не легла — накладку снять, иначе экран показывал бы порядок,
      // которого в базе нет; ошибка уходит дальше, как у шаблонов.
      saveMoreOrder(next, { bottom: bottom.map((s) => s.id), hidden }).catch((err: unknown) => {
        setPending(null);
        throw err;
      });
    };
    // Системный обрыв жеста (звонок, шторка уведомлений) — не «отпустил
    // здесь»: переноса нет.
    const cancel = (e: PointerEvent) => {
      if (e.pointerId === at.pointerId) end();
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    unlock = lockPageScroll();
    stop.current = end;
    setDrag({ id: sec.id, label: t(sec.label), insert: null });
    raf = requestAnimationFrame(tick);
  };

  return (
    <Screen title={t('Ещё')} right={<IconButton icon={GFaMagnifyingGlass} size={ICON.base} label={t('Поиск')} to="/search" />}>
      <div className="space-y-5">
        {/* Макет «Ещё»: профиль и состояние данных — одна карточка. */}
        <div className="card overflow-hidden">
          <ProfileCard />
          <DataStatusCard />
        </div>

        {sections.length > 0 && (
          <section>
            <div className="mb-2 flex items-center justify-between px-1">
              <h2 className="lh-section">{t('Разделы')}</h2>
              <Link to="/more/settings/sections" className={`relative text-xs text-lh-accent ${HIT_SLOP_44}`}>
                {t('Настроить')}
              </Link>
            </div>
            {/* Один контейнер вместо десяти карточек: у каждой была своя
                рамка и своя тень, а высоты в одном ряду расходились на 20px
                (82 / 95 / 103) — список читался как набор плиток, а не как
                список. Разделитель идёт от текстовой колонки. */}
            <div className="card overflow-hidden [&>a:first-child>div:last-child]:border-t-0">
              {shown.map((s, i) => {
                const at = drag?.insert;
                const line = at == null ? null : at === i ? 'top' : at === shown.length && i === shown.length - 1 ? 'bottom' : null;
                return (
                  <MenuCard
                    key={s.id}
                    to={s.to}
                    icon={s.icon}
                    title={t(s.label)}
                    subtitle={s.id === 'learning' ? t('{n} в процессе', { n: learningCount }) : s.subtitle && t(s.subtitle)}
                    sectionId={s.id}
                    onReorderStart={shown.length > 1 ? (p) => startReorder(s, p) : undefined}
                    dimmed={drag?.id === s.id}
                    line={line}
                  />
                );
              })}
            </div>
            {sections.length > visibleCount && (
              <button
                type="button"
                onClick={() => setVisibleCount((c) => c + HOME_VISIBLE_STEP)}
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lh-btn border border-dashed border-lh-border-strong py-3 text-sm font-semibold text-lh-text-secondary active:opacity-70"
              >
                {t('Показать ещё {n}', { n: Math.min(HOME_VISIBLE_STEP, sections.length - visibleCount) })}
                <GFaChevronDown size={ICON.inline} />
              </button>
            )}
          </section>
        )}

        {settingsSection && (
          <section className="card overflow-hidden [&>a>div:last-child]:border-t-0">
            <MenuCard
              to={settingsSection.to}
              icon={settingsSection.icon}
              title={t(settingsSection.label)}
              subtitle={backupDue ? t('Пора сделать резервную копию') : settingsSection.subtitle && t(settingsSection.subtitle)}
              subtitleWarning={backupDue}
              badge={backupDue}
            />
          </section>
        )}
      </div>
      {/* Плашка у пальца — в body: у экрана при переходах бывает свой
          transform, и fixed внутри него считался бы не от окна. */}
      {drag &&
        createPortal(
          <div
            ref={(el) => {
              ghostRef.current = el;
              placeGhost(el, ptr.current.x, ptr.current.y);
            }}
            className="pointer-events-none fixed top-0 left-0 z-[70] will-change-transform"
            data-testid="section-ghost"
          >
            <div className="max-w-[78vw] -translate-y-1/2 translate-x-3 truncate rounded-xl border border-lh-accent bg-lh-surface-2 px-3 py-2 text-sm font-semibold opacity-95 shadow-lg shadow-black/30">
              {drag.label}
            </div>
          </div>,
          document.body,
        )}
    </Screen>
  );
}
