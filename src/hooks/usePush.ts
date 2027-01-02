import { useRef, useState } from 'react';
import { useToast } from '../components/ui/toastContext';
import { useConsent } from '../lib/consent';
import { t } from '../lib/i18n';
import { enablePush, isIOS, isStandalone, pushEnabled, pushSupported } from '../lib/push';

/** Уведомления этого устройства: включены ли, и «Включить» с ответом человеку. */
export function usePush(): { on: boolean; enable: () => Promise<void> } {
  const toast = useToast();
  // Согласие — в зависимостях рендера: «Принимаю» возвращает уведомления сразу.
  useConsent();
  const [, setEnabled] = useState(false);
  // Защита от повторного запуска при быстрых повторных нажатиях.
  const busy = useRef(false);

  async function enable() {
    if (!pushSupported()) {
      toast(t('Уведомления не поддерживаются этим браузером.'));
      return;
    }
    if (isIOS() && !isStandalone()) {
      toast(
        t(
          'На iPhone уведомления работают только в установленном приложении. Добавьте LifeHearth на экран «Домой» и откройте оттуда.',
        ),
      );
      return;
    }
    if (busy.current) return;
    busy.current = true;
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
      setEnabled(true);
      toast(t('Уведомления включены'));
    } finally {
      busy.current = false;
    }
  }

  return { on: pushEnabled(), enable };
}
