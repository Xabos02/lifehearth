import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
// Иконки разделов берём из РЕЕСТРА, а не держим свой список.
//
// Экран поиска рисовал их собственным набором на lucide, а таб-бар под ним —
// уже своими глифами. Один и тот же раздел оказывался в кадре двумя разными
// рисунками одновременно: «Заметки» сверху блокнотом со спиралью, «Заметки»
// внизу листом с загнутым уголком. Ровно тот шум, ради устранения которого
// набор и рисовался, только собранный на одном экране.
//
// Реестр — единственный источник: сменится глиф раздела, сменится везде.
import { SECTION_BY_ID } from '../../lib/sections';
import { GFaBell, GFaCheck, GFaMagnifyingGlass } from '../../components/ui/glyphs';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Screen } from '../../components/layout/Screen';
import { EmptyState } from '../../components/ui/EmptyState';
import { SearchField } from '../../components/ui/Input';
import { Haptic } from '../../components/ui/Haptic';
import { db } from '../../db/db';
import { alive } from '../../db/repo';
import { searchMessages } from '../../lib/family/searchMessages';
import { findMatches, matchLevel, searchDoc, searchQuery, snippet } from '../../lib/searchText';
import type { SearchDoc } from '../../lib/searchText';
import { Highlight } from './Highlight';
import { SimilarHeading } from './SimilarHeading';
import { t } from '../../lib/i18n';
import { splitNoteLink } from '../../lib/noteLink';
import { formatRu, toKey } from '../../lib/dates';
import { ICON } from '../../components/ui/icons';

const PER_SECTION = 8;

/** HTML заметки → плоский текст для поиска и контекста (теги убираем regex-ом).
 *
 *  Пустой аргумент допустим: запись без content приезжает синком с устройства
 *  другой версии или из восстановленной копии, и падать всем поиском из-за
 *  одной такой заметки нельзя. */
function htmlToText(html: string | null | undefined): string {
  // Сущности декодируем через textarea, а не оставляем как есть: в заметке с
  // таблицей или двойным пробелом стоят &nbsp;, и без декодирования они
  // попадали В ТЕКСТ — «Джаммеры&nbsp;&nbsp;5 шт» и в стоге поиска, и в
  // показанном куске ответа.
  const ta = document.createElement('textarea');
  ta.innerHTML = (html ?? '').replace(/<[^>]+>/g, ' ');
  // \s здесь включает неразрывный пробел — для поиска это и нужно: человек
  // ищет «шт 5», а между словами стоит зазор колонок.
  return ta.value.replace(/\s+/g, ' ').trim();
}

interface Hit {
  id: string;
  to: string;
  title: string;
  context: string;
  /** Срок или день выполнения: название подходит точнее описания (context) —
   *  показываем его, по нему задачу и узнают. Функция, чтобы писать дату только
   *  показанным строкам, а не всем задачам базы. */
  when?: () => string;
  /** Выполненная задача: галочка и зачёркнутый заголовок, как в макете. */
  done?: boolean;
}

interface Section {
  key: string;
  label: string;
  icon: LucideIcon;
  rows: { hit: Hit; doc: SearchDoc }[];
}

interface SectionResult extends Omit<Section, 'rows'> {
  /** Точные совпадения и похожие — под чертой, ниже точных всех разделов. */
  exact: Hit[];
  similar: Hit[];
}

function Row({ icon: Icon, hit, q }: { icon: LucideIcon; hit: Hit; q: string }) {
  const level = (text: string) => matchLevel(searchDoc(text || ''), q);
  const context = hit.when && level(hit.title) > level(hit.context) ? hit.when() : hit.context;
  return (
    <Link to={hit.to} className="flex items-start gap-3 px-4 py-3 active:bg-lh-surface-2">
      <span
        aria-hidden="true"
        className={`flex size-8 shrink-0 items-center justify-center rounded-lg bg-lh-surface-2 ${hit.done ? 'text-success' : 'text-lh-accent'}`}
      >
        {hit.done ? <GFaCheck size={ICON.action} /> : <Icon size={ICON.action} />}
      </span>
      <div className="min-w-0 flex-1">
        <p
          className={`line-clamp-2 text-base leading-snug ${hit.done ? 'text-lh-text-secondary line-through decoration-lh-text-secondary/60' : ''}`}
        >
          {hit.title ? <Highlight text={hit.title} q={q} /> : t('Без названия')}
        </p>
        {context && (
          <p className="mt-0.5 line-clamp-2 text-sm leading-snug text-lh-text-secondary">
            <Highlight text={snippet(context, q)} q={q} />
          </p>
        )}
      </div>
    </Link>
  );
}

// Запрос живёт в памяти модуля до перезагрузки страницы — как «Скрыть» у
// строки защиты данных и подсказки «скрыть пока» (useHint). Переход к
// найденному размонтирует экран, и «назад» возвращал пустое поле —
// следующий результат приходилось искать заново (прогон 13–17.09). Память
// модуля переживает и «назад», и новый вход из шапки «Сегодня»: у
// приложения, установленного на экран «Домой», кнопки «назад» браузера нет.
//
// В адрес запрос не пишем. Первая починка писала его туда на каждую букву
// (history.replaceState), а WebKit разрешает не больше 100 таких вызовов за
// 10 секунд: дальше SecurityError, и «назад» возвращал обрезанный запрос.
let lastQuery = '';

export function SearchPage() {
  const [query, setQueryState] = useState(lastQuery);
  // Фильтр-чип «Всё / Задачи · 5 / …»: при выбранном разделе показываем его
  // целиком, без обрезки в PER_SECTION.
  const [filter, setFilter] = useState<string>('all');
  const setQuery = (v: string) => {
    lastQuery = v;
    setQueryState(v);
  };
  const q = searchQuery(query);

  // Читаем базу ТОЛЬКО когда есть что искать.
  //
  // Раньше девять запросов выполнялись при открытии экрана и висели живыми
  // подписками всё время, пока он открыт. Среди них — вся переписка семьи
  // вместе с фотографиями, голосовыми и кусками файлов (они лежат в тех же
  // строках) и все задачи с их снимками. Экран открывается с главной одним
  // тапом, и каждое входящее сообщение перечитывало всё заново.
  //
  // Короткий запрос тоже не читаем: по одной букве находится вся база, и
  // пользы в таком ответе нет.
  //
  // И держим прочитанное до конца поиска: пока запрос зависел от буквы, базу
  // на каждую отдавал заново кэш Dexie, и текст всех записей собирался снова —
  // 0,4 с на 3000 дел (процессор, замедленный вчетверо).
  const searching = q.length >= 2;
  const data = useLiveQuery(async () => {
    if (!searching) return null;
    const [tasks, notes, goals, places, learning, energy, expenses, reminders] = await Promise.all([
      db.tasks.toArray(),
      db.notes.toArray(),
      db.goals.toArray(),
      db.placeItems.toArray(),
      db.learningItems.toArray(),
      db.energyItems.toArray(),
      db.expenseItems.toArray(),
      db.reminderItems.toArray(),
    ]);
    return { tasks, notes, goals, places, learning, energy, expenses, reminders };
  }, [searching]);

  // Переписку ищем тем же способом, что и внутри чата: по хвосту истории
  // и по составному индексу, а не полным чтением таблицы.
  const chat = useLiveQuery(async () => {
    if (!searching) return [];
    const families = await db.family.toArray();
    return (await Promise.all(families.map((f) => searchMessages(f.familyId, query)))).flat();
  }, [searching, query]);

  const records = useMemo<Section[]>(() => {
    if (!data) return [];
    const { tasks, notes, goals, places, learning, energy, expenses, reminders } = data;

    const row = (hit: Hit, text: string) => ({ hit, doc: searchDoc(text) });

    const taskRows = alive(tasks ?? []).map((task) => {
      const { text } = splitNoteLink(task.notes ?? '');
      return row(
        {
          id: task.id,
          to: '/tasks',
          title: task.title,
          done: Boolean(task.completedAt),
          context: text,
          when: () =>
            task.completedAt
              ? t('Выполнено {date}', { date: formatRu(toKey(new Date(task.completedAt))) })
              : task.dueDate
                ? t('до {date}', { date: formatRu(task.dueDate) })
                : '',
        },
        `${task.title}\n${text}`,
      );
    });

    const noteRows = alive(notes ?? []).map((note) => {
      const text = htmlToText(note.content);
      return row(
        {
          id: note.id,
          to: `/notes/${note.id}`,
          title: note.title || text.split(' ').slice(0, 6).join(' '),
          // Название — обычно первая строка текста: повтор закрыл бы собой
          // второе найденное слово. Длинное в две строки не влезает: найденное в
          // его конце видно только здесь.
          context:
            note.title && note.title.length <= 50 && text.startsWith(`${note.title} `)
              ? text.slice(note.title.length + 1)
              : text,
        },
        `${note.title}\n${text}`,
      );
    });

    const goalRows = alive(goals ?? []).map((g) =>
      row({ id: g.id, to: `/goals/${g.id}`, title: g.title, context: g.description }, `${g.title}\n${g.description}`),
    );

    const placeRows = alive(places ?? []).map((p) =>
      row(
        { id: p.id, to: `/more/places#${p.id}`, title: p.title, context: p.description },
        `${p.title}\n${p.description}\n${p.source}`,
      ),
    );

    const learningRows = alive(learning ?? []).map((l) =>
      row({ id: l.id, to: '/more/learning', title: l.title, context: l.author }, `${l.title}\n${l.author}`),
    );

    const energyRows = alive(energy ?? []).map((e) =>
      row({ id: e.id, to: '/more/energy', title: e.title, context: e.description }, `${e.title}\n${e.description}`),
    );

    const expenseRows = alive(expenses ?? []).map((x) =>
      row({ id: x.id, to: '/more/finance', title: x.title, context: t(x.category) }, `${x.title}\n${x.category}`),
    );

    const reminderRows = alive(reminders ?? []).map((r) => row({ id: r.id, to: '/', title: r.text, context: '' }, r.text));

    return [
      { key: 'tasks', label: t('Задачи'), icon: SECTION_BY_ID.get('tasks')!.icon, rows: taskRows },
      { key: 'notes', label: t('Заметки'), icon: SECTION_BY_ID.get('notes')!.icon, rows: noteRows },
      { key: 'goals', label: t('Цели'), icon: SECTION_BY_ID.get('goals')!.icon, rows: goalRows },
      { key: 'reminders', label: t('Напоминания'), icon: GFaBell, rows: reminderRows },
      // Сюда встают находки из переписки: их ищет searchMessages.
      { key: 'family', label: t('Семейный чат'), icon: SECTION_BY_ID.get('family')!.icon, rows: [] },
      { key: 'places', label: t('Места'), icon: SECTION_BY_ID.get('places')!.icon, rows: placeRows },
      { key: 'learning', label: t('Обучение'), icon: SECTION_BY_ID.get('learning')!.icon, rows: learningRows },
      { key: 'energy', label: t('Энергия'), icon: SECTION_BY_ID.get('energy')!.icon, rows: energyRows },
      { key: 'expenses', label: t('Финансы'), icon: SECTION_BY_ID.get('finance')!.icon, rows: expenseRows },
    ];
  }, [data]);

  const sections = useMemo<SectionResult[]>(() => {
    if (!searching) return [];

    // Чат append-only и без другой навигации, кроме скролла, — поиск обязан
    // его видеть. Отбор (удалённые, системные, регистр, «ё») уже сделан
    // searchMessages: он же используется внутри самого чата, и расхождения
    // между «нашлось в поиске» и «нашлось в чате» быть не должно. Поэтому и
    // похожих у чата нет, пока их не ищет сам чат.
    const chatHits: Hit[] = (chat ?? [])
      .sort((a, b) => (b.message.seq ?? 0) - (a.message.seq ?? 0))
      .map(({ message: m }) => ({
        id: m.clientMsgId,
        to: `/more/family?g=${m.familyId}`,
        title: m.text || m.file?.name || '',
        context: new Date(m.createdAt).toLocaleDateString('ru-RU'),
      }));

    return records
      .map(({ rows, ...section }) => {
        const { exact, similar } = findMatches(rows, (r) => r.doc, q);
        return {
          ...section,
          exact: section.key === 'family' ? chatHits : exact.map((r) => r.hit),
          similar: similar.map((r) => r.hit),
        };
      })
      .filter((s) => s.exact.length + s.similar.length > 0);
  }, [searching, q, records, chat]);

  const active = sections.some((s) => s.key === filter) ? filter : 'all';
  const shown = active === 'all' ? sections : sections.filter((s) => s.key === active);
  const counted = sections.map((s) => ({ key: s.key, label: s.label, total: s.exact.length + s.similar.length }));
  const totalAll = counted.reduce((n, s) => n + s.total, 0);
  const chips = [{ key: 'all', label: t('Всё'), total: totalAll }, ...counted];

  const renderHits = (kind: 'exact' | 'similar') =>
    shown
      .filter((s) => s[kind].length > 0)
      .map((s) => {
        const all = s[kind];
        const hits = active === 'all' ? all.slice(0, PER_SECTION) : all;
        return (
          <section key={s.key}>
            <h2 className="mb-2 px-1 lh-section">
              {s.label} · {all.length}
            </h2>
            <div className="card divide-y divide-lh-border">
              {hits.map((hit) => (
                <Row key={hit.id} icon={s.icon} hit={hit} q={q} />
              ))}
              {all.length > hits.length && (
                <button
                  type="button"
                  onClick={() => setFilter(s.key)}
                  className="flex h-11 w-full items-center px-4 text-left text-sm text-lh-accent active:bg-lh-surface-2"
                >
                  {t('и ещё {n}', { n: all.length - hits.length })}
                </button>
              )}
            </div>
          </section>
        );
      });

  return (
    <Screen title={t('Поиск')} backTo="/">
      <SearchField
        autoFocus
        value={query}
        onChange={setQuery}
        placeholder={t('Искать везде…')}
        className="mb-1"
      />

      {/* Чипы разделов — только когда есть больше одного раздела с
          результатами: один чип «Всё» рядом с одним разделом ничего не
          отбирает. */}
      {sections.length > 1 && (
        // py-1: overflow-x-auto режет и по вертикали, а рамка фокуса
        // (outline 2px + offset 2px, index.css) выступает за кнопку на 4px —
        // без отступа от неё оставались две боковые палочки. -my-1 возвращает
        // строку на прежнее место; зазор до списка ниже даёт его mt-3.
        <div className="-mx-4 -my-1 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none]">
          {chips.map((c) => {
            const on = c.key === active;
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter(c.key)}
                className="flex h-11 shrink-0 items-center active:scale-95"
              >
                <span
                  className={`flex h-8 items-center rounded-full px-3 text-sm tabular-nums ${
                    on
                      ? 'bg-lh-text-primary font-semibold text-lh-bg'
                      : 'border border-lh-border text-lh-text-secondary'
                  }`}
                >
                  {c.label} · {c.total}
                </span>
                {/* Чип выбора щёлкает (PROTOCOL §6.4); выбранный — нет. */}
                <Haptic off={on} />
              </button>
            );
          })}
        </div>
      )}

      {!q ? (
        <EmptyState
          icon={GFaMagnifyingGlass}
          title={t('Поиск по всему')}
          hint={t('Задачи, заметки, цели, финансы и обучение — всё найдётся здесь')}
        />
      ) : q.length < 2 ? (
        <EmptyState icon={GFaMagnifyingGlass} title={t('Введите ещё букву')} hint={t('Поиск начинается с двух')} />
      ) : sections.length === 0 ? (
        <EmptyState icon={GFaMagnifyingGlass} title={t('Ничего не найдено')} hint={t('Попробуйте другой запрос')} />
      ) : (
        <div className="mt-3 space-y-5">
          {renderHits('exact')}
          {shown.some((s) => s.similar.length > 0) && <SimilarHeading />}
          {renderHits('similar')}
          <p className="px-1 pb-2 text-center text-xs text-lh-text-secondary">
            {t('Ищем в задачах, заметках, целях, напоминаниях, чате, местах, обучении, энергии и финансах')}
          </p>
        </div>
      )}
    </Screen>
  );
}
