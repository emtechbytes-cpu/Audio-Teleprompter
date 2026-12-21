import { describe, expect, it } from 'vitest';
import {
  sentenceSpeechItems,
  splitSentenceToPieces,
  DEFAULT_SPEECH_ITEM_SETTINGS,
} from './speechItems';
import { parseScript, countWords } from './parser';
import type { Sentence } from './parser';

const SPEC_SCRIPT = `# Intro
Hi there. Today I tested three tools, and one of them surprised me.

Let's start.

# Outro
Thanks for watching.`;

const ECHO_PHRASE = { mode: 'echo', unit: 'phrase', longestPhrase: 10 } as const;

function makeSentence(text: string): Sentence {
  return {
    id: 'test-s-1',
    displayText: text,
    spokenText: text,
    wordCount: countWords(text),
    hasSpeech: countWords(text) > 0,
  };
}

function words(count: number, prefix = 'w'): string {
  return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`).join(' ');
}

describe('SPEC section 8 phrases (Echo, unit = Phrase, limit 10)', () => {
  const chapters = parseScript(SPEC_SCRIPT);
  const items = chapters.flatMap((c) =>
    c.paragraphs.flatMap((p) =>
      p.sentences.flatMap((s) => sentenceSpeechItems(s, ECHO_PHRASE)),
    ),
  );

  it('produces exactly the speech items of Example A', () => {
    expect(items).toEqual([
      'Hi there.',
      'Today I tested three tools,',
      'and one of them surprised me.',
      "Let's start.",
      'Thanks for watching.',
    ]);
  });

  it('keeps sentences at or under the limit as a single phrase', () => {
    expect(sentenceSpeechItems(makeSentence(words(10)), ECHO_PHRASE)).toEqual([
      words(10),
    ]);
    expect(sentenceSpeechItems(makeSentence(words(3)), ECHO_PHRASE)).toEqual([
      words(3),
    ]);
  });
});

describe('other settings (Shadow, or unit = Sentence/Paragraph)', () => {
  it('returns one item per sentence up to 30 words', () => {
    const text = words(20);
    expect(
      sentenceSpeechItems(makeSentence(text), {
        mode: 'shadow',
        unit: 'phrase',
        longestPhrase: 5,
      }),
    ).toEqual([text]);
    expect(
      sentenceSpeechItems(makeSentence(text), {
        mode: 'echo',
        unit: 'sentence',
        longestPhrase: 5,
      }),
    ).toEqual([text]);
    expect(
      sentenceSpeechItems(makeSentence(text), {
        mode: 'echo',
        unit: 'paragraph',
        longestPhrase: 5,
      }),
    ).toEqual([text]);
  });

  it('ignores the longest-phrase setting outside Echo/Phrase', () => {
    // 25 words would be many phrases at limit 5, but is one speech item.
    const text = words(25);
    const items = sentenceSpeechItems(makeSentence(text), {
      mode: 'echo',
      unit: 'sentence',
      longestPhrase: 5,
    });
    expect(items).toEqual([text]);
  });

  it('splits sentences over 30 words with a limit of 30', () => {
    const text = words(35);
    const items = sentenceSpeechItems(makeSentence(text), {
      mode: 'shadow',
      unit: 'phrase',
      longestPhrase: 5,
    });
    expect(items.length).toBeGreaterThan(1);
    for (const item of items) {
      expect(countWords(item)).toBeLessThanOrEqual(30);
    }
    expect(items.join(' ')).toBe(text);
  });
});

describe('splitting rules', () => {
  it('splits after commas, semicolons, colons and dashes', () => {
    const text =
      'alpha beta, gamma delta; epsilon zeta: eta theta - iota kappa';
    expect(splitSentenceToPieces(text, 3)).toEqual([
      'alpha beta,',
      'gamma delta;',
      'epsilon zeta:',
      'eta theta -',
      'iota kappa',
    ]);
  });

  it('never splits inside a number such as 1,000', () => {
    const pieces = splitSentenceToPieces('sold 1,000 units today okay', 4);
    expect(pieces.join(' ')).toBe('sold 1,000 units today okay');
    expect(pieces.some((p) => p.includes('1,000'))).toBe(true);
    expect(pieces.every((p) => !/^\d{1,3}\s/.test(p))).toBe(true);
  });

  it('splits a 60-word sentence with no punctuation into fitting pieces', () => {
    const text = words(60);
    const pieces = splitSentenceToPieces(text, 10);
    expect(pieces.join(' ')).toBe(text);
    expect(pieces).toHaveLength(8); // 60 -> 30/30 -> 15/15 -> 8/7 ...
    for (const piece of pieces) {
      expect(countWords(piece)).toBeLessThanOrEqual(10);
    }
  });

  it('uses a joining word nearest the middle when one is available', () => {
    const text = 'one two three and four five six seven eight';
    expect(splitSentenceToPieces(text, 5)).toEqual([
      'one two three',
      'and four five',
      'six seven eight',
    ]);
  });

  it('matches joining words regardless of case or attached punctuation', () => {
    // The join stays at the head of the piece it opens.
    expect(splitSentenceToPieces('aa bb cc And dd ee ff gg', 5)).toEqual([
      'aa bb cc',
      'And dd ee ff gg',
    ]);
    expect(splitSentenceToPieces('aa bb cc and. dd ee ff gg', 5)).toEqual([
      'aa bb cc',
      'and. dd ee ff gg',
    ]);
  });

  it('terminates on a piece over the limit that starts with "and" and has no other joining word', () => {
    const fillers = Array.from({ length: 12 }, (_, i) => `zz${i + 1}`);
    const text = ['and', ...fillers].join(' ');
    const pieces = splitSentenceToPieces(text, 5);
    expect(pieces.join(' ')).toBe(text);
    expect(pieces[0].startsWith('and')).toBe(true);
    for (const piece of pieces) {
      expect(countWords(piece)).toBeLessThanOrEqual(5);
    }
  });

  it('does not use a joining word that would leave fewer than 3 words on a side', () => {
    // "and" sits at index 2; a cut there would leave 2 words on the left.
    const text = 'aa bb and cc dd ee ff gg';
    expect(splitSentenceToPieces(text, 5)).toEqual(['aa bb and cc', 'dd ee ff gg']);
  });

  it('returns nothing for empty text', () => {
    expect(splitSentenceToPieces('', 10)).toEqual([]);
    expect(splitSentenceToPieces('   ', 10)).toEqual([]);
  });

  it('joins back to the sentence for every piece count', () => {
    const text = 'alpha beta gamma, delta epsilon zeta eta theta iota kappa';
    for (let limit = 5; limit <= 20; limit++) {
      const pieces = splitSentenceToPieces(text, limit);
      expect(pieces.join(' ')).toBe(text);
      for (const piece of pieces) {
        expect(countWords(piece)).toBeLessThanOrEqual(limit);
      }
    }
  });
});

describe('sentenceSpeechItems edge cases', () => {
  it('returns no items for a sentence with nothing to speak', () => {
    const directionOnly: Sentence = {
      id: 'x',
      displayText: '[hold up phone]',
      spokenText: '',
      wordCount: 0,
      hasSpeech: false,
    };
    expect(sentenceSpeechItems(directionOnly, ECHO_PHRASE)).toEqual([]);
  });

  it('splits items from spoken text with directions removed', () => {
    const chapters = parseScript('[hold up phone] Today I tested three tools, and one of them surprised me.');
    const sentence = chapters[0].paragraphs[0].sentences[0];
    const items = sentenceSpeechItems(sentence, ECHO_PHRASE);
    expect(items).toEqual([
      'Today I tested three tools,',
      'and one of them surprised me.',
    ]);
    expect(items.every((i) => !i.includes('['))).toBe(true);
  });

  it('clamps the longest-phrase setting into the SPEC range', () => {
    const text = words(18);
    // limit 100 would be clamped to 20 -> still one piece here.
    expect(
      sentenceSpeechItems(makeSentence(text), {
        mode: 'echo',
        unit: 'phrase',
        longestPhrase: 100,
      }),
    ).toEqual([text]);
    // limit 1 would be clamped to 5 -> pieces of at most 5 words.
    const pieces = sentenceSpeechItems(makeSentence(text), {
      mode: 'echo',
      unit: 'phrase',
      longestPhrase: 1,
    });
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(countWords(piece)).toBeLessThanOrEqual(5);
    }
    expect(pieces.join(' ')).toBe(text);
  });

  it('defaults to Echo with unit = Phrase and limit 10', () => {
    expect(DEFAULT_SPEECH_ITEM_SETTINGS).toEqual({
      mode: 'echo',
      unit: 'phrase',
      longestPhrase: 10,
    });
    expect(sentenceSpeechItems(makeSentence('Hi there.'))).toEqual([
      'Hi there.',
    ]);
  });
});

describe('no text is lost over many inputs', () => {
  // Deterministic PRNG so failures are reproducible.
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const VOCAB = [
    'alpha', 'beta', 'gamma', 'delta', 'and', 'but', 'or', 'so', 'because',
    'which', 'that', 'when', 'while', 'if', 'go', 'stop', 'wait', 'well-known',
    '1,000', '3.5', '$4', 'e.g.', 'Dr.', 'U.S.', 'x',
  ];
  const SUFFIXES = ['', '', '', ',', ';', ':', ' -', ' —', '.', '?', '!'];

  it('keeps every piece within the limit and reproduces the sentence', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rand = mulberry32(seed);
      const wordCount = 1 + Math.floor(rand() * 80);
      const tokens: string[] = [];
      for (let i = 0; i < wordCount; i++) {
        const word = VOCAB[Math.floor(rand() * VOCAB.length)];
        const suffix = SUFFIXES[Math.floor(rand() * SUFFIXES.length)];
        tokens.push(word + suffix);
      }
      const text = tokens.join(' ').split(/\s+/).join(' ').trim();
      const limit = 5 + Math.floor(rand() * 16); // 5..20

      const pieces = splitSentenceToPieces(text, limit);
      expect(pieces.length).toBeGreaterThan(0);
      // No text lost, duplicated or reordered.
      expect(pieces.join(' ')).toBe(text);
      // No phrase exceeds the limit.
      for (const piece of pieces) {
        expect(countWords(piece)).toBeLessThanOrEqual(limit);
        expect(piece.trim()).not.toBe('');
      }
    }
  });

  it('handles punctuation-only and degenerate inputs', () => {
    for (const text of ['...', '—', '-', 'a', '.']) {
      const pieces = splitSentenceToPieces(text, 5);
      expect(pieces.join(' ')).toBe(text);
    }
  });
});