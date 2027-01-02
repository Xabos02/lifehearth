import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { FamilyConfig, FamilyMember } from '../../db/types';
import { Sheet } from '../../components/ui/Sheet';
import { Button } from '../../components/ui/Button';
import { GFaChevronRight, GFaUsers, GFaUserPlus, GFaQrcode } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { useToast } from '../../components/ui/toastContext';
import { createFamily } from '../../lib/family/familyLifecycle';
import { t } from '../../lib/i18n';
import { CreateFamilySheet, JoinFamilySheet, NewPairSheet } from './FamilyOnboarding';
import { GroupAvatar, MemberAvatar } from './MemberAvatar';
import { awaitingPartner, isAlive, partnerOf, pendingPartners, rememberPending } from './chats';

const norm = (s: string) => s.trim().toLocaleLowerCase();

/**
 * «Новый чат» (канва design/family-chats, артборд New-Chat; строка «Пригласить
 * по QR» — канва design/family-new-pair).
 *
 * Личный чат — новая группа на двоих со своим ключом. Человек входит в неё
 * так же, как в семью: один раз сканирует QR и вводит кодовое слово. Создать
 * пару молча, без этого шага, нельзя без смены модели безопасности
 * (docs/family-chat-security.md: ключ передаётся только с глазу на глаз).
 *
 * Позвать можно и того, кого нет ни в одной вашей группе («Пригласить по QR»),
 * и любого из ваших групп одним нажатием. QR в обоих случаях показывает уже
 * экран чата (onOpenChat с invite): закрыли — вы в переписке.
 *
 * Общей личности между чатами нет, поэтому «это тот же человек» приложение
 * знает только по имени, а имя в каждом чате своё. Перед созданием показываем
 * уже начатые личные чаты и спрашиваем: иначе с одним человеком их выходило два.
 */
export function NewChatSheet({
  open,
  onClose,
  groups,
  pairs,
  members,
  onOpenChat,
}: {
  open: boolean;
  onClose: () => void;
  groups: FamilyConfig[];
  pairs: FamilyConfig[];
  members: FamilyMember[];
  /** invite — открыть поверх чата его приглашение. */
  onOpenChat: (familyId: string, invite?: boolean) => void;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<null | 'create' | 'pair' | 'join'>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ name: string; create: () => void } | null>(null);
  const askedAt = useRef(0);
  useEffect(() => {
    askedAt.current = Date.now();
  }, [ask]);

  // Люди из общих групп, кроме меня. Один человек в разных группах — разные
  // memberId: общей личности между группами нет (memberId рождается при
  // входе). Склеивать по имени нельзя — две «Мамы» из разных групп слились
  // бы в одну строку, и личный чат открылся бы не с тем человеком.
  const people = groups.flatMap((g) =>
    members
      .filter((m) => m.familyId === g.familyId && m.id !== g.selfMemberId && isAlive(m))
      .map((member) => ({ member, source: g })),
  );
  const sameName = new Map<string, number>();
  for (const { member } of people) sameName.set(norm(member.displayName), (sameName.get(norm(member.displayName)) ?? 0) + 1);

  // Начатые личные чаты: у пары имя собеседника, у ожидающей — того, кого
  // позвали. Удалённые и те, откуда меня исключили, не в счёт: там не напишешь.
  // waiting — ещё не входил; собеседник вышел — partner пуст, но и не waiting.
  const pending = pendingPartners();
  const started = pairs.flatMap((p) => {
    const partner = partnerOf(p, members);
    const name = partner?.displayName ?? pending[p.familyId];
    const waiting = awaitingPartner(p, members);
    if (p.removedAt || p.groupDeletedAt || (!name && !waiting)) return [];
    return [{ id: p.familyId, partner, name: name ?? p.familyName, waiting }];
  });
  // Уже есть ли чат с человеком из группы. Только при единственном таком
  // имени: иначе не угадать, с кем из двоих этот чат.
  const chatWith = (name: string) =>
    sameName.get(norm(name)) === 1 ? started.find((s) => norm(s.name) === norm(name)) : undefined;

  /** Новый личный чат — только после вопроса, если уже есть из чего выбирать. */
  function beforeCreate(name: string, create: () => void) {
    if (started.length === 0) return create();
    (document.activeElement as HTMLElement | null)?.blur(); // клавиатура закрыла бы список
    setAsk({ name, create });
  }
  const same = (s: { name: string }) => ask !== null && norm(s.name) === norm(ask.name);
  const namesake = started.some(same);

  // Своё имя — то, под которым меня знают в общей группе: вводить его на
  // каждую пару заново незачем.
  const selfName = (g: FamilyConfig | undefined) =>
    g ? members.find((m) => m.familyId === g.familyId && m.id === g.selfMemberId)?.displayName : undefined;

  async function start(person: FamilyMember, source: FamilyConfig) {
    setBusy(person.id);
    try {
      // Название нейтральное: в списке и шапке пару всё равно видно под
      // именем собеседника, а название открыто лежит в коде приглашения.
      const id = await createFamily(t('Личный чат'), selfName(source) ?? '', { pair: true });
      rememberPending(id, person.displayName);
      onOpenChat(id, true);
    } catch {
      toast(t('Не удалось создать чат. Попробуйте ещё раз'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Sheet open={open && !mode} onClose={onClose} title={t('Новый чат')}>
        <div className="pb-2">
          <h3 className="mb-1 px-1 text-sm font-semibold text-lh-text-secondary">{t('Личный чат')}</h3>
          {/* Первой строкой — человек не из ваших групп (канва
              design/family-new-pair, вариант А): раньше на его месте было
              «Пока не с кем», и личный чат без общей группы не начинался. */}
          <Row
            icon={<RingIcon><GFaUserPlus size={ICON.action} /></RingIcon>}
            title={t('Пригласить по QR')}
            hint={t('Для того, кого нет в ваших группах')}
            onClick={() => setMode('pair')}
          />
          {people.map(({ member, source }) => {
            const chat = chatWith(member.displayName);
            return (
              <Row
                key={`${source.familyId}:${member.id}`}
                icon={<MemberAvatar member={member} className="size-10 text-base" />}
                title={member.displayName}
                hint={
                  chat && !chat.partner
                    ? t('Ждём, пока войдёт по приглашению')
                    : chat
                      ? t('Чат уже есть')
                      : groups.length > 1
                        ? t('Из группы «{name}»', { name: source.familyName })
                        : undefined
                }
                disabled={busy !== null}
                // Ожидающей паре — то же приглашение заново, а не вторая пара.
                onClick={() =>
                  chat ? onOpenChat(chat.id, !chat.partner) : beforeCreate(member.displayName, () => void start(member, source))
                }
                end={
                  chat?.partner ? (
                    <GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />
                  ) : (
                    <span className="shrink-0 font-semibold text-lh-accent">
                      {busy === member.id ? t('Создаём…') : chat ? t('Показать QR') : t('Начать чат')}
                    </span>
                  )
                }
              />
            );
          })}

          <h3 className="mt-4 mb-1 px-1 text-sm font-semibold text-lh-text-secondary">{t('Ещё')}</h3>
          <Row
            icon={<RingIcon><GFaUsers size={ICON.action} /></RingIcon>}
            title={t('Новая группа')}
            hint={t('Название, потом приглашение')}
            onClick={() => setMode('create')}
          />
          <Row
            icon={<RingIcon><GFaQrcode size={ICON.action} /></RingIcon>}
            title={t('Войти по приглашению')}
            hint={t('QR или код и кодовое слово')}
            onClick={() => setMode('join')}
          />

          {/* Обещаем ровно то, что делает код: ключ свой, остальная семья чат не
              видит. «Только вы двое» было бы неправдой — приглашение сутки
              открывает вход любому, у кого есть QR и слово. */}
          <p className="mt-4 px-1 text-xs text-lh-text-secondary">
            {t('Личный чат — отдельная группа на двоих со своим ключом: остальные в семье его не видят. Пока приглашение действует (сутки), войти может любой, у кого есть ваш QR и кодовое слово, — показывайте их только собеседнику.')}
          </p>
        </div>
      </Sheet>

      <CreateFamilySheet
        open={open && mode === 'create'}
        onClose={() => setMode(null)}
        onReady={(id) => {
          setMode(null);
          onOpenChat(id);
        }}
      />
      <NewPairSheet
        open={open && mode === 'pair'}
        onClose={() => setMode(null)}
        myName={selfName(groups[0] ?? pairs[0])}
        // Позвали снова того, кого ещё ждём, — то же приглашение, без вопроса.
        beforeCreate={(name, create) => {
          const again = started.find((s) => s.waiting && norm(s.name) === norm(name));
          if (again) onOpenChat(again.id, true);
          else beforeCreate(name, create);
        }}
        onReady={(id) => {
          setMode(null);
          onOpenChat(id, true);
        }}
      />
      <JoinFamilySheet
        open={open && mode === 'join'}
        onClose={() => setMode(null)}
        onReady={(id) => {
          setMode(null);
          onOpenChat(id);
        }}
      />

      <Sheet
        open={open && ask !== null}
        onClose={() => setAsk(null)}
        title={namesake ? t('Чат с именем «{name}» уже есть', { name: ask?.name ?? '' }) : t('Может, такой чат уже есть?')}
        footer={
          <Button
            variant={namesake ? 'secondary' : 'primary'}
            className="w-full"
            onClick={() => {
              // Кнопка встаёт на место «Показать QR»: второе касание по той —
              // не ответ на вопрос, который ещё не успели прочитать.
              if (!ask || Date.now() - askedAt.current < 500) return;
              setAsk(null);
              ask.create();
            }}
          >
            {t('Начать новый чат')}
          </Button>
        }
      >
        <p className="mb-2 text-sm leading-normal text-lh-text-secondary wrap-anywhere">
          {namesake
            ? t('Если это тот же человек — откройте его чат. Если другой — начните новый.')
            : t('Человек мог назваться здесь иначе, чем «{name}». Если это он — откройте его чат.', { name: ask?.name ?? '' })}
        </p>
        <ul className="pb-2">
          {/* Одноимённый — первым; остальные в том же порядке, что в списке чатов. */}
          {[...started].sort((a, b) => Number(same(b)) - Number(same(a))).map((s) => (
            <li key={s.id}>
              <Row
                icon={s.partner ? <MemberAvatar member={s.partner} className="size-10 text-base" /> : <GroupAvatar className="size-10" glyph={ICON.base} />}
                title={s.name}
                hint={s.waiting ? t('Ждём, пока войдёт по приглашению') : same(s) ? t('То же имя') : undefined}
                onClick={() => onOpenChat(s.id, !s.partner)}
                end={<GFaChevronRight size={ICON.inline} className="shrink-0 text-lh-text-secondary" />}
              />
            </li>
          ))}
        </ul>
      </Sheet>
    </>
  );
}

function RingIcon({ children }: { children: ReactNode }) {
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-lh-border-strong text-lh-text-secondary">
      {children}
    </span>
  );
}

function Row({
  icon,
  title,
  hint,
  end,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  hint?: string;
  end?: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex min-h-15 w-full items-center gap-3 rounded-xl px-1 text-left active:bg-lh-surface-2 disabled:opacity-60"
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-medium">{title}</span>
        {hint && <span className="block truncate text-xs text-lh-text-secondary">{hint}</span>}
      </span>
      {end}
    </button>
  );
}
