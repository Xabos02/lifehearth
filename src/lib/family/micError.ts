/** Почему не включился микрофон — русским ключом словаря: звонок сравнивает
 *  причину с литералами, перевод — там, где её показывают. */
export function micError(e: unknown): string {
  switch ((e as { name?: string } | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Нет доступа к микрофону. Разрешите его для LifeHearth в настройках телефона или браузера.';
    case 'NotFoundError':
      return 'Микрофон не найден. Подключите его и попробуйте ещё раз.';
    case 'NotReadableError':
    case 'AbortError':
      return 'Микрофон занят другим приложением. Закройте его и попробуйте ещё раз.';
    default:
      return 'Не удалось включить микрофон. Попробуйте ещё раз.';
  }
}
