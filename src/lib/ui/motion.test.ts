import { describe, expect, it } from 'vitest';
import { exitTiming } from './motion';

/** Скорость в первый миг: наклон cubic-bezier(x1, y1, …) в начале — y1/x1. */
function startSpeed(distance: number, velocity: number) {
  const { duration, easing } = exitTiming(distance, velocity);
  const [x1, y1] = easing.slice('cubic-bezier('.length).split(',').map(Number);
  return ((y1 / x1) * distance) / duration;
}

describe('exitTiming: шторка уходит с той скоростью, с какой её отпустили', () => {
  it.each([
    [500, 0.6], // флик на пороге закрытия
    [500, 2],
    [500, 7],
    [60, 1.5], // почти доехала до низа
    [60, 8],
  ])('путь %i px, %f px/мс', (distance, velocity) => {
    expect(startSpeed(distance, velocity)).toBeCloseTo(velocity, 1);
  });

  it('не дольше 200 мс, а быстрый бросок — короче', () => {
    expect(exitTiming(500, 0).duration).toBe(200);
    expect(exitTiming(500, 1).duration).toBe(200);
    expect(exitTiming(60, 3).duration).toBeLessThan(80);
  });

  it('палец тянул обратно или панель уже внизу — кривая остаётся годной', () => {
    expect(exitTiming(500, -2)).toEqual({ duration: 200, easing: 'cubic-bezier(0.32, 0.000, 0.3, 1)' });
    const gone = exitTiming(0, 1);
    expect(gone.duration).toBeGreaterThan(0);
    expect(gone.easing).not.toContain('NaN');
  });
});
