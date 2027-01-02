import { Fragment, useState } from 'react';
import { Sheet } from '../../components/ui/Sheet';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import type { LlmChat } from '../../db/types';
import { chatTitle, removeChat } from '../../lib/ai/llmRepo';
import { stopTurn } from '../../lib/ai/turns';
import { modelLabel } from '../../lib/ai/models';
import { getLang, t } from '../../lib/i18n';
import { findMatches, searchDoc, searchQuery, snippet } from '../../lib/searchText';
import { Highlight } from '../search/Highlight';
import { SimilarHeading } from '../search/SimilarHeading';
import { ICON } from '../../components/ui/icons';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { GFaMagnifyingGlass, GFaPenToSquare, GFaTrashCan } from '../../components/ui/glyphs';
import { confirmAction } from '../../components/ui/confirmStore';

/** «26 июл, 18:40» — ISO-метка сообщения, а не дата-ключ (formatRu тут не подходит). */
function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(getLang() === 'ru' ? 'ru-RU' : 'en-US', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

interface Props {
  open: boolean;
  chats: LlmChat[];
  activeId: string | null;
  onClose: () => void;
  onPick: (id: string) => void;
  onNew: () => void;
}

export function ChatListSheet({ open, chats, activeId, onClose, onPick, onNew }: Props) {
  const [query, setQuery] = useState('');

  async function handleRemove(chat: LlmChat) {
    if (!(await confirmAction(t('Удалить чат «{title}» со всей перепиской?', { title: chatTitle(chat) })))) return;
    // Идущий ответ удалённого чата никто не увидит, а лимит он тратит.
    stopTurn(chat.id);
    await removeChat(chat.id);
  }

  // Поиск по заголовку и превью последнего сообщения. Полный текст переписки
  // ищет глобальный поиск приложения — здесь нужен быстрый фильтр списка.
  const q = searchQuery(query);
  const { exact, similar } = findMatches(chats, (c) => searchDoc(`${chatTitle(c)}\n${c.lastMessageText ?? ''}`), q);
  const shown = [...exact, ...similar];

  return (
    <Sheet open={open} onClose={onClose} title={t('Чаты')}>
      <div className="space-y-2">
        <Button className="w-full" onClick={onNew}>
          <GFaPenToSquare size={ICON.inline} />
          {t('Новый чат')}
        </Button>
        {chats.length > 5 && (
          <div className="relative">
            <GFaMagnifyingGlass size={ICON.inline} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-lh-text-secondary" />
            <Input
              className="pl-9"
              placeholder={t('Поиск по чатам')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
        {shown.map((c) => (
          <Fragment key={c.id}>
            {c === similar[0] && <SimilarHeading />}
            <div
              className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 ${
                c.id === activeId ? 'border-lh-accent/40 bg-lh-accent-dim' : 'border-lh-border bg-lh-surface-2'
              }`}
            >
              <button className="min-w-0 flex-1 text-left active:opacity-60" onClick={() => onPick(c.id)}>
                {/* В поиске название переносится: найденное слово не прячется за обрезкой. */}
                <span className={`block font-medium ${q ? 'break-words' : 'truncate'}`}>
                  <Highlight text={chatTitle(c)} q={q} />
                </span>
                {/* У открытого чата подписи основным: серый на золотой подложке
                    поверх шторки — 4.40 в тёмной (канва design/muted-on-gold). */}
                {c.lastMessageText && (
                  <span className={`mt-0.5 block truncate text-xs ${c.id === activeId ? 'text-lh-text-primary' : 'text-lh-text-secondary'}`}>
                    {/* 12 знаков до совпадения: строка одна, и слово ушло бы за обрезку. */}
                    <Highlight text={snippet(c.lastMessageText, q, 12, 60)} q={q} />
                  </span>
                )}
                <span className={`mt-0.5 block text-[0.68rem] ${c.id === activeId ? 'text-lh-text-primary' : 'text-lh-text-secondary'}`}>
                  {formatWhen(c.lastMessageAt ?? c.createdAt)}
                  {c.model !== 'echo' && ` · ${modelLabel(c.model)}`}
                </span>
              </button>
              <button
                aria-label={t('Удалить чат')}
                className={`p-2 text-lh-text-secondary active:opacity-60 ${HIT_SLOP_44}`}
                onClick={() => void handleRemove(c)}
              >
                <GFaTrashCan size={ICON.base} />
              </button>
            </div>
          </Fragment>
        ))}
        {q && !shown.length && (
          <p className="py-4 text-center text-sm text-lh-text-secondary">{t('Ничего не нашлось')}</p>
        )}
      </div>
    </Sheet>
  );
}
