import type { ButtonHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const styles: Record<Variant, string> = {
  primary: 'bg-lh-accent text-lh-bg active:opacity-90',
  secondary: 'bg-lh-surface-2 text-lh-text-primary border border-lh-border active:opacity-80',
  ghost: 'bg-transparent border border-lh-accent text-lh-accent active:opacity-60',
  // Светлая — серая, как secondary: красная подложка на белом розовеет. Линия
  // внутрь, а не border: размер кнопки в обеих темах один.
  danger: 'bg-danger/15 text-danger active:opacity-80 light:bg-lh-surface-2 light:inset-ring light:inset-ring-lh-border',
};

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
}

export function Button({ variant = 'primary', className = '', ...props }: Props) {
  return (
    // flex — чтобы иконка вставала в строку с подписью: svg по preflight block.
    <button
      className={`inline-flex items-center justify-center gap-2 rounded-lh-btn px-4 py-3 font-semibold transition-[transform,opacity] duration-150 active:scale-[0.98] disabled:opacity-40 disabled:active:scale-100 ${styles[variant]} ${className}`}
      {...props}
    />
  );
}
