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

describe('estimateSessionMs follows the playback order', () => {
  const S = { ...SETTINGS, countdown: 0, paragraphPause: 0, chapterPause: 0 };

  it('has no gaps in Speak along', () => {
    expect(estimateSessionMs(SCRIPT, { ...S, mode: 'shadow' })).toBeLessThan(
      estimateSessionMs(SCRIPT, S) / 2,
    );
  });

  it('counts the countdown, and the pause between chapters but not after the last', () => {
    const two = '# A\nHello there.\n\n# B\nGoodbye now.';
    const base = estimateSessionMs(two, S);
    expect(estimateSessionMs(two, { ...S, countdown: 3 })).toBe(base + 3000);
    expect(estimateSessionMs(two, { ...S, chapterPause: 5 })).toBe(base + 5000);
    expect(estimateSessionMs(two, { ...S, chapterPause: 5, chapterPlays: 2 })).toBe(base * 2 + 15000);
  });

  it('takes less time when only cues are spoken', () => {
    const long = 'Today I tested three very different tools for you.';
    expect(estimateSessionMs(long, { ...S, cueWords: 3 })).toBeLessThan(estimateSessionMs(long, S));
  });
});
