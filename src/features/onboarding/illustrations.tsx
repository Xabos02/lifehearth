import type { ReactNode } from "react";

// Иллюстрация слайда знакомства. Стиль: тонкий серебристый штрих
// (currentColor, в тёмной теме почти белый, в светлой — графит) и тёплое
// свечение очага снизу — тот же язык, что у иконки приложения («L» над углями).
// Вектор, а не картинка: красится под тему, не размывается на Retina, весит
// килобайты. Исходники, в том числе рисунки прежних шести слайдов, —
// design/onboarding/ (канва «Обучение — картинки слайдов»).
//
// Цвета через переменные, которые ставит обёртка слайда (OnboardingOverlay):
// --ember / --ember-2 — угли, currentColor — штрих.

function Frame({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 160 160" className="onb-illo" aria-hidden>
      <defs>
        <radialGradient id="onb-ember" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--ember)" stopOpacity="0.55" />
          <stop offset="55%" stopColor="var(--ember)" stopOpacity="0.14" />
          <stop offset="100%" stopColor="var(--ember)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="onb-silver" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="1" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.55" />
        </linearGradient>
      </defs>
      {children}
    </svg>
  );
}

/** Family */
export function FamilyIllo() {
  return (
    <Frame>
      <ellipse
        cx="80"
        cy="122"
        rx="58"
        ry="24.36"
        fill="url(#onb-ember)"
        opacity="0.9"
      />
      <circle
        cx="52"
        cy="58"
        r="11"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        stroke="url(#onb-silver)"
      />
      <circle
        cx="108"
        cy="58"
        r="11"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        stroke="url(#onb-silver)"
      />
      <circle
        cx="80"
        cy="76"
        r="8"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        stroke="currentColor"
      />
      <path
        d="M30 108a22 22 0 0 1 44 0"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        stroke="currentColor"
        opacity="0.85"
      />
      <path
        d="M86 108a22 22 0 0 1 44 0"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        stroke="currentColor"
        opacity="0.85"
      />
      <path
        d="M64 112a16 16 0 0 1 32 0"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        stroke="currentColor"
      />
      <rect
        x="58"
        y="124"
        width="44"
        height="8"
        rx="4"
        fill="var(--ember)"
        fillOpacity="0.55"
        stroke="var(--ember-2)"
        strokeOpacity="0.6"
        strokeWidth="1"
      />
      <circle cx="70" cy="128" r="1.8" fill="var(--ember-2)" opacity="1" />
      <circle cx="82" cy="127" r="1.5" fill="var(--ember-2)" opacity="0.95" />
      <circle cx="92" cy="129" r="1.3" fill="var(--ember-2)" opacity="0.9" />
      <circle cx="77" cy="116" r="1.1" fill="var(--ember-2)" opacity="0.7" />
      <circle cx="88" cy="112" r="0.9" fill="var(--ember-2)" opacity="0.55" />
    </Frame>
  );
}
