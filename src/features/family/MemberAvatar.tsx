import { GFaUsers } from '../../components/ui/glyphs';
import { ICON } from '../../components/ui/icons';
import { isLightColor } from '../../lib/colors';
import { initials } from '../../lib/profile';
import type { FamilyMember } from '../../db/types';

/** Круг участника: его цвет и первая буква — тот же цвет, что у имени над его
 *  сообщениями. Глиф белый или тёмный по isLightColor (PROTOCOL §1.8). Белый
 *  круг на белой карточке светлой темы без границы пропадает (WCAG 1.4.11):
 *  граница нужна 3:1. --lh-border-strong давал 1.4, вторичный текст — 5.5. */
export function MemberAvatar({ member, className = 'size-11 text-lg' }: { member: FamilyMember; className?: string }) {
  const white = /^#?f{3}(f{3})?$/i.test(member.color);
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full font-semibold ${
        isLightColor(member.color) ? 'text-on-light' : 'text-white'
      } ${white ? 'ring-1 ring-lh-text-secondary' : ''} ${className}`}
      style={{ background: member.color }}
    >
      {initials(member.displayName, 1)}
    </span>
  );
}

/** Круг общего чата: значок группы золотом на золотой подложке. Глиф — ступень
 *  ICON по стороне круга (icons.ts): 44 → header, 68 → display. */
export function GroupAvatar({ className = 'size-11', glyph = ICON.header }: { className?: string; glyph?: number }) {
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-full bg-lh-accent-dim text-lh-accent ${className}`}>
      <GFaUsers size={glyph} />
    </span>
  );
}

/** Шапка общего чата (макет): два круга собеседников внахлёст. Пока
 *  собеседников меньше двух — значок группы. */
export function StackAvatar({ members }: { members: FamilyMember[] }) {
  if (members.length < 2) return <GroupAvatar className="size-10" glyph={ICON.base} />;
  return (
    <span aria-hidden className="relative size-10 shrink-0">
      <MemberAvatar member={members[0]} className="absolute top-0 left-0 size-7 text-2xs ring-2 ring-lh-bg" />
      <MemberAvatar member={members[1]} className="absolute right-0 bottom-0 size-7 text-2xs ring-2 ring-lh-bg" />
    </span>
  );
}
