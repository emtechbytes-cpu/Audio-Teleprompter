import { describe, expect, it } from 'vitest';
import {
  parseScript,
  countWords,
  removeDirections,
  collapseWhitespace,
} from './parser';
import type { Chapter, Sentence } from './parser';

const SPEC_SCRIPT = `# Intro
Hi there. Today I tested three tools, and one of them surprised me.

Let's start.

# Outro
Thanks for watching.`;

function allSentences(chapters: Chapter[]): Sentence[] {
  return chapters.flatMap((c) => c.paragraphs.flatMap((p) => p.sentences));
}

function sentenceTexts(chapters: Chapter[]): string[] {
  return allSentences(chapters).map((s) => s.displayText);
}

describe('SPEC section 8 script', () => {
  const chapters = parseScript(SPEC_SCRIPT);

  it('splits into the Intro and Outro chapters with stable ids', () => {
    expect(chapters).toHaveLength(2);
    expect(chapters.map((c) => c.title)).toEqual(['Intro', 'Outro']);
    expect(chapters.map((c) => c.id)).toEqual(['ch-1', 'ch-2']);
  });

  it('splits the Intro into two paragraphs and three sentences', () => {
    const intro = chapters[0];
    expect(intro.paragraphs).toHaveLength(2);
    expect(intro.paragraphs[0].displayText).toBe(
      'Hi there. Today I tested three tools, and one of them surprised me.',
    );
    expect(intro.paragraphs[0].sentences.map((s) => s.displayText)).toEqual([
      'Hi there.',
      'Today I tested three tools, and one of them surprised me.',
    ]);
    expect(intro.paragraphs[1].displayText).toBe("Let's start.");
    expect(intro.paragraphs[1].sentences.map((s) => s.displayText)).toEqual([
      "Let's start.",
    ]);
  });

  it('gives every sentence an id, display text and word count', () => {
    const sentences = allSentences(chapters);
    expect(sentences.map((s) => s.id)).toEqual([
      'ch-1-p1-s1',
      'ch-1-p1-s2',
      'ch-1-p2-s1',
      'ch-2-p1-s1',
    ]);
    expect(sentences.map((s) => s.wordCount)).toEqual([2, 11, 2, 3]);
    expect(sentences.every((s) => s.hasSpeech)).toBe(true);
    // No directions in this script, so display and spoken text agree.
    expect(sentences.every((s) => s.spokenText === s.displayText)).toBe(true);
  });

  it('sums word counts up through paragraphs and chapters', () => {
    expect(chapters[0].wordCount).toBe(15); // 2 + 11 + 2
    expect(chapters[1].wordCount).toBe(3);
    expect(chapters[0].paragraphs[0].wordCount).toBe(13);
  });

  it('parses the same script to the same ids every time', () => {
    expect(parseScript(SPEC_SCRIPT)).toEqual(parseScript(SPEC_SCRIPT));
  });
});

describe('chapter structure', () => {
  it('makes one chapter titled "Script" when there are no headings', () => {
    const chapters = parseScript('Just text.\n\nMore text.');
    expect(chapters).toHaveLength(1);
    expect(chapters[0].title).toBe('Script');
    expect(chapters[0].paragraphs).toHaveLength(2);
    expect(chapters[0].id).toBe('ch-1');
  });

  it('puts text before the first heading in a chapter titled "Start"', () => {
    const chapters = parseScript('Hello there.\n\n# Intro\nBody text.');
    expect(chapters.map((c) => c.title)).toEqual(['Start', 'Intro']);
    expect(chapters[0].id).toBe('ch-1');
    expect(chapters[0].paragraphs[0].sentences[0].displayText).toBe(
      'Hello there.',
    );
    expect(chapters[1].id).toBe('ch-2');
  });

  it('handles a heading with nothing under it', () => {
    const chapters = parseScript('# A\n# B\nText under B.');
    expect(chapters).toHaveLength(2);
    expect(chapters[0].title).toBe('A');
    expect(chapters[0].paragraphs).toHaveLength(0);
    expect(chapters[0].hasSpeech).toBe(false);
    expect(chapters[0].wordCount).toBe(0);
    expect(chapters[1].title).toBe('B');
    expect(chapters[1].paragraphs).toHaveLength(1);
    expect(chapters[1].hasSpeech).toBe(true);
  });

  it('handles a script that is only headings', () => {
    const chapters = parseScript('# A\n\n# B\n');
    expect(chapters).toHaveLength(2);
    expect(chapters.every((c) => c.paragraphs.length === 0)).toBe(true);
    expect(chapters.every((c) => c.hasSpeech === false)).toBe(true);
  });

  it('does not treat "#Text" (no space) as a heading', () => {
    const chapters = parseScript('##NotAHeading\nText.');
    expect(chapters).toHaveLength(1);
    expect(chapters[0].title).toBe('Script');
    expect(sentenceTexts(chapters)).toContain('##NotAHeading');
  });

  it('takes the title from the rest of the heading line, trimmed', () => {
    const chapters = parseScript('#  Deep dive  \nText.\n#### Deeper\nMore.');
    expect(chapters.map((c) => c.title)).toEqual(['Deep dive', 'Deeper']);
  });

  it('returns no chapters for empty or whitespace-only input', () => {
    expect(parseScript('')).toEqual([]);
    expect(parseScript('   \n\t\n  ')).toEqual([]);
  });
});

describe('paragraphs and line breaks', () => {
  it('splits paragraphs on several blank lines', () => {
    const chapters = parseScript('A one.\n\n\n\nB two.');
    expect(chapters[0].paragraphs.map((p) => p.displayText)).toEqual([
      'A one.',
      'B two.',
    ]);
  });

  it('treats blank lines containing spaces as blank', () => {
    const chapters = parseScript('A one.\n   \n\t\nB two.');
    expect(chapters[0].paragraphs).toHaveLength(2);
  });

  it('ends a sentence at a single line break, even without punctuation', () => {
    const chapters = parseScript('go home\nnow sleep\neat slowly');
    expect(chapters).toHaveLength(1);
    expect(chapters[0].paragraphs).toHaveLength(1);
    expect(sentenceTexts(chapters)).toEqual([
      'go home',
      'now sleep',
      'eat slowly',
    ]);
  });

  it('converts Windows line endings', () => {
    const chapters = parseScript('One.\r\nTwo.\r\n\r\nThree.\r\n');
    expect(chapters[0].paragraphs.map((p) => p.displayText)).toEqual([
      'One.\nTwo.',
      'Three.',
    ]);
    expect(sentenceTexts(chapters)).toEqual(['One.', 'Two.', 'Three.']);
  });

  it('converts lone carriage returns', () => {
    const chapters = parseScript('A.\rB.');
    expect(chapters[0].paragraphs).toHaveLength(1);
    expect(chapters[0].paragraphs[0].displayText).toBe('A.\nB.');
    expect(sentenceTexts(chapters)).toEqual(['A.', 'B.']);
  });
});

describe('abbreviations and initials', () => {
  it('keeps "Dr. Smith" and "9 a.m." intact', () => {
    const chapters = parseScript(
      'Dr. Smith went to Washington. He arrived at 9 a.m.',
    );
    expect(sentenceTexts(chapters)).toEqual([
      'Dr. Smith went to Washington.',
      'He arrived at 9 a.m.',
    ]);
  });

  it('keeps "Mr." and "Dr." mid-sentence together with their names', () => {
    const chapters = parseScript('Mr. Jones and Dr. Brown left. End.');
    expect(sentenceTexts(chapters)).toEqual([
      'Mr. Jones and Dr. Brown left.',
      'End.',
    ]);
  });

  it('keeps "U.S." intact before a lowercase word', () => {
    const chapters = parseScript('The U.S. is big. It has many states.');
    expect(sentenceTexts(chapters)).toEqual([
      'The U.S. is big.',
      'It has many states.',
    ]);
  });

  it('keeps "e.g." intact', () => {
    const chapters = parseScript('I like fruit e.g. apples and pears.');
    expect(sentenceTexts(chapters)).toEqual([
      'I like fruit e.g. apples and pears.',
    ]);
  });

  it('keeps initials together ("J. K. Rowling")', () => {
    const chapters = parseScript(
      'J. K. Rowling wrote Harry Potter. It sold well.',
    );
    expect(sentenceTexts(chapters)).toEqual([
      'J. K. Rowling wrote Harry Potter.',
      'It sold well.',
    ]);
  });

  it('splits after "a.m." when a new sentence follows', () => {
    const chapters = parseScript('We start at 9 a.m. Please bring lunch.');
    expect(sentenceTexts(chapters)).toEqual([
      'We start at 9 a.m.',
      'Please bring lunch.',
    ]);
  });

  it('keeps "a.m." and "p.m." inside one sentence before lowercase words', () => {
    const chapters = parseScript('We meet at 9 a.m. and finish at 5 p.m.');
    expect(sentenceTexts(chapters)).toEqual([
      'We meet at 9 a.m. and finish at 5 p.m.',
    ]);
  });
});

describe('numbers, prices and addresses', () => {
  it('does not split decimals', () => {
    const chapters = parseScript('It costs 3.5 dollars. That is cheap.');
    expect(sentenceTexts(chapters)).toEqual([
      'It costs 3.5 dollars.',
      'That is cheap.',
    ]);
  });

  it('does not split prices', () => {
    const chapters = parseScript('The price is $3.50 today. Wow.');
    expect(sentenceTexts(chapters)).toEqual([
      'The price is $3.50 today.',
      'Wow.',
    ]);
  });

  it('does not split thousands separators', () => {
    const chapters = parseScript('I have 1,000 coins. Amazing.');
    expect(sentenceTexts(chapters)).toEqual(['I have 1,000 coins.', 'Amazing.']);
  });

  it('does not split website addresses', () => {
    const chapters = parseScript('Visit www.example.com now. Thanks.');
    expect(sentenceTexts(chapters)).toEqual([
      'Visit www.example.com now.',
      'Thanks.',
    ]);
  });

  it('does not split URLs with dots in the path', () => {
    const chapters = parseScript('Go to https://example.com/a.b. Done.');
    expect(sentenceTexts(chapters)).toEqual([
      'Go to https://example.com/a.b.',
      'Done.',
    ]);
  });
});

describe('punctuation and quotes', () => {
  it('handles ? and ! and "?!"', () => {
    const chapters = parseScript('Really?! Yes. Sure?! No.');
    expect(sentenceTexts(chapters)).toEqual([
      'Really?!',
      'Yes.',
      'Sure?!',
      'No.',
    ]);
  });

  it('treats an ellipsis as a trailing thought, not a full stop', () => {
    const chapters = parseScript('Well... I guess so.');
    expect(sentenceTexts(chapters)).toEqual(['Well... I guess so.']);
  });

  it('handles the Unicode ellipsis character', () => {
    const chapters = parseScript('Hmm… maybe. Yes… probably.');
    expect(sentenceTexts(chapters)).toEqual([
      'Hmm… maybe.',
      'Yes… probably.',
    ]);
  });

  it('keeps a straight-quoted sentence end with its quote', () => {
    const chapters = parseScript('He said "Hello." Then he left.');
    expect(sentenceTexts(chapters)).toEqual([
      'He said "Hello."',
      'Then he left.',
    ]);
  });

  it('keeps a curly-quoted sentence end with its quote', () => {
    const chapters = parseScript('He said \u201CHello.\u201D Then he left.');
    expect(sentenceTexts(chapters)).toEqual([
      'He said \u201CHello.\u201D',
      'Then he left.',
    ]);
  });

  it('keeps a sentence that ends inside quotes as one sentence', () => {
    const chapters = parseScript('She whispered, "leave now."');
    expect(sentenceTexts(chapters)).toEqual(['She whispered, "leave now."']);
  });

  it('does not break inside quoted speech before a lowercase word', () => {
    const chapters = parseScript('"Stop!" he yelled. Then silence.');
    expect(sentenceTexts(chapters)).toEqual([
      '"Stop!" he yelled.',
      'Then silence.',
    ]);
  });
});

describe('directions', () => {
  it('keeps directions in display text but removes them from spoken text', () => {
    const chapters = parseScript('Hello [pause] world.');
    const sentence = allSentences(chapters)[0];
    expect(sentence.displayText).toBe('Hello [pause] world.');
    expect(sentence.spokenText).toBe('Hello world.');
    expect(sentence.wordCount).toBe(2);
  });

  it('handles a direction alone on a line', () => {
    const chapters = parseScript('[hold up phone]');
    const sentence = allSentences(chapters)[0];
    expect(sentence.displayText).toBe('[hold up phone]');
    expect(sentence.spokenText).toBe('');
    expect(sentence.wordCount).toBe(0);
    expect(sentence.hasSpeech).toBe(false);
  });

  it('marks a paragraph of only directions as having no speech', () => {
    const chapters = parseScript('[look left]\n[look right]');
    const paragraph = chapters[0].paragraphs[0];
    expect(paragraph.sentences).toHaveLength(2);
    expect(paragraph.hasSpeech).toBe(false);
    expect(paragraph.wordCount).toBe(0);
  });

  it('marks a chapter with only directions as having no speech', () => {
    const chapters = parseScript('# A\n[clap]\n\n# B\nReal text.');
    expect(chapters[0].hasSpeech).toBe(false);
    expect(chapters[1].hasSpeech).toBe(true);
  });

  it('does not count directions as words and does not glue words together', () => {
    const chapters = parseScript('[a] [b] [c] hello');
    expect(allSentences(chapters)[0].wordCount).toBe(1);
    const glued = parseScript('Hi[pause]there.');
    expect(allSentences(glued)[0].spokenText).toBe('Hi there.');
  });
});

describe('long sentences', () => {
  const sixtyWords = Array.from({ length: 60 }, (_, i) => `word${i + 1}`).join(
    ' ',
  );

  it('keeps a 60-word sentence with no punctuation as one sentence', () => {
    const chapters = parseScript(sixtyWords);
    expect(sentenceTexts(chapters)).toEqual([sixtyWords]);
    expect(allSentences(chapters)[0].wordCount).toBe(60);
  });
});

describe('no text is lost', () => {
  const inputs = [
    SPEC_SCRIPT,
    'Hello [pause] world. Bye [smile]',
    'Dr. Smith and J. K. Rowling met. The U.S. is big… e.g. now.',
    'go home\nnow sleep\neat slowly',
    'A one.\n\n\nB two.\n   \nC three.',
    'It costs 3.5 dollars and 1,000 coins. $3.50! Really?!',
    'Well... he said "Hello." Then… left.',
    '   \n\t\n',
    '# Only heading\n# Also heading',
    'x',
    'What?! How?! Wow...',
    'Visit www.example.com and https://example.com/a.b. Done.',
  ];

  it('keeps spoken text, word counts and display text consistent', () => {
    for (const input of inputs) {
      const chapters = parseScript(input);
      const total = chapters.reduce(
        (sum, c) => sum + c.paragraphs.reduce((s, p) => s + p.wordCount, 0),
        0,
      );
      // Heading titles are displayed but never spoken, so they are not
      // counted; every other word of the script is counted exactly once.
      const withoutHeadings = input.replace(/^#+[ \t]+.*$/gm, '');
      expect(total).toBe(countWords(removeDirections(withoutHeadings)));
      for (const sentence of allSentences(chapters)) {
        expect(sentence.spokenText).toBe(
          collapseWhitespace(removeDirections(sentence.displayText)),
        );
        expect(sentence.wordCount).toBe(countWords(sentence.spokenText));
        expect(sentence.displayText).toBe(sentence.displayText.trim());
      }
    }
  });

  it('rebuilds each chapter from its paragraphs and each paragraph from its lines', () => {
    for (const input of inputs) {
      for (const chapter of parseScript(input)) {
        expect(chapter.displayText).toBe(
          chapter.paragraphs.map((p) => p.displayText).join('\n\n'),
        );
        for (const paragraph of chapter.paragraphs) {
          const lines = paragraph.displayText.split('\n');
          expect(lines.every((l) => l.trim() !== '')).toBe(true);
          // The paragraph's sentences cover its lines in order.
          const joined = paragraph.sentences
            .map((s) => s.displayText)
            .join(' ');
          expect(collapseWhitespace(joined)).toBe(
            collapseWhitespace(paragraph.displayText),
          );
        }
      }
    }
  });
});