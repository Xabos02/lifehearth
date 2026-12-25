import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useLoaded } from '../../hooks/useLoaded';
import { GFaChevronDown, GFaPen, GFaPlus, GFaTrashCan } from '../../components/ui/glyphs';
import { db } from '../../db/db';
import { alive, create, update, remove } from '../../db/repo';
import type { ReminderItem, ReminderSection } from '../../db/types';
import { Sheet } from '../../components/ui/Sheet';
import { Button } from '../../components/ui/Button';
import { AutoGrowTextarea, Field, Input } from '../../components/ui/Input';
import { t } from '../../lib/i18n';
import { ICON } from '../../components/ui/icons';
import { confirmAction } from '../../components/ui/confirmStore';
import { useUnsaved } from '../../components/ui/unsaved';

/** Закреплённые напоминания на «Сегодня»: разделы по темам (Работа и т.п.),
 *  каждый сворачивается/разворачивается по ситуации. */
export function RemindersBlock() {
  const sectionsRaw = useLiveQuery(() => db.reminderSections.toArray(), []);
  const loaded = useLoaded(sectionsRaw);
  const sections = (alive(sectionsRaw ?? []) as ReminderSection[]).sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );
  const items = alive(useLiveQuery(() => db.reminderItems.toArray(), []) ?? []) as ReminderItem[];

  const itemsBySection = useMemo(() => {
    const map = new Map<string, ReminderItem[]>();
    for (const it of items) {
      const arr = map.get(it.sectionId);
      if (arr) arr.push(it);
      else map.set(it.sectionId, [it]);
    }
    for (const arr of map.values()) arr.sort((a, b) => a.sortOrder - b.sortOrder);
    return map;
  }, [items]);

  // null — закрыто, 'new' — создание, объект — редактирование.
  const [sectionSheet, setSectionSheet] = useState<ReminderSection | 'new' | null>(null);
  const [itemSheet, setItemSheet] = useState<{ sectionId: string; item: ReminderItem | null } | null>(null);

  return (
    <section className="mb-5">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="lh-section">{t('Напоминания')}</h2>
        <button
          onClick={() => setSectionSheet('new')}
          className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-lh-accent active:opacity-70"
        >
          <GFaPlus size={ICON.action} /> {t('раздел')}
        </button>
      </div>

      {sections.length === 0 ? (
        // Пустое состояние — подпись, а не карточка. Раньше здесь стояла
        // карточка-приглашение на три строки (155px вместе с рубрикой), и она
        // дублировала кнопку «+ раздел», которая уже стоит рядом с заголовком:
        // два одинаковых действия подряд, из которых второе стоит в семь раз
        // дороже места. Осталась одна строка — про что этот раздел.
        loaded && (
          <p className="px-1 text-xs leading-snug text-lh-text-secondary">
            {t('Например, «Работа» или «Дом» — важное всегда под рукой.')}
          </p>
        )
      ) : (
        <div className="flex flex-col gap-3">
          {sections.map((s) => (
            <ReminderSectionCard
              key={s.id}
              section={s}
              items={itemsBySection.get(s.id) ?? []}
              onToggle={() => void update(db.reminderSections, s.id, { collapsed: !s.collapsed })}
              onEditSection={() => setSectionSheet(s)}
              onAddItem={() => setItemSheet({ sectionId: s.id, item: null })}
              onEditItem={(it) => setItemSheet({ sectionId: s.id, item: it })}
            />
          ))}
        </div>
      )}

      <SectionSheet
        key={sectionSheet === 'new' ? 'sec-new' : sectionSheet ? `sec-${sectionSheet.id}` : 'sec-closed'}
        open={sectionSheet !== null}
        section={sectionSheet === 'new' ? null : sectionSheet}
        onClose={() => setSectionSheet(null)}
      />
      {itemSheet && (
        <ItemSheet
          key={itemSheet.item ? `it-${itemSheet.item.id}` : `it-new-${itemSheet.sectionId}`}
          sectionId={itemSheet.sectionId}
          item={itemSheet.item}
          onClose={() => setItemSheet(null)}
        />
      )}
    </section>
  );
}

function ReminderSectionCard({
  section,
  items,
  onToggle,
  onEditSection,
  onAddItem,
  onEditItem,
}: {
  section: ReminderSection;
  items: ReminderItem[];
  onToggle: () => void;
  onEditSection: () => void;
  onAddItem: () => void;
  onEditItem: (it: ReminderItem) => void;
}) {
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center">
        <button onClick={onToggle} className="flex flex-1 items-center gap-2 px-4 py-3 text-left active:opacity-80">
          <GFaChevronDown
            size={ICON.inline}
            className={`shrink-0 text-lh-text-secondary transition-transform ${section.collapsed ? '-rotate-90' : ''}`}
          />
          <span className="min-w-0 flex-1 truncate font-semibold">{section.title}</span>
          <span className="shrink-0 text-xs text-lh-text-secondary">{items.length}</span>
        </button>
        <button onClick={onEditSection} aria-label={t('Изменить раздел')} className="flex size-11 shrink-0 items-center justify-center text-lh-text-secondary active:opacity-60">
          <GFaPen size={ICON.inline} />
        </button>
      </div>

      {!section.collapsed && (
        <div className="space-y-2 px-3 pt-0.5">
          {items.map((it) => (
            <button
              key={it.id}
              onClick={() => onEditItem(it)}
              className="block w-full rounded-xl border-l-[3px] border-lh-accent bg-lh-surface-2 px-3.5 py-2.5 text-left active:opacity-80"
            >
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-lh-text-primary">{it.text}</p>
            </button>
          ))}
          <button
            onClick={onAddItem}
            aria-label={t('Добавить напоминание')}
            // Свои 44×44, а не HIT_SLOP: та зона заходила на последнее напоминание.
            className="-mt-2 -ml-2.5 flex size-11 items-center justify-center text-lh-accent active:opacity-70"
          >
            <GFaPlus size={ICON.action} />
          </button>
        </div>
      )}
    </div>
  );
}

function SectionSheet({
  open,
  section,
  onClose,
}: {
  open: boolean;
  section: ReminderSection | null;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(section?.title ?? '');

  async function save() {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;
    if (section) await update(db.reminderSections, section.id, { title: trimmedTitle });
    else await create(db.reminderSections, { title: trimmedTitle, collapsed: false, sortOrder: Date.now() });
    onClose();
  }

  async function del() {
    if (!section) return;
    if (!(await confirmAction(t('Удалить раздел вместе с его напоминаниями?')))) return;
    const its = await db.reminderItems.where('sectionId').equals(section.id).toArray();
    for (const it of its) await remove(db.reminderItems, it.id);
    await remove(db.reminderSections, section.id);
    onClose();
  }

  return (
    <Sheet open={open} onClose={onClose} title={section ? t('Раздел напоминаний') : t('Новый раздел')}>
      <div className="space-y-4 pb-2">
        <Field label={t('Название раздела')}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('Например, «Работа»')} autoFocus />
        </Field>
        <div className="flex gap-2">
          {section && (
            <Button variant="danger" onClick={() => void del()}>
              <GFaTrashCan size={ICON.action} /> {t('Удалить')}
            </Button>
          )}
          <Button className="flex-1" disabled={!title.trim()} onClick={() => void save()}>
            {t('Сохранить')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

function ItemSheet({
  sectionId,
  item,
  onClose,
}: {
  sectionId: string;
  item: ReminderItem | null;
  onClose: () => void;
}) {
  const [text, setText] = useState(item?.text ?? '');
  const dirty = useUnsaved(text);

  async function save() {
    const trimmedText = text.trim();
    if (!trimmedText) return;
    if (item) await update(db.reminderItems, item.id, { text: trimmedText });
    else await create(db.reminderItems, { sectionId, text: trimmedText, sortOrder: Date.now() });
    onClose();
  }

  async function del() {
    if (!item) return;
    await remove(db.reminderItems, item.id);
    onClose();
  }

  return (
    <Sheet open dirty={dirty} onClose={onClose} title={item ? t('Напоминание') : t('Новое напоминание')}>
      <div className="space-y-4 pb-2">
        <Field label={t('Текст напоминания')}>
          <AutoGrowTextarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('Например, максимальные расходы на работе 465 ₽')}
            className="min-h-[4.5rem]"
            autoFocus
          />
        </Field>
        <div className="flex gap-2">
          {item && (
            <Button variant="danger" onClick={() => void del()}>
              <GFaTrashCan size={ICON.action} /> {t('Удалить')}
            </Button>
          )}
          <Button className="flex-1" disabled={!text.trim()} onClick={() => void save()}>
            {t('Сохранить')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
