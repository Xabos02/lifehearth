import { useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { listFamilyConfigs } from '../lib/family/familyState';
import { connectAllFamilies, disconnectAllFamilies, subscribeIncoming, subscribeTaskKept } from '../lib/family/familyChat';
import { deleteFamilyTask } from '../lib/family/familyRepo';
import { armSoundUnlock, playMessageSound } from '../lib/sounds';
import { useConsent } from '../lib/consent';
import { t } from '../lib/i18n';
import { useToast } from './ui/toastContext';

/** Держит семейные WebSocket-соединения живыми (по одному на группу), пока
 *  приложение открыто и есть хотя бы одна включённая группа. Переподключается
 *  при возврате в приложение и появлении сети. connectAllFamilies идемпотентен:
 *  поднимает новые группы, снимает удалённые, по существующим — no-op. */
export function FamilyRunner() {
  // Звук нового сообщения при открытом приложении (закрытое покрывает пуш).
  useEffect(() => {
    armSoundUnlock();
    return subscribeIncoming(() => {
      if (document.visibilityState === 'visible') void playMessageSound();
    });
  }, []);

  // Удалённое дело вернула чужая правка: не молча — и убрать его можно сразу.
  const toast = useToast();
  useEffect(
    () =>
      subscribeTaskKept((familyId, taskId, title) =>
        toast(t('Задача «{title}» осталась: её изменил другой участник', { title }), {
          action: { label: t('Удалить'), onClick: () => void deleteFamilyTask(familyId, taskId) },
        }),
      ),
    [toast],
  );

  // Сигнатура включённых групп — пересоздаём эффект при добавлении/выходе.
  // И при снятой пометке «сервер не признал» (синк принёс подтверждённую пару):
  // иначе группа ждала бы до следующего возврата в приложение.
  const sig = useLiveQuery(async () => {
    const cfgs = await listFamilyConfigs();
    return cfgs
      .filter((c) => c.enabled)
      .map((c) => (c.unverifiedAt ? `${c.familyId}!` : c.familyId))
      .sort()
      .join(',');
  }, []);

  // Без согласия — пауза: не подключаемся. disconnectAllFamilies здесь нельзя
  // — он чистит реестр движков, и подписки звонков и статуса остались бы на
  // старых экземплярах до перезагрузки.
  const consent = useConsent();

  useEffect(() => {
    if (sig === undefined) return; // ещё грузится
    if (!sig) {
      disconnectAllFamilies();
      return;
    }
    if (!consent) return;
    const wake = () => {
      if (document.visibilityState === 'visible') void connectAllFamilies();
    };
    void connectAllFamilies();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
    };
  }, [sig, consent]);
  return null;
}
