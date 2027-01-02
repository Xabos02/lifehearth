import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { format } from 'date-fns';
import { addDaysKey, dateLocale, todayKey, toKey } from '../../lib/dates';
import { getLang, t } from '../../lib/i18n';
import { marked } from 'marked';
import {
  GFaBold,
  GFaCamera,
  GFaCheck,
  GFaEllipsis,
  GFaFont,
  GFaHeading,
  GFaItalic,
  GFaKeyboard,
  GFaListOl,
  GFaListUl,
  GFaMicrophone,
  GFaPaperclip,
  GFaRotateLeft,
  GFaRotateRight,
  GFaSquareCheck,
  GFaStrikethrough,
  GFaThumbtack,
  GFaTrashCan,
} from '../../components/ui/glyphs';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { Screen } from '../../components/layout/Screen';
import { useKeyboardInset } from '../../hooks/useKeyboardInset';
import { isIOS, useSpeechInput } from '../../hooks/useSpeechInput';
import { askConsent, hasConsent } from '../../lib/consent';
import { Sheet } from '../../components/ui/Sheet';
import { Hint } from '../../components/ui/Hint';
import { db } from '../../db/db';
import {
  caretAtLineStart,
  caretLineHasText,
  caretOffset,
  holdRange,
  normalizeEditor,
  rangeAtOffset,
  setCaretAtOffset,
} from './editorDom';
import { isRefused, shouldCapitalize, type CapitalizeMemo } from '../../lib/autocapitalize';
import { closestChecklistItem, DONE_ATTR, hitCheckbox, toggleChecklist, toggleItem } from './checklist';
import { sanitizeNoteHtml } from './sanitize';
import { linkifyIn, rememberOwnLinks } from './linkify';
import { clipboardHtmlToNoteHtml, plainTextToNoteHtml } from './pasteHtml';
import { NoteAttachments } from './NoteAttachments';
import { NoteHistory } from './noteHistory';
import { dropUnsaved, keepUnsaved, recoverUnsaved } from './unsavedNote';
import { MAX_FILE_BYTES, formatFileSize, groupNoteAttachments, planNoteFileChunks, type NoteAttachment } from '../../lib/noteFiles';
import {
  assembleNotePhotos,
  dataUrlToBlob,
  inlinePhotos,
  lightenHtml,
  lightenNote,
  markPhotos,
  photoLinks,
  type MovedPhoto,
} from '../../lib/notePhotos';
import { ImageTooLargeError, MAX_INPUT_BYTES, compressImage } from '../../lib/image';
import { useToast } from '../../components/ui/toastContext';
import { create, remove, restore, uid, update } from '../../db/repo';
import { ICON } from '../../components/ui/icons';
import { IconButton } from '../../components/ui/IconButton';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { chooseAction, confirmAction } from '../../components/ui/confirmStore';
import { buzz } from '../../lib/feedback';
import { fitsServer } from '../../lib/sync';
import { getSyncConfig } from '../../lib/syncState';
import { saveBeforeReload } from '../../lib/updateReload';
import { noteSearch } from './noteSearch';
import { NoteOutRows } from './NoteOutRows';
import { readOut, type NoteOut } from './noteText';

const AUTOSAVE_MS = 600;
const NO_FILES = { cards: [] as NoteAttachment[], photos: new Map<string, string>() };

/** Команды, которые пересобирают блок вокруг каретки, а не красят выделение. */
const BLOCK_COMMANDS = new Set(['insertUnorderedList', 'insertOrderedList', 'formatBlock']);

/** Заголовок заметки = первая непустая строка её текста (как в iOS).
 *  Без жёсткого лимита: режем лишь на 300 символов — защита от «заголовка» в
 *  абзац, но обычные длинные названия сохраняются целиком. */
function deriveTitle(text: string): string {
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t) return t.slice(0, 300);
  }
  return '';
}

/** Что сейчас в редакторе — в том виде, в каком заметка ложится в базу. */
function readEditor(el: HTMLElement) {
  const text = el.innerText ?? '';
  // Заметка из одной фотографии: innerText пуст, но содержимое есть —
  // и сохранить её надо, и в списке ей нужен хоть какой-то заголовок.
  const hasImage = Boolean(el.querySelector('img'));
  return {
    title: deriveTitle(text) || (hasImage ? t('Фото') : ''),
    content: sanitizeNoteHtml(el.innerHTML),
    empty: !text.trim() && !hasImage,
  };
}

/** Открыть ссылку из заметки.
 *
 *  Страница — новой вкладкой: заметка остаётся открытой, возврат к ней —
 *  одним движением. Почта и телефон — через location: их адрес браузер
 *  отдаёт системе и своего окна для них не заводит, а window.open на таком
 *  адресе в части браузеров оставляет пустую вкладку.
 *
 *  Что вернул window.open, НЕ смотрим. С noopener он по спецификации всегда
 *  возвращает null — и в Chromium, и в WebKit. Раньше null принимали за
 *  «окно заблокировано» и уходили на ту же страницу через location: сайт
 *  открывался дважды, а само приложение уезжало с заметки (аудит 18.11.2026,
 *  N3). Чтобы блокировщику было не к чему придраться, открываем по click —
 *  это жест пользователя в любом движке.
 *
 *  Протокол здесь НЕ проверяем, и это намеренно: в DOM редактора содержимое
 *  попадает только через sanitizeNoteHtml (три места выше), а его хук уже
 *  снял href со всем, кроме http(s)/mailto/tel. Вторая проверка тут
 *  создавала бы вид, что сюда может прийти что-то ещё. */
function openLink(href: string): void {
  if (/^https?:/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
  else window.location.href = href;
}

/** «Изменено сегодня в 12:40» — подпись под шапкой (облик Abacus, макет 05).
 *  День относительный: сегодня / вчера / «12 нояб.»;
 *  год — только у прошлогодних, внутри года он шум. */
function editedLabel(iso: string): string {
  const d = new Date(iso);
  const key = toKey(d);
  const today = todayKey();
  const ru = getLang() === 'ru';
  const sameYear = key.slice(0, 4) === today.slice(0, 4);
  const when =
    key === today
      ? t('сегодня')
      : key === addDaysKey(today, -1)
        ? t('вчера')
        : format(d, ru ? (sameYear ? 'd MMM' : 'd MMM yyyy') : sameYear ? 'MMM d' : 'MMM d, yyyy', {
            locale: dateLocale(),
          });
  return t('Изменено {when} в {time}', { when, time: format(d, 'HH:mm') });
}

function ToolBtn({
  onClick,
  label,
  active,
  bare,
  gold,
  className = '',
  children,
}: {
  onClick: () => void;
  label: string;
  /** Подсветка «формат включён». У кнопок-действий (отмена) состояния нет. */
  active?: boolean;
  /** Кнопка полосы: без собственной подложки — полоса спокойная, подложка
   *  появляется только у активного состояния (как в Apple Notes). */
  bare?: boolean;
  /** Золотой глиф — «Скрыть клавиатуру», как в макете 05. Пропом, а не
   *  className: цвет из className проигрывал бы цвету варианта. */
  gold?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      // не отдаём фокус из редактора — иначе пропадёт выделение
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      // rounded-lh-sm (10px) — скругление кнопок полосы в макете 05.
      className={`flex size-11 items-center justify-center rounded-lh-sm transition-colors ${
        active
          ? 'bg-lh-accent-dim text-lh-accent'
          : `${gold ? 'text-lh-accent' : 'text-lh-text-primary'} ${bare ? '' : 'bg-lh-surface-2'} active:bg-lh-surface-2`
      } ${className}`}
    >
      {children}
    </button>
  );
}

export function NoteEditorPage() {
  const { id: routeId } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  // Папка, в которой нажали «+». В ref, а не в state: значение нужно внутри
  // flush, который вызывается по таймеру и из обработчика ухода со страницы —
  // там актуальность важнее реактивности.
  const folderRef = useRef<string | null>(searchParams.get('folder'));
  const navigate = useNavigate();
  const isNew = routeId === 'new';

  const editorRef = useRef<HTMLDivElement>(null);
  const savedIdRef = useRef<string | null>(null);
  /** Штамп версии, которую редактор сейчас показывает (своей или пришедшей).
   *  По нему отличаем правку с ДРУГОГО устройства от собственного
   *  автосохранения — иначе каждое своё сохранение выглядело бы как чужое. */
  const knownAtRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  // Счётчик правок: touch() его увеличивает. Запись снимает «есть
  // несохранённое», только если за время записи счётчик не сдвинулся, —
  // иначе буква, набранная ровно во время записи, считалась сохранённой и
  // пропадала (аудит 18.11.2026, N1).
  const editsRef = useRef(0);
  const deletedRef = useRef(false);
  const initializedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pinnedRef = useRef(false);
  // Очередь записей: следующая стартует, когда закончилась предыдущая. Так
  // новая заметка не создаётся дважды, а снимок, сделанный во время
  // создания, пишется уже в неё. Обещание очереди ждут «Готово», «Удалить» и
  // перезагрузка обновления.
  const savingRef = useRef<Promise<void>>(Promise.resolve());
  // Правка, снимок которой уже стоит в очереди: второй вызов подряд (уход
  // фокуса и тут же «Готово», visibilitychange и pagehide) не пишет то же самое.
  const queuedRef = useRef(-1);
  // Экран закрывается. С закрытого экрана запись новой заметки не должна
  // переводить адрес на /notes/<id>: это возвращало человека в заметку, из
  // которой он только что вышел (аудит, NEW-N-1 и N4).
  const leavingRef = useRef(false);
  // Подменять адрес экрана на /notes/<id> созданной заметки можно, только
  // пока человек на этом адресе. Ссылка «‹ Заметки» сначала меняет адрес и
  // лишь потом закрывает экран: в этот промежуток запись подменяла уже /notes
  // и возвращала в заметку. Адрес экрана — не обязательно /notes/new: так же
  // создаётся заметка на адресе удалённой или ненайденной.
  const routeRef = useRef(routeId);
  const stillHere = () => !leavingRef.current && window.location.pathname.endsWith(`/notes/${routeRef.current}`);
  // Ушли не в «Заметки» (тап по уведомлению) — прошлый поиск там больше не ждёт.
  useEffect(
    () => () => {
      if (!/\/notes(\/|$)/.test(window.location.pathname)) noteSearch.query = '';
    },
    [],
  );
  const flushRef = useRef<() => Promise<void>>(() => Promise.resolve());
  // Последняя автозаглавная — чтобы человек мог её отменить (см. autocapitalize.ts).
  const capMemo = useRef<CapitalizeMemo | null>(null);

  // Фото тяжёлой заметки лежат кусками (lib/notePhotos), в её тексте — превью.
  // Полный снимок показываем поверх него, в srcset: в заметку он не попадает
  // (sanitize выбрасывает), а src остаётся тем, что ляжет в базу.
  const photoUrlsRef = useRef(new Map<string, string>());
  /** Ссылки на фото в содержимом, которое редактор загрузил или записал. Фото,
   *  которого среди них больше нет, убрали здесь — поэтому набор обновляется при
   *  каждой подмене содержимого, а не только при записи. */
  const linksRef = useRef(new Set<string>());

  const [pinned, setPinned] = useState(false);
  const [saved, setSaved] = useState(false);
  // Дата изменения под шапкой — как в Apple Notes. null, пока существующая
  // заметка не загрузилась: мигать сегодняшней датой на чужой заметке нельзя.
  const [editedAt, setEditedAt] = useState<string | null>(isNew ? new Date().toISOString() : null);
  // Активность кнопок форматирования для подсветки в тулбаре.
  const [active, setActive] = useState({
    bold: false, italic: false, ul: false, ol: false,
    strike: false, h2: false, quote: false, checklist: false,
  });
  // Панель «Aa»: стили текста спрятаны за одной кнопкой, как в Apple Notes, —
  // полоса остаётся из семи понятных входов без горизонтального скролла.
  const [formatOpen, setFormatOpen] = useState(false);
  // Меню «⋯» шапки: диктовка и удаление (облик Abacus, макет 05, решение Влада
  // 20.11.2026 — корзина и микрофон ушли из шапки сюда).
  // Открытое меню держит снимок заметки: «Поделиться» и «Сделать задачей» по
  // нажатию уже ничего не читают и не ждут.
  const [menu, setMenu] = useState<NoteOut | null>(null);
  const [history] = useState(() => new NoteHistory());

  // Заголовок, приехавший блоком. Заголовок заметки — её первая строка
  // (deriveTitle), и обычно это «голый» текст до первого блока: стиль ему даёт
  // база .note-editor. Но у заметок со старых версий, из синка и из фикстур
  // первая строка лежит в <div>/<p> — список показывал её заголовком, а
  // редактор рисовал обычным текстом. Атрибут на самом редакторе включает
  // стиль заголовка у такого первого блока (index.css); в текст заметки он не
  // попадает, структура документа не меняется. Второй атрибут — заголовок
  // «голым» текстом: по нему тело отступает от заголовка на 16px (макет 05) —
  // у текстового узла своего края нет. Наблюдаем только детей корня: любая
  // правка, меняющая первый блок, проходит через них.
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const mark = () => {
      let first = el.firstChild;
      while (first?.nodeType === Node.TEXT_NODE && !first.textContent?.trim()) first = first.nextSibling;
      el.toggleAttribute(
        'data-title-block',
        first instanceof HTMLElement && (first.tagName === 'DIV' || first.tagName === 'P'),
      );
      el.toggleAttribute('data-bare-title', first?.nodeType === Node.TEXT_NODE);
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(el, { childList: true });
    return () => observer.disconnect();
  }, []);

  // Пересчитываем активные форматы по текущему выделению (в обработчике, не в
  // рендере). Тротл: selectionchange стреляет на каждый символ, а 4 вызова
  // queryCommandState на iOS дороги — на длинной заметке подвешивали ввод.
  const activeThrottle = useRef(0);
  const syncActive = useCallback(() => {
    const now = Date.now();
    if (now - activeThrottle.current < 200) return;
    activeThrottle.current = now;
    const el = editorRef.current;
    const sel = document.getSelection();
    if (!el || !sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) return;
    // Блочные форматы queryCommandState не отдаёт — смотрим по DOM вокруг
    // каретки. queryCommandValue('formatBlock') на Safari возвращает пустую
    // строку внутри списков, поэтому на него полагаться нельзя.
    const anchor = sel.anchorNode;
    const host = anchor instanceof Element ? anchor : anchor?.parentElement;
    setActive({
      bold: document.queryCommandState('bold'),
      italic: document.queryCommandState('italic'),
      ul: document.queryCommandState('insertUnorderedList'),
      ol: document.queryCommandState('insertOrderedList'),
      strike: document.queryCommandState('strikeThrough'),
      h2: Boolean(host?.closest('h2')),
      quote: Boolean(host?.closest('blockquote')),
      checklist: Boolean(closestChecklistItem(anchor)),
    });
  }, []);

  // Подсветка следует за курсором/выделением, пока редактор открыт.
  useEffect(() => {
    document.addEventListener('selectionchange', syncActive);
    return () => document.removeEventListener('selectionchange', syncActive);
  }, [syncActive]);

  // Заглавная буква в начале строки и пункта списка. Вешаем НАТИВНЫЙ
  // beforeinput: у React-обёртки над этим событием нет inputType, без которого
  // не отличить набор с клавиатуры от вставки, автозамены или диктовки —
  // поднимать регистр надо только в первом случае.
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const onBeforeInput = (e: Event) => {
      const ev = e as InputEvent;
      if (ev.inputType === 'historyUndo' || ev.inputType === 'historyRedo') return; // см. travel
      history.beforeInput(el, ev);
      rememberOwnLinks(el);
      // Человек стёр символ — возможно, ровно нашу подстановку. Помечаем и
      // ждём: если следом придёт та же буква в то же место, значит он с нами
      // не согласен и настаивает на строчной.
      if (ev.inputType.startsWith('deleteContent')) {
        if (capMemo.current) capMemo.current.undone = true;
        return;
      }
      if (ev.inputType !== 'insertText') return;
      const here = caretOffset(el) ?? -1;
      if (isRefused(capMemo.current, ev.data ?? '', here)) {
        capMemo.current = null; // уважили отказ — дальше эта позиция обычная
        return;
      }
      if (!shouldCapitalize(el, document.getSelection(), ev.data)) return;
      ev.preventDefault();
      // execCommand, а не ручная правка DOM: он сам двигает каретку.
      document.execCommand('insertText', false, ev.data!.toUpperCase());
      capMemo.current = { char: ev.data!, offset: caretOffset(el) ?? -1, undone: false };
    };
    // Набранный адрес становится ссылкой по пробелу и по переносу строки —
    // как в Apple Notes. На `input`, а не на `beforeinput`: ждём, пока пробел
    // уже встанет, иначе каретка оказалась бы ВНУТРИ новой ссылки и всё
    // набранное дальше приклеивалось бы к ней.
    //
    // Обходим весь редактор, а не только слово под кареткой: после переноса
    // строки каретка уже в новом блоке, а дописанный адрес остался в
    // предыдущем. Обход дешевле разбора «где именно каретка» и к тому же
    // подбирает адрес, набранный раньше. Текст при этом не меняется ни на
    // символ — только оборачивается, поэтому смещение каретки остаётся верным.
    const onInput = (e: Event) => {
      const ev = e as InputEvent;
      const kind = ev.inputType;
      if (kind === 'insertText' ? ev.data !== ' ' : kind !== 'insertParagraph' && kind !== 'insertLineBreak') {
        return;
      }
      const at = caretOffset(el);
      if (linkifyIn(el) && at !== null) setCaretAtOffset(el, at);
    };
    el.addEventListener('beforeinput', onBeforeInput);
    el.addEventListener('input', onInput);
    return () => {
      el.removeEventListener('beforeinput', onBeforeInput);
      el.removeEventListener('input', onInput);
    };
  }, [history]);

  useEffect(() => {
    pinnedRef.current = pinned;
  }, [pinned]);

  /** Полные снимки — на свои превью. Зовётся на каждую смену содержимого:
   *  загрузка, чужая правка, отмена и вставка приносят превью без них. */
  const showPhotos = useCallback(() => {
    for (const img of editorRef.current?.querySelectorAll<HTMLImageElement>('img[data-photo]') ?? []) {
      const url = photoUrlsRef.current.get(img.dataset.photo!);
      if (url && !img.hasAttribute('srcset')) img.setAttribute('srcset', url);
    }
  }, []);
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const urls = photoUrlsRef.current;
    const observer = new MutationObserver(showPhotos);
    observer.observe(el, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, [showPhotos]);

  /** Фото — в куски, если записанный текст тяжёлый, и отметки об убранных и
   *  вернувшихся. content — то, что лежит в базе и на экране.
   *
   *  Снимки, переехавшие в куски, подменяем и в редакторе, и в истории отмен:
   *  иначе каждое автосохранение несло бы их в тексте и переводило заново. */
  const settlePhotos = useCallback(
    async (content: string) => {
      const id = savedIdRef.current;
      const at = knownAtRef.current;
      if (!id || !at) return;
      try {
        const moved = await lightenNote(id, at);
        if (knownAtRef.current !== at) return; // пока переводили, подхватили чужую правку
        if (moved) {
          knownAtRef.current = moved.at;
          const bySrc = new Map(moved.photos.map((p): [string, MovedPhoto] => [p.full, p]));
          const el = editorRef.current;
          for (const img of el ? [...el.querySelectorAll('img'), ...history.images()] : []) {
            const p = bySrc.get(img.getAttribute('src') ?? '');
            if (!p) continue;
            if (!photoUrlsRef.current.has(p.id)) photoUrlsRef.current.set(p.id, URL.createObjectURL(dataUrlToBlob(p.full)));
            img.dataset.photo = p.id;
            img.setAttribute('srcset', photoUrlsRef.current.get(p.id)!);
            img.setAttribute('src', p.preview);
          }
        }
        const was = linksRef.current;
        linksRef.current = photoLinks(moved?.content ?? content);
        await markPhotos(id, was, linksRef.current);
      } catch {
        // Заметка уже записана, какой была: кончилось место — останется тяжёлой,
        // и об этом скажет «Главная». Следующее сохранение попробует снова.
      }
    },
    [history],
  );

  // Одноразовая загрузка в редактор: live-binding вреден — автосейв перетёр бы
  // поле под руками. Удалённую по URL заметку трактуем как ненайденную.
  useEffect(() => {
    if (isNew) {
      editorRef.current?.focus();
      // Страницу перезагрузили раньше, чем новая заметка записалась: открываем
      // её, а не пустой лист.
      void recoverUnsaved().then((id) => {
        if (id && !dirtyRef.current && stillHere()) navigate(`/notes/${id}`, { replace: true });
      });
      return;
    }
    if (!routeId || initializedRef.current || savedIdRef.current) return;
    let cancelled = false;
    void recoverUnsaved().then(() => db.notes.get(routeId)).then((n) => {
      if (cancelled || !n || n.deletedAt || initializedRef.current) return;
      initializedRef.current = true;
      savedIdRef.current = n.id;
      knownAtRef.current = n.updatedAt;
      setPinned(n.pinned);
      setEditedAt(n.updatedAt);
      if (editorRef.current) {
        const raw = n.content || '';
        // Заметки v1 хранили markdown, новый редактор работает с HTML. Старый
        // контент (без HTML-тегов) конвертируем в HTML и помечаем dirty — он
        // один раз пересохранится в новом формате, а не сломается при правке.
        const looksHtml = /<\/?[a-z][^>]*>/i.test(raw);
        // Markdown-ом считаем только то, в чём есть markdown: заголовок,
        // маркер списка, цитата, **жирный**, ссылка. Иначе под конвертацию
        // попадала ОБЫЧНАЯ заметка из одной строки — у неё тегов нет вовсе
        // (первая строка хранится «голой», это и есть заголовок), и при
        // следующем открытии marked заворачивал её в <p>: заголовок переставал
        // быть заголовком, а «5 * 3 * 2» превращалось в курсив.
        const looksMarkdown =
          /^\s{0,3}(?:#{1,6} |[-*+] |\d+\. |> )/m.test(raw) || /\*\*|__|\[[^\]]+\]\(/.test(raw);
        if (looksHtml || !raw || !looksMarkdown) {
          // Санитайз и на входе в DOM: innerHTML исполняет <img onerror> и
          // грузит внешние src из подложенного файла копии или старой версии.
          editorRef.current.innerHTML = sanitizeNoteHtml(raw);
        } else {
          editorRef.current.innerHTML = sanitizeNoteHtml(marked.parse(raw, { async: false }) as string);
          dirtyRef.current = true;
        }
        linksRef.current = photoLinks(raw);
        // Старая тяжёлая заметка переезжает при открытии — в очереди записей,
        // чтобы не разойтись с первым же сохранением.
        savingRef.current = savingRef.current.then(() => settlePhotos(raw));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [routeId, isNew, navigate, settlePhotos]);

  const toast = useToast();

  // Правка, пришедшая с другого устройства.
  //
  // Содержимое грузится в редактор ОДИН раз (см. эффект выше): живая привязка
  // перетирала бы текст под руками при автосохранении. Обратная сторона —
  // приехавшая правка не показывалась вовсе, пока экран открыт: владелец
  // добавлял фото в заметку на телефоне, а на маке его не было до перезапуска
  // приложения.
  //
  // Компромисс по цене ошибки: подхватываем молча только когда перетирать
  // нечего — нет несохранённых правок и курсор не в тексте. Иначе просто
  // говорим, что версия разошлась: чужой текст поверх набираемого не кладём
  // ни при каких условиях.
  const [remoteChanged, setRemoteChanged] = useState(false);
  const liveNote = useLiveQuery(
    () => (isNew || !routeId ? undefined : db.notes.get(routeId)),
    [routeId, isNew],
  );
  useEffect(() => {
    if (!liveNote || liveNote.deletedAt || !initializedRef.current) return;
    // Не позже показанной — своя: запрос отвечает с опозданием, а запись и перевод
    // фото меняют время дважды подряд.
    if (!liveNote.updatedAt || liveNote.updatedAt <= (knownAtRef.current ?? '')) return;
    const el = editorRef.current;
    if (!el) return;
    const typing = dirtyRef.current || document.activeElement === el;
    if (typing) {
      setRemoteChanged(true);
      return;
    }
    el.innerHTML = sanitizeNoteHtml(liveNote.content || '');
    linksRef.current = photoLinks(liveNote.content || '');
    history.reset();
    knownAtRef.current = liveNote.updatedAt;
    setEditedAt(liveNote.updatedAt);
    setPinned(liveNote.pinned);
    setRemoteChanged(false);
  }, [liveNote, isNew, history]);

  // Имя папки в подписи под шапкой («Изменено сегодня в 12:40 · Работа»).
  // Новая заметка ещё не в базе — её папка пока только в адресе (?folder=).
  const folderId = liveNote ? liveNote.folderId : searchParams.get('folder');
  const folderName = useLiveQuery(async () => {
    if (!folderId) return null;
    const f = await db.noteFolders.get(folderId);
    return f && !f.deletedAt ? f.name : null;
  }, [folderId]);

  // Записать текст заметки. Снимок берётся СРАЗУ, синхронно: при уходе с
  // экрана редактора к моменту записи уже нет. Сама запись встаёт в очередь
  // за идущей. Возвращает обещание всей очереди.
  const flush = useCallback((): Promise<void> => {
    const el = editorRef.current;
    const seq = editsRef.current;
    if (deletedRef.current || !dirtyRef.current || !el || queuedRef.current === seq) {
      return savingRef.current;
    }
    queuedRef.current = seq;
    const { title, content, empty } = readEditor(el);
    const write = async () => {
      try {
        if (deletedRef.current) return;
        if (savedIdRef.current) {
          await update(db.notes, savedIdRef.current, {
            title,
            content,
            pinned: pinnedRef.current,
            // Заметку удалили на другом устройстве, а здесь в неё дописывают:
            // правка возвращает её, а не уходит следом в Корзину под
            // «Сохранено». Своё удаление сюда не доходит (deletedRef).
            deletedAt: null,
          });
          // Свою же запись не должны принять за чужую: запоминаем её штамп.
          knownAtRef.current = (await db.notes.get(savedIdRef.current))?.updatedAt ?? null;
        } else if (!empty) {
          // Пустую новую заметку не сохраняем (как в iOS).
          const created = await create(db.notes, {
            title,
            content,
            tags: [],
            pinned: pinnedRef.current,
            folderId: folderRef.current,
          });
          savedIdRef.current = created.id;
          // Новая заметка дальше живёт как открытая из списка: правку с
          // другого устройства подхватываем или предупреждаем о ней. Без этого
          // её не было видно, а первая же набранная буква стирала её везде
          // (аудит, N7).
          initializedRef.current = true;
          knownAtRef.current = created.updatedAt;
          if (stillHere()) navigate(`/notes/${created.id}`, { replace: true });
        }
        // Флаг «есть несохранённое» снимаем ТОЛЬКО после успешной записи и
        // только если за время записи ничего не набрали. Раньше он снимался до
        // записи, и упавшее сохранение уже не повторялось: текст оставался на
        // экране, но в базу не попадал никогда.
        if (editsRef.current === seq) {
          dirtyRef.current = false;
          dropUnsaved();
          setSaved(true);
        }
        await settlePhotos(content);
      } catch {
        // Не молчим: на экране текст цел, и человек должен знать, что его надо
        // сохранить ещё раз (или освободить место), а не закрывать заметку.
        // Если экран уже закрыт, «на экране цел» было бы неправдой.
        toast(
          leavingRef.current
            ? t('Не удалось сохранить последние правки заметки')
            : t('Не удалось сохранить заметку. Текст на экране цел — попробуйте ещё раз'),
        );
      } finally {
        if (queuedRef.current === seq) queuedRef.current = -1;
      }
    };
    const next = savingRef.current.then(write);
    savingRef.current = next;
    return next;
  }, [navigate, toast, settlePhotos]);

  const touch = useCallback(() => {
    editsRef.current += 1;
    dirtyRef.current = true;
    setSaved(false);
    setEditedAt(new Date().toISOString());
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void flush(), AUTOSAVE_MS);
  }, [flush]);

  const toolbarRef = useRef<HTMLDivElement>(null);
  const keyboardInset = useKeyboardInset();

  // === Фото и файлы ===

  const fileInputRef = useRef<HTMLInputElement>(null);
  // «Камера» полосы (макет 05): своё поле с capture — сразу съёмка, а выбор из
  // медиатеки и файлы остаются за скрепкой.
  const cameraInputRef = useRef<HTMLInputElement>(null);
  // Куда смотрела каретка в момент нажатия кнопки: системный пикер уводит
  // фокус, и к возвращению выбранного файла выделение уже потеряно.
  const caretBeforePickRef = useRef<number | null>(null);
  // Нажатие, начавшееся на ссылке: открываем его на click и только если
  // палец не уехал — иначе прокрутка, начатая со ссылки, уводила бы в браузер.
  const linkTapRef = useRef<{ href: string; x: number; y: number } | null>(null);

  // id заметки для живого запроса вложений. routeId, а не savedIdRef: ref не
  // реактивен, а после первого сохранения новая заметка получает настоящий
  // адрес через navigate(replace) — и запрос оживает сам.
  const noteId = isNew ? null : (routeId ?? null);
  const files = useLiveQuery(
    async () => {
      if (!noteId) return NO_FILES;
      const rows = await db.noteFiles.where('noteId').equals(noteId).toArray();
      return { cards: groupNoteAttachments(rows), photos: assembleNotePhotos(rows) };
    },
    [noteId],
    NO_FILES,
  );
  useEffect(() => {
    const urls = photoUrlsRef.current;
    for (const [id, full] of files.photos) if (!urls.has(id)) urls.set(id, URL.createObjectURL(dataUrlToBlob(full)));
    showPhotos();
  }, [files, showPhotos]);
  // Фото, которое стоит в тексте, карточкой не повторяем. Ссылку потеряли (на
  // прежней версии фото вырезали и вставили) — карточка его и сохранит. До
  // загрузки заметки не знаем, что в тексте, — и не мигаем десятком карточек.
  const attachments = useMemo(() => {
    const inText = photoLinks(liveNote?.content ?? '');
    return liveNote ? files.cards.filter((f) => !inText.has(f.fileId)) : [];
  }, [files, liveNote]);

  /** id заметки, создав запись при необходимости: вложению нужен носитель.
   *  Сначала обычный flush (он же создаст заметку с текстом), а пустую под
   *  вложение создаём отдельно — flush пустых не пишет, и это правильно для
   *  текста, но файл сам по себе уже содержимое. */
  const ensureNote = useCallback(async (): Promise<string | null> => {
    if (!savedIdRef.current) {
      dirtyRef.current = true;
      await flush();
    }
    if (!savedIdRef.current) {
      const created = await create(db.notes, {
        title: '',
        content: '',
        tags: [],
        pinned: pinnedRef.current,
        folderId: folderRef.current,
      });
      savedIdRef.current = created.id;
      initializedRef.current = true;
      knownAtRef.current = created.updatedAt;
      if (stillHere()) navigate(`/notes/${created.id}`, { replace: true });
    }
    return savedIdRef.current;
  }, [flush, navigate]);

  /** Фото — инлайн в текст, в позицию каретки (как в Apple Notes). Сжатие то
   *  же, что в чате и «Местах»: длинная сторона 1024, JPEG 0.6. */
  const addPhoto = useCallback(
    async (file: File) => {
      const el = editorRef.current;
      if (!el) return;
      let dataUrl: string;
      try {
        dataUrl = await compressImage(file);
      } catch (err) {
        toast(
          err instanceof ImageTooLargeError
            ? t('Фото больше {mb} МБ — выберите поменьше', {
                mb: Math.round(MAX_INPUT_BYTES / 1024 / 1024),
              })
            : t('Не удалось открыть фото. Попробуйте другой файл'),
        );
        return;
      }
      const img = `<img src="${dataUrl}" alt="">`;
      // Фото тяжёлой заметки переезжают в куски, но превью остаются в тексте, а его
      // сервер берёт только целиком: не помещаются и они — с этим снимком заметка
      // перестала бы уходить на другие устройства вовсе.
      if ((await getSyncConfig())?.enabled) {
        const note = savedIdRef.current && (await db.notes.get(savedIdRef.current));
        const heavy = readEditor(el).content + img;
        if (
          !fitsServer({ ...(note || {}), content: heavy }) &&
          !fitsServer({ ...(note || {}), content: (await lightenHtml('', heavy)).content }) &&
          // Главная кнопка — не вставлять; закрыли мимо кнопок — тоже нет.
          (await chooseAction({
            title: t('Заметка станет слишком тяжёлой'),
            message: t(
              'С этим фото она не поместится на сервере и останется только на этом устройстве — вместе со всем, что допишете потом. Лучше вставьте фото в другую заметку.',
            ),
            confirmLabel: t('Не вставлять'),
            cancelLabel: t('Всё равно вставить'),
            danger: false,
          })) !== false
        )
          return;
      }
      el.focus();
      const at = caretBeforePickRef.current;
      if (at !== null) setCaretAtOffset(el, at);
      else {
        // Каретки не было (кнопку нажали, не заходя в текст) — фото в конец.
        const sel = document.getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      history.mark(el);
      // После картинки — свой абзац: иначе текст, набранный следом, ложился
      // «голым» узлом в корень редактора, а базовый стиль корня — заголовок.
      document.execCommand('insertHTML', false, `${img}<div><br></div>`);
      touch();
    },
    [toast, touch, history],
  );

  /** Файл — вложение под текстом, чанками в noteFiles (см. lib/noteFiles). */
  const addFile = useCallback(
    async (file: File) => {
      if (file.size > MAX_FILE_BYTES) {
        toast(t('Файл больше {size} — выберите поменьше', { size: formatFileSize(MAX_FILE_BYTES) }));
        return;
      }
      const dataUrl = await new Promise<string>((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(String(fr.result));
        fr.onerror = () => rej(new Error('read'));
        fr.readAsDataURL(file);
      }).catch(() => null);
      if (dataUrl === null) {
        toast(t('Не удалось прочитать файл. Попробуйте другой'));
        return;
      }
      const id = await ensureNote();
      if (!id) return;
      const chunks = planNoteFileChunks(
        id,
        uid(),
        { name: file.name || t('файл'), mime: file.type, size: file.size },
        dataUrl,
      );
      // Одной транзакцией: место, кончившееся на середине, оставляло в заметке
      // обрывок файла, который не открыть, — и ни слова об этом.
      try {
        await db.transaction('rw', db.noteFiles, async () => {
          for (const chunk of chunks) await create(db.noteFiles, chunk);
        });
      } catch {
        toast(t('Не удалось сохранить файл: похоже, на устройстве кончилось место.'));
      }
    },
    [ensureNote, toast],
  );

  /** Удалить вложение: мягко, каждый чанк — синк разнесёт удаление по
   *  устройствам так же, как разносил сам файл. */
  const deleteAttachment = useCallback(async (fileId: string) => {
    if (!(await confirmAction(t('Удалить файл из заметки?')))) return;
    const rows = await db.noteFiles.where('fileId').equals(fileId).toArray();
    for (const r of rows) await remove(db.noteFiles, r.id);
  }, []);

  // «Камера» следует за текстом: при наборе курсор уезжает под клавиатуру /
  // панель форматирования, а контейнер сам не скроллится — докручиваем
  // #app-scroll так, чтобы каретка оставалась в видимой зоне.
  const keepCaretVisible = useCallback(() => {
    requestAnimationFrame(() => {
      const scroller = document.getElementById('app-scroll');
      const el = editorRef.current;
      const sel = document.getSelection();
      if (!scroller || !el || !sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) return;
      const range = sel.getRangeAt(0).cloneRange();
      range.collapse(false);
      let rect = range.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) {
        // Пустая строка: у схлопнутого range нет геометрии — берём её у блока строки.
        const node = sel.anchorNode;
        const near = node instanceof Element ? node : node?.parentElement;
        if (!near) return;
        rect = near.getBoundingClientRect();
      }
      // Видимая зона: visualViewport учитывает клавиатуру iOS; снизу вычитаем
      // панель форматирования (если она выше края вьюпорта), сверху — шапку.
      const vv = window.visualViewport;
      const vvBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const toolbarTop = toolbarRef.current?.getBoundingClientRect().top ?? Infinity;
      // 52: над панелью ещё плашка «Сохранено» — 36px высоты и 12px до панели.
      const bottom = Math.min(vvBottom, toolbarTop) - 52;
      const top = (vv?.offsetTop ?? 0) + 108;
      if (rect.bottom > bottom) scroller.scrollTop += rect.bottom - bottom;
      else if (rect.top < top) scroller.scrollTop -= top - rect.top;
    });
  }, []);

  /** Отмена и возврат — по своей истории (noteHistory). Нечего отменять —
   *  заметка не тронута: дату не двигаем и не сохраняем. */
  const travel = useCallback(
    (back: boolean) => {
      const el = editorRef.current;
      if (!el || !(back ? history.undo(el) : history.redo(el))) return;
      activeThrottle.current = 0; // мимо тротла — см. exec ниже
      syncActive();
      touch();
      keepCaretVisible();
    },
    [history, syncActive, touch, keepCaretVisible],
  );

  // Отмена мимо кнопки: меню браузера, встряхивание и жест тремя пальцами на
  // iPhone. Стек браузера про подменённое содержимое не знает — ведём их туда же.
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const onHistory = (e: Event) => {
      const kind = (e as InputEvent).inputType;
      if (kind !== 'historyUndo' && kind !== 'historyRedo') return;
      e.preventDefault();
      travel(kind === 'historyUndo');
    };
    el.addEventListener('beforeinput', onHistory);
    return () => el.removeEventListener('beforeinput', onHistory);
  }, [travel]);

  // Автонумерация как в задачах: Enter после строки «N. текст» начинает новую
  // с «N+1. »; Enter на пустом пункте «N. » убирает маркер (выход из списка).
  // Настоящие <ol>/<ul> (кнопка в тулбаре) браузер продолжает сам — не трогаем.
  const handleEditorKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // По коду клавиши, а не по букве: в русской раскладке на ней «я».
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.code === 'KeyZ' || (e.ctrlKey && e.code === 'KeyY'))) {
      e.preventDefault();
      travel(e.code === 'KeyZ' && !e.shiftKey);
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey) {
      if (e.key === 'Enter') keepCaretVisible();
      return;
    }
    const el = editorRef.current;
    const sel = document.getSelection();
    if (!el || !sel || sel.rangeCount === 0 || !sel.isCollapsed) return;
    const anchor = sel.anchorNode;
    if (!anchor || !el.contains(anchor)) return;
    // Каретка «между блоками» (anchorNode — сам редактор): iOS так ставит её
    // после Enter на пустой строке. Автонумерации тут нет — обычный перенос.
    if (anchor === el) {
      keepCaretVisible();
      return;
    }
    const host = anchor instanceof Element ? anchor : anchor.parentElement;
    if (host?.closest('li')) {
      // Внутри настоящего списка нумерацию ведёт браузер. Но делит он пункт
      // ВМЕСТЕ С АТРИБУТАМИ: новый пункт чек-листа приезжал уже отмеченным —
      // зачёркнутым и серым, а прогресс в списке показывал «2 из 2» на
      // незакрытом деле. Снимаем отметку с пункта, в котором каретка окажется
      // после деления.
      const done = closestChecklistItem(anchor);
      if (done?.getAttribute(DONE_ATTR) === '1') {
        requestAnimationFrame(() => {
          const next = closestChecklistItem(document.getSelection()?.anchorNode ?? null);
          if (!next || next === done) return;
          next.removeAttribute(DONE_ATTR);
          touch();
        });
      }
      keepCaretVisible();
      return;
    }
    // Блок текущей строки — ближайший предок, чей родитель сам редактор
    // (строки contentEditable — это <div>; первая строка — голые текст-узлы).
    // КРИТИЧНО не выйти за пределы редактора: range шире него превратил бы
    // «стирание маркера» в удаление куска страницы (мёртвый UI до перезагрузки).
    let block: Node = anchor;
    while (block.parentNode !== el) {
      if (!block.parentNode) {
        keepCaretVisible();
        return; // структура неожиданная — не трогаем DOM
      }
      block = block.parentNode;
    }
    const r = document.createRange();
    r.setStart(block, 0);
    r.setEnd(anchor, sel.anchorOffset);
    const line = r.toString();
    const m = /^(\d+)\.\s(.*)$/.exec(line);
    if (!m) {
      keepCaretVisible();
      return; // строка не вида «N. …» — обычный перенос
    }
    e.preventDefault();
    history.mark(el);
    const [, numStr, rest] = m;
    if (rest.trim() === '') {
      // Пустой пункт — стираем маркер и остаёмся на строке.
      sel.removeAllRanges();
      sel.addRange(r);
      document.execCommand('delete');
    } else {
      document.execCommand('insertParagraph');
      document.execCommand('insertText', false, `${Number(numStr) + 1}. `);
    }
    touch();
    keepCaretVisible();
  };

  useLayoutEffect(() => {
    flushRef.current = flush;
    routeRef.current = routeId;
  }, [flush, routeId]);

  // Сохранение при уходе с экрана.
  //
  // useLayoutEffect, а не useEffect: в очистке обычного эффекта React уже
  // отцепил ref, editorRef.current там null, и flush выходил, ничего не
  // записав, — с самого появления этого кода. В очистке layout-эффекта
  // редактор ещё в документе, и снимок текста верный. Пустые зависимости —
  // чтобы очистка шла один раз, при уходе, а не на каждой смене flush (он
  // меняется вместе с адресом). Уход «назад» системой, тап по уведомлению —
  // всё, что уводит с экрана без снятия фокуса, — раньше терял набранное с
  // последней паузы, а новую заметку целиком (аудит, N2).
  useLayoutEffect(() => {
    leavingRef.current = false; // StrictMode в разработке монтирует экран дважды
    const unregister = saveBeforeReload(() => flushRef.current());
    return () => {
      leavingRef.current = true;
      clearTimeout(timerRef.current);
      void flushRef.current().finally(unregister);
    };
  }, []);

  // Уход приложения в фон: из фона iPhone может выгрузить его без единого
  // события, и набранное с последней паузы пропало бы. pagehide — уход со
  // страницы целиком.
  useEffect(() => {
    const away = (e: Event) => {
      if (e.type === 'visibilitychange' && document.visibilityState !== 'hidden') return;
      clearTimeout(timerRef.current);
      // Перезагрузка и закрытое окно обрывают запись в базу — сперва копия,
      // которая пишется синхронно (unsavedNote).
      const el = editorRef.current;
      if (el && dirtyRef.current && !deletedRef.current) {
        const { title, content, empty } = readEditor(el);
        const id = savedIdRef.current;
        if (id || !empty) keepUnsaved({ id, title, content, pinned: pinnedRef.current, folderId: folderRef.current });
      }
      void flushRef.current();
    };
    document.addEventListener('visibilitychange', away);
    window.addEventListener('pagehide', away);
    return () => {
      document.removeEventListener('visibilitychange', away);
      window.removeEventListener('pagehide', away);
    };
  }, []);

  // Голосовой ввод: распознанное встаёт туда, где был курсор, и запускает тот
  // же автосейв, что и обычный набор (touch → flush). Курсора не было —
  // своей строкой в конец. Фокус не забираем: он поднял бы клавиатуру.
  const blurCaretRef = useRef<Range | null>(null);
  // Для «Сделать задачей» — выделение целиком, а не одно место.
  const blurSelectionRef = useRef<Range | null>(null);
  const insertVoice = useCallback(
    (text: string) => {
      const el = editorRef.current;
      if (!el) return;
      history.mark(el);
      const focused = document.activeElement === el;
      const at = focused ? (document.getSelection()?.getRangeAt(0) ?? null) : blurCaretRef.current;
      // Корень вместо строки — заметку за это время перерисовали (правка с
      // другого устройства), и прежнего места в ней нет.
      if (at && at.endContainer !== el && el.contains(at.endContainer)) {
        at.collapse(false);
        const { endContainer: node, endOffset: i } = at;
        const [before, after] = node instanceof Text ? [node.data[i - 1] ?? '', node.data[i] ?? ''] : ['', ''];
        at.insertNode(
          document.createTextNode(`${/\S/.test(before) ? ' ' : ''}${text}${/[\p{L}\p{N}]/u.test(after) ? ' ' : ''}`),
        );
        at.collapse(false);
      } else {
        const existing = (el.innerText ?? '').trim();
        el.appendChild(document.createTextNode((existing ? ' ' : '') + text));
        // Голый текст в конце корня редактор рисует заголовочным кеглем —
        // продиктованное ложилось в заметку 24-м жирным. normalizeEditor
        // заворачивает его в обычную строку.
        normalizeEditor(el);
      }
      touch();
    },
    [touch, history],
  );

  // Диктовка — пункт меню «⋯», а не кнопка шапки (решение Влада 20.11.2026).
  // Поведение прежней кнопки микрофона (MicButton): распознавание браузера —
  // после согласия, на iPhone — подсказка про микрофон клавиатуры, где нет ни
  // того, ни другого — пункта нет. Своя копия вместо MicButton: запуск здесь
  // из меню, а остановка — с места «⋯» в шапке, пока идёт запись.
  const voice = useSpeechInput({ onResult: insertVoice });
  const canDictate = voice.supported || isIOS();
  const dictate = () => {
    setMenu(null);
    if (!voice.supported) {
      toast(t('Для диктовки нажмите 🎤 на клавиатуре iPhone (рядом с пробелом) и говорите — текст появится в поле.'));
      return;
    }
    if (hasConsent()) voice.start();
    else void askConsent('voice').then((ok) => ok && voice.start());
  };

  const openMenu = () => {
    const el = editorRef.current;
    if (!el) return;
    // iPhone по тапу на «⋯» фокус не снимает — выделение ещё в тексте.
    const sel = document.getSelection();
    const live = document.activeElement === el && sel?.rangeCount;
    setMenu(readOut(el, live ? sel.getRangeAt(0) : blurSelectionRef.current));
  };

  /** Выполнить блочную операцию, сохранив позицию каретки.
   *
   *  Обёртка, а не копипаста внутрь exec(): чек-лист — не execCommand-команда,
   *  у него свой toggleChecklist, и он проходил МИМО починки каретки. Получалось,
   *  что «Маркированный список» ведёт себя правильно, а «Список задач» рядом —
   *  по-старому, хотя это самая ходовая кнопка в редакторе. */
  const withCaret = (run: () => void) => {
    const el = editorRef.current;
    const sel0 = document.getSelection();
    const safeToRestore =
      Boolean(el) &&
      Boolean(sel0?.isCollapsed) &&
      caretLineHasText(el!) &&
      !caretAtLineStart(el!);
    const before = safeToRestore ? caretOffset(el!) : null;
    if (el) history.mark(el);
    run();
    if (el) {
      el.focus();
      if (before !== null) setCaretAtOffset(el, before);
    }
    activeThrottle.current = 0; // мимо тротла — см. exec ниже
    syncActive();
    touch();
  };

  const exec = (command: string, value?: string) => {
    const el = editorRef.current;
    // Куда смотрела каретка ДО команды. Нужно, потому что дальше идёт focus(),
    // а фокус на контейнере, потерявшем выделение, ставит каретку в САМОЕ
    // НАЧАЛО. Из-за этого «написал заголовок → нажал список» превращало
    // следующий набор в ввод перед существующим текстом: «Покупки» + «молоко»
    // давало «МолокоПокупки» одним пунктом.
    // Смещение запоминаем только когда возвращать его действительно надо и
    // безопасно. Три условия, и каждое стоило отдельного дефекта:
    //
    //  · строка непустая — на пустой смещение неотличимо от конца предыдущей;
    //  · каретка НЕ в начале строки — там та же ничья: «конец строки N» и
    //    «начало строки N+1» дают одно число, а setCaretAtOffset разрешает её
    //    в пользу предыдущего узла. Из-за этого набор после кнопки списка
    //    падал в конец прошлой строки, а прошлая строка — часто заголовок
    //    заметки: в списке появлялось «Покупкихлеб»;
    //  · выделение схлопнуто — иначе восстановление убивает само выделение, и
    //    повторное нажатие (которым здесь снимают формат) применяло его к
    //    заголовку вместо снятия с выделенных строк.
    const sel0 = document.getSelection();
    const safeToRestore =
      Boolean(el) &&
      Boolean(sel0?.isCollapsed) &&
      caretLineHasText(el!) &&
      !caretAtLineStart(el!);
    const before = safeToRestore ? caretOffset(el!) : null;
    if (el) history.mark(el);

    // тег-based разметка (<b>/<i>), иначе на Gecko execCommand даёт
    // <span style> и наш санитайзер срезал бы форматирование
    document.execCommand('styleWithCSS', false, 'false');
    // Повторное нажатие на блочный формат снимает его: без этого из
    // подзаголовка или цитаты нельзя выйти, не удаляя строку.
    if (command === 'formatBlock' && value) {
      const sel = document.getSelection();
      const host = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement;
      const already = host?.closest(value);
      document.execCommand('formatBlock', false, already ? 'div' : value);
    } else {
      document.execCommand(command);
    }

    if (el) {
      el.focus();
      // Возвращаем каретку после команд, ПЕРЕСОБИРАЮЩИХ блок. Они уносят её в
      // начало нового контейнера — формально каретка не потеряна, но стоит не
      // там, где человек её оставил. Смещение считается по видимому тексту,
      // поэтому переживает смену обёрток <div> → <li>.
      //
      // Инлайновые команды (жирный, курсив, зачёркивание) сюда не входят
      // намеренно: они работают с выделением, и навязывать им схлопнутую
      // каретку значило бы снимать выделение после каждого нажатия.
      if (BLOCK_COMMANDS.has(command) && before !== null) setCaretAtOffset(el, before);
    }
    // Подсветку — сразу, мимо тротла: selectionchange от набора секунду назад
    // съел бы этот вызов, а следующего события может не быть — кнопка
    // «Маркированный» на полосе оставалась бы погашенной на готовом списке.
    activeThrottle.current = 0;
    syncActive();
    touch();
  };

  const togglePin = () => {
    setPinned((p) => !p);
    touch();
  };

  const handleDelete = async () => {
    deletedRef.current = true;
    leavingRef.current = true;
    clearTimeout(timerRef.current);
    // Тап по корзине снимает фокус раньше клика, и уход фокуса уже начал
    // запись. У новой заметки id появится только по её окончании — без
    // ожидания корзина ничего не удаляла, а созданная заметка открывалась
    // снова (аудит, N4).
    await savingRef.current;
    const id = savedIdRef.current;
    if (id) await remove(db.notes, id);
    navigate('/notes');
    if (id) toast(t('Заметка удалена'), { action: { label: t('Вернуть'), onClick: () => void restore(db.notes, id) } });
  };

  // «Готово»: гасим отложенный автосейв, сохраняем текущее состояние и уходим.
  // flush возвращает всю очередь: запись, начатая уходом фокуса, тоже
  // закончится до ухода.
  const handleDone = async () => {
    clearTimeout(timerRef.current);
    await flush();
    // Не записалось (или успели набрать ещё) — экран не закрываем: тост уже
    // сказал, что текст на экране цел, и уход унёс бы его.
    if (dirtyRef.current) return;
    navigate('/notes');
  };

  return (
    <Screen
      title=""
      backTo="/notes"
      backLabel={t('Заметки')}
      right={
        // Облик Abacus, макет 05: закрепить, «⋯» и «Готово». Микрофон и
        // корзина — в меню «⋯» (решение Влада 20.11.2026).
        // gap-4: у IconButton -mx-1 и зона касания 44 — при gap-1 центры
        // соседей стояли в 32px, и зона одной кнопки ложилась на «Готово».
        <div className="flex items-center gap-4">
          {/* Залитая кнопка в обоих состояниях (во Free у thumbtack нет
              контура): закреплённую отличает золото, а не заливка. */}
          <IconButton
            icon={GFaThumbtack}
            size={ICON.base}
            label={pinned ? t('Открепить') : t('Закрепить')}
            onClick={togglePin}
            tone={pinned ? 'accent' : 'muted'}
          />
          {/* Пока идёт диктовка, на месте «⋯» — её остановка, как была у
              кнопки микрофона: красная и пульсирует, в светлой — с красным
              кольцом вместо пульса (§1.3). Своё место в шапке ей не
              заводим — на 320px четвёртой кнопке не хватило бы ширины. */}
          {voice.listening ? (
            <IconButton
              icon={GFaMicrophone}
              size={ICON.base}
              label={t('Остановить')}
              onClick={voice.stop}
              tone="danger"
              className="animate-pulse bg-danger/20 light:animate-none light:bg-lh-surface-2 light:inset-ring-2 light:inset-ring-danger"
            />
          ) : (
            <IconButton icon={GFaEllipsis} size={ICON.base} label={t('Ещё')} onClick={openMenu} tone="muted" />
          )}
          <button
            onClick={() => void handleDone()}
            className={`pl-1 pr-1 font-semibold text-lh-accent active:opacity-60 ${HIT_SLOP_44}`}
          >
            {t('Готово')}
          </button>
        </div>
      }
    >
      {/* Дата изменения по центру над текстом — фирменная строка Apple Notes:
          тихий факт вместо интерфейса, живёт прямо в листе заметки. Вид —
          макет 05: «Изменено сегодня в 12:40 · Работа». */}
      {editedAt && (
        <p className="mb-5 text-center text-2xs tabular-nums text-lh-text-secondary">
          {editedLabel(editedAt)}
          {folderName ? ` · ${folderName}` : ''}
        </p>
      )}

      {remoteChanged && (
        <p className="mb-3 rounded-xl bg-warning/10 px-3 py-2 text-xs leading-snug text-warning">
          {t('Заметку изменили на другом устройстве. Пока вы печатаете, мы её не трогаем — ваш текст сохранится поверх.')}
        </p>
      )}

      <Hint
        id="note-editor-tricks"
        title={t('Редактор заметок')}
        className="mb-3"
        items={[
          { icon: GFaHeading, text: <>{t('Первая строка — заголовок заметки')}</> },
          { icon: GFaListOl, text: <>{t('Начните строку с «1. » — Enter продолжит нумерацию сам')}</> },
          { icon: GFaFont, text: <>{t('«Aa» внизу — стили текста; рядом чек-лист, фото и файл')}</> },
        ]}
      />

      {/* data-placeholder: ключ «Заголовок» занят стилем текста ('Heading') —
          плейсхолдер первой строки по-английски зовётся 'Title', ветка явная. */}
      <div
        ref={editorRef}
        className="note-editor"
        contentEditable
        suppressContentEditableWarning
        autoCapitalize="sentences"
        autoCorrect="on"
        spellCheck
        data-placeholder={getLang() === 'en' ? 'Title' : 'Заголовок'}
        onPaste={(e) => {
          // Чистим вставку ДО попадания в DOM: иначе <img onerror>/скрипт из
          // буфера может сработать раньше санитайза-на-сохранении (XSS).
          e.preventDefault();
          const html = e.clipboardData.getData('text/html');
          const text = e.clipboardData.getData('text/plain');
          // Разбор — в pasteHtml: таблица из Excel/WPS/Numbers даёт строку на
          // строку, заголовки статьи остаются заголовками, простой текст
          // вставляется буквально (символы разметки, переносы, отступы).
          // Пустой разбор (в буфере была только внешняя картинка или
          // служебная обёртка) — не повод вставить ничего: берём простой текст.
          const fromHtml = html ? clipboardHtmlToNoteHtml(html) : '';
          const clean = fromHtml || plainTextToNoteHtml(text);
          if (!clean) {
            // Текста в буфере нет вовсе — значит там картинка: скриншот,
            // снимок из «Фото», картинка, скопированная со страницы. Она
            // приходит файлом, а не разметкой, и раньше вставка такого буфера
            // не делала РОВНО НИЧЕГО. Картинка — последняя попытка, а не
            // первая: лист Excel кладёт в буфер и картинку тоже, и начни мы с
            // неё — вместо строк таблицы в заметку легла бы её фотография.
            const img = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
            if (!img || !editorRef.current) return;
            caretBeforePickRef.current = caretOffset(editorRef.current);
            void addPhoto(img);
            return;
          }
          const insert = (html: string) => {
            if (editorRef.current) history.mark(editorRef.current);
            document.execCommand('insertHTML', false, html);
            // Вставленная разметка приносит свои <div>/<p>, и первая строка
            // оказывается внутри блока — то есть перестаёт быть заголовком.
            // Из мессенджера (только plain text) этого не видно, из браузера и
            // документов — видно всегда.
            if (editorRef.current) normalizeEditor(editorRef.current);
            // Скроллится не редактор, а контейнер страницы: без этого каретка
            // после вставки остаётся за экраном (а внизу её ещё и накрывает
            // панель форматирования), и следующий набор идёт вслепую.
            keepCaretVisible();
            touch();
          };
          if (photoLinks(clean).size) void inlinePhotos(savedIdRef.current, clean).then(insert);
          else insert(clean);
        }}
        onPointerDown={(e) => {
          linkTapRef.current = null;
          // Тап по ссылке открывает её — как в Apple Notes (выбор Влада
          // 06.11.2026, канва design/notes-links). Здесь только запоминаем
          // нажатие: открываем на click, когда уже видно, тап это или
          // начало прокрутки. Каретку отсюда НЕ удержать — на тапе пальцем
          // Chromium шлёт pointerdown неотменяемым (прокрутка по touch-action
          // разрешена), и preventDefault тут ничего не делает; её держит
          // onMouseDown ниже.
          let a = (e.target as Element | null)?.closest?.('a[href]');
          const el = editorRef.current;
          const at = el && caretOffset(el);
          // Адрес поправили и сразу нажали — пробела или ухода фокуса ещё не
          // было, и ссылка вела бы на прежний.
          if (a && el && linkifyIn(el)) {
            if (at !== null) setCaretAtOffset(el, at);
            editsRef.current += 1;
            dirtyRef.current = true;
            a = document.elementFromPoint(e.clientX, e.clientY)?.closest('a[href]');
          }
          if (a instanceof HTMLAnchorElement) {
            linkTapRef.current = { href: a.getAttribute('href')!, x: e.clientX, y: e.clientY };
            return;
          }
          // Тап по галочке переключает пункт. Ловим на pointerdown, а не на
          // click: click внутри contenteditable уже переставил каретку, и
          // отменять это поздно — экран дёргается.
          const li = closestChecklistItem(e.target as Node);
          if (!li || !hitCheckbox(li, e.clientX)) return;
          e.preventDefault();
          if (el) history.mark(el);
          toggleItem(li);
          // Отметка пункта — только Android (PROTOCOL §6.4): галочка — часть
          // текста редактора, не кнопка, и накладку Haptic сюда не положить.
          buzz();
          touch();
        }}
        onMouseDown={(e) => {
          // Каретку внутрь ссылки ставит именно mousedown — на тапе пальцем он
          // приходит следом за pointerup, уже совместимостью. Без этой строки
          // поверх уходящего в браузер экрана успевала вылезти клавиатура.
          if ((e.target as Element | null)?.closest?.('a[href]')) e.preventDefault();
        }}
        onClick={(e) => {
          const tap = linkTapRef.current;
          linkTapRef.current = null;
          if (!tap) return;
          e.preventDefault();
          // Указатель уехал — это было выделение или прокрутка, начатые со
          // ссылки. 10px: порог, после которого браузер и сам считает жест
          // протяжкой. Протяжку пальцем браузер в click и не превращает.
          if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10) return;
          openLink(tap.href);
        }}
        onKeyDown={handleEditorKeyDown}
        onInput={() => {
          history.settle();
          touch();
          keepCaretVisible();
        }}
        onBlur={() => {
          clearTimeout(timerRef.current);
          // Адрес, набранный последним словом, пробела за собой не оставил —
          // по нему живое распознавание не сработало. Ловим его здесь: уходя,
          // человек уже ничего не набирает, и каретку возвращать некуда.
          // Это правка, как любая другая: без отметки она жила только в DOM, и
          // при следующем открытии адрес снова был простым текстом. Через
          // счётчик, а не touch: человек ничего не набирал, дату не двигаем.
          const el = editorRef.current;
          const at = el && caretOffset(el);
          // Диктовке (пункт «⋯», фокус уже не здесь) — место, где был курсор.
          blurCaretRef.current = at === null ? null : document.getSelection()!.getRangeAt(0).cloneRange();
          const held = el && blurCaretRef.current && holdRange(el, blurCaretRef.current.cloneRange());
          blurSelectionRef.current = blurCaretRef.current;
          if (el && linkifyIn(el)) {
            editsRef.current += 1;
            dirtyRef.current = true;
            // Обёрнутый в ссылку узел заменён — место снимаем заново.
            if (at !== null) blurCaretRef.current = rangeAtOffset(el, at);
            if (held) blurSelectionRef.current = held();
          }
          void flush();
        }}
      />

      {/* Файлы-вложения — под текстом. Картинки живут в самом тексте. */}
      <NoteAttachments files={attachments} onDelete={(fid) => void deleteAttachment(fid)} />

      {/* Одно скрытое поле выбора на всё вложение.
          
          Было два — «Фото» (accept="image/*") и «Файл» (без accept), — и они
          делали разное: первое вставляло картинку в текст, второе клало файл
          вложением под текстом. Но выбор-то идёт в СИСТЕМНОМ меню iOS, а оно
          у обоих начинается с «Медиатеки»: отличить их в момент выбора нельзя,
          и фото, выбранное через «Файл», приезжало вложением вместо текста.
          Человек видел две кнопки, делающие на вид одно и то же.
          
          Теперь кнопка одна, а куда попадёт выбранное — решает тип файла:
          картинка идёт в текст (так ведут себя все заметочники), остальное —
          вложением. accept не ставим: без него системное меню даёт и
          «Медиатеку», и «Снять фото», и «Выбрать файл» — все пути из одного
          места. value сбрасывается, чтобы повторный выбор того же файла
          сработал.

          «Камера» (макет 05) той путаницы не возвращает: capture открывает
          съёмку сразу, без системного меню, и снимок всегда идёт в текст. */}
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.type.startsWith('image/')) void addPhoto(f);
          else void addFile(f);
        }}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        data-testid="note-camera-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void addPhoto(f);
        }}
      />

      {/* Распорка под перекрытие снизу: панель форматирования + клавиатура.
          Без неё скролл упирается, когда последние строки ещё лежат под
          панелью, — низ заметки физически нельзя было увидеть. Полоса — 58px
          (6 + кнопка 44 + 8) плюс нижняя safe-area, над ней плашка
          «Сохранено» — 48px (36 + 12 до полосы), 8px запаса; раскрытая панель
          «Aa» добавляет свои ~124px; клавиатурная часть — живая, от
          useKeyboardInset. Safe-area — в calc: без неё на iPhone с полоской
          «Домой» последние строки оставались под полосой. */}
      <div
        aria-hidden
        style={{ height: `calc(env(safe-area-inset-bottom) + ${keyboardInset + 114 + (formatOpen ? 124 : 0)}px)` }}
      />

      {/* Панель форматирования над клавиатурой (таб-бар на этом экране скрыт).
          fixed bottom-0 на iOS клавиатура просто накрывает (fixed живёт в
          layout-вьюпорте) — поднимаем панель на её высоту через translateY. */}
      {/* Фон и линия — как у нижнего меню приложения (TabBar): холст 92% с
          размытием (макет 05: #111118 = --lh-canvas). px-1 на узких: семь
          кнопок по 44 = 308px встают на 320 без налезания зон; с 340px — px-3,
          как в макете. */}
      <div
        ref={toolbarRef}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-lh-border bg-[color-mix(in_srgb,var(--lh-canvas)_92%,transparent)] px-1 pt-1.5 pb-[calc(env(safe-area-inset-bottom)+8px)] backdrop-blur-[20px] min-[340px]:px-3"
        style={{ position: 'fixed', transform: keyboardInset > 0 ? `translateY(-${keyboardInset}px)` : undefined }}
      >
        {/* Панель «Aa»: стили абзаца показаны собственной типографикой —
            «Заголовок» жирный, «Цитата» курсивная. Слова вместо иконок:
            подпись не нуждается в расшифровке. */}
        {formatOpen && (
          <div className="animate-fade-in mx-auto mb-2 w-full max-w-lg space-y-2" data-testid="format-panel">
            <div className="flex gap-1 rounded-lh-btn bg-lh-surface-2 p-1">
              <button
                type="button"
                aria-label={t('Подзаголовок')}
                aria-pressed={active.h2}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => exec('formatBlock', 'h2')}
                className={`min-h-11 flex-1 rounded-xl text-base font-bold transition-colors ${
                  active.h2 ? 'bg-lh-accent-dim text-lh-accent' : 'text-lh-text-primary active:bg-lh-surface-2'
                }`}
              >
                {t('Заголовок')}
              </button>
              <button
                type="button"
                aria-label={t('Обычный текст')}
                aria-pressed={!active.h2 && !active.quote}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => exec('formatBlock', 'div')}
                className={`min-h-11 flex-1 rounded-xl text-sm transition-colors ${
                  !active.h2 && !active.quote ? 'bg-lh-accent-dim text-lh-accent' : 'text-lh-text-primary active:bg-lh-surface-2'
                }`}
              >
                {t('Обычный')}
              </button>
              <button
                type="button"
                aria-label={t('Цитата')}
                aria-pressed={active.quote}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => exec('formatBlock', 'blockquote')}
                className={`min-h-11 flex-1 rounded-xl text-sm italic transition-colors ${
                  active.quote ? 'bg-lh-accent-dim text-lh-accent' : 'text-lh-text-primary active:bg-lh-surface-2'
                }`}
              >
                {t('Цитата')}
              </button>
            </div>
            <div className="flex items-center justify-between gap-1">
              <ToolBtn onClick={() => exec('bold')} label={t('Жирный')} active={active.bold} className="flex-1">
                <GFaBold size={ICON.base} />
              </ToolBtn>
              <ToolBtn onClick={() => exec('italic')} label={t('Курсив')} active={active.italic} className="flex-1">
                <GFaItalic size={ICON.base} />
              </ToolBtn>
              <ToolBtn onClick={() => exec('strikeThrough')} label={t('Зачёркнутый')} active={active.strike} className="flex-1">
                <GFaStrikethrough size={ICON.base} />
              </ToolBtn>
              <span aria-hidden className="mx-1 h-6 w-px shrink-0 bg-lh-border" />
              <ToolBtn onClick={() => exec('insertUnorderedList')} label={t('Маркированный список')} active={active.ul} className="flex-1">
                <GFaListUl size={ICON.base} />
              </ToolBtn>
              <ToolBtn onClick={() => exec('insertOrderedList')} label={t('Нумерованный список')} active={active.ol} className="flex-1">
                <GFaListOl size={ICON.base} />
              </ToolBtn>
            </div>
          </div>
        )}

        {/* Полоса: семь входов без скролла (макет 05, решение Влада
            20.11.2026) — стили за «Aa», чек-лист, маркированный список,
            камера, вложение, отмена и «Скрыть клавиатуру». */}
        <div className="mx-auto flex w-full max-w-lg items-center justify-between">
          <ToolBtn
            onClick={() => setFormatOpen((v) => !v)}
            label={t('Формат')}
            active={formatOpen}
            bare
          >
            {/* Макет — 16/600; 16 вне шкалы, ближайшая ступень — base (17). */}
            <span className="text-base leading-none font-semibold">Aa</span>
          </ToolBtn>
          <ToolBtn
            onClick={() =>
              withCaret(() => {
                const el = editorRef.current;
                if (el) {
                  el.focus();
                  toggleChecklist(el);
                }
              })
            }
            label={t('Список задач')}
            active={active.checklist}
            bare
          >
            <GFaSquareCheck size={ICON.base} />
          </ToolBtn>
          {/* Та же команда, что «Маркированный список» в панели «Aa»: строка
              становится пунктом списка, повторное нажатие снимает его. */}
          <ToolBtn onClick={() => exec('insertUnorderedList')} label={t('Маркированный')} active={active.ul} bare>
            <GFaListUl size={ICON.base} />
          </ToolBtn>
          <ToolBtn
            onClick={() => {
              // Каретку — до съёмки: камера уведёт фокус, а снимок встаёт туда,
              // где человек был (тот же путь, что у фото через скрепку).
              caretBeforePickRef.current = editorRef.current ? caretOffset(editorRef.current) : null;
              cameraInputRef.current?.click();
            }}
            label={t('Фото')}
            bare
          >
            <GFaCamera size={ICON.base} />
          </ToolBtn>
          <ToolBtn
            onClick={() => {
              // Позицию каретки запоминаем сейчас: пикер уведёт фокус, и к
              // моменту выбора файла выделение уже будет потеряно. Нужна она
              // только картинке — но какой файл выберут, здесь ещё неизвестно.
              caretBeforePickRef.current = editorRef.current ? caretOffset(editorRef.current) : null;
              fileInputRef.current?.click();
            }}
            label={t('Вложить')}
            bare
          >
            <GFaPaperclip size={ICON.base} />
          </ToolBtn>
          <ToolBtn onClick={() => travel(true)} label={t('Отменить')} bare>
            <GFaRotateLeft size={ICON.base} />
          </ToolBtn>
          {/* Снимает фокус с текста — клавиатура уходит, уход фокуса
              сохраняет заметку (onBlur). */}
          <ToolBtn onClick={() => editorRef.current?.blur()} label={t('Скрыть клавиатуру')} bare gold>
            <GFaKeyboard size={ICON.base} />
          </ToolBtn>
        </div>
        {/* Плашка «Сохранено» над полосой (макет 05). Загорается после
            записи последней правки и сама гаснет через 2 с (saved-out в
            index.css): постоянная капсула посреди экрана закрывала бы текст
            при прокрутке. Класс opacity-100 остаётся, пока правка записана, —
            по нему ждут тесты. Гашение — задержкой анимации, а не длительностью:
            «уменьшение движения» обнуляет длительность, задержку — нет. */}
        <span
          className={`pointer-events-none absolute bottom-full left-1/2 mb-3 flex h-9 -translate-x-1/2 items-center gap-2 rounded-full border border-lh-border bg-lh-surface-2 px-4 text-xs whitespace-nowrap text-lh-text-primary transition-opacity ${
            saved ? 'animate-saved-out opacity-100' : 'opacity-0'
          }`}
        >
          <GFaCheck size={ICON.inline} className="shrink-0 text-success" />
          {t('Сохранено')}
        </span>
      </div>

      <Sheet open={menu !== null} onClose={() => setMenu(null)} label={t('Меню')}>
        <div className="card divide-y divide-lh-border">
          {canDictate && (
            <button
              type="button"
              onClick={dictate}
              className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-80"
            >
              <GFaMicrophone size={ICON.inline} className="shrink-0 text-lh-accent" />
              <span className="min-w-0 flex-1 font-medium">{t('Диктовать')}</span>
            </button>
          )}
          {menu && (
            <NoteOutRows
              out={menu}
              photos={files.photos}
              cards={attachments.length}
              saveNote={ensureNote}
              onClose={() => setMenu(null)}
            />
          )}
          {/* В полосе восьмой кнопке места нет: семь по 44 — уже все 320px. */}
          {history.canRedo && (
            <button
              type="button"
              onClick={() => {
                setMenu(null);
                travel(false);
              }}
              className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-80"
            >
              <GFaRotateRight size={ICON.inline} className="shrink-0 text-lh-accent" />
              <span className="min-w-0 flex-1 font-medium">{t('Вернуть отменённое')}</span>
            </button>
          )}
          {/* Тот же поток, что у прежней корзины в шапке: сразу в «Корзину»,
              тост с «Вернуть». */}
          <button
            type="button"
            onClick={() => {
              setMenu(null);
              void handleDelete();
            }}
            className="flex w-full items-center gap-3 px-4 py-3 text-left text-danger active:opacity-80"
          >
            <GFaTrashCan size={ICON.inline} className="shrink-0" />
            <span className="min-w-0 flex-1 font-medium">{t('Удалить')}</span>
          </button>
        </div>
      </Sheet>
    </Screen>
  );
}
