import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { alive, create, remove, update } from '../../db/repo';
import type { Project } from '../../db/types';
import { Sheet } from '../../components/ui/Sheet';
import { Button } from '../../components/ui/Button';
import { AutoGrowTextarea, Field, Input, Select } from '../../components/ui/Input';
import { HIT_SLOP_44 } from '../../components/ui/hitSlop';
import { PRESET_COLORS, swatchEdge } from '../../lib/colors';
import { ProjectDot } from './TaskRows';
import { t } from '../../lib/i18n';
import { depthOf, parentCandidates } from './projectTree';
import { newSortOrder } from './taskActions';
import { confirmAction } from '../../components/ui/confirmStore';
import { useUnsaved } from '../../components/ui/unsaved';

/** Шит создания/редактирования проекта. project=null → создание.
 *  defaults.parentId — предзаполненный родитель («+ Подпроект» из секции). */
export function ProjectEditSheet({
  open,
  onClose,
  onPlaced,
  project,
  defaults,
}: {
  open: boolean;
  onClose: () => void;
  /** Проект создан или сменил родителя — список может докрутить к нему:
   *  внутри свёрнутого или в другом конце экрана его не видно. */
  onPlaced?: (id: string) => void;
  project?: Project | null;
  defaults?: { parentId?: string | null };
}) {
  // Тело формы монтируется заново на каждое открытие: состояние
  // инициализируется из props, поэтому сброс через эффект не нужен.
  if (!open) return null;
  return <ProjectEditForm onClose={onClose} onPlaced={onPlaced} project={project} defaults={defaults} />;
}

function ProjectEditForm({
  onClose,
  onPlaced,
  project,
  defaults,
}: {
  onClose: () => void;
  onPlaced?: (id: string) => void;
  project?: Project | null;
  defaults?: { parentId?: string | null };
}) {
  const allProjects =
    useLiveQuery(
      async () => alive(await db.projects.toArray()).filter((p) => !p.archivedAt),
      [],
    ) ?? [];

  const [name, setName] = useState(project?.name ?? '');
  const [emoji, setEmoji] = useState(project?.emoji ?? '📁');
  const [color, setColor] = useState(project?.color ?? PRESET_COLORS[0]);
  const [parentId, setParentId] = useState<string | null>(
    project ? (project.parentId ?? null) : (defaults?.parentId ?? null),
  );
  const dirty = useUnsaved([name, emoji, color, parentId]);

  // Кандидаты в родители — по правилам дерева (projectTree.ts): не сам, не
  // собственный потомок (иначе кольцо), и чтобы поддерево влезло в три
  // уровня. До 11.09.2026 здесь стоял запрет «есть подпроекты — вложить
  // нельзя»; владелец попросил переносить проект вместе с ними.
  const parentOptions = parentCandidates(allProjects, project?.id ?? null);
  // Проект, которому некуда переехать: слишком высокое поддерево. Честно
  // говорим почему, вместо пустого списка.
  const tooTall =
    Boolean(project) && parentOptions.length === 0 && allProjects.some((p) => p.id !== project?.id);

  const savingRef = useRef(false);
  const handleSave = async () => {
    if (savingRef.current) return; // защита от дабл-тапа
    savingRef.current = true;
    try {
      const data = {
        name: name.trim(),
        emoji: emoji.trim() || '📁',
        color,
        parentId,
      };
      if (project) {
        await update(db.projects, project.id, data);
        onClose();
        if (parentId !== (project.parentId ?? null)) onPlaced?.(project.id);
      } else {
        const created = await create(db.projects, { ...data, sortOrder: newSortOrder(), archivedAt: null });
        onClose();
        onPlaced?.(created.id);
      }
    } finally {
      savingRef.current = false;
    }
  };

  const handleDelete = async () => {
    if (!project) return;
    if (!(await confirmAction(t('Удалить проект? Его задачи останутся без проекта, а подпроекты поднимутся на верхний уровень.')))) return;
    // Задачи не удаляем — отвязываем от проекта.
    const tasks = alive(await db.tasks.where('projectId').equals(project.id).toArray());
    for (const task of tasks) {
      await update(db.tasks, task.id, { projectId: null });
    }
    // Подпроекты не удаляем — поднимаем на верхний уровень.
    const children = alive(await db.projects.toArray()).filter((p) => p.parentId === project.id);
    for (const c of children) {
      await update(db.projects, c.id, { parentId: null });
    }
    await remove(db.projects, project.id);
    onClose();
  };

  return (
    <Sheet open dirty={dirty} onClose={onClose} title={project ? t('Проект') : t('Новый проект')}>
      <div className="flex flex-col gap-4 pb-2">
        <Field label={t('Название')}>
          <AutoGrowTextarea
            value={name}
            placeholder={t('Например, «Ремонт»')}
            onChange={(e) => setName(e.target.value)}
            onClear={() => setName('')}
          />
        </Field>

        <Field label={t('Эмодзи')}>
          <Input value={emoji} onChange={(e) => setEmoji(e.target.value)} />
        </Field>

        <div>
          <span className="mb-1.5 block text-sm font-medium text-lh-text-secondary">{t('Внутри проекта')}</span>
          {tooTall ? (
            <p className="rounded-xl bg-lh-surface-2 px-3.5 py-3 text-sm text-lh-text-secondary">
              {t('Внутри уже три уровня подпроектов — глубже не поместится. Можно оставить наверху.')}
            </p>
          ) : (
            <Select value={parentId ?? ''} onChange={(e) => setParentId(e.target.value || null)}>
              <option value="">{t('Верхний уровень')}</option>
              {parentOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {/* Отступ по глубине, чтобы в списке было видно, кто в ком. */}
                  {'\u00A0\u00A0'.repeat(depthOf(allProjects, p.id) - 1)}
                  {p.emoji} {p.name}
                </option>
              ))}
            </Select>
          )}
        </div>

        <div>
          <span className="mb-1.5 block text-sm font-medium text-lh-text-secondary">{t('Цвет')}</span>
          <div className="flex flex-wrap gap-2.5">
            {PRESET_COLORS.map((c) => (
              <button
                key={c}
                aria-label={t('Цвет {c}', { c })}
                onClick={() => setColor(c)}
                className={`size-9 rounded-full border-2 transition-colors ${swatchEdge(c)} ${HIT_SLOP_44} ${
                  color === c ? 'border-lh-text-primary' : 'border-transparent'
                }`}
                style={{ background: c }}
              />
            ))}
          </div>
          {/* Живой предпросмотр: так проект будет выглядеть в списке задач —
              цветная точка и имя, как в заголовке (облик Abacus, 20.11.2026:
              эмодзи список больше не рисует, оно остаётся данными проекта). */}
          <div className="mt-3 flex items-start gap-2 rounded-xl bg-lh-surface-2 px-3 py-2.5 text-sm">
            <span className="flex h-[1lh] items-center">
              <ProjectDot color={color} />
            </span>
            <span lang={name.trim() ? 'ru' : undefined} className="min-w-0 break-words hyphens-auto font-semibold">
              {name.trim() || t('Проект')}
            </span>
          </div>
          {/* Подпись под строкой, а не в ней: в ряду она отбирала у названия
              ширину, и в английском («this is how it'll look in the list»)
              название резалось многоточием — предпросмотр «как в списке»
              показывал не то, что список. */}
          <p className="mt-1.5 px-1 text-xs text-lh-text-secondary">{t('так будет в списке')}</p>
        </div>

        <div className="mt-1 flex gap-2">
          {project && (
            <Button variant="danger" onClick={handleDelete}>
              {t('Удалить')}
            </Button>
          )}
          <Button className="flex-1" disabled={!name.trim()} onClick={handleSave}>
            {t('Сохранить')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
