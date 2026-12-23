import { toneVars } from '../../lib/colors';

interface Props {
  /** 0..100 */
  value: number;
  color?: string;
}

export function ProgressBar({ value, color = 'var(--lh-accent)' }: Props) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-lh-accent-dim">
      <div
        className="user-tone h-full rounded-full transition-[width] duration-300"
        style={{ ...toneVars(color), width: `${clamped}%`, background: 'var(--tone)' }}
      />
    </div>
  );
}
