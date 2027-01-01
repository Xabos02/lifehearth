import { describe, expect, it } from 'vitest';
import { shortValue } from './dayCircle';

describe('число в кружке дня', () => {
  it('округляет вниз: 7,96 из 8 — ещё не 8', () => {
    expect([7.96, 8, 2.3, 0.25, 0.04, 0].map(shortValue)).toEqual(['7,9', '8', '2,3', '0,2', '', '']);
  });
  it('от ста — целыми: длиннее не помещается под днём месяца', () => {
    expect([99.9, 100.5, 12345.67].map(shortValue)).toEqual(['99,9', '100', '12345']);
  });
});
