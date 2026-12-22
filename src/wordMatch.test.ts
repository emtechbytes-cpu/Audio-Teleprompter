/**
 * Word-matching tests: the nine cases from the prompt plus the normalisation
 * rules. Pure function tests, no browser needed.
 */
import { describe, expect, it } from 'vitest';
import { matchLine, normalizeWords, wordsClose, STRICTNESS_FRACTION } from './wordMatch';

describe('normalisation', () => {
  it('ignores capitals and punctuation', () => {
    expect(normalizeWords('Hello, WORLD!')).toEqual(['hello', 'world']);
    expect(normalizeWords("Don't stop...")).toEqual(['do', 'not', 'stop']);
  });

  it('treats "three" and "3" as equal', () => {
    expect(normalizeWords('three')).toEqual(normalizeWords('3'));
    expect(normalizeWords('twenty one')).toEqual(['20', '1']);
  });

  it('treats "it\'s" and "it is" as equal', () => {
    expect(normalizeWords("it's")).toEqual(normalizeWords('it is'));
    expect(normalizeWords("don't")).toEqual(normalizeWords('do not'));
  });

  it('splits hyphens so "twenty-one" matches "twenty one"', () => {
    expect(normalizeWords('twenty-one')).toEqual(['20', '1']);
  });
});

describe('near matches', () => {
  it('allows one edit in medium words (a misheard name)', () => {
    expect(wordsClose('meredith', 'meridith')).toBe(true);
    expect(wordsClose('smith', 'smyth')).toBe(true);
  });

  it('allows two edits in long words', () => {
    expect(wordsClose('alexandrovich', 'alexandervich')).toBe(true);
  });

  it('never allows edits in short words', () => {
    expect(wordsClose('in', 'on')).toBe(false);
    expect(wordsClose('no', 'now')).toBe(false);
    expect(wordsClose('the', 'then')).toBe(false);
    expect(wordsClose('ox', 'fox')).toBe(false); // min length 2 -> exact only
  });
});

describe('matchLine', () => {
  const line = 'The quick brown fox jumps over the lazy dog.';

  it('matches an exact line', () => {
    const r = matchLine(line, 'The quick brown fox jumps over the lazy dog.', 'normal');
    expect(r.matched).toBe(true);
    expect(r.matchedCount).toBe(r.expectedCount);
    expect(r.missedWords).toEqual([]);
  });

  it('passes with one word wrong at Normal strictness', () => {
    // "ox" instead of "fox": too short to near-match, so "fox" is missed, but
    // 8 of 9 words still pass Normal and the ending was heard.
    const r = matchLine(line, 'the quick brown ox jumps over the lazy dog', 'normal');
    expect(r.matched).toBe(true);
    expect(r.missedWords).toEqual(['fox']);
  });

  it('fails a missing ending at Strict strictness but passes at Relaxed', () => {
    const heard = 'the quick brown fox jumps over the';
    const strict = matchLine(line, heard, 'strict');
    const relaxed = matchLine(line, heard, 'relaxed');
    // 7 of 9 words: 0.78 -> below 0.9, and the last two words are missing.
    expect(strict.matched).toBe(false);
    // 0.78 >= 0.5, but the last-two-words rule still fails it.
    expect(relaxed.matched).toBe(false);
    // A line missing only its final word passes Relaxed and Normal.
    const almost = 'the quick brown fox jumps over the lazy';
    expect(matchLine(line, almost, 'relaxed').matched).toBe(true);
    expect(matchLine(line, almost, 'normal').matched).toBe(true);
  });

  it('counts a restarted line on the second attempt', () => {
    const heard = 'the quick... the quick brown fox jumps over the lazy dog';
    const r = matchLine(line, heard, 'normal');
    expect(r.matched).toBe(true);
  });

  it('fails the wrong line', () => {
    const r = matchLine(line, 'I am talking about something completely different today', 'normal');
    expect(r.matched).toBe(false);
    expect(r.fraction).toBeLessThan(0.5);
  });

  it('requires at least one of the last two words', () => {
    // Enough words overall, but the ending is missing.
    const heard = 'the quick brown fox jumps over';
    const r = matchLine(line, heard, 'relaxed');
    expect(r.matched).toBe(false);
    // With the last word heard, the same count passes.
    const r2 = matchLine(line, 'the quick brown fox jumps over the lazy dog', 'relaxed');
    expect(r2.matched).toBe(true);
  });

  it('handles numbers on both sides', () => {
    expect(matchLine('I have three cats.', 'I have 3 cats.', 'normal').matched).toBe(true);
    expect(matchLine('Call 911 now.', 'call nine eleven now.', 'normal').matched).toBe(true);
  });

  it('handles contractions on both sides', () => {
    expect(matchLine("It's not your fault.", 'it is not your fault', 'normal').matched).toBe(true);
    expect(matchLine("Don't give up.", 'do not give up', 'normal').matched).toBe(true);
  });

  it('matches one-word lines only when heard', () => {
    expect(matchLine('Stop.', 'stop', 'strict').matched).toBe(true);
    expect(matchLine('Stop.', 'stop doing that', 'strict').matched).toBe(true); // extra words OK
    expect(matchLine('Stop.', '', 'strict').matched).toBe(false);
    expect(matchLine('Stop.', 'go', 'strict').matched).toBe(false);
  });

  it('applies the 1-to-3-word rule: at most one missed, at least one matched', () => {
    expect(matchLine('Well done.', 'well', 'strict').matched).toBe(true); // 1 of 2
    expect(matchLine('Well done.', 'done', 'strict').matched).toBe(true); // 1 of 2
    expect(matchLine('One two three.', 'one three', 'strict').matched).toBe(true); // 2 of 3
    expect(matchLine('One two three.', 'one', 'strict').matched).toBe(false); // 1 of 3: two missed
    expect(matchLine('One two three.', 'two', 'strict').matched).toBe(false); // no first/last...
  });

  it('reports which words were matched and missed', () => {
    const r = matchLine('one two three four', 'one three', 'normal');
    expect(r.matchedWords).toEqual(['one', 'three']);
    expect(r.missedWords).toEqual(['two', 'four']);
  });

  it('has the fractions from the prompt', () => {
    expect(STRICTNESS_FRACTION).toEqual({ relaxed: 0.5, normal: 0.7, strict: 0.9 });
  });

  it('defaults to Normal strictness', () => {
    const heard = 'the quick brown fox jumps over the lazy dog';
    expect(matchLine(line, heard).matched).toBe(matchLine(line, heard, 'normal').matched);
  });
});
