import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Screen } from '../../components/layout/Screen';
import { useToast } from '../../components/ui/toastContext';
import {
  GFaArrowDown,
  GFaArrowUp,
  GFaChevronDown,
  GFaCircleExclamation,
  GFaCopy,
  GFaDatabase,
  GFaListUl,
  GFaPenToSquare,
  GFaRotateRight,
  GFaSliders,
  GFaStop,
} from '../../components/ui/glyphs';
import { IconButton } from '../../components/ui/IconButton';
import { HIT_SLOP_44, HIT_SLOP_44_POSITIONED } from '../../components/ui/hitSlop';
import { Haptic } from '../../components/ui/Haptic';
import { ICON } from '../../components/ui/icons';
import type { LlmChat, LlmMessage } from '../../db/types';
import { startTurn, stopTurn, useTurn } from '../../lib/ai/turns';
import { TOOL_LABELS } from '../../lib/ai/tools';
import { WRITE_TOOLS, settleAction } from '../../lib/ai/actions';
import { effectiveModel, formatCost, modelLabel } from '../../lib/ai/models';
import {
  chatMessages,
  chatTitle,
  createChat,
  listChats,
  patchChat,
  removeMessage,
} from '../../lib/ai/llmRepo';
import { t } from '../../lib/i18n';
import { reducedMotion } from '../../lib/ui/motion';
import { askConsent } from '../../lib/consent';
import { confirmAction } from '../../components/ui/confirmStore';
import { Markdown } from './Markdown';
import { ChatListSheet } from './ChatListSheet';
import { ChatSettingsSheet } from './ChatSettingsSheet';
import { ModelSheet } from './ModelSheet';
import { ActionsCard } from './ActionsCard';
import { SECTION_BY_ID } from '../../lib/sections';

const AiIcon = SECTION_BY_ID.get('ai')!.icon;

// Акцент раздела — индиго дизайн-системы (--lh-ai-accent) вместо золота.
// Перекрываем только акцентные переменные на обёртке: нейтрали остаются общими.
const CC_THEME: CSSProperties = {
  '--app-accent': 'var(--lh-ai-accent)',
  '--app-accent-2': 'var(--lh-ai-accent)',
  '--app-accent-fill': 'var(--lh-ai-accent-fill)',
  '--lh-accent': 'var(--lh-ai-accent)',
  '--lh-accent-dim': 'color-mix(in srgb, var(--lh-ai-accent) 15%, transparent)',
  '--lh-accent-border': 'color-mix(in srgb, var(--lh-ai-accent) 30%, transparent)',
  // Общее свечение собрано из золота в :root — здесь своё, индиговое.
  '--shadow-accent': '0 10px 30px -8px color-mix(in oklab, var(--lh-ai-accent) 50%, transparent)',
} as CSSProperties;

export function AiPage() {
  const toast = useToast();
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [shownId, setShownId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [listOpen, setListOpen] = useState(false);
  // Чат, чьи настройки (и выбор модели) открыты, а не просто «открыто»: удалят
  // его в другой вкладке — шторка закроется, а не перейдёт к соседнему.
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [modelFor, setModelFor] = useState<string | null>(null);
  // Кнопка «вниз к последнему» — появляется, когда лента прокручена вверх.
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const creating = useRef(false);

  // БЕЗ значения по умолчанию: undefined = «ещё грузится», [] = «чатов нет».
  // С дефолтом [] эти состояния неразличимы, и эффект ниже успевал завести
  // лишний пустой чат до того, как подтянутся существующие.
  const chats = useLiveQuery(() => listChats(), []);
  const list = chats ?? [];
  // Активный чат — производное значение, а НЕ состояние, выставленное из
  // эффекта: синхронный setState в эффекте даёт каскадные рендеры.
  // Не выбранный руками — самый свежий на входе, дальше — тот, что на экране:
  // ответ, пришедший в другой чат, делал свежим его и уводил туда экран
  // вместе с набранным вопросом, открытой шторкой и выбором модели.
  const byId = (id: string | null) => list.find((c) => c.id === id);
  const chat = byId(pickedId) ?? byId(shownId) ?? list[0] ?? null;
  const chatId = chat?.id ?? null;
  if (chatId !== shownId) setShownId(chatId);
  const messages = useLiveQuery(
    () => (chatId ? chatMessages(chatId) : Promise.resolve([])),
    [chatId],
    [] as LlmMessage[],
  );
  // Идущий ответ живёт вне экрана (lib/ai/turns): уход в другой раздел его не
  // обрывает, а при возврате поток снова виден. Текст потока — НЕ в Dexie:
  // запись чанков в наблюдаемую таблицу перечитывала бы весь чат дважды в
  // секунду (§4.1 плана). '' — ждём первый токен.
  const turn = useTurn(chatId);
  const busy = turn !== null;
  const streamText = turn?.text ?? null;
  const toolName = turn?.tool ?? null;
  // Вопрос без ответа: страница перезагрузилась или закрылась посреди ответа.
  // Без «Повторить» под ним человеку оставалось набирать вопрос заново.
  const last = messages[messages.length - 1];
  const dangling = !busy && last?.role === 'user';

  // Пустой раздел: заводим первый чат. Запись идёт в Dexie — внешнюю систему,
  // результат придёт через useLiveQuery, поэтому setState здесь не нужен.
  // Флаг-страховка от повторного создания, пока запрос не завершился.
  useEffect(() => {
    if (chats === undefined || chats.length || creating.current) return;
    creating.current = true;
    void createChat().finally(() => {
      creating.current = false;
    });
  }, [chats]);

  // Автоскролл к последнему сообщению. Скачком: плавная прокрутка на каждый ответ
  // на iOS конфликтует с инерцией и дёргает ленту. И саму ленту, а не
  // scrollIntoView: тот крутит всех предков и на открытии, пока экран ещё
  // въезжает, уводил вбок весь каркас.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, busy, streamText]);

  // Авторост поля: сбрасываем высоту перед замером, иначе оно не сжимается.
  // По значению, а не по набору: после отправки поле пустело, но оставалось
  // высоким.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (draft) el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  // Прогон переживает смену чата: фокус возвращаем, только если человек всё
  // ещё в этом чате и ничего другого не открыл (иначе ввод в шторке уходил бы
  // в композер).
  const chatIdRef = useRef(chatId);
  useEffect(() => {
    chatIdRef.current = chatId;
  }, [chatId]);

  /** Общий прогон для отправки и повтора — сам прогон в lib/ai/turns. */
  async function runTurn(target: LlmChat, question?: string) {
    await startTurn(target, question);
    const free = !document.activeElement || document.activeElement === document.body;
    if (chatIdRef.current === target.id && free) inputRef.current?.focus();
  }

  /** Отправка. textArg — программная (чипы-подсказки, «Продолжить»). */
  async function handleSend(textArg?: string) {
    const text = (textArg ?? draft).trim();
    if (!text || busy || !chat) return;
    // Без согласия — окно, до записи вопроса: иначе он лёг бы в чат, а ответом
    // стала бы ошибка. Черновик остаётся в поле; после «Принимаю» вопрос
    // уходит сам.
    if (!(await askConsent('ai'))) return;
    if (!textArg) setDraft('');
    await runTurn(chat, text);
  }

  /** Повтор: снимаем прошлый ответ и спрашиваем заново тем же контекстом. */
  async function handleRetry(m: LlmMessage) {
    if (busy || !chat) return;
    if (!(await askConsent('ai'))) return;
    await removeMessage(m.id);
    await runTurn(chat);
  }

  /** Повтор вопроса, оставшегося без ответа: история уже содержит его. */
  async function handleRetryQuestion() {
    if (busy || !chat) return;
    if (!(await askConsent('ai'))) return;
    await runTurn(chat);
  }

  async function handleNewChat() {
    // Новый чат наследует модель и «Данные» текущего: выбранное один раз не
    // должно откатываться на каждом «＋».
    const c = await createChat(effectiveModel(chat?.model), chat?.dataTools === true);
    setPickedId(c.id);
    setListOpen(false);
    setDraft('');
  }

  // Стоимость чата на первом же экране (§3 плана): сумма снимков costRub.
  const chatCost = messages.reduce((sum, m) => sum + (m.costRub ?? 0), 0);

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('Скопировано'));
    } catch {
      toast(t('Не удалось скопировать'));
    }
  }

  /** Показ кнопки «вниз»: далеко ли лента от последнего сообщения. */
  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    setAwayFromBottom(el.scrollHeight - el.scrollTop - el.clientHeight > 400);
  }

  return (
    <div style={CC_THEME} className="h-full">
      <Screen
        title={chat ? chatTitle(chat) : t('ИИ')}
        subtitle={[
          modelLabel(effectiveModel(chat?.model)),
          chatCost > 0 ? t('за чат: {cost}', { cost: formatCost(chatCost) }) : '',
        ]
          .filter(Boolean)
          .join(' · ') || undefined}
        backTo="/home"
        fill
        right={
          // gap-4: у IconButton -mx-1 и зона касания 44 — при gap-1 центры
          // соседей стояли в 32px, и зоны налезали друг на друга на 12px.
          <div className="flex items-center gap-4">
            <IconButton
              icon={GFaSliders}
              size={ICON.action}
              label={t('Настройки чата')}
              onClick={() => setSettingsFor(chatId)}
            />
            <IconButton icon={GFaListUl} size={ICON.action} label={t('Список чатов')} onClick={() => setListOpen(true)} />
            <IconButton icon={GFaPenToSquare} size={ICON.base} label={t('Новый чат')} onClick={() => void handleNewChat()} />
          </div>
        }
      >
        <div className="relative flex h-full min-h-0 flex-col">
          <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 space-y-5 overflow-y-auto pt-2 pb-4">
            {!messages.length && !busy && (
              <AiWelcome dataTools={chat?.dataTools === true} onAsk={(q) => void handleSend(q)} />
            )}
            {messages.map((m) =>
              m.role === 'user' ? (
                <UserBubble
                  key={m.id}
                  message={m}
                  onRetry={dangling && m === last ? () => void handleRetryQuestion() : undefined}
                />
              ) : (
                <AssistantBlock
                  key={m.id}
                  message={m}
                  onCopy={() => void copyText(m.content)}
                  // «Повторить» и «Дописать» — только у последнего ответа: оба
                  // спрашивают с конца разговора. Под старым «Повторить» снимало
                  // ответ из середины, а новый вставал в конец не на тот вопрос.
                  onRetry={m === last ? () => void handleRetry(m) : undefined}
                  onContinue={m === last ? () => void handleSend(t('Продолжи с места обрыва.')) : undefined}
                  busy={busy}
                />
              ),
            )}
            {busy && streamText ? <StreamingBlock text={streamText} /> : null}
            {busy && toolName ? (
              <ToolLine tool={toolName} />
            ) : busy && !streamText ? (
              <Thinking />
            ) : null}
            <div ref={bottomRef} />
          </div>

          {awayFromBottom && (
            <button
              aria-label={t('К последнему сообщению')}
              className={`absolute right-3 bottom-40 z-10 grid size-10 place-items-center rounded-full border border-lh-border bg-lh-surface-2 text-lh-accent shadow-[var(--shadow-card)] active:opacity-70 ${HIT_SLOP_44_POSITIONED}`}
              onClick={() => bottomRef.current?.scrollIntoView({ block: 'end', behavior: reducedMotion() ? 'auto' : 'smooth' })}
            >
              <GFaArrowDown size={ICON.action} />
            </button>
          )}

          <Composer
            ref={inputRef}
            value={draft}
            busy={busy}
            modelName={modelLabel(effectiveModel(chat?.model))}
            dataTools={chat?.dataTools === true}
            onModelTap={() => setModelFor(chatId)}
            onDataTools={(v) => chat && void patchChat(chat.id, { dataTools: v })}
            onChange={setDraft}
            onSend={() => void handleSend()}
            onStop={() => chatId && stopTurn(chatId)}
          />
        </div>
      </Screen>

      <ChatListSheet
        open={listOpen}
        chats={list}
        activeId={chatId}
        onClose={() => setListOpen(false)}
        onPick={(id) => {
          setPickedId(id);
          setListOpen(false);
        }}
        onNew={() => void handleNewChat()}
      />
      {chat && (
        <ChatSettingsSheet
          key={chat.id}
          open={settingsFor === chat.id}
          chat={chat}
          onClose={() => setSettingsFor(null)}
          onRemoved={() => {
            setSettingsFor(null);
            setPickedId(null);
          }}
        />
      )}
      {chat && (
        <ModelSheet
          open={modelFor === chat.id}
          value={effectiveModel(chat.model)}
          onClose={() => setModelFor(null)}
          onPick={(id) => void patchChat(chat.id, { model: id })}
        />
      )}
    </div>
  );
}

/** Быстрые вопросы пустого чата: человек не обязан выдумывать, что умеет
 *  ассистент, — примеры показывают сразу и отправляются одним тапом. */
const SUGGESTIONS = [
  'Разбери мои расходы за месяц',
  'Что у меня по задачам на этой неделе?',
  'Собери план на завтра из моих задач',
  'Что просело по привычкам за месяц?',
];

function AiWelcome({ dataTools, onAsk }: { dataTools: boolean; onAsk: (q: string) => void }) {
  return (
    <div className="flex flex-col items-center px-4 pt-10 text-center">
      <div
        aria-hidden
        className="mb-4 grid size-16 place-items-center rounded-[1.25rem] text-white shadow-[var(--shadow-accent)]"
        style={{ background: 'var(--app-accent-fill)' }}
      >
        <AiIcon size={ICON.display} />
      </div>
      <p className="text-lg font-light tracking-tight">{t('Спросите о своём')}</p>
      <p className="mt-1 mb-5 max-w-[17rem] text-sm text-lh-text-secondary">
        {dataTools
          ? t('Ассистент читает ваши задачи, заметки, финансы и привычки, отвечает по фактам и может сам создать задачу, заметку или шаблон тренировки.')
          : t('Включите «Данные» под полем ввода — и ассистент ответит по вашим задачам, заметкам, финансам и привычкам и сможет их вести.')}
      </p>
      {/* Все подсказки — вопросы о своих записях. Без «Данных» тап отправил бы
          платный вопрос, на который модели нечем ответить. */}
      {dataTools && <div className="flex w-full max-w-sm flex-col gap-2">
        {SUGGESTIONS.map((q) => (
          <button
            key={q}
            className="rounded-2xl border border-lh-border bg-lh-surface-2 px-4 py-3 text-left text-sm active:opacity-70"
            onClick={() => onAsk(t(q))}
          >
            {t(q)}
          </button>
        ))}
      </div>}
    </div>
  );
}

/** Вопрос — пузырь справа. Ответ пузырём не оформляем: в Claude Code это поток
 *  на всю ширину, и такая асимметрия узнаётся сразу. */
function UserBubble({ message, onRetry }: { message: LlmMessage; onRetry?: () => void }) {
  return (
    <div className="cc-msg-in flex flex-col items-end gap-1">
      <div className="max-w-[80%] rounded-[24px] rounded-br-[6px] border border-lh-accent-border bg-[color-mix(in_oklab,var(--lh-ai-accent)_14%,var(--lh-surface))] px-4 py-2.5 text-base leading-snug break-words hyphens-auto whitespace-pre-wrap">
        {message.content}
      </div>
      {onRetry && (
        <button
          className="inline-flex h-11 items-center gap-1.5 rounded-[8px] px-2.5 text-xs text-lh-text-secondary active:bg-lh-surface-2"
          onClick={onRetry}
        >
          <GFaRotateRight size={ICON.inline} />
          {t('Повторить')}
        </button>
      )}
    </div>
  );
}

function AssistantBlock({
  message,
  onCopy,
  onRetry,
  onContinue,
  busy,
}: {
  message: LlmMessage;
  onCopy: () => void;
  /** Оба — только у последнего ответа; у прочих кнопок нет. */
  onRetry?: () => void;
  onContinue?: () => void;
  busy: boolean;
}) {
  const failed = message.status === 'error';
  const cost = formatCost(message.costRub);
  const trace = !failed ? (message.toolTrace ?? []) : [];
  // «Повторить» снял бы ответ вместе с карточкой: изменения остались бы без
  // отмены, а новый прогон сделал бы их второй раз (ревью 20.11). Пока в
  // карточке есть сделанное или ждущее кнопки — повтора нет.
  const changedData = (message.actions ?? []).some((a) => a.state !== 'undone');
  return (
    <article className="cc-msg-in min-w-0 space-y-3">
      {/* Шапка ответа: знак ассистента, какая модель ответила и что она читала
          для этого ответа — прозрачность часть фичи. След переносится, а не
          режется: какие данные ушли провайдеру, должно быть видно целиком. */}
      <AssistantHead failed={failed} wrap={trace.length > 0}>
        {trace.length > 0 ? (
          <>
            {message.model && `${modelLabel(message.model)} · `}
            {t('читаю:')}{' '}
            {trace.map((tr, i) => (
              <span key={i}>
                {i > 0 && ', '}
                <span className="whitespace-nowrap">
                  {t(TOOL_LABELS[tr.tool] ?? tr.tool)} · {tr.count}
                </span>
              </span>
            ))}
          </>
        ) : !failed && message.model ? (
          modelLabel(message.model)
        ) : null}
      </AssistantHead>
      {failed ? (
        // Ошибка — карточка с действием, а не строка мелким шрифтом:
        // видно, что случилось, и что можно сделать прямо здесь.
        <div className="rounded-[12px] border border-danger/25 bg-danger/10 light:border-lh-border light:bg-lh-surface-2 px-3.5 py-3">
          <p className="flex items-start gap-2 text-sm">
            <GFaCircleExclamation size={ICON.action} className="mt-0.5 shrink-0 text-danger" />
            <span className="min-w-0">{message.error}</span>
          </p>
          {/* Обводка, а не своя подложка: в тёмной теме подложка поверх красной
              карточки темнее одной, и красный текст на ней шёл на 3.45. */}
          {onRetry && (
            <button
              className="mt-2 inline-flex h-11 items-center gap-1.5 rounded-[8px] border border-danger/30 light:border-lh-border-strong px-3 text-sm font-medium text-danger active:opacity-70 disabled:opacity-40 light:disabled:text-lh-text-secondary"
              disabled={busy}
              onClick={onRetry}
            >
              <GFaRotateRight size={ICON.inline} />
              {t('Повторить')}
            </button>
          )}
        </div>
      ) : message.finishReason === 'content_filter' && !message.content.trim() ? (
        // Отказ приходит HTTP 200 с пустым содержимым (§4.6) — без этой
        // ветки на экране висел бы пустой блок со статусом «готово».
        <p className="text-sm text-lh-text-secondary">{t('Модель отклонила запрос.')}</p>
      ) : (
        <Markdown text={message.content} />
      )}
      {message.actions?.length ? (
        <ActionsCard
          actions={message.actions}
          onUndo={(i) => void undoAction(message.id, i)}
          onConfirm={(i) => void settleAction(message.id, i, 'confirm')}
          onKeep={(i) => void settleAction(message.id, i, 'keep')}
        />
      ) : null}
      {!failed && message.finishReason === 'length' && (
        <div className="flex items-center gap-2.5">
          <p className="text-xs text-warning">{t('Ответ обрезан лимитом токенов.')}</p>
          {onContinue && (
            <button
              className="inline-flex h-11 items-center rounded-[8px] bg-lh-accent-dim px-3 text-xs font-medium text-lh-accent active:opacity-70 disabled:opacity-40"
              disabled={busy}
              onClick={onContinue}
            >
              {t('Дописать')}
            </button>
          )}
        </div>
      )}
      {!failed && message.finishReason === 'aborted' && (
        <p className="text-xs text-lh-text-secondary">{t('Ответ остановлен.')}</p>
      )}
      {!failed && (
        // Переносится: на 320px две кнопки со словами и счётчик в строку не
        // влезают, и без переноса лента листалась бы вбок.
        <div className="-ml-2.5 flex flex-wrap items-center gap-1">
          <button
            className="inline-flex h-11 items-center gap-1.5 rounded-[8px] px-2.5 text-xs text-lh-text-secondary active:bg-lh-surface-2"
            onClick={onCopy}
          >
            <GFaCopy size={ICON.inline} />
            {t('Скопировать')}
            <Haptic />
          </button>
          {onRetry && !changedData && (
            <button
              className="inline-flex h-11 items-center gap-1.5 rounded-[8px] px-2.5 text-xs text-lh-text-secondary active:bg-lh-surface-2 disabled:opacity-40"
              disabled={busy}
              onClick={onRetry}
            >
              <GFaRotateRight size={ICON.inline} />
              {t('Повторить')}
            </button>
          )}
          {/* У остановленного ответа токенов провайдер не сообщил — 0→0 врал бы. */}
          {message.tokensIn !== null && message.finishReason !== 'aborted' && (
            <span className="ml-auto shrink-0 text-2xs tabular-nums text-lh-text-secondary">
              {message.tokensIn}→{message.tokensOut}
              {cost && ` · ${cost}`}
            </span>
          )}
        </div>
      )}
    </article>
  );
}

/** «Отменить» в карточке. Запись правили после ассистента — спросить: отмена
 *  затёрла бы чужую работу (заметку дописывали неделю). */
async function undoAction(messageId: string, i: number) {
  if ((await settleAction(messageId, i, 'undo')) !== 'edited') return;
  if (await confirmAction(t('Запись меняли после ассистента. Всё равно отменить?'))) await settleAction(messageId, i, 'undo', true);
}

/** Знак ассистента — индиговый кружок со знаком раздела «ИИ» — и строка рядом. */
function AssistantHead({
  failed = false,
  pulse = false,
  wrap = false,
  children,
}: {
  failed?: boolean;
  pulse?: boolean;
  /** Строка переносится, кружок — по первой строке (pt-1 центрирует строку
   *  13px·1.35 ≈ 17.5px на кружке 24px с точностью до 1px). */
  wrap?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={`flex min-w-0 gap-2 text-xs text-lh-text-secondary ${wrap ? 'items-start' : 'items-center'}`}>
      <span
        aria-hidden
        className={`flex size-6 shrink-0 items-center justify-center rounded-full border ${
          failed
            ? 'border-danger/35 bg-danger/15 text-danger light:border-lh-border light:bg-lh-surface-2'
            : 'border-lh-accent-border bg-lh-accent-dim text-lh-accent'
        } ${pulse ? 'animate-pulse' : ''}`}
      >
        <AiIcon size={ICON.inline} />
      </span>
      <span className={wrap ? 'min-w-0 break-words pt-1' : 'min-w-0 truncate'}>{children}</span>
    </div>
  );
}

/** Печатающийся ответ. Тот же вид, что готовый блок, но без метаданных;
 *  в конце — мигающая каретка, фирменный знак терминала. */
function StreamingBlock({ text }: { text: string }) {
  return (
    <article className="min-w-0 space-y-3">
      <AssistantHead pulse />
      <div className="min-w-0">
        <Markdown text={text} />
        <span aria-hidden className="cc-caret" />
      </div>
    </article>
  );
}

function Thinking() {
  return <AssistantHead pulse>{t('думает…')}</AssistantHead>;
}

/** Исполняется инструмент: «читаю: Задачи…» / «делаю: Новая задача…»
 *  вместо безликого «думает». */
function ToolLine({ tool }: { tool: string }) {
  return (
    <AssistantHead pulse>
      {WRITE_TOOLS.has(tool) ? t('делаю:') : t('читаю:')} <span className="text-lh-accent">{t(TOOL_LABELS[tool] ?? tool)}</span>…
    </AssistantHead>
  );
}

interface ComposerProps {
  value: string;
  busy: boolean;
  modelName: string;
  dataTools: boolean;
  onModelTap: () => void;
  onDataTools: (v: boolean) => void;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  ref?: React.Ref<HTMLTextAreaElement>;
}

function Composer({ value, busy, modelName, dataTools, onModelTap, onDataTools, onChange, onSend, onStop, ref }: ComposerProps) {
  return (
    // Один плотный блок вместо двух полупустых строк: поле во всю ширину,
    // под ним слева модель и доступ к данным, справа отправка. Ни одного
    // элемента, висящего в воздухе, — каждый угол занят делом.
    <div className="shrink-0 border-t border-lh-border pt-2.5 pb-[calc(env(safe-area-inset-bottom)+8px)]">
      <div className="mb-2 flex items-center gap-1.5">
        {/* Модель — у поля ввода, а не в настройках: смена посреди диалога
            законна (дальше отвечает новая) и запоминается в самом чате.
            Пилюля вместо системного select: тап открывает шит с ценами и
            пояснениями — выбор становится осмысленным, а не слепым. */}
        <button
          aria-label={t('Модель')}
          disabled={busy}
          className={`inline-flex min-w-0 items-center gap-1 rounded-full border border-lh-border bg-lh-surface-2 py-1.5 pr-2 pl-3 text-xs font-medium active:opacity-70 disabled:opacity-50 ${HIT_SLOP_44}`}
          onClick={onModelTap}
        >
          <span className="truncate">{modelName}</span>
          <GFaChevronDown size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
        </button>
        {/* Доступ модели к данным приложения. Выключен по умолчанию (решение
            25.09, задача 33): прочитанное уходит через наш воркер провайдеру
            открытым текстом — включает человек, сам и для этого чата. */}
        <button
          aria-label={t('Доступ к данным')}
          aria-pressed={dataTools}
          disabled={busy}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full border py-1.5 pr-2.5 pl-2 text-xs font-medium transition-colors ${HIT_SLOP_44} ${
            dataTools
              ? 'border-lh-accent/30 bg-lh-accent/12 text-lh-accent'
              : 'border-lh-border bg-lh-surface-2 text-lh-text-secondary'
          }`}
          onClick={() => onDataTools(!dataTools)}
        >
          <GFaDatabase size={ICON.inline} />
          {t('Данные')}
          {/* Переключатель доступа — щёлкает (PROTOCOL §6.4). */}
          {!busy && <Haptic />}
        </button>
      </div>
      <div className="flex items-end gap-2">
        <textarea
          ref={ref}
          value={value}
          rows={1}
          placeholder={t('Сообщение…')}
          className="max-h-40 min-h-11 min-w-0 flex-1 resize-none rounded-[24px] border border-lh-border bg-lh-surface px-4 py-2.5 text-base outline-none transition-[box-shadow] focus-visible:ring-2 focus-visible:ring-lh-accent/60"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // Enter отправляет только с курсором и физической клавиатурой:
            // на телефоне это перевод строки, иначе писать многострочное нельзя.
            if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) {
              e.preventDefault();
              onSend();
            }
          }}
        />
        {busy ? (
          <button
            aria-label={t('Остановить')}
            className={`grid size-11 shrink-0 place-items-center rounded-full border border-lh-border bg-lh-surface-2 active:opacity-70 ${HIT_SLOP_44}`}
            onClick={onStop}
          >
            <GFaStop size={ICON.action} />
          </button>
        ) : (
          <button
            aria-label={t('Отправить')}
            disabled={!value.trim()}
            className={`grid size-11 shrink-0 place-items-center rounded-full text-white transition-opacity active:opacity-80 disabled:opacity-30 ${HIT_SLOP_44}`}
            style={{
              background: 'var(--app-accent-fill)',
              boxShadow: 'var(--shadow-accent)',
            }}
            onClick={onSend}
          >
            <GFaArrowUp size={ICON.action} />
          </button>
        )}
      </div>
    </div>
  );
}
