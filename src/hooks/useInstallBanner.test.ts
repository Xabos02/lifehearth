import { describe, expect, it } from 'vitest';
import { installStart } from './useInstallBanner';

// С какой кнопки на iPhone начинается установка. Номер iOS в строке браузера с
// 26-й версии заморожен (18_6, 18_7), поэтому верить можно только «Version/».

const ios = (tail: string, os = '18_7') =>
  `Mozilla/5.0 (iPhone; CPU iPhone OS ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)${tail}`;

describe('installStart', () => {
  it.each([
    ['Safari 27', ios(' Version/27.0 Mobile/15E148 Safari/604.1'), 'menu'],
    ['Safari новее 27', ios(' Version/28.1 Mobile/15E148 Safari/604.1'), 'menu'],
    ['Safari 26', ios(' Version/26.2 Mobile/15E148 Safari/604.1'), 'dots'],
    ['Safari 18', ios(' Version/18.6 Mobile/15E148 Safari/604.1', '18_6'), 'share'],
    ['Safari 16.4', ios(' Version/16.4 Mobile/15E148 Safari/604.1', '16_4'), 'share'],
    ['Safari 15.6 с запятой в версии', ios(' Version/15.6,2 Mobile/15E148 Safari/604.1', '15_7'), 'share'],
    ['iPod touch', ios(' Version/15.6 Mobile/15E148 Safari/604.1', '15_8').replace('(iPhone', '(iPod touch'), 'share'],
    ['Chrome', ios(' CriOS/140.0.7339.39 Mobile/15E148 Safari/604.1'), 'other'],
    ['Яндекс Браузер', ios(' Version/18.0 YaBrowser/25.8.0.100.10 Mobile/15E148 Safari/604.1'), 'other'],
    ['Edge', ios(' Version/18.0 EdgiOS/140.0.0.0 Mobile/15E148 Safari/604.1'), 'other'],
    ['окно внутри приложения', ios(' Mobile/15E148'), 'other'],
    ['окно Telegram', ios(' Version/27.2.1 Mobile/24B156 Safari/604.1', '27_2_1'), 'other'],
    ['iPad', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', null],
    ['Android', 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', null],
  ])('%s', (_, ua, start) => expect(installStart(ua, false)).toBe(start));

  it('уже установлено — ставить нечего', () =>
    expect(installStart(ios(' Version/27.0 Mobile/15E148 Safari/604.1'), true)).toBeNull());
});
