import { useToast } from '../components/ui/toastContext';
import { useConsent } from '../lib/consent';
import { t } from '../lib/i18n';
import { enablePush, isIOS, isStandalone, pushEnabled, pushSupported } from '../lib/push';
import { notify, useClock } from './useDayRollover';

/** Включены ли и который час: меняется раз в минуту («напомню» о прошедшем — уже неправда)
 *  и сразу после «Включить» — у всех строк на экране. */
const state = () => `${pushEnabled()} ${new Date().toISOString().slice(0, 16)}`;
// Защита от повторного запуска при быстрых повторных нажатиях.
let busy = false;

/** Уведомления этого устройства: включены ли, и «Включить» с ответом человеку. */
export function usePush(): { on: boolean; enable: () => Promise<void> } {
  const toast = useToast();
  // Согласие — в зависимостях рендера: «Принимаю» возвращает уведомления сразу.
  useConsent();
  useClock(state);

  async function enable() {
    // iPhone — первым: в обычной вкладке у него уведомлений нет вовсе, и вместо совета
    // «добавьте на экран „Домой“» человек читал, что браузер их не поддерживает.
    if (isIOS() && !isStandalone()) {
      toast(
        t(
          'На iPhone уведомления работают только в установленном приложении. Добавьте LifeHearth на экран «Домой» и откройте оттуда.',
        ),
      );
      return;
    }
    if (!pushSupported()) {
      toast(t('Уведомления не поддерживаются этим браузером.'));
      return;
    }
    if (busy) return;
    busy = true;
    try {
      const res = await enablePush();
      // Окно согласия закрыли без «Принимаю» — это ответ, а не сбой.
      if (res.reason === 'consent') return;
      if (!res.ok) {
        toast(
          res.reason === 'denied'
            ? t('Разрешение не выдано. Включите его: Настройки iPhone → Уведомления → LifeHearth.')
            : t('Не удалось включить уведомления.'),
        );
        return;
      }
      notify();
      toast(t('Уведомления включены'));
    } finally {
      busy = false;
    }
  }

  return { on: pushEnabled(), enable };
}
