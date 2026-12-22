import { describe, expect, it } from 'vitest';
import { estimateSessionMs, formatDurationMs } from './estimate';
import { DEFAULT_SETTINGS } from './engine';

const SETTINGS = { ...DEFAULT_SETTINGS };
const SCRIPT = '# Intro\nHello there. This is a test.\n\nSecond line here.\n';

describe('formatDurationMs', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatDurationMs(0)).toBe('0s');
    expect(formatDurationMs(9000)).toBe('9s');
    expect(formatDurationMs(65000)).toBe('1m 5s');
    expect(formatDurationMs(3720000)).toBe('1h 2m');
  });
});

describe('estimateSessionMs', () => {
  it('is zero for an empty script', () => {
    expect(estimateSessionMs('', SETTINGS)).toBe(0);
  });

  it('is positive for a real script', () => {
    expect(estimateSessionMs(SCRIPT, SETTINGS)).toBeGreaterThan(0);
  });

  it('grows with repeats', () => {
    const one = estimateSessionMs(SCRIPT, { ...SETTINGS, sentencePlays: 1 });
    const two = estimateSessionMs(SCRIPT, { ...SETTINGS, sentencePlays: 2 });
    expect(two).toBeGreaterThan(one);
  });

  it('grows with a longer fixed gap', () => {
    const tight = estimateSessionMs(SCRIPT, { ...SETTINGS, gapType: 'fixed', fixedGap: 0.5 });
    const loose = estimateSessionMs(SCRIPT, { ...SETTINGS, gapType: 'fixed', fixedGap: 5 });
    expect(loose).toBeGreaterThan(tight);
  });
});