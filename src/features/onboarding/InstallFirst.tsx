import { useState, type ComponentType, type ReactNode } from 'react';
import {
  GFaArrowUpFromBracket,
  GFaBars,
  GFaCheck,
  GFaCompass,
  GFaCopy,
  GFaEllipsis,
  GFaMobileScreen,
  GFaSquarePlus,
} from '../../components/ui/glyphs';
import { Haptic } from '../../components/ui/Haptic';
import { ICON } from '../../components/ui/icons';
import { skipInstallFirst, type InstallStart } from '../../hooks/useInstallBanner';
import { INSTALL_URL } from '../../lib/appInstall';
import { t } from '../../lib/i18n';

/**
 * Первый экран по ссылке на iPhone: сначала поставить на экран «Домой»,
 * знакомство — уже внутри (канва design/onboarding-short, вариант А).
 *
 * У вкладки Safari и у установленного приложения хранилища разные: раньше
 * человек проходил знакомство в Safari, ставил приложение и начинал заново, а
 * записанное в Safari там и оставалось. Когда экран показывать — GenderGate.
 *
 * Шаги стоят вверху, картинка — под ними: меню Safari после первого же нажатия
 * закрывает низ страницы.
 */
export function InstallFirst({ start }: { start: InstallStart }) {
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="install-title" className="fixed inset-0 z-[90] flex flex-col overflow-y-auto bg-lh-bg">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col px-6 pb-[env(safe-area-inset-bottom)] pt-[calc(env(safe-area-inset-top)+16px)]">
        {start === 'other' ? <OpenInSafari /> : <Steps start={start} />}
        <button
          type="button"
          onClick={skipInstallFirst}
          className="my-1 flex h-11 w-full shrink-0 items-center justify-center text-sm text-lh-text-secondary active:opacity-60"
        >
          {t('Посмотреть так')}
        </button>
      </div>
    </div>
  );
}

const AppIcon = () => (
  <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" className="size-14 shrink-0 rounded-xl" />
);

function Steps({ start }: { start: Exclude<InstallStart, 'other'> }) {
  const steps: { icon: ComponentType<{ size?: number; className?: string }>; text: ReactNode }[] = [
    { icon: GFaArrowUpFromBracket, text: <b className="font-semibold">{t('Поделиться')}</b> },
    {
      icon: GFaSquarePlus,
      text: <><b className="font-semibold">{t('На экран «Домой»')}</b> {t('ниже в\u00A0списке, затем «Добавить»')}</>,
    },
    { icon: GFaMobileScreen, text: t('Откройте LifeHearth новым значком') },
  ];
  if (start === 'menu')
    steps.unshift({ icon: GFaBars, text: <><b className="font-semibold">{t('Меню страницы')}</b> {t('слева от\u00A0адреса')}</> });
  if (start === 'dots')
    steps.unshift({ icon: GFaEllipsis, text: <><b className="font-semibold">{t('Три точки')}</b> {t('справа от\u00A0адреса')}</> });

  return (
    <>
      <div className="flex items-center gap-3.5">
        <AppIcon />
        <h2 id="install-title" className="text-2xl font-light max-[350px]:text-lg">{t('Поставьте на\u00A0экран\u00A0«Домой»')}</h2>
      </div>
      <p className="mt-3 text-base leading-normal text-lh-text-secondary">
        {t('Записи из\u00A0Safari туда не\u00A0переносятся, поэтому сначала установка.')}
      </p>
      <ol className="card mt-4 shrink-0 divide-y divide-lh-border">
        {steps.map((s, i) => (
          <li key={i} className="flex min-h-[52px] items-center gap-3 px-4 py-1.5">
            <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-lh-accent-dim text-sm font-bold text-lh-accent">
              {i + 1}
            </span>
            <span className="min-w-0 flex-1 text-sm">{s.text}</span>
            <s.icon size={ICON.header} className="shrink-0 text-lh-accent" />
          </li>
        ))}
      </ol>
      {/* Чего страница узнать не может: вкладки сверху или двумя рядами; список с 26-й
          открывается коротким, остальное под круглой стрелкой; Safari, открытый внутри
          другого приложения (строка та же, пункта в списке нет). */}
      <div className="mt-3 space-y-1 px-1 text-xs text-lh-text-secondary">
        {start !== 'share' && (
          <>
            <p>{t('Сразу видите «Поделиться»? Начните с\u00A0неё.')}</p>
            <p>{t('Не\u00A0видно «На\u00A0экран „Домой“»? Прокрутите список или нажмите круглую кнопку со\u00A0стрелкой вниз.')}</p>
          </>
        )}
        <p>{t('Кнопок или пункта «На\u00A0экран „Домой“» нет совсем? Откройте ссылку в\u00A0самом\u00A0Safari.')}</p>
      </div>
      <div aria-hidden className="mt-auto pt-3">
        <div className="rounded-2xl border border-lh-border bg-lh-surface px-4 pt-3 pb-4">
          <p className="mb-2.5 text-center text-xs text-lh-text-secondary">{t('Начните с\u00A0этой кнопки внизу Safari')}</p>
          <SafariBar start={start} />
        </div>
      </div>
    </>
  );
}

function OpenInSafari() {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(INSTALL_URL).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <>
      <AppIcon />
      <h2 id="install-title" className="mt-5 text-[30px] font-light leading-[1.15] tracking-[-.6px]">{t('Откройте ссылку в\u00A0Safari')}</h2>
      <p className="mt-2.5 text-base leading-normal text-lh-text-secondary">
        {t('Оттуда проще всего поставить LifeHearth на\u00A0экран\u00A0«Домой». Скопируйте адрес и вставьте его в\u00A0Safari: там покажем, что нажать.')}
      </p>
      <div className="card mt-6 flex min-h-14 shrink-0 items-center gap-3 px-4 text-sm">
        <GFaCompass size={ICON.base} className="shrink-0 text-lh-text-secondary" />
        <span className="min-w-0 flex-1 truncate">{INSTALL_URL.replace(/^https?:\/\/|\/$/g, '')}</span>
      </div>
      <button
        type="button"
        onClick={copy}
        className="mt-3 mb-auto flex h-[52px] w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-lh-accent text-base font-semibold text-lh-bg active:opacity-80"
      >
        {copied ? <GFaCheck size={ICON.action} /> : <GFaCopy size={ICON.action} />}
        {copied ? t('Скопировано') : t('Скопировать адрес')}
        <Haptic />
      </button>
    </>
  );
}

const ON = 'rounded-full bg-lh-accent text-lh-bg';
const cell = (on: boolean, bg = '') => `flex size-11 shrink-0 items-center justify-center ${on ? ON : `text-lh-text-secondary ${bg}`}`;

/** Нижняя полоса Safari: золотом — кнопка, с которой начинать. Знаки соседних
 *  кнопок — рисунок чужого интерфейса, не иконки приложения. */
function SafariBar({ start }: { start: Exclude<InstallStart, 'other'> }) {
  if (start === 'share')
    return (
      <div className="flex items-center justify-between px-2 text-lh-text-secondary">
        <Sign d="M15 5l-7 7 7 7" />
        <Sign d="M9 5l7 7-7 7" />
        <span className={cell(true)}><GFaArrowUpFromBracket size={ICON.base} /></span>
        <Sign d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1zM12 6v14" />
        <Sign d={TABS} />
      </div>
    );
  return (
    <div className="flex items-center gap-2">
      <span className={cell(false, 'rounded-full bg-lh-surface-2')}><Sign d="M15 5l-7 7 7 7" /></span>
      <span className="flex h-11 min-w-0 flex-1 items-center rounded-full bg-lh-surface-2">
        <span className={cell(start === 'menu')}><GFaBars size={ICON.base} /></span>
        <span className="min-w-0 flex-1 truncate pl-1 text-center text-xs text-lh-text-secondary">{window.location.hostname}</span>
        <span className={cell(false)}><Sign d="M20 12a8 8 0 1 1-2.5-5.8M20 3v5h-5" /></span>
      </span>
      <span className={cell(start === 'dots', 'rounded-full bg-lh-surface-2')}>
        {start === 'dots' ? <GFaEllipsis size={ICON.base} /> : <Sign d={TABS} />}
      </span>
    </div>
  );
}

const TABS = 'M6 8h7a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3zM8 4h9a4 4 0 0 1 4 4v9';
const Sign = ({ d }: { d: string }) => (
  <svg width={ICON.action} height={ICON.action} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
