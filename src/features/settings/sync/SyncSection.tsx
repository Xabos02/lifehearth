import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Button } from '../../../components/ui/Button';
import { useToast } from '../../../components/ui/toastContext';
import { db } from '../../../db/db';
import { getSyncConfig } from '../../../lib/syncState';
import { keySavedFor } from '../../../lib/recoveryKey';
import { createSyncAccount, disableSync, requestFullResync, runSync } from '../../../lib/sync';
import { PairingSheet } from './PairingSheet';
import { RecoveryKeySheet } from './RecoveryKeySheet';
import { getLang, t } from '../../../lib/i18n';
import { askConsent, useConsent } from '../../../lib/consent';
import { ICON } from '../../../components/ui/icons';
import {
  GFaArrowsRotate,
  GFaCopy,
  GFaKey,
  GFaLink,
  GFaQrcode,
  GFaShieldHalved,
} from '../../../components/ui/glyphs';
import { confirmAction } from '../../../components/ui/confirmStore';
import { Haptic } from '../../../components/ui/Haptic';

function formatSyncedAt(iso: string): string {
  if (!iso) return t('ещё не синхронизировано');
  return new Date(iso).toLocaleString(getLang() === 'ru' ? 'ru-RU' : 'en-US', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

export function SyncSection() {
  const config = useLiveQuery(() => getSyncConfig(), []);
  const toast = useToast();
  // Отметку о неудаче ставит фоновый цикл — читаем её живым запросом, чтобы
  // строка исчезла сама, как только обмен пройдёт.
  const failedAt = useLiveQuery(async () => (await db.settings.get('app'))?.syncFailedAt ?? null, []);
  const failedReason = useLiveQuery(
    async () => (await db.settings.get('app'))?.syncFailedReason ?? null,
    [],
  );
  // Записи, которые сервер не примет никогда (сейчас это задачи с десятком
  // фотографий: снимки лежат прямо в строке задачи). Обмен из-за них больше не
  // встаёт, но человек должен знать, что эти задачи живут только здесь.
  const oversized = useLiveQuery(async () => (await db.settings.get('app'))?.syncOversized ?? 0, []);
  const [sheet, setSheet] = useState<null | 'show' | 'connect'>(null);
  const [keySheet, setKeySheet] = useState(false);
  // Ключ сохранён — только если человек вставил сохранённое обратно и оно
  // совпало. Скачанный файл этого не доказывает: он уходил и пустым, и не туда.
  const keySaved = useLiveQuery(
    async () => keySavedFor(await db.settings.get('app'), (await getSyncConfig())?.accountId),
    [],
  );
  const [busy, setBusy] = useState(false);
  // Обмен ходит на наш сервер — без согласия на внешнее (задача 34) он на
  // паузе, а каждая кнопка ниже, которая идёт в сеть, сначала открывает окно.
  const consent = useConsent();
  const openSheet = (mode: 'show' | 'connect') =>
    void askConsent('sync').then((ok) => ok && setSheet(mode));

  async function handleCreate() {
    if (busy) return;
    if (!(await askConsent('sync'))) return;
    setBusy(true);
    try {
      await createSyncAccount();
      await runSync().catch(() => {});
      toast(t('Синхронизация включена'));
      // Сразу — ключ, а не QR. Раньше здесь открывался «Код для другого
      // устройства»: человек с одним телефоном закрывал его не читая и
      // оставался с облачными данными, которые нечем вернуть.
      setKeySheet(true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncNow() {
    if (busy) return;
    if (!(await askConsent('sync'))) return;
    setBusy(true);
    try {
      const r = await runSync();
      // Пропущенные — «ядовитые» записи (битый шифротекст): цикл жив, но о
      // проблеме надо сказать, иначе потерю данных не заметить.
      if (r && r.skipped > 0) toast(t('Синхронизировано · получено {pulled}, отправлено {pushed}, пропущено {skipped}', { pulled: r.pulled, pushed: r.pushed, skipped: r.skipped }));
      else if (r) toast(t('Синхронизировано · получено {pulled}, отправлено {pushed}', { pulled: r.pulled, pushed: r.pushed }));
    } catch {
      toast(t('Не удалось синхронизировать. Проверьте связь и попробуйте ещё раз'));
    } finally {
      setBusy(false);
    }
  }

  /** Перечитать всё заново: сбросить курсоры и прогнать полный круг.
   *
   *  Аварийный выход для состояния «обмен идёт успешно, а данные не ходят».
   *  Курсоры — единственное, что помнит устройство между кругами, и именно
   *  они ломаются незаметно: уехали в будущее — и сервер честно отвечает
   *  «нового нет» на каждый запрос. Защита от этого теперь стоит в самом
   *  обмене, но кнопка нужна и на случай причин, до которых защита не
   *  добралась: сбрасывать нечего, кроме этих двух меток, а данные при этом
   *  не теряются — записи применяются только если свежее локальных.
   */
  async function handleResync() {
    if (busy) return;
    if (!(await askConsent('sync'))) return;
    if (
      !(await confirmAction({ title: t('Перечитать всё заново? Приложение заново отправит и получит все записи. Ничего не потеряется — это займёт больше времени, чем обычный обмен.'), confirmLabel: t('Перечитать'), danger: false }))
    )
      return;
    setBusy(true);
    try {
      await requestFullResync();
      const r = await runSync();
      if (r) toast(t('Синхронизировано · получено {pulled}, отправлено {pushed}', { pulled: r.pulled, pushed: r.pushed }));
      // Круг уже шёл — он и перечитает (сброс повторится в его следующем
      // круге), а сюда счётчиков не вернётся.
      else toast(t('Перечитывание идёт — обмен уже был запущен'));
    } catch {
      toast(t('Не удалось синхронизировать. Проверьте связь и попробуйте ещё раз'));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyAccount() {
    if (!config) return;
    try {
      await navigator.clipboard.writeText(config.accountId);
      toast(t('ID аккаунта скопирован'));
    } catch {
      // Клипборд недоступен (нет secure context / отказ WebKit) — показываем
      // значение в prompt, откуда его можно выделить и скопировать вручную.
      window.prompt(t('ID аккаунта — скопируйте вручную:'), config.accountId);
    }
  }

  async function handleDisable() {
    // Отключение стирает конфиг целиком, вместе с единственной копией ключа:
    // после него облачная копия превращается в нечитаемый шифротекст. Прежний
    // текст обещал ровно обратное — «локальные данные останутся на месте».
    if (
      !(await confirmAction({ title: keySaved
          ? t('Отключить синхронизацию на этом устройстве? Записи на телефоне останутся. Ключ с телефона будет стёрт — вернуть облако можно будет только сохранённым файлом ключа.')
          : t('Отключить синхронизацию? Ключ восстановления НЕ сохранён, а отключение стирает его с телефона: облачные записи после этого не вернуть ничем. Сначала сохраните ключ.'), confirmLabel: t('Отключить') }))
    )
      return;
    await disableSync();
    toast(t('Синхронизация отключена'));
  }

  return (
    <>
      <div className="space-y-3 card p-4">
        {config ? (
          <>
            <p className="flex items-center gap-2 text-sm">
              <GFaShieldHalved size={ICON.inline} className={`shrink-0 ${consent ? 'text-success' : 'text-warning'}`} />
              <span>
                {consent ? (
                  <>
                    <span className="font-medium text-success">{t('Включена')}</span> · {t('E2E-шифрование')}
                  </>
                ) : (
                  <>
                    <span className="font-medium text-warning">{t('На паузе')}</span> · {t('нет согласия на внешнее')}
                  </>
                )}
                <br />
                <span className="text-lh-text-secondary">{t('Последняя: {when}', { when: formatSyncedAt(config.lastSyncedAt) })}</span>
                {!!oversized && (
                  <>
                    <br />
                    <span className="text-warning">
                      {t('Не уезжает записей: {n} — слишком тяжёлые. Обычно это задача с фотографиями: часть снимков лучше положить в заметку.', {
                        n: oversized,
                      })}
                    </span>
                  </>
                )}
                {failedAt && (
                  <>
                    <br />
                    {/* Фоновый обмен идёт сам и об ошибках молчал: он мог не
                        работать неделями, а здесь стояла просто старая дата. */}
                    <span className="text-warning">
                      {failedReason
                        ? t('Последняя попытка не удалась ({when}): {why}', {
                            when: formatSyncedAt(failedAt),
                            why: failedReason,
                          })
                        : t('Последняя попытка не удалась: {when}', {
                            when: formatSyncedAt(failedAt),
                          })}
                    </span>
                  </>
                )}
              </span>
            </p>
            {/* Пока ключ не сохранён, человек находится в состоянии «данные в
                облаке есть, а вернуть их нечем» — и до этой правки не знал об
                этом вовсе: экран показывал зелёное «Включена · E2E-шифрование».
                Строка висит здесь, пока сохранность не подтверждена вставкой. */}
            {!keySaved && (
              <button
                className="flex w-full items-start gap-2 rounded-xl bg-warning/10 p-3 text-left text-sm text-warning active:opacity-60"
                onClick={() => setKeySheet(true)}
              >
                <GFaKey size={ICON.action} className="mt-0.5 shrink-0" />
                <span>
                  {t('Ключ восстановления не сохранён. Без него записи из облака не вернуть — сохраните файл сейчас.')}
                </span>
              </button>
            )}
            <Button className="w-full" disabled={busy} onClick={() => void handleSyncNow()}>
              <GFaArrowsRotate size={ICON.action} className={busy ? 'animate-spin' : ''} />
              {t('Синхронизировать сейчас')}
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              onClick={() => setKeySheet(true)}
            >
              <GFaKey size={ICON.action} />
              {keySaved ? t('Ключ восстановления · сохранён') : t('Сохранить ключ восстановления')}
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              onClick={() => openSheet('show')}
            >
              <GFaQrcode size={ICON.action} />
              {t('Показать QR для другого устройства')}
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              onClick={() => openSheet('connect')}
            >
              <GFaLink size={ICON.action} className="shrink-0" />
              {t('У меня уже есть данные — подключить по ключу')}
            </Button>
            {/* min-h-11: зоны 26 и 30px нашёл сценарий пауз в touch.spec — прежний
                обход настроек шёл без синка и этих кнопок не видел. */}
            <button
              className="min-h-11 w-full text-sm text-lh-text-secondary active:opacity-60"
              disabled={busy}
              onClick={() => void handleResync()}
            >
              {t('Перечитать всё заново')}
            </button>
            {/* ID аккаунта нужен для allowlist AI-прокси в Worker (AI_ALLOWED_ACCOUNTS):
                значение вводится в дашборде Cloudflare руками, поэтому кнопка копирования. */}
            <button
              className="flex w-full items-center justify-between gap-2 rounded-lg bg-lh-surface-2 px-3 py-2 text-left active:opacity-60"
              onClick={() => void handleCopyAccount()}
            >
              <span className="min-w-0">
                <span className="block text-xs text-lh-text-secondary">{t('ID аккаунта')}</span>
                <span className="block font-mono text-xs break-all">{config.accountId}</span>
              </span>
              <GFaCopy size={ICON.action} className="shrink-0 text-lh-text-secondary" />
              <Haptic />
            </button>
            {/* Самая частая причина «данные не появляются» — устройства в
                РАЗНЫХ аккаунтах: синхронизация настраивается на каждом
                отдельно, и после переустановки приложения её надо подключить
                заново. Понять это по одному лишь ID было невозможно: он тут
                стоял без единого слова о том, зачем он и с чем его сверять. */}
            <p className="text-xs leading-snug text-lh-text-secondary">
              {t('Этот ID должен совпадать на всех ваших устройствах: разный ID — разные аккаунты, и данные между ними не ходят. Хранить ID не нужно — он лежит внутри ключа восстановления.')}
            </p>
            <button
              className="min-h-11 w-full text-sm text-danger active:opacity-60"
              onClick={() => void handleDisable()}
            >
              {t('Отключить синхронизацию')}
            </button>
          </>
        ) : (
          <>
            {/* Объяснение переехало сноской под группу (SettingsPage): абзац
                внутри карточки занимал 87px над кнопками, ради которых сюда и
                заходят. */}
            <Button className="w-full" disabled={busy} onClick={() => void handleCreate()}>
              {t('Включить синхронизацию')}
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              onClick={() => openSheet('connect')}
            >
              <GFaLink size={ICON.action} className="shrink-0" />
              {t('У меня уже есть данные — подключить по ключу')}
            </Button>
          </>
        )}
      </div>

      <RecoveryKeySheet open={keySheet} saved={Boolean(keySaved)} onClose={() => setKeySheet(false)} />

      <PairingSheet
        open={sheet !== null}
        mode={sheet === 'connect' ? 'connect' : 'show'}
        keySaved={keySaved}
        onClose={() => setSheet(null)}
        onConnected={() => toast(t('Устройство подключено'))}
      />
    </>
  );
}
