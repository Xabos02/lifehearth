import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { flushSync } from 'react-dom';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import type { LucideIcon } from 'lucide-react';
import { useLoaded } from '../../hooks/useLoaded';
import { useKeyboardInset } from '../../hooks/useKeyboardInset';
import {
  GFaArrowRight,
  GFaCheckDouble,
  GFaAnglesDown,
  GFaClock,
  GFaHandPointer,
  GFaHeartSolid,
  GFaPaperclip,
  GFaMicrophone,
  GFaMagnifyingGlass,
  GFaCircleNotch,
  GFaImage,
  GFaFile,
  GFaFileLines,
  GFaFilePdf,
  GFaFileZipper,
  GFaFileExcel,
  GFaCheck,
  GFaPen,
  GFaTrashCan,
  GFaXmark,
  GFaCopy,
  GFaArrowUp,
  GFaReply,
  GFaPlay,
  GFaPause,
} from '../../components/ui/glyphs';
import { db } from '../../db/db';
import type { FamilyMember, FamilyMessage } from '../../db/types';
import { Sheet } from '../../components/ui/Sheet';
import { Hint } from '../../components/ui/Hint';
import { getLang, t } from '../../lib/i18n';
import { useToast } from '../../components/ui/toastContext';
import { PhotoViewer } from '../../components/ui/PhotoViewer';
import {
  compressImage,
  ImageDecodeError,
  ImageTooLargeError,
  MAX_INPUT_BYTES,
} from '../../lib/image';
import { fileKindLabel, formatFileSize, MAX_FILE_BYTES } from '../../lib/family/fileTransfer';
import { isTouch } from '../../lib/platform';
import { getFamilyConfig } from '../../lib/family/familyState';
import { systemMessageText } from '../../lib/family/systemMessage';
import { linkify } from '../../lib/family/linkify';
import { clearDraft, loadDraft, saveDraft } from '../../lib/family/draft';
import { clearUndecrypted, subscribeUndecrypted, undecryptedCount } from '../../lib/family/undecrypted';
import { isNotable } from '../../lib/family/unread';
import { searchMessages, type SearchHit } from '../../lib/family/searchMessages';
import { setScreenAction } from '../../lib/ui/screenAction';
import { setChatPresence } from './chatPresence';
import {
  sendMessage,
  sendImage,
  sendAudio,
  sendFile,
  sendReaction,
  sendTyping,
  subscribeTyping,
  editMessage,
  deleteMessage,
  subscribeReads,
  subscribePresence,
  subscribeLastSeen,
  markSeen,
} from '../../lib/family/familyChat';
import { useVoiceRecorder } from './useVoiceRecorder';
import { isAlive, snippetOf } from './chats';
import { MemberAvatar } from './MemberAvatar';
import { HIT_SLOP_44, HIT_SLOP_44_POSITIONED } from '../../components/ui/hitSlop';
import { ICON } from '../../components/ui/icons';
import { SECTION_BY_ID } from '../../lib/sections';
import { confirmAction } from '../../components/ui/confirmStore';
import { Haptic } from '../../components/ui/Haptic';
import { buzz } from '../../lib/feedback';

// Палитра быстрых реакций — как в WhatsApp/Telegram, шесть базовых.
const REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🔥'];

// Сколько сообщений держим в ленте и на сколько прибавляем при подъёме
// вверх. 60 — примерно три экрана: и открывается мгновенно, и «вчерашнее»
// уже под рукой без подгрузки.
const PAGE = 60;

// Сколько последних записей поднимаем из базы. Шире окна отрисовки: в тех же
// строках живут реакции и куски файлов, и запас держит их рядом с
// сообщениями, к которым они относятся. Дальше вглубь истории человек
// уходит подгрузкой, а не оплачивает её на каждом входящем сообщении.
const READ_WINDOW = 400;

// Ближе этого к концу ленты человек «внизу»: новое доскролливается и видно.
const NEAR_BOTTOM = 120;
const nearBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;

/** scrollTop, при котором сообщение стоит чуть ниже верхнего края ленты (иначе
 *  метка над ним упирается в шапку). Нет сообщения — низ; дальше низа браузер
 *  не прокрутит сам. */
function feedTop(el: HTMLElement, id?: string | null): number {
  const mark = id ? el.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(id)}"]`) : null;
  return mark ? Math.max(0, mark.offsetTop - el.offsetTop - 56) : el.scrollHeight;
}

// Знак раздела «Задачи» — из реестра (PROTOCOL §20).
const TasksIcon = SECTION_BY_ID.get('tasks')!.icon;

/** Где лента и какой она высоты. Верх — по вёрстке, а не по экрану: клавиатура
 *  iPhone двигает экранные координаты. */
const readFeedBox = (el: HTMLElement) => ({ top: el.parentElement!.offsetTop, height: el.clientHeight });

/** мм:сс из секунд. */
function fmtDur(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Плеер голосового: play/pause + полоса прогресса + длительность. */
function AudioBubble({ src, duration, own }: { src: string; duration: number; own: boolean }) {
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const aRef = useRef<HTMLAudioElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const total = duration || pos || 1;

  /** Перемотка по координате касания на дорожке. */
  const seekTo = (clientX: number) => {
    const bar = barRef.current;
    const a = aRef.current;
    if (!bar || !a) return;
    const r = bar.getBoundingClientRect();
    if (!r.width) return;
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    // Длительность из метаданных точнее записанной в сообщении, но у файлов
    // из потоковой записи она бывает бесконечной — тогда верим сообщению.
    const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : duration;
    if (!dur) return;
    a.currentTime = ratio * dur;
    setPos(a.currentTime);
  };
  return (
    <div className="flex min-w-[170px] items-center gap-2.5 py-0.5">
      <button
        onClick={(e) => {
          e.stopPropagation();
          const a = aRef.current;
          if (!a) return;
          if (a.paused) void a.play();
          else a.pause();
        }}
        aria-label={playing ? t('Пауза') : t('Воспроизвести')}
        className={`flex size-9 shrink-0 items-center justify-center rounded-full ${HIT_SLOP_44} ${own ? 'bg-lh-bg text-lh-accent' : 'bg-lh-accent-dim text-lh-accent'}`}
      >
        {playing ? <GFaPause size={ICON.inline} /> : <GFaPlay size={ICON.inline} />}
      </button>
      {/* Полоса перематывает: голосовое на минуту без перемотки приходится
          слушать целиком, даже если нужен был конец. Дорожка тонкая, но зона
          касания вокруг неё — во всю высоту строки, иначе в неё не попасть
          пальцем. stopPropagation: иначе касание уходит в жесты пузыря
          (свайп-ответ, меню) и вместо перемотки открывается меню. */}
      <div
        ref={barRef}
        role="slider"
        tabIndex={0}
        aria-label={t('Перемотка')}
        aria-valuemin={0}
        aria-valuemax={Math.round(total)}
        aria-valuenow={Math.round(pos)}
        onPointerDown={(e) => {
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          seekTo(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) seekTo(e.clientX);
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          const a = aRef.current;
          if (!a) return;
          if (e.key === 'ArrowRight') a.currentTime = Math.min(total, a.currentTime + 5);
          else if (e.key === 'ArrowLeft') a.currentTime = Math.max(0, a.currentTime - 5);
          else return;
          e.preventDefault();
          setPos(a.currentTime);
        }}
        className="flex flex-1 cursor-pointer touch-none items-center py-2"
      >
        <div className={`h-1 w-full overflow-hidden rounded-full ${own ? 'bg-lh-bg/25' : 'bg-lh-border'}`}>
          <div className="h-full rounded-full bg-current" style={{ width: `${Math.min(100, (pos / total) * 100)}%` }} />
        </div>
      </div>
      <span className="shrink-0 text-2xs tabular-nums">{fmtDur(playing || pos ? pos : duration)}</span>
      <audio
        ref={aRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setPos(0);
        }}
        onTimeUpdate={(e) => setPos((e.target as HTMLAudioElement).currentTime)}
      />
    </div>
  );
}

/** Иконка по короткой подписи из fileKindLabel — свой значок у каждой из
 *  четырёх подписей, остальное — общий файл.
 *
 *  Реестр, а не функция с return: возврат компонента из вызова внутри рендера
 *  React считает созданием нового типа на каждый кадр (react-hooks/
 *  static-components), и карточка файла теряла бы поддерево при каждом
 *  обновлении списка сообщений. Тот же приём уже используется в разделе целей. */
const FILE_ICONS: Record<string, LucideIcon> = {
  'Архив': GFaFileZipper,
  'Таблица': GFaFileExcel,
  'Документ PDF': GFaFilePdf,
  'Текст': GFaFileLines,
};

/** Карточка файла-манифеста: иконка типа, имя, подпись — тип+размер, когда
 *  файл на руках; прогресс сборки или «недоступен», пока нет. */
function FileBubble({ m, own, received }: { m: FamilyMessage; own: boolean; received: number }) {
  const info = m.file!;
  const Icon = FILE_ICONS[fileKindLabel(info.mime, info.name)] ?? GFaFile;
  const available = Boolean(m.fileData);
  // received===0 и своего fileData нет — либо чанки ещё даже не начали
  // приходить (маловероятно долго), либо это старая история и ретеншн
  // сервера (последние 5000 сообщений) их уже вытеснил. Не гадаем откуда —
  // просто честно говорим «недоступен», как и просили в задаче.
  const unavailable = !available && received === 0;
  const subtitle = available
    ? `${t(fileKindLabel(info.mime, info.name))} · ${formatFileSize(info.size)}`
    : unavailable
      ? t('Файл недоступен')
      : t('Получение {a} из {b}', { a: received, b: info.chunksTotal });
  return (
    <div className="flex min-w-[190px] max-w-[240px] items-center gap-2.5 py-0.5">
      <div
        className={`flex size-9 shrink-0 items-center justify-center rounded-full ${own ? 'bg-lh-bg text-lh-accent' : 'bg-lh-accent-dim text-lh-accent'}`}
      >
        <Icon size={ICON.action} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{info.name}</p>
        <p className={`truncate text-2xs ${own ? '' : 'text-lh-text-secondary'}`}>
          {subtitle}
        </p>
      </div>
    </div>
  );
}

// Единый порядок сообщений: подтверждённые по seq, неотправленные — в конец
// по времени. Реакции и чанки файлов — служебные записи, в ленте не показываются.
function msgOrder(a: FamilyMessage, b: FamilyMessage): number {
  if (a.seq != null && b.seq != null) return a.seq - b.seq;
  if (a.seq == null && b.seq == null) return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
  return a.seq == null ? 1 : -1;
}
function ordered(msgs: FamilyMessage[]): FamilyMessage[] {
  return [...msgs].filter((m) => !m.deletedAt && !m.reaction && !m.fileChunk).sort(msgOrder);
}

function timeLabel(iso: string): string {
  // Локаль как у разделителей дней: в английском интерфейсе время не должно
  // оставаться в русском формате.
  return new Date(iso).toLocaleTimeString(getLang() === 'ru' ? 'ru-RU' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** «Сегодня» / «Вчера» / «5 июля» — разделители дней в ленте. */
function dayLabel(iso: string, now: number): string {
  const d = new Date(iso);
  const today = new Date(now);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (diffDays === 0) return t('Сегодня');
  if (diffDays === 1) return t('Вчера');
  const opts: Intl.DateTimeFormatOptions =
    d.getFullYear() === today.getFullYear() ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' };
  return d.toLocaleDateString(getLang() === 'ru' ? 'ru-RU' : 'en-US', opts);
}
function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** «5 мин назад» / «2 ч назад» / «вчера» / «3 июн». now передаётся state'ом,
 *  чтобы не звать Date.now() в теле рендера (react-hooks/purity). */
function relTime(iso: string, now: number): string {
  const min = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (min < 1) return t('только что');
  if (min < 60) return t('{m}\u00A0мин назад', { m: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t('{h}\u00A0ч назад', { h });
  const d = Math.floor(h / 24);
  if (d === 1) return t('вчера');
  if (d < 7) return t('{d}\u00A0дн назад', { d });
  return new Date(iso).toLocaleDateString(getLang() === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'short' });
}

/** Сообщение из одних эмодзи (1–3 графемы): рисуется без пузыря, крупно —
 *  как в больших мессенджерах. Сегментация по графемам, а не по кодпоинтам:
 *  флаги, скин-тоны и ZWJ-связки — это один видимый символ из многих кодов. */
function emojiOnly(text: string): number {
  const t = text.trim();
  if (!t || t.length > 24) return 0;
  const seg = new Intl.Segmenter('ru', { granularity: 'grapheme' });
  const clusters = [...seg.segment(t)].map((x) => x.segment);
  if (clusters.length === 0 || clusters.length > 3) return 0;
  return clusters.every((c) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(c))
    ? clusters.length
    : 0;
}

const SWIPE_REPLY_PX = 56; // порог свайпа вправо «ответить»
const LONG_PRESS_MS = 450;
const DOUBLE_TAP_MS = 300;

/** Пузырь сообщения с жестами «как у всех»:
 *  свайп вправо — ответить · долгое нажатие — меню · двойной тап — ❤️ ·
 *  тап по фото — просмотр · обычный тап — меню (открываемость для новичков).
 *  Вложенные кнопки (цитата, play) жестам не мешают — фильтруются по closest.
 */
function MessageRow({
  m,
  own,
  authorName,
  authorColor,
  author,
  groupStart,
  groupEnd,
  highlight,
  chips,
  maxOtherRead,
  fileReceived,
  quoteGone,
  onMenu,
  onReply,
  onHeart,
  onOpenImage,
  onDownloadFile,
  onJumpTo,
  onToggleChip,
}: {
  m: FamilyMessage;
  own: boolean;
  authorName: string | null;
  authorColor: string | null;
  /** Автор в общем чате — круг слева у последнего пузыря серии (макет). */
  author?: FamilyMember | null;
  /** Первый/последний в серии подряд идущих сообщений одного автора за день:
   *  имя — только на первом, «хвостик» угла — только на последнем. */
  groupStart: boolean;
  groupEnd: boolean;
  highlight: boolean;
  chips: { emoji: string; count: number; mine: boolean }[] | undefined;
  maxOtherRead: number;
  fileReceived: number;
  /** Процитированное удалили «у всех»: в ответе осталась его копия. */
  quoteGone: boolean;
  onMenu: (m: FamilyMessage) => void;
  onReply: (m: FamilyMessage) => void;
  onHeart: (m: FamilyMessage) => void;
  onOpenImage: (src: string) => void;
  onDownloadFile: (m: FamilyMessage) => void;
  onJumpTo: (id: string) => void;
  onToggleChip: (m: FamilyMessage, emoji: string) => void;
}) {
  const [dragX, setDragX] = useState(0);
  const g = useRef({
    x0: 0,
    y0: 0,
    // Текущий сдвиг дублируется в ref: при быстром свайпе pointerup приходит
    // до ре-рендера, и state в замыкании обработчика ещё старый.
    dx: 0,
    mode: 'idle' as 'idle' | 'swipe' | 'longpress' | 'skip',
    lastTapAt: 0,
    replyBuzzed: false, // порог «ответить» уже отозвался в этом жесте
    onImage: false,
    lpTimer: null as ReturnType<typeof setTimeout> | null,
    tapTimer: null as ReturnType<typeof setTimeout> | null,
  });

  const clearLp = () => {
    if (g.current.lpTimer) {
      clearTimeout(g.current.lpTimer);
      g.current.lpTimer = null;
    }
  };

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    // Тапы по интерактивам внутри пузыря (цитата, play) — не наши жесты.
    if ((e.target as Element).closest('button, audio')) {
      g.current.mode = 'skip';
      return;
    }
    g.current.mode = 'idle';
    g.current.x0 = e.clientX;
    g.current.y0 = e.clientY;
    g.current.replyBuzzed = false;
    g.current.onImage = Boolean((e.target as Element).closest('img'));
    clearLp();
    g.current.lpTimer = setTimeout(() => {
      // Отмечаем удержание и даём отклик, но меню открываем не здесь, а на
      // отпускании.
      //
      // Раньше меню выскакивало прямо из таймера, и палец, задержавшийся на
      // сообщении хотя бы на полсекунды, терял право на свайп: жест уже был
      // объявлен «удержанием» и движение игнорировалось. Со стороны это
      // выглядит как «свайп не работает» — человек ведёт вправо, а ответ не
      // прикрепляется. Между тем задержаться перед движением естественно:
      // сначала находишь нужное сообщение глазами, потом ведёшь.
      g.current.mode = 'longpress';
      buzz(10); // «взял» — только Android, PROTOCOL §6.4
    }, LONG_PRESS_MS);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const s = g.current;
    if (s.mode === 'skip') return;
    const dx = e.clientX - s.x0;
    const dy = e.clientY - s.y0;
    // Палец задержался, а потом пошёл вправо — это всё-таки свайп, а не
    // удержание. Меню откроется только если отпустить не двигаясь.
    if (s.mode === 'longpress' && dx > 8 && Math.abs(dx) > Math.abs(dy)) {
      s.mode = 'idle';
    } else if (s.mode === 'longpress') {
      return;
    }
    if (s.mode === 'idle' && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
      clearLp(); // палец пошёл — это не long-press
      if (dx > 0 && Math.abs(dx) > Math.abs(dy)) {
        s.mode = 'swipe';
        e.currentTarget.setPointerCapture(e.pointerId);
      } else {
        s.mode = 'skip'; // вертикаль — отдаём скроллу ленты
      }
    }
    if (s.mode === 'swipe') {
      s.dx = Math.max(0, Math.min(SWIPE_REPLY_PX + 24, dx));
      setDragX(s.dx);
      // Порог «ответить» пройден — короткая вибрация, раз за жест, только
      // Android (PROTOCOL §6.4).
      if (s.dx >= SWIPE_REPLY_PX && !s.replyBuzzed) {
        s.replyBuzzed = true;
        buzz();
      }
    }
  }

  function onPointerUp() {
    const s = g.current;
    clearLp();
    if (s.mode === 'swipe') {
      if (s.dx >= SWIPE_REPLY_PX) onReply(m);
      s.dx = 0;
      setDragX(0);
      s.mode = 'idle';
      return;
    }
    if (s.mode === 'longpress') {
      // Держал и отпустил, не двигая пальцем, — вот теперь меню.
      s.mode = 'idle';
      onMenu(m);
      return;
    }
    if (s.mode === 'skip') {
      s.mode = 'idle';
      return;
    }
    // Тап: различаем одиночный и двойной.
    const nowTs = Date.now();
    if (nowTs - s.lastTapAt < DOUBLE_TAP_MS) {
      s.lastTapAt = 0;
      if (s.tapTimer) {
        clearTimeout(s.tapTimer);
        s.tapTimer = null;
      }
      buzz(); // реакция поставлена жестом — только Android, PROTOCOL §6.4
      onHeart(m); // двойной тап — быстрое ❤️
      return;
    }
    s.lastTapAt = nowTs;
    const openImage = s.onImage && m.image;
    const isFile = Boolean(m.file); // весь пузырь файла — одна кликабельная карточка
    const msg = m;
    s.tapTimer = setTimeout(() => {
      s.tapTimer = null;
      if (openImage) onOpenImage(msg.image!);
      else if (isFile) onDownloadFile(msg);
      else onMenu(msg);
    }, DOUBLE_TAP_MS);
  }

  function onPointerCancel() {
    clearLp();
    g.current.mode = 'idle';
    g.current.dx = 0;
    setDragX(0);
  }

  // Крупные эмодзи без пузыря — только у «чистого» эмодзи-сообщения: цитата,
  // фото или файл возвращают обычный пузырь, иначе им не на чем висеть.
  const jumbo = !m.replyTo && !m.image && !m.audio && !m.file ? emojiOnly(m.text) : 0;

  // Время и галочки — одна перебежка, которую мессенджеры прячут в конец
  // последней строки текста, а не выносят отдельной строкой: у короткого
  // сообщения («ок», «.») собственная строка метаданных вдвое выше самого
  // текста и раздувает пузырь до ширины часов с двумя галочками.
  const meta = (
    <>
      {m.editedAt && <span>{t('изменено')}</span>}
      {timeLabel(m.createdAt)}
      {own &&
        (m.status === 'pending' ? (
          <GFaClock size={ICON.inline} />
        ) : m.seq != null && maxOtherRead >= m.seq ? (
          <GFaCheckDouble size={ICON.inline} />
        ) : (
          <GFaCheck size={ICON.inline} />
        ))}
    </>
  );
  // На своём пузыре — цвет самого пузыря, без приглушения: у светлого золота
  // запас над 4.5 невелик, и прозрачность уводит метку под норму.
  const metaTone = own && !jumbo ? '' : 'text-lh-text-secondary';
  // Текстовый пузырь уводит метку в поток абзаца (float), остальные типы —
  // фото, голос, файл — держат её отдельной строкой снизу: внутри картинки
  // потоку не на чем висеть.
  const inlineMeta = Boolean(m.text) && jumbo === 0;

  return (
    <div className={`flex ${own ? 'justify-end' : 'items-end justify-start gap-2'}`}>
      {!own && author && (groupEnd ? <MemberAvatar member={author} className="mb-0.5 size-7 text-2xs" /> : <span aria-hidden className="w-7 shrink-0" />)}
      <div className={`flex ${author && !own ? 'max-w-[74%]' : 'max-w-[78%]'} flex-col ${own ? 'items-end' : 'items-start'}`}>
        {/* max-w-full: колонка меряет ребёнка по самому длинному слову, и ссылка
            уводила пузырь за край экрана. */}
        <div className="flex max-w-full items-center">
          {dragX > 4 && (
            <span
              className="flex shrink-0 items-center pr-2 text-lh-accent"
              style={{ opacity: Math.min(1, dragX / SWIPE_REPLY_PX) }}
            >
              <GFaReply size={ICON.base} />
            </span>
          )}
          <div
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onContextMenu={(e) => e.preventDefault()}
            style={{
              touchAction: 'pan-y',
              transform: dragX ? `translateX(${dragX}px)` : undefined,
              transition: dragX ? undefined : 'transform 160ms ease',
              WebkitTouchCallout: 'none',
            }}
            className={`relative cursor-pointer select-none overflow-hidden break-words transition-shadow active:opacity-80 ${
              jumbo
                ? 'bg-transparent px-1 py-0'
                : // Макет чата: свои — золото без тени, чужие — поверхность
                  // карточки с тонкой рамкой; хвостик — малый радиус угла.
                  `rounded-[1.15rem] ${m.image ? 'p-[3px]' : 'px-3.5 py-2'} ${
                    own
                      ? `bg-lh-accent text-lh-bg ${groupEnd ? 'rounded-br-[0.4rem]' : ''}`
                      : `border border-lh-border bg-lh-surface text-lh-text-primary ${groupEnd ? 'rounded-bl-[0.4rem]' : ''}`
                  }`
            } ${highlight ? 'ring-2 ring-frost' : ''}`}
          >
            {!own && authorName && groupStart && (
              <p className={`member-color mb-0.5 text-xs font-semibold ${m.image ? 'px-2 pt-1' : ''}`} style={memberColor(authorColor)}>
                {authorName}
              </p>
            )}
            {m.replyTo && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpTo(m.replyTo!.id);
                }}
                className={`mb-1.5 block min-h-11 w-full border-l-2 pl-2.5 text-left ${
                  m.image ? 'mx-2 mt-1 w-auto' : ''
                } ${own ? 'border-lh-bg' : 'border-lh-accent'}`}
              >
                <span className={`block text-xs font-semibold ${own ? '' : 'text-lh-accent'}`}>
                  {m.replyTo.name}
                </span>
                {/* Макет: цитата без подложки, текст серым. Серый прямо на
                    поверхности пузыря держит AA (подложка-золото его роняла). */}
                <span className={`block truncate text-sm ${own ? '' : 'text-lh-text-secondary'}`}>
                  {quoteGone ? t('Сообщение удалено') : m.replyTo.text}
                </span>
              </button>
            )}
            {m.audio && <AudioBubble src={m.audio} duration={m.audioDur ?? 0} own={own} />}
            {/* Длинное голосовое приезжает частями, как файл, — но человеку
                это знать незачем: как только запись собрана, показываем
                обычный плеер. Пока части в пути — карточка с прогрессом. */}
            {m.file &&
              (m.audioDur != null && m.fileData ? (
                <AudioBubble src={m.fileData} duration={m.audioDur} own={own} />
              ) : (
                <FileBubble m={m} own={own} received={fileReceived} />
              ))}
            {m.image && (
              <img src={m.image} alt={t('Фото')} loading="lazy" className="block max-h-80 max-w-full rounded-xl" draggable={false} />
            )}
            {m.text && jumbo > 0 && (
              <p className={`leading-none ${jumbo === 1 ? 'text-5xl' : jumbo === 2 ? 'text-4xl' : 'text-3xl'}`}>
                {m.text.trim()}
              </p>
            )}
            {m.text && jumbo === 0 && (
              // Базовый кегль приложения, а не мелкий: чат читают в том числе
              // родители, и 15px здесь были самым мелким текстом в разделе.
              // flow-root — блочный контекст: без него плавающая метка времени
              // не считается содержимым абзаца и вываливалась бы за нижний край
              // пузыря. Не overflow-hidden: он срезал низ сдвинутых часов.
              <p className={`flow-root leading-snug whitespace-pre-wrap break-words ${m.image ? 'px-2 pt-1' : ''}`}>
                {linkify(m.text).map((part, idx) =>
                  part.kind === 'link' ? (
                    <a
                      key={idx}
                      href={part.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      // Касание по ссылке не должно открывать меню сообщения:
                      // жесты пузыря живут на родителе.
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                      className={`underline underline-offset-2 ${own ? '' : 'text-lh-accent'}`}
                    >
                      {part.value}
                    </a>
                  ) : (
                    <span key={idx}>{part.value}</span>
                  ),
                )}
                {inlineMeta && (
                  <span
                    className={`float-right ml-2 inline-flex translate-y-1 items-center gap-1 text-2xs tabular-nums ${metaTone}`}
                  >
                    {meta}
                  </span>
                )}
              </p>
            )}
            {m.image && !m.text ? (
              // Поверх фото, как в мессенджерах: подпись под картинкой съедала
              // бы ещё строку, а на светлых снимках без подложки часы не видно.
              <span className="pointer-events-none absolute right-2.5 bottom-2.5 flex items-center gap-1 rounded-full bg-black/45 px-1.5 py-0.5 text-2xs tabular-nums text-white backdrop-blur-sm">
                {meta}
              </span>
            ) : inlineMeta ? null : (
              <span className={`-mt-0.5 flex items-center justify-end gap-1 text-2xs tabular-nums ${metaTone}`}>
                {meta}
              </span>
            )}
          </div>
        </div>
        {chips && (
          <div className={`mt-1 flex flex-wrap gap-1 ${own ? 'justify-end' : ''}`}>
            {chips.map((c) => (
              <button
                key={c.emoji}
                type="button"
                onClick={() => onToggleChip(m, c.emoji)}
                className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs active:scale-95 ${
                  c.mine ? 'border-lh-accent/50 bg-lh-accent-dim' : 'border-lh-border-strong bg-lh-surface-2'
                }`}
              >
                <span>{c.emoji}</span>
                {/* Моя реакция — выбранный чип, и число на ней золотое, как у
                    остальных выбранных чипов: серый на подложке — 4.30 в светлой. */}
                {c.count > 1 && (
                  <span className={`tabular-nums ${c.mine ? 'text-lh-accent' : 'text-lh-text-secondary'}`}>{c.count}</span>
                )}
                {/* Чип ставит и снимает мою реакцию — щёлкает (PROTOCOL §6.4).
                    fit: зоны 44 у чипа нет, а выступ накладки забрал бы тапы по
                    низу пузыря в 4px над ним. */}
                <Haptic fit />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function ChatTab({ familyId, onNewTask }: { familyId: string; onNewTask: () => void }) {
  const toast = useToast();
  // Размер окна держим вместе с группой, к которой он относится: при переходе
  // в другую группу он вычисляется заново прямо в рендере. Сброс эффектом
  // давал бы каскад перерисовок на каждом открытии чата.
  const [win, setWin] = useState({ familyId, size: PAGE });
  const windowSize = win.familyId === familyId ? win.size : PAGE;
  const growWindow = () => setWin({ familyId, size: windowSize + PAGE });

  // Читаем ХВОСТ переписки, а не всю таблицу.
  //
  // В строках сообщений лежит их содержимое — фотографии, голосовые, куски
  // файлов, — и полное чтение поднимало из базы мегабайты на каждое входящее
  // «дзынь». Берём последние записи по составному индексу и отдельно те, что
  // ещё не ушли на сервер (у них нет порядкового номера, в диапазон они не
  // попадают, зато их всегда единицы).
  //
  // Читаем с запасом относительно показанного: в тех же строках живут реакции
  // и куски файлов, и запас держит их рядом с сообщениями, к которым они
  // относятся. Когда человек поднимается вглубь истории, окно чтения растёт
  // вместе с показанным — иначе подгрузка упёрлась бы в предел чтения.
  const readLimit = Math.max(READ_WINDOW, windowSize + PAGE * 3);
  const messagesRaw = useLiveQuery(async () => {
    const recent = await db.familyMessages
      .where('[familyId+seq]')
      .between([familyId, Dexie.minKey], [familyId, Dexie.maxKey])
      .reverse()
      .limit(readLimit)
      .toArray();
    const pending = await db.familyMessages
      .where('familyId')
      .equals(familyId)
      .filter((m) => m.seq == null)
      .toArray();
    const rows = [...recent, ...pending];
    // Процитированное старше окна — только если его удалили: ленте эта строка
    // не нужна (ordered её отсеет), а цитате надо знать.
    const have = new Set(rows.map((m) => m.clientMsgId));
    const quoted = new Set(rows.flatMap((m) => (m.replyTo && !have.has(m.replyTo.id) ? [m.replyTo.id] : [])));
    const older = await db.familyMessages.bulkGet([...quoted]);
    return [...rows, ...older.filter((m) => m !== undefined && Boolean(m.deletedAt))] as FamilyMessage[];
  }, [familyId, readLimit]);
  const membersRaw = useLiveQuery(() => db.familyMembers.where('familyId').equals(familyId).toArray(), [familyId]);
  const config = useLiveQuery(() => getFamilyConfig(familyId), [familyId]);
  const selfId = config?.selfMemberId;
  // Группы больше нет: отправленное отсюда не уйдёт никогда. Остаётся чтение.
  const gone = Boolean(config?.removedAt || config?.groupDeletedAt);

  // Лента открывается чаще любого другого экрана, и заглушка занимает её
  // целиком. Пока Dexie не ответил, «Пока нет сообщений» — неправда, а
  // выглядит как потерянная переписка.
  const loaded = useLoaded(messagesRaw);
  const memberMap = useMemo(() => Object.fromEntries((membersRaw ?? []).map((m) => [m.id, m])), [membersRaw]);
  const full = useMemo(() => ordered(messagesRaw ?? []), [messagesRaw]);
  const deletedIds = useMemo(
    () => new Set((messagesRaw ?? []).filter((m) => m.deletedAt).map((m) => m.clientMsgId)),
    [messagesRaw],
  );

  // Рисуем ХВОСТ переписки, а не всю её историю.
  //
  // Замер на 1500 сообщениях (переписка семьи примерно за год): 14 000 узлов
  // в DOM, лента высотой 186 000 пикселей, прокрутка вешала вкладку на
  // десятки секунд. Открытый чат почти всегда нужен «с конца», а прошлое
  // догружается по мере подъёма — так устроены все мессенджеры.
  const list = useMemo(
    () => (full.length > windowSize ? full.slice(-windowSize) : full),
    [full, windowSize],
  );
  const hasOlder = full.length > list.length;

  // Реакции: append-only записи; последняя реакция участника на target
  // побеждает (порядок как в ленте: seq, потом pending по времени).
  const { reactionChips, myReactions } = useMemo(() => {
    const raws = (messagesRaw ?? []).filter((m) => m.reaction && !m.deletedAt).sort(msgOrder);
    const perSender = new Map<string, Map<string, string>>(); // target → sender → emoji
    for (const r of raws) {
      const { targetId, emoji } = r.reaction!;
      let m = perSender.get(targetId);
      if (!m) {
        m = new Map();
        perSender.set(targetId, m);
      }
      m.set(r.senderMemberId, emoji);
    }
    const chips = new Map<string, { emoji: string; count: number; mine: boolean }[]>();
    const mine = new Map<string, string>();
    for (const [target, senders] of perSender) {
      const agg = new Map<string, { count: number; mine: boolean }>();
      for (const [sender, emoji] of senders) {
        if (sender === selfId && emoji) mine.set(target, emoji);
        if (!emoji) continue;
        const a = agg.get(emoji) ?? { count: 0, mine: false };
        a.count += 1;
        if (sender === selfId) a.mine = true;
        agg.set(emoji, a);
      }
      if (agg.size) chips.set(target, [...agg.entries()].map(([emoji, a]) => ({ emoji, ...a })));
    }
    return { reactionChips: chips, myReactions: mine };
  }, [messagesRaw, selfId]);

  // Сколько РАЗНЫХ по idx чанков файла уже долетело до этого устройства —
  // для прогресса «Получение X из N» в карточке ещё не собранного файла.
  const fileChunkCounts = useMemo(() => {
    const byFileId = new Map<string, Set<number>>();
    for (const m of messagesRaw ?? []) {
      if (!m.fileChunk) continue;
      let idxs = byFileId.get(m.fileChunk.fileId);
      if (!idxs) {
        idxs = new Set();
        byFileId.set(m.fileChunk.fileId, idxs);
      }
      idxs.add(m.fileChunk.idx);
    }
    return byFileId;
  }, [messagesRaw]);

  // Presence в шапке чата: онлайн-статус собеседника(ов) + «был(а) в сети …».
  const others = useMemo(
    () => (membersRaw ?? []).filter((m) => isAlive(m) && m.id !== selfId),
    [membersRaw, selfId],
  );
  const everyoneElse = (membersRaw ?? []).filter((m) => m.id !== selfId).length;
  // Пока фото сжимается и шифруется (или файл режется на чанки), кнопка
  // занята: на большом вложении это заметная пауза, и без индикации человек
  // жмёт второй раз.
  const [sendingImage, setSendingImage] = useState(false);
  const [sendingFile, setSendingFile] = useState(false);
  const [attachSheetOpen, setAttachSheetOpen] = useState(false);
  const sendingAttachment = sendingImage || sendingFile;
  const [online, setOnline] = useState<string[]>([]);
  const [lastSeen, setLastSeen] = useState<Record<string, string>>({});
  const [now, setNow] = useState(0);
  useEffect(() => subscribePresence(familyId, setOnline), [familyId]);
  useEffect(() => subscribeLastSeen(familyId, setLastSeen), [familyId]);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const raf = requestAnimationFrame(tick); // первый расчёт сразу, вне тела эффекта (purity)
    const id = setInterval(tick, 60_000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(id);
    };
  }, []);
  const onlineSet = useMemo(() => new Set(online), [online]);

  // «Печатает…»: memberId → момент, когда индикатор погаснет.
  const [typingUntil, setTypingUntil] = useState<Record<string, number>>({});
  useEffect(
    () =>
      subscribeTyping(familyId, (memberId) => {
        setTypingUntil((prev) => ({ ...prev, [memberId]: Date.now() + 4000 }));
      }),
    [familyId],
  );
  useEffect(() => {
    if (Object.keys(typingUntil).length === 0) return;
    const id = setInterval(() => {
      setTypingUntil((prev) => {
        const t = Date.now();
        const next = Object.fromEntries(Object.entries(prev).filter(([, until]) => until > t));
        return Object.keys(next).length === Object.keys(prev).length ? prev : next;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [typingUntil]);
  const typers = useMemo(
    () => Object.keys(typingUntil).filter((id) => id !== selfId && memberMap[id] && !memberMap[id].leftAt),
    [typingUntil, selfId, memberMap],
  );

  // Недописанное восстанавливаем сразу при первом рендере: если бы черновик
  // подставлялся эффектом, поле успело бы моргнуть пустым.
  const [text, setText] = useState(() => loadDraft(familyId)?.text ?? '');
  const [actionMsg, setActionMsg] = useState<FamilyMessage | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Цитата: пока человек её не трогал, берём сохранённую в черновике —
  // в нём лежит только идентификатор, само сообщение находится в поднятой
  // из базы переписке. Как только выбор сделан руками, он и показывается.
  const [replyPick, setReplyPick] = useState<{ familyId: string; value: FamilyMessage | null } | null>(null);
  const draftReplyId = loadDraft(familyId)?.replyToId;
  const replyTo =
    replyPick?.familyId === familyId
      ? // Удалили, пока набирали ответ, — цитата не уходит вместе с ним.
        replyPick.value && deletedIds.has(replyPick.value.clientMsgId)
        ? null
        : replyPick.value
      : (draftReplyId && messagesRaw?.find((m) => m.clientMsgId === draftReplyId && !m.deletedAt)) || null;
  const setReplyTo = (value: FamilyMessage | null) => setReplyPick({ familyId, value });
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const wasAtBottom = useRef(true); // то же для докрутки: ей нужно значение, а не перерисовка
  const [viewImage, setViewImage] = useState<string | null>(null);
  const [reads, setReadsState] = useState<Record<string, number>>({});
  useEffect(() => subscribeReads(familyId, setReadsState), [familyId]);
  // Максимальный seq, прочитанный ХОТЬ кем-то из других участников.
  const maxOtherRead = useMemo(
    () => Object.entries(reads).reduce((mx, [id, s]) => (id !== selfId ? Math.max(mx, s) : mx), 0),
    [reads, selfId],
  );
  // До какого места было прочитано в МОМЕНТ ВХОДА. Живое значение сюда не
  // годится: открытый чат тут же отмечает всё прочитанным, и метка исчезла бы
  // раньше, чем человек успел её увидеть. Поэтому запоминаем один раз.
  const [entryMark, setEntryMark] = useState<{ familyId: string; seq: number } | null>(null);
  if (config && entryMark?.familyId !== familyId) {
    setEntryMark({ familyId, seq: config.lastReadSeq ?? 0 });
  }
  const readMark = entryMark?.familyId === familyId ? entryMark.seq : 0;

  // Сколько сообщений не поддалось расшифровке — счётчик живёт вне React
  // (его пополняет движок чата), поэтому подписываемся на него напрямую.
  const lostCount = useSyncExternalStore(
    subscribeUndecrypted,
    () => undecryptedCount(familyId),
    () => 0,
  );

  // Поиск по переписке. Ищем по базе, а не по загруженному окну: нужное почти
  // всегда старше того, что лежит в ленте.
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  useEffect(() => {
    if (!searchOpen) return;
    let cancelled = false;
    // Небольшая пауза: иначе каждая набранная буква прочёсывает историю.
    const id = setTimeout(() => {
      void searchMessages(familyId, query).then((res) => {
        if (!cancelled) setHits(res);
      });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [familyId, query, searchOpen]);

  // Кнопка поиска — в шапке экрана: там её и ищут, и она не отнимает у
  // переписки ни пикселя высоты.
  useEffect(
    () =>
      setScreenAction({
        icon: GFaMagnifyingGlass,
        label: t('Искать в переписке'),
        onPress: () => setSearchOpen(true),
      }),
    [],
  );

  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Высота ленты перед доливкой прошлых сообщений. Ненулевое значение
  // одновременно служит замком: события прокрутки идут пачками, и без него
  // одно касание у верхнего края долило бы сразу несколько страниц.
  const heightBeforeGrow = useRef<number | null>(null);

  // Возврат прокрутки после доливки прошлых сообщений. Слой срабатывает,
  // когда новая разметка уже в DOM, но кадр ещё не нарисован, — человек не
  // видит скачка: сообщение, на которое он смотрел, остаётся под пальцем.
  useLayoutEffect(() => {
    const before = heightBeforeGrow.current;
    if (before === null) return;
    const el = scrollRef.current;
    if (el) el.scrollTop += el.scrollHeight - before;
    heightBeforeGrow.current = null;
  }, [windowSize]);

  // Первое сообщение, которого человек ещё не видел. Своё не считаем: метка
  // «непрочитанные» над собственной репликой выглядела бы нелепо.
  const firstUnreadId = useMemo(() => {
    if (!readMark) {
      // Ноль значит «чат ни разу не открывали»: метка над самым первым
      // сообщением ничего не сообщает — вся переписка и так новая.
      return null;
    }
    // То же правило, что у бейджа и счётчика в списке чатов (isNotable): иначе
    // метка стояла бы над «Вася вошёл в группу», которого список не считал.
    const m = list.find((x) => x.seq != null && x.seq > readMark && x.senderMemberId !== selfId && isNotable(x));
    return m?.clientMsgId ?? null;
  }, [list, readMark, selfId]);

  // Отмечаем прочитанным до последнего seq, когда чат открыт и виден.
  //
  // Первый раз — с паузой. Во-первых, честнее: открыл и сразу ушёл — значит
  // не прочитал. Во-вторых, отметка мгновенно перезаписывала lastReadSeq в
  // базе, и запись входа (entryMark выше) успевала подхватить уже НОВОЕ
  // значение — граница непрочитанного не показывалась вовсе. Гонка редкая, но
  // на медленной базе воспроизводилась стабильно.
  const markedOnce = useRef(false);
  // Возврат на экран — тоже повод: пришедшее, пока окно было в фоне,
  // отмечалось прочитанным только со следующим сообщением.
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const vis = () => document.visibilityState === 'visible' && setShown((n) => n + 1);
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, []);
  useEffect(() => {
    if (document.visibilityState !== 'visible') return;
    const maxSeq = list.reduce((mx, m) => Math.max(mx, m.seq ?? 0), 0);
    if (!maxSeq) return;
    if (markedOnce.current) {
      // Листает старое — новое внизу не видно; отметится, когда вернётся.
      if (atBottom) markSeen(familyId, maxSeq);
      return;
    }
    const id = setTimeout(() => {
      markedOnce.current = true;
      markSeen(familyId, maxSeq);
    }, 1200);
    return () => clearTimeout(id);
  }, [list, familyId, shown, atBottom]);

  // Автоскролл. ВАЖНО: двигаем ТОЛЬКО свой scrollRef (el.scrollTop), а не
  // scrollIntoView — тот прокручивает ВСЕХ предков, что в паре вложенных
  // overflow-контейнеров устраивало «войну скроллов» (заморозка на iOS).
  const didInitialScroll = useRef(false);
  // По последнему сообщению, а не по числу: в переписке длиннее окна ленты
  // новое вытесняет самое старое, и число не меняется. И по последнему с
  // номером: пока моё отправляется, оно стоит последним, чужие — перед ним.
  const lastId = list.at(-1)?.clientMsgId;
  const lastSeq = list.reduce((mx, m) => Math.max(mx, m.seq ?? 0), 0);
  const shownSeq = useRef(0);
  const shownId = useRef<string | undefined>(undefined);
  const feedGoal = useRef<string | null | undefined>(null); // куда крутили в последний раз
  // Где лента стояла. Низ уезжает и сам — раскрылось фото, пришла реакция, — и
  // событие прокрутки застаёт его уехавшим. Ушёл человек или нет, видно по
  // другому: вверх ленту двигает только он.
  const lastTop = useRef(0);
  const scrollFeed = (el: HTMLElement, top: number) => {
    el.scrollTop = top;
    lastTop.current = el.scrollTop;
  };
  // Слой, а не эффект после кадра: сообщения приходят подряд, и событие
  // прокрутки от прошлого успевало встать между новым и докруткой — низ уже
  // уехал, и лента решала, что человек ушёл вверх.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !lastId) return;
    const before = shownSeq.current;
    const lastIsNew = shownId.current !== lastId;
    shownSeq.current = lastSeq;
    shownId.current = lastId;
    // Первый показ ленты. Если есть непрочитанное — встаём на границу, чтобы
    // читать с того места, где остановились, а не отлистывать назад вручную.
    if (!didInitialScroll.current) {
      didInitialScroll.current = true;
      feedGoal.current = firstUnreadId;
      scrollFeed(el, feedTop(el, firstUnreadId));
      // Граница на самом верху — прокрутки нет, и события о ней тоже.
      wasAtBottom.current = nearBottom(el);
      return;
    }
    // Дальше — доскролл к низу при новом сообщении, только если человек был у
    // низа ДО него: мерить сейчас поздно, высокое сообщение само отодвинуло низ.
    // Пришло больше экрана (вернулись в приложение) — встаём на первое чужое из
    // новых, а не мимо него.
    // Сервер лишь подтвердил моё — нового нет, и лента стоит.
    const firstNew = list.find((m) => m.seq != null && m.seq > before && m.senderMemberId !== selfId)?.clientMsgId;
    if (wasAtBottom.current && (lastIsNew || firstNew)) {
      feedGoal.current = firstNew;
      scrollFeed(el, feedTop(el, firstNew));
      wasAtBottom.current = nearBottom(el);
      feedBox.current = readFeedBox(el);
    }
    // list и selfId — того же рендера, что lastId и lastSeq; сами по себе
    // (реакция, правка, отметка о прочтении) ленту не двигают.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastId, lastSeq, firstUnreadId]);

  // Лента сменила высоту. Человек у самого низа — последнее сообщение остаётся
  // над полем ввода; листает — читаемое место стоит на экране: сдвигаем на
  // столько, на сколько уехал верх ленты (полоса задач), а рост поля ввода
  // снизу не трогаем.
  const feedBox = useRef({ top: 0, height: 0 });
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    feedBox.current = readFeedBox(el);
    const ro = new ResizeObserver(() => {
      const was = feedBox.current;
      const now = (feedBox.current = readFeedBox(el));
      const shrunk = Math.max(0, was.height - now.height);
      const below = el.scrollHeight - el.scrollTop - el.clientHeight;
      scrollFeed(el, el.scrollTop + (below - shrunk <= 1 ? shrunk : now.top - was.top));
      if (nearBottom(el)) wasAtBottom.current = true; // высота сменилась без события прокрутки
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Показать сообщение, до которого человек не долистывал: находка поиска или
  // цитата на старое сообщение. Лента держит в разметке только хвост
  // переписки, поэтому сначала разворачиваем её настолько, чтобы нужное
  // попало в окно, и лишь потом прыгаем — иначе прыгать некуда.
  const pendingJump = useRef<string | null>(null);
  function revealMessage(m: FamilyMessage) {
    const idx = full.findIndex((x) => x.clientMsgId === m.clientMsgId);
    if (idx >= 0 && full.length - idx <= windowSize) {
      jumpToMessage(m.clientMsgId);
      return;
    }
    pendingJump.current = m.clientMsgId;
    // Сколько нужно показать: от найденного до конца переписки. Если
    // сообщение старше и предела чтения — берём с запасом, следующий заход
    // эффекта доберёт остальное.
    const need = idx >= 0 ? full.length - idx + 10 : windowSize + PAGE * 4;
    setWin({ familyId, size: Math.max(windowSize, need) });
  }

  // Прыжок к сообщению (тап по цитате): свой scrollTop + подсветка на секунду.
  function jumpToMessage(id: string) {
    const scrollEl = scrollRef.current;
    const node = scrollEl?.querySelector<HTMLElement>(`[data-msg-id="${id}"]`);
    if (!scrollEl || !node) return;
    const nr = node.getBoundingClientRect();
    const sr = scrollEl.getBoundingClientRect();
    scrollEl.scrollTop += nr.top - sr.top - 72;
    // Место отмерено по нынешней ленте: закрытый только что поиск не в счёт.
    feedBox.current = readFeedBox(scrollEl);
    setHighlightId(id);
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlightId(null), 1300);
  }

  // Долистали до нужного сообщения — прыгаем. Пока его нет в разметке, ждём
  // следующего захода: окно растёт постранично. Слой стоит ПОСЛЕ объявления
  // jumpToMessage — иначе вызов идёт по подъёму объявления, а это ошибка
  // правил хуков.
  useLayoutEffect(() => {
    const id = pendingJump.current;
    if (!id) return;
    if (!scrollRef.current?.querySelector(`[data-msg-id="${CSS.escape(id)}"]`)) return;
    pendingJump.current = null;
    jumpToMessage(id);
  }, [list, windowSize]);

  // Черновик пишем сразу при вводе, а не эффектом: человек печатает и тут же
  // уходит на «Участников», и эффект не успевал отработать до размонтирования
  // — сообщение пропадало ровно в том случае, ради которого всё делалось.
  // Запись — десятки байт в localStorage, на нажатие клавиши это незаметно.
  const persistDraft = (nextText: string, nextReply: FamilyMessage | null) => {
    // Правка отправленного — не черновик нового сообщения: она живёт только
    // до ухода с экрана, и затирать ею недописанное было бы обидно.
    if (editingId) return;
    saveDraft(familyId, { text: nextText, replyToId: nextReply?.clientMsgId });
  };

  // Поле ввода растёт под текст: с фиксированной строкой длинное сообщение
  // набиралось в щёлку с внутренней прокруткой, и написанного выше не видно.
  // Потолок — в разметке (max-h), дальше поле прокручивается само.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  async function submit() {
    const body = text.trim();
    if (!body) return;
    if (editingId) {
      const id = editingId;
      endEdit();
      // Текст не тронули — это не правка: пометка «изменено» ушла бы всем.
      if (body !== messagesRaw?.find((m) => m.clientMsgId === id)?.text) await editMessage(familyId, id, body);
    } else {
      setText('');
      clearDraft(familyId);
      const quote = replyTo
        ? {
            id: replyTo.clientMsgId,
            // Снапшот цитаты уезжает в payload сообщения: подпись и сниппет
            // фиксируются на языке автора — как и snippetOf выше.
            name: memberMap[replyTo.senderMemberId]?.displayName || t('Участник'),
            text: snippetOf(replyTo),
          }
        : undefined;
      setReplyTo(null);
      await sendMessage(familyId, body, quote);
    }
  }

  function startEdit(m: FamilyMessage) {
    setEditingId(m.clientMsgId);
    setReplyTo(null);
    setText(m.text);
    setActionMsg(null);
    inputRef.current?.focus();
  }

  /** Правка кончилась — в поле снова недописанное, которое в нём было, с цитатой. */
  function endEdit(): string {
    const draft = loadDraft(familyId)?.text ?? '';
    setEditingId(null);
    setReplyPick(null); // цитата — тоже из черновика
    setText(draft);
    return draft;
  }

  function startReply(m: FamilyMessage) {
    if (gone) return;
    const draft = editingId ? endEdit() : text;
    setReplyTo(m);
    saveDraft(familyId, { text: draft, replyToId: m.clientMsgId });
    setActionMsg(null);
    inputRef.current?.focus();
  }

  async function copyText(m: FamilyMessage) {
    // Шторка закрывается ПОСЛЕ копирования: тактильный щелчок (Haptic)
    // переключается уже после обработчика, и кнопка к этому моменту должна
    // ещё стоять в документе.
    try {
      await navigator.clipboard.writeText(m.text);
      toast(t('Скопировано'));
    } catch {
      toast(t('Не удалось скопировать. Выделите текст вручную'));
    }
    setActionMsg(null);
  }

  async function toggleReaction(m: FamilyMessage, emoji: string) {
    if (gone) return;
    // Шторка закрывается ПОСЛЕ записи реакции — как в copyText: щелчок Haptic
    // приходит уже после обработчика, и кнопка должна ещё стоять в документе.
    const current = myReactions.get(m.clientMsgId);
    await sendReaction(familyId, m.clientMsgId, current === emoji ? '' : emoji);
    setActionMsg(null);
  }

  async function doDelete(m: FamilyMessage) {
    setActionMsg(null);
    // Спрашиваем: удаление необратимо и стирает сообщение у всех, а меню
    // открывается одиночным касанием — промахнуться легко.
    if (!(await confirmAction(t('Удалить сообщение? Оно исчезнет у всех.')))) return;
    if (editingId === m.clientMsgId) endEdit();
    await deleteMessage(familyId, m.clientMsgId);
  }

  /** Несколько снимков за раз: с прогулки или из поездки их всегда пачка, а
   *  выбирать по одному и ждать отправки каждого — занятие на пять минут.
   *  Отправляем последовательно: параллельная отправка перемешала бы порядок
   *  снимков в переписке, а он для фотографий важен. */
  async function handlePickImages(files: File[]) {
    for (const f of files) {
      await handlePickImage(f);
    }
  }

  async function handlePickImage(file: File) {
    // Раньше ошибка глоталась молча: человек выбирал фото, ничего не
    // происходило, и понять почему было невозможно. Молчаливый отказ хуже
    // отказа с текстом — второй хотя бы подсказывает, что делать.
    setSendingImage(true);
    try {
      const dataUrl = await compressImage(file);
      await sendImage(familyId, dataUrl);
    } catch (err) {
      if (err instanceof ImageTooLargeError) {
        toast(t('Файл больше {mb} МБ — выберите поменьше', { mb: Math.round(MAX_INPUT_BYTES / 1024 / 1024) }));
      } else if (err instanceof ImageDecodeError) {
        // Чаще всего это HEIC с айфона, открытый в стороннем браузере: формат
        // системный, и разобрать его умеет не всякий движок.
        toast(t('Не удалось открыть фото. Попробуйте другой файл'));
      } else {
        toast(t('Не удалось отправить фото. Проверьте связь'));
      }
    } finally {
      setSendingImage(false);
    }
  }

  /** Читает файл целиком в dataURL и режет на чанки — sendFile сам решает,
   *  как их отправить (см. familyChat.ts). Ограничение размера — здесь, а не
   *  внутри sendFile: сообщить человеку до траты времени на FileReader. */
  async function handlePickFile(file: File) {
    if (file.size > MAX_FILE_BYTES) {
      toast(t('Файл больше 8 МБ — такой не пройдёт через чат'));
      return;
    }
    setSendingFile(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result as string);
        fr.onerror = () => reject(new Error('read'));
        fr.readAsDataURL(file);
      });
      await sendFile(familyId, { name: file.name, mime: file.type || 'application/octet-stream', size: file.size, dataUrl });
    } catch {
      toast(t('Не удалось отправить файл. Проверьте связь'));
    } finally {
      setSendingFile(false);
    }
  }

  /** Скачивание готового файла: тап по карточке. Программный <a download> —
   *  сама карточка не может быть настоящей ссылкой без конфликта с жестами
   *  пузыря (свайп-ответ, долгое нажатие — меню). */
  function downloadFile(m: FamilyMessage) {
    if (!m.file) return;
    // Молчащий тап хуже отказа с объяснением: человек жмёт снова и снова,
    // не понимая, сломано приложение или файл.
    if (!m.fileData) {
      toast(t('Файл ещё не получен целиком — подождите пару секунд'));
      return;
    }
    // Ссылка — только на встроенный файл: javascript: в href исполнился бы
    // внутри приложения (файл мог прийти и из подложенной копии).
    if (!/^data:/i.test(m.fileData)) return;
    const a = document.createElement('a');
    a.href = m.fileData;
    a.download = m.file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const rec = useVoiceRecorder((dataUrl, dur) => {
    void sendAudio(familyId, dataUrl, dur);
  });

  const headerStatus = (() => {
    if (others.length === 0) return null;
    if (typers.length > 0) {
      const name = memberMap[typers[0]]?.displayName;
      return others.length === 1 ? t('печатает…') : t('{name} печатает…', { name: name || t('Кто-то') });
    }
    if (others.length === 1) {
      return onlineSet.has(others[0].id)
        ? t('в сети')
        : lastSeen[others[0].id] && now
          ? t('был(а) в сети {when}', { when: relTime(lastSeen[others[0].id], now) })
          : t('не в сети');
    }
    return t('{n} в сети', { n: others.filter((o) => onlineSet.has(o.id)).length });
  })();
  const onlineIds = others.filter((o) => onlineSet.has(o.id)).map((o) => o.id);
  const presenceTone: 'typing' | 'online' | 'plain' =
    typers.length > 0 ? 'typing' : onlineIds.length > 0 ? 'online' : 'plain';
  // Статус собеседников живёт в шапке экрана (макет): там он под именем, а
  // строка над лентой отнимала у переписки высоту и повторяла шапку.
  useEffect(() => {
    setChatPresence({ familyId, text: headerStatus, tone: presenceTone, onlineIds });
  });
  useEffect(() => () => setChatPresence(null), [familyId]);

  return (
    // Полная высота под чат от каркаса (Screen fill): лента растёт и скроллится,
    // композер прибит к низу. Без magic-number — высоту даёт родитель.
    <div className="flex h-full min-h-0 flex-col">
      {searchOpen && (
        <div className="mb-2 shrink-0">
          <div className="flex items-center gap-2 rounded-2xl border border-lh-border-strong bg-lh-surface px-3 py-1.5 focus-within:border-lh-accent">
            <GFaMagnifyingGlass size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('Искать в переписке')}
              // 16px, иначе Safari при фокусе увеличивает страницу.
              className="min-w-0 flex-1 bg-transparent py-1.5 text-base outline-none"
            />
            <button
              onClick={() => {
                setSearchOpen(false);
                setQuery('');
                setHits([]);
              }}
              aria-label={t('Закрыть поиск')}
              className={`shrink-0 p-1 text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44}`}
            >
              <GFaXmark size={ICON.inline} />
            </button>
          </div>
          {query.trim().length >= 2 && (
            // Плотный фон и тень: полупрозрачная подложка сливалась с лентой,
            // и находки читались как продолжение переписки.
            <div className="mt-1.5 max-h-56 overflow-y-auto rounded-2xl border border-lh-border-strong bg-lh-surface shadow-lg">
              {hits.length === 0 ? (
                <p className="px-3 py-2.5 text-xs text-lh-text-secondary">{t('Ничего не нашлось')}</p>
              ) : (
                hits.map((h) => (
                  <button
                    key={h.message.clientMsgId}
                    onClick={() => {
                      // Сначала убрать панель, потом мерить, куда прыгать.
                      flushSync(() => setSearchOpen(false));
                      revealMessage(h.message);
                    }}
                    className="flex w-full items-baseline gap-2 border-b border-lh-border/50 px-3 py-2 text-left last:border-0 active:bg-lh-surface-2"
                  >
                    <span className="min-w-0 flex-1 truncate text-xs">
                      <span className="member-color font-medium" style={memberColor(memberMap[h.message.senderMemberId]?.color)}>
                        {memberMap[h.message.senderMemberId]?.displayName || t('Участник')}
                      </span>
                      {': '}
                      {/* Найденное выделяем: в длинной строке иначе не видно,
                          за что она зацепилась. */}
                      {h.message.text.slice(Math.max(0, h.from - 24), h.from)}
                      <mark className="rounded bg-lh-accent/25 text-lh-text-primary">{h.message.text.slice(h.from, h.to)}</mark>
                      {h.message.text.slice(h.to, h.to + 40)}
                    </span>
                    <span className="shrink-0 text-2xs text-lh-text-secondary">
                      {now ? dayLabel(h.message.createdAt, now) : ''}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}
      {lostCount > 0 && (
        // Тонкая строка, а не карточка: потеря редкая, но знать о ней человек
        // должен. Крестик убирает счётчик — сообщения от этого не вернутся,
        // но и висеть вечно предупреждению незачем.
        <div className="mb-2 flex shrink-0 items-center gap-2 rounded-xl bg-warning/10 px-3 py-2 text-xs leading-snug text-warning">
          <span className="min-w-0 flex-1">
            {t('Не удалось прочитать сообщений: {n}. Они зашифрованы ключом, которого нет на этом устройстве.', {
              n: lostCount,
            })}
          </span>
          <button
            onClick={() => clearUndecrypted(familyId)}
            aria-label={t('Скрыть')}
            className={`shrink-0 p-1 active:opacity-40 ${HIT_SLOP_44}`}
          >
            <GFaXmark size={ICON.inline} />
          </button>
        </div>
      )}
      {/* overscroll-contain: флик до края ленты НЕ чейнится в App-контейнер —
          без этого на iOS-momentum «война скроллов» с предком насыщала
          main-thread и чат замирал после прокруток вверх-вниз. */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          // Фото занимает место, только когда раскрылось, — уже после докрутки:
          // дотягиваемся до той же цели, вверх не уходим. load не всплывает,
          // поэтому ловим на пути вниз.
          onLoadCapture={(e) => {
            const el = e.currentTarget;
            if (wasAtBottom.current) scrollFeed(el, Math.max(el.scrollTop, feedTop(el, feedGoal.current)));
          }}
          onScroll={(e) => {
            const el = e.currentTarget;
            const below = el.scrollHeight - el.scrollTop - el.clientHeight;
            setShowJump(below > 320);
            if (below < NEAR_BOTTOM) wasAtBottom.current = true;
            else if (el.scrollTop < lastTop.current) wasAtBottom.current = false;
            lastTop.current = el.scrollTop;
            setAtBottom(below < NEAR_BOTTOM);
            // Дошли до верха окна — доливаем предыдущую страницу переписки.
            // Высоту запоминаем ДО дорисовки: восстановлением позиции займётся
            // слой ниже, уже после того как новые сообщения окажутся в разметке.
            if (hasOlder && el.scrollTop < 240 && heightBeforeGrow.current === null) {
              heightBeforeGrow.current = el.scrollHeight;
              growWindow();
            }
          }}
          className="h-full overflow-y-auto overscroll-contain px-1"
        >
          {list.length === 0 ? (
            loaded && (
              <p className="py-12 text-center text-sm text-lh-text-secondary">{t('Пока нет сообщений. Напишите первым!')}</p>
            )
          ) : (
            // justify-end: короткая переписка живёт у композера, как во всех
            // мессенджерах, а не болтается в середине экрана. Ритм отступов —
            // по сериям (см. sameGroup), а не одинаковой прокладкой.
            <div className="flex min-h-full flex-col justify-end py-2">
              {/* Явный признак, что переписка длиннее показанного: без него
                  подгрузка на подъёме выглядит как случайность. */}
              {hasOlder && (
                <div className="flex items-center justify-center py-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-lh-surface-2/70 px-3 py-1 text-2xs text-lh-text-secondary">
                    <GFaCircleNotch size={ICON.inline} className="animate-spin" />
                    {t('Загружаю прошлые сообщения…')}
                  </span>
                </div>
              )}
              {list.map((m, i) => {
                const sameGroup = (a: FamilyMessage | undefined, b: FamilyMessage) =>
                  Boolean(
                    a &&
                      !a.system &&
                      !b.system &&
                      a.senderMemberId === b.senderMemberId &&
                      dayKey(a.createdAt) === dayKey(b.createdAt),
                  );
                const groupStart = !sameGroup(list[i - 1], m);
                const groupEnd = !sameGroup(list[i + 1] as FamilyMessage | undefined, m);
                const divider =
                  i === 0 || dayKey(list[i - 1].createdAt) !== dayKey(m.createdAt) ? (
                    <div key={`d-${m.clientMsgId}`} className="flex items-center justify-center py-1.5">
                      <span className="rounded-full bg-lh-surface px-3 py-1 text-xs text-lh-text-secondary">
                        {now ? dayLabel(m.createdAt, now) : ''}
                      </span>
                    </div>
                  ) : null;
                // Граница прочитанного: всё, что ниже, пришло после прошлого
                // захода. Линия с подписью — как в почте и мессенджерах.
                const unreadMark =
                  m.clientMsgId === firstUnreadId ? (
                    <div key={`u-${m.clientMsgId}`} className="flex items-center gap-2 py-2">
                      <span className="h-px flex-1 bg-lh-accent/30" />
                      <span className="px-1 text-xs text-lh-accent">
                        {t('Непрочитанные')}
                      </span>
                      <span className="h-px flex-1 bg-lh-accent/30" />
                    </div>
                  ) : null;
                if (m.system) {
                  return (
                    <div key={m.clientMsgId} data-msg-id={m.clientMsgId} className="mt-2">
                      {divider}
                      {unreadMark}
                      {/* Полупрозрачная плашка: служебные события не должны
                          весить столько же, сколько живые сообщения. */}
                      <div className="py-0.5 text-center">
                        <span className="inline-block rounded-full bg-lh-surface-2/70 px-3 py-1 text-xs text-lh-text-secondary">{systemMessageText(m)}</span>
                      </div>
                    </div>
                  );
                }
                const own = m.senderMemberId === selfId;
                const author = memberMap[m.senderMemberId];
                const chips = reactionChips.get(m.clientMsgId);
                return (
                  <div key={m.clientMsgId} className={groupStart ? 'mt-2.5' : 'mt-0.5'}>
                    {divider}
                    {unreadMark}
                    <div data-msg-id={m.clientMsgId}>
                      <MessageRow
                        m={m}
                        own={own}
                        // В личном чате собеседник один — его имя над каждой
                        // серией было бы повтором шапки. Считаем всех, кто
                        // был в группе, а не только живых: иначе реплики
                        // исключённого шли бы без имени, как реплики собеседника.
                        authorName={everyoneElse > 1 ? (author?.displayName ?? null) : null}
                        authorColor={author?.color ?? null}
                        author={everyoneElse > 1 ? (author ?? null) : null}
                        groupStart={groupStart}
                        groupEnd={groupEnd}
                        highlight={highlightId === m.clientMsgId}
                        chips={chips}
                        maxOtherRead={maxOtherRead}
                        quoteGone={Boolean(m.replyTo && deletedIds.has(m.replyTo.id))}
                        fileReceived={m.file ? (fileChunkCounts.get(m.file.fileId)?.size ?? 0) : 0}
                        // Без группы из меню остаётся «Копировать»: фото и
                        // голосовому предложить нечего.
                        onMenu={(msg) => (!gone || msg.text) && setActionMsg(msg)}
                        onReply={startReply}
                        onHeart={(msg) => void toggleReaction(msg, '❤️')}
                        onOpenImage={setViewImage}
                        onDownloadFile={downloadFile}
                        onJumpTo={jumpToMessage}
                        onToggleChip={(msg, emoji) => void toggleReaction(msg, emoji)}
                      />
                    </div>
                  </div>
                );
              })}
              {/* Подсказка внутри ленты, а не над ней: стоя отдельной плашкой,
                  она занимала половину экрана телефона, и переписки в первый
                  день пользования было почти не видно. Здесь она попадается
                  на глаза при открытии и уезжает при первой же прокрутке. */}
              <Hint
                id="chat-gestures"
                title={t('Жесты чата')}
                className="mt-3"
                items={
                  isTouch
                    ? [
                        { icon: GFaArrowRight, text: <>{t('Проведите по сообщению вправо — ответить')}</> },
                        { icon: GFaHeartSolid, text: <>{t('Двойное касание — быстрое ❤️')}</> },
                        { icon: GFaHandPointer, text: <>{t('Касание или удержание — меню: реакции, копировать, править')}</> },
                      ]
                    : [
                        { icon: GFaArrowRight, text: <>{t('Потяните сообщение мышью вправо — ответить')}</> },
                        { icon: GFaHeartSolid, text: <>{t('Двойной клик — быстрое ❤️')}</> },
                        { icon: GFaHandPointer, text: <>{t('Клик — меню: реакции, копировать, править')}</> },
                      ]
                }
              />
              <div ref={bottomRef} />
            </div>
          )}
        </div>
        {showJump && (
          <button
            type="button"
            aria-label={t('К последним сообщениям')}
            onClick={() => {
              const el = scrollRef.current;
              feedGoal.current = null; // дотягиваться теперь до низа, а не до первого нового
              if (el) el.scrollTop = el.scrollHeight;
            }}
            className={`absolute bottom-3 right-2 flex size-10 items-center justify-center rounded-full border border-lh-border-strong bg-lh-surface-2/95 text-lh-text-secondary shadow-lg shadow-black/20 active:scale-95 ${HIT_SLOP_44_POSITIONED}`}
          >
            <GFaAnglesDown size={ICON.action} />
          </button>
        )}
      </div>

      {/* z-20: поле ввода выше подложки раскрытой полосы задач (TaskStrip) —
          одно касание и сворачивает её, и ставит курсор. */}
      {!gone && <div className="relative z-20 shrink-0 border-t border-lh-border bg-lh-bg">
        {editingId && (
          <div className="flex items-center gap-2 px-1 pt-2 text-sm text-lh-text-secondary">
            <GFaPen size={ICON.inline} className="shrink-0 text-lh-accent" />
            <span className="flex-1">{t('Редактирование сообщения')}</span>
            <button
              onClick={endEdit}
              aria-label={t('Отменить редактирование')}
              className={`p-1 active:opacity-60 ${HIT_SLOP_44}`}
            >
              <GFaXmark size={ICON.inline} />
            </button>
          </div>
        )}
        {replyTo && (
          <div className="flex items-center gap-2 px-1 pt-2 text-sm">
            <GFaReply size={ICON.inline} className="shrink-0 text-lh-accent" />
            <div className="min-w-0 flex-1 border-l-2 border-lh-accent pl-2">
              <p className="text-xs font-semibold text-lh-accent">
                {memberMap[replyTo.senderMemberId]?.displayName || t('Участник')}
              </p>
              <p className="truncate text-xs text-lh-text-secondary">{snippetOf(replyTo)}</p>
            </div>
            <button
              onClick={() => {
                setReplyTo(null);
                persistDraft(text, null);
              }}
              aria-label={t('Отменить ответ')}
              className={`p-1 text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44}`}
            >
              <GFaXmark size={ICON.inline} />
            </button>
          </div>
        )}
        {rec.recording ? (
          <div className="flex items-center gap-3 px-2 py-2">
            <button
              onClick={rec.cancel}
              aria-label={t('Отменить запись')}
              className="flex size-11 shrink-0 items-center justify-center rounded-full bg-danger/15 text-danger active:scale-95"
            >
              <GFaTrashCan size={ICON.action} />
            </button>
            <div className="flex flex-1 items-center gap-2 text-sm">
              <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-danger" />
              <span className="font-mono tabular-nums">{fmtDur(rec.elapsed)}</span>
              <span className="text-lh-text-secondary">{t('запись…')}</span>
            </div>
            <button
              onClick={rec.stop}
              aria-label={t('Отправить голосовое')}
              className="flex size-11 shrink-0 items-center justify-center rounded-full bg-lh-accent text-lh-bg active:scale-95"
            >
              <GFaArrowUp size={ICON.action} />
            </button>
          </div>
        ) : (
          // Одна цельная капсула во всю ширину экрана: скрепка внутри слева,
          // отправка/микрофон внутри справа, до краёв — по 6px, только чтобы
          // скругление не резалось об рамку экрана. Никаких отдельно висящих
          // кнопок и широких полей — просьба Влада «на всю длину» буквально.
          <div className="px-1.5 py-2">
            <input
              ref={imageRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (files.length) void handlePickImages(files);
              }}
            />
            <input
              ref={docRef}
              type="file"
              accept="*/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handlePickFile(f);
              }}
            />
            <div className="flex w-full items-end rounded-[22px] border border-lh-border bg-lh-surface-2 transition-[border-color,box-shadow] focus-within:border-lh-accent focus-within:ring-2 focus-within:ring-lh-accent/20">
              <button
                onClick={() => setAttachSheetOpen(true)}
                disabled={sendingAttachment}
                aria-label={sendingAttachment ? t('Вложение отправляется') : t('Прикрепить')}
                aria-busy={sendingAttachment || undefined}
                className="flex size-11 shrink-0 select-none items-center justify-center self-end rounded-full text-lh-text-secondary active:text-lh-accent disabled:opacity-50"
              >
                {sendingAttachment ? (
                  <GFaCircleNotch size={ICON.base} className="animate-spin motion-reduce:animate-none" />
                ) : (
                  <GFaPaperclip size={ICON.base} />
                )}
              </button>
              <textarea
                ref={inputRef}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  persistDraft(e.target.value, replyTo);
                  if (e.target.value.trim()) sendTyping(familyId);
                }}
                onKeyDown={(e) => {
                  // На тач-устройствах Enter = перенос строки (отправка — кнопкой):
                  // экранная клавиатура ставит «ввод», а не «отправить».
                  if (e.key === 'Enter' && !e.shiftKey && !isTouch) {
                    e.preventDefault();
                    void submit();
                  }
                }}
                rows={1}
                placeholder={t('Сообщение…')}
                // Шрифт не меньше 16px: на iOS поле с мелким шрифтом заставляет
                // Safari при фокусе увеличить всю страницу, и после набора она
                // остаётся увеличенной — чат «уезжает» за край экрана.
                className="max-h-40 min-h-[44px] min-w-0 flex-1 resize-none bg-transparent py-2.5 pl-0.5 pr-2 text-base leading-snug outline-none placeholder:text-lh-text-secondary"
              />
              {text.trim() || !rec.supported ? (
                <button
                  onClick={() => void submit()}
                  disabled={!text.trim()}
                  aria-label={t('Отправить')}
                  className={`m-1 flex size-9 shrink-0 select-none items-center justify-center self-end rounded-full bg-lh-accent text-lh-bg disabled:opacity-40 active:scale-95 ${HIT_SLOP_44}`}
                >
                  <GFaArrowUp size={ICON.action} />
                </button>
              ) : (
                <button
                  onClick={() => {
                    // start() возвращает причину, если запись не началась.
                    // Раньше это терялось, и кнопка выглядела сломанной.
                    void rec.start().then((error) => {
                      if (error) toast(t(error));
                    });
                  }}
                  aria-label={t('Записать голосовое')}
                  // Макет: микрофон — золотая пиктограмма без заливки; круг
                  // появляется у «Отправить», когда есть что отправлять.
                  className={`m-1 flex size-9 shrink-0 select-none items-center justify-center self-end rounded-full text-lh-accent active:scale-95 active:opacity-70 ${HIT_SLOP_44}`}
                >
                  <GFaMicrophone size={ICON.base} />
                </button>
              )}
            </div>
          </div>
        )}
      </div>}

      <Sheet open={attachSheetOpen} onClose={() => setAttachSheetOpen(false)} title={t('Вложение')}>
        <div className="space-y-2 pb-2">
          <button
            onClick={() => {
              setAttachSheetOpen(false);
              imageRef.current?.click();
            }}
            className="flex w-full items-center gap-3 rounded-xl bg-lh-surface-2 p-3.5 text-left active:opacity-80"
          >
            <GFaImage size={ICON.inline} className="text-lh-accent" />
            {t('Фото')}
          </button>
          <button
            onClick={() => {
              setAttachSheetOpen(false);
              docRef.current?.click();
            }}
            className="flex w-full items-center gap-3 rounded-xl bg-lh-surface-2 p-3.5 text-left active:opacity-80"
          >
            <GFaFile size={ICON.inline} className="text-lh-accent" />
            {t('Файл')}
          </button>
          <button
            onClick={() => {
              setAttachSheetOpen(false);
              onNewTask();
            }}
            className="flex w-full items-center gap-3 rounded-xl bg-lh-surface-2 p-3.5 text-left active:opacity-80"
          >
            <TasksIcon size={ICON.inline} className="text-lh-accent" />
            {t('Задача')}
          </button>
        </div>
      </Sheet>

      {/* Меню сообщения (макет): само сообщение над затемнённой лентой,
          реакции капсулой над ним, действия карточкой под ним. Не шторка
          снизу: видно, К ЧЕМУ относится меню, и палец рядом с пузырём. */}
      {actionMsg && <MessageMenu
        m={actionMsg}
        own={actionMsg.senderMemberId === selfId}
        mine={myReactions.get(actionMsg.clientMsgId)}
        onClose={() => setActionMsg(null)}
        onReact={gone ? undefined : (emoji) => void toggleReaction(actionMsg, emoji)}
        onReply={gone ? undefined : () => startReply(actionMsg)}
        onCopy={actionMsg.text ? () => void copyText(actionMsg) : undefined}
        onEdit={
          !gone && actionMsg.senderMemberId === selfId && !actionMsg.image && !actionMsg.audio && !actionMsg.file
            ? () => startEdit(actionMsg)
            : undefined
        }
        onDelete={!gone && actionMsg.senderMemberId === selfId ? () => void doDelete(actionMsg) : undefined}
      />}

      {/* Фото на весь экран (тап по фото в ленте). Общий компонент с задачами:
          там снимков у одной записи бывает несколько, здесь всегда один —
          счётчик и листание в этом случае не появляются. */}
      {viewImage && <PhotoViewer photos={[viewImage]} onClose={() => setViewImage(null)} />}
    </div>
  );
}

/** Цвет участника для класса member-color (index.css): в тёмной теме он
 *  подмешан к цвету текста, в светлой — muted (PROTOCOL §1.8). */
function memberColor(color: string | null | undefined): CSSProperties | undefined {
  return color ? ({ '--member-color': color } as CSSProperties) : undefined;
}

function MessageMenu({
  m,
  own,
  mine,
  onClose,
  onReact,
  onReply,
  onCopy,
  onEdit,
  onDelete,
}: {
  m: FamilyMessage;
  own: boolean;
  mine: string | undefined;
  onClose: () => void;
  onReact?: (emoji: string) => void;
  onReply?: () => void;
  onCopy?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const row = 'flex h-12 w-full items-center justify-between gap-4 px-4 text-left text-base active:bg-lh-surface';
  const preview = m.text ? m.text : snippetOf(m);
  // Чем нажали в последний раз — для защиты от второго тапа ниже.
  const pointerType = useRef('');
  // Клавиатура остаётся открытой (фокус с поля ввода не уводим, как у Sheet
  // на main) и накрывает низ меню: оно во весь layout-вьюпорт, а клавиатура
  // поверх него. Нижний отступ растёт на её высоту — меню встаёт по центру
  // видимой части и долистывается до последнего пункта.
  const keyboardInset = useKeyboardInset();
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('Сообщение')}
      onClick={onClose}
      onPointerDownCapture={(e) => {
        pointerType.current = e.pointerType;
      }}
      // Меню открывается через 300 мс после тапа по сообщению, и второй тап
      // медленного двойного касания (❤️) попадал бы уже в реакцию или пункт
      // меню. Пока идёт появление, клики гасим — как у Sheet на въезде.
      // Пропускаем только мышь и клавиатуру (detail 0): двойной тап — жест
      // сенсорного экрана, а клик мышью Playwright приходит сразу после
      // появления меню, и проявление без сдвига не заставляет его ждать.
      // Именно «кроме мыши», а не «только палец»: второй тап, начатый ещё по
      // пузырю, неявно захвачен им — pointerdown сюда не доходит, тип остаётся
      // пустым, а клик всё равно может прийти в пункт меню под пальцем.
      onClickCapture={(e) => {
        const entering = e.currentTarget
          .getAnimations()
          .some((a) => (a as CSSAnimation).animationName === 'fade-in');
        if (!entering || pointerType.current === 'mouse' || e.detail === 0) return;
        e.stopPropagation();
        e.preventDefault();
      }}
      // Прокрутка вместо центровки: при justify-center высокое меню на низком
      // экране (телефон боком) срезалось сверху без возможности долистать.
      className="fixed inset-0 z-[60] flex animate-fade-in flex-col overflow-y-auto overscroll-none bg-black/55 p-4 backdrop-blur-[2px]"
      // 16 — это p-4 (шаг 4px), не 1rem: корень 17px.
      style={keyboardInset ? { paddingBottom: keyboardInset + 16 } : undefined}
    >
      {/* Закрыть без действия — для читалки (в меню иначе только реакции и
          пункты). Фокус сюда же — только без тача: дальше по меню можно идти
          клавишами (Tab, Enter). На таче фокус остаётся в поле ввода, как на
          main, и экранная клавиатура не прячется от каждого открытия меню. */}
      <button type="button" onClick={onClose} autoFocus={!isTouch} className="sr-only">
        {t('Закрыть')}
      </button>
      <div
        // Гасим только клики по самим блокам: пустое место обёртки рядом с
        // ними — то же затемнение, тап туда закрывает меню.
        onClick={(e) => {
          if (e.target !== e.currentTarget) e.stopPropagation();
        }}
        className={`m-auto flex w-full max-w-lg flex-col gap-2 ${own ? 'items-end' : 'items-start'}`}
      >
        {!m.system && onReact && (
          // Шесть кнопок по 44 с gap-1 и p-1.5 — 298px с рамкой, а на 320px
          // под меню 288 (p-4 по бокам): кнопки сжимались до ~42. Уже 360px
          // зазор и поле капсулы на полшага меньше — 284px; shrink-0 держит
          // кнопку 44×44, центры соседей в 46px друг от друга (PROTOCOL §5.1).
          <div className="flex gap-1 rounded-full border border-lh-border bg-lh-surface-2 p-1.5 shadow-[var(--shadow-pop)] max-[359px]:gap-0.5 max-[359px]:p-1">
            {REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => onReact(emoji)}
                aria-label={t('Реакция {emoji}', { emoji })}
                aria-pressed={mine === emoji}
                className={`relative flex size-11 shrink-0 items-center justify-center rounded-full text-lg transition-transform active:scale-90 ${
                  mine === emoji ? 'bg-lh-accent-dim ring-1 ring-lh-accent/50' : ''
                }`}
              >
                {emoji}
                {/* Реакция — переключатель: щёлкает (PROTOCOL §6.4). */}
                <Haptic />
              </button>
            ))}
          </div>
        )}
        <div
          className={`max-w-[78%] rounded-[18px] px-3.5 py-2.5 ring-1 ring-lh-accent/35 ${
            own ? 'rounded-br-md bg-lh-accent text-lh-bg' : 'rounded-bl-md border border-lh-border bg-lh-surface text-lh-text-primary'
          }`}
        >
          <p className="line-clamp-5 text-base leading-snug whitespace-pre-wrap break-words">{preview}</p>
        </div>
        <div className="w-60 divide-y divide-lh-border overflow-hidden rounded-2xl border border-lh-border bg-lh-surface-2 shadow-[var(--shadow-pop)]">
          {onReply && (
            <button type="button" onClick={onReply} className={row}>
              {t('Ответить')}
              <GFaReply size={ICON.inline} className="text-lh-text-secondary" />
            </button>
          )}
          {onCopy && (
            <button type="button" onClick={onCopy} className={`relative ${row}`}>
              {t('Копировать')}
              <GFaCopy size={ICON.inline} className="text-lh-text-secondary" />
              <Haptic />
            </button>
          )}
          {onEdit && (
            <button type="button" onClick={onEdit} className={row}>
              {t('Редактировать')}
              <GFaPen size={ICON.inline} className="text-lh-text-secondary" />
            </button>
          )}
          {onDelete && (
            <button type="button" onClick={onDelete} className={`${row} text-danger`}>
              {t('Удалить')}
              <GFaTrashCan size={ICON.inline} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
