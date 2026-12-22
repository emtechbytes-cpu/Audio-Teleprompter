import { useMemo, useState } from 'react';
import { parseScript } from './parser';
import { sentenceSpeechItems } from './speechItems';
import type { Chapter, Paragraph, Sentence } from './parser';

export const EXAMPLE_SCRIPT = `# Intro
Hi there. Today I tested three tools, and one of them surprised me.

Let's start.

# Outro
Thanks for watching.`;

function SentenceRow({
  sentence,
  longestPhrase,
}: {
  sentence: Sentence;
  longestPhrase: number;
}) {
  const items = sentenceSpeechItems(sentence, {
    mode: 'echo',
    unit: 'phrase',
    longestPhrase,
  });
  return (
    <div style={{ marginLeft: 16, borderLeft: '1px solid #bbb', paddingLeft: 8 }}>
      <div>
        {sentence.displayText}{' '}
        <small>
          ({sentence.wordCount} word{sentence.wordCount === 1 ? '' : 's'})
        </small>
      </div>
      {sentence.hasSpeech ? (
        <div style={{ color: '#444' }}>
          {items.map((item, index) => (
            <span key={index}>
              {'\u00AB'}
              {item}
              {'\u00BB'}{' '}
            </span>
          ))}
        </div>
      ) : (
        <div style={{ color: '#888' }}>(nothing to speak — skipped in playback)</div>
      )}
    </div>
  );
}

function ParagraphRow({
  paragraph,
  longestPhrase,
}: {
  paragraph: Paragraph;
  longestPhrase: number;
}) {
  return (
    <div style={{ marginTop: 8, paddingTop: 4, borderTop: '1px dashed #ccc' }}>
      {paragraph.sentences.map((sentence) => (
        <SentenceRow
          key={sentence.id}
          sentence={sentence}
          longestPhrase={longestPhrase}
        />
      ))}
    </div>
  );
}

function ChapterRow({
  chapter,
  longestPhrase,
}: {
  chapter: Chapter;
  longestPhrase: number;
}) {
  return (
    <section style={{ marginTop: 12 }}>
      <h2 style={{ margin: '4px 0' }}>
        {chapter.title === '' ? '(untitled chapter)' : chapter.title}
      </h2>
      {chapter.paragraphs.length === 0 && (
        <p style={{ color: '#888' }}>(nothing under this heading)</p>
      )}
      {chapter.paragraphs.map((paragraph) => (
        <ParagraphRow
          key={paragraph.id}
          paragraph={paragraph}
          longestPhrase={longestPhrase}
        />
      ))}
    </section>
  );
}

export default function App() {
  const [text, setText] = useState(EXAMPLE_SCRIPT);
  const [longestPhrase, setLongestPhrase] = useState(10);
  const chapters = useMemo(() => parseScript(text), [text]);

  return (
    <main
      style={{
        display: 'flex',
        gap: 24,
        alignItems: 'flex-start',
        fontFamily: 'system-ui, sans-serif',
        padding: 16,
      }}
    >
      <section style={{ flex: 1, minWidth: 0 }}>
        <h1 style={{ marginTop: 0 }}>Audio Teleprompter</h1>
        <p>
          Script split preview. Paste a script on the left; chapters,
          paragraphs, sentences and phrase breaks appear on the right.
          Playback runs on the <a href="/debug">playback test page</a>.
        </p>
        <label htmlFor="script">Script</label>
        <br />
        <textarea
          id="script"
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={24}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            fontFamily: 'monospace',
            fontSize: 14,
          }}
        />
      </section>
      <section style={{ flex: 1, minWidth: 0 }}>
        <label htmlFor="longest-phrase">
          Longest phrase (words):{' '}
          <input
            id="longest-phrase"
            type="number"
            min={5}
            max={20}
            value={longestPhrase}
            onChange={(event) => {
              const value = event.target.valueAsNumber;
              if (!Number.isNaN(value)) setLongestPhrase(value);
            }}
            style={{ width: '4em' }}
          />
        </label>
        <p style={{ color: '#666' }}>
          Phrase breaks use Echo mode with unit = Phrase. Text in [brackets]
          is shown but never spoken.
        </p>
        {chapters.length === 0 ? (
          <p>The script is empty.</p>
        ) : (
          chapters.map((chapter) => (
            <ChapterRow
              key={chapter.id}
              chapter={chapter}
              longestPhrase={longestPhrase}
            />
          ))
        )}
      </section>
    </main>
  );
}