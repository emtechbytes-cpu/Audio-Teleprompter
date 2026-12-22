/**
 * Script screen: paste a script, see the split, configure settings, start.
 *
 * The preview uses the same splitter the engine uses, so what is shown is
 * what will be spoken. Settings are in plain words (SPEC section 4); the
 * rest sit under "More settings". One obvious Start button.
 */
import { useMemo } from 'react';
import { parseScript } from './parser';
import type { Chapter, Paragraph, Sentence } from './parser';
import { sentenceSpeechItems } from './speechItems';
import { estimateSessionMs, formatDurationMs } from './estimate';
import type { PlaybackSettings } from './engine';
import type { BrowserVoiceInfo } from './browserSpeaker';

export interface ScriptScreenProps {
  scriptText: string;
  onScriptTextChange(text: string): void;
  settings: PlaybackSettings;
  onSettingsChange(patch: Partial<PlaybackSettings>): void;
  keepAwake: boolean;
  onKeepAwakeChange(on: boolean): void;
  voices: BrowserVoiceInfo[];
  voicesSettled: boolean;
  speechSupported: boolean;
  onPreviewVoice(voiceId: string | undefined): void;
  voicePreviewError: string | null;
  startError: string | null;
  hasPausedSession: boolean;
  onStart(): void;
  onResume(): void;
}

function SentenceRow({ sentence, settings }: { sentence: Sentence; settings: PlaybackSettings }) {
  if (!sentence.hasSpeech) {
    return <p className="preview-sentence preview-empty">{sentence.displayText}</p>;
  }
  const showItems = settings.mode === 'echo' && settings.unit === 'phrase';
  const items = showItems
    ? sentenceSpeechItems(sentence, {
        mode: settings.mode,
        unit: settings.unit,
        longestPhrase: settings.longestPhrase,
      })
    : [];
  return (
    <p className="preview-sentence">
      {sentence.displayText}
      {items.length > 1 && (
        <span className="preview-items">
          spoken as:{' '}
          {items.map((item, i) => (
            <span className="preview-item" key={i}>
              {item}
            </span>
          ))}
        </span>
      )}
    </p>
  );
}

function ParagraphRow({ paragraph, settings }: { paragraph: Paragraph; settings: PlaybackSettings }) {
  if (paragraph.sentences.length === 0) {
    return (
      <div className="preview-paragraph">
        <p className="preview-sentence preview-empty">(nothing under this paragraph)</p>
      </div>
    );
  }
  return (
    <div className="preview-paragraph">
      {paragraph.sentences.map((sentence) => (
        <SentenceRow key={sentence.id} sentence={sentence} settings={settings} />
      ))}
    </div>
  );
}

function ChapterRow({ chapter, settings }: { chapter: Chapter; settings: PlaybackSettings }) {
  return (
    <section className="preview-chapter">
      <h3 className="preview-chapter-title">{chapter.title || '(untitled chapter)'}</h3>
      {chapter.paragraphs.length === 0 ? (
        <p className="preview-empty">(nothing under this heading)</p>
      ) : (
        chapter.paragraphs.map((paragraph) => (
          <ParagraphRow key={paragraph.id} paragraph={paragraph} settings={settings} />
        ))
      )}
    </section>
  );
}

export default function ScriptScreen(props: ScriptScreenProps) {
  const {
    scriptText,
    onScriptTextChange,
    settings,
    onSettingsChange,
    keepAwake,
    onKeepAwakeChange,
    voices,
    voicesSettled,
    speechSupported,
    onPreviewVoice,
    voicePreviewError,
    startError,
    hasPausedSession,
    onStart,
    onResume,
  } = props;

  const chapters = useMemo(() => parseScript(scriptText), [scriptText]);
  const totalWords = useMemo(
    () => chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
    [chapters],
  );
  const estimatedMs = useMemo(() => estimateSessionMs(scriptText, settings), [scriptText, settings]);
  const onlineOnly = voices.length > 0 && voices.every((v) => !v.localService);
  const unitIsParagraph = settings.mode === 'echo' && settings.unit === 'paragraph';

  const numberField = (
    id: string,
    labelText: string,
    key: 'sentencePlays' | 'paragraphPlays' | 'chapterPlays',
    hint?: string,
    disabled?: boolean,
  ) => (
    <div className="settings-field">
      <label className="field-label" htmlFor={id}>
        {labelText} ({settings[key]}×)
      </label>
      <input
        id={id}
        type="number"
        min={1}
        max={10}
        step={1}
        value={settings[key]}
        disabled={disabled}
        onChange={(e) => {
          const patch: Partial<PlaybackSettings> = {};
          patch[key] = e.target.valueAsNumber;
          onSettingsChange(patch);
        }}
      />
      {hint !== undefined && <p className="hint">{hint}</p>}
    </div>
  );

  const rangeField = (
    id: string,
    labelText: string,
    key:
      | 'longestPhrase'
      | 'gapMultiplier'
      | 'shortestGap'
      | 'fixedGap'
      | 'paragraphPause'
      | 'chapterPause'
      | 'countdown'
      | 'speed',
    min: number,
    max: number,
    step: number,
    format: (value: number) => string,
  ) => (
    <div className="settings-field">
      <label className="field-label" htmlFor={id}>
        {labelText}: <span className="field-value">{format(settings[key])}</span>
      </label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={settings[key]}
        onChange={(e) => {
          const patch: Partial<PlaybackSettings> = {};
          patch[key] = e.target.valueAsNumber;
          onSettingsChange(patch);
        }}
      />
    </div>
  );

  return (
    <main className="script-screen">
      <h1>Audio Teleprompter</h1>
      <p className="hint">
        Paste your script below. The app reads it piece by piece into your earbuds and you repeat
        each piece to the camera.
      </p>
      <p className="hint">
        Format: <code># Title</code> starts a chapter. A blank line starts a paragraph. Text in
        [brackets] is shown but not read.
      </p>

      {!speechSupported && (
        <div className="notice" role="alert">
          <strong>This browser cannot speak.</strong>
          Speech is not available here. Try Chrome, Edge or Safari, or check your browser's speech
          settings.
        </div>
      )}
      {speechSupported && voicesSettled && voices.length === 0 && (
        <div className="notice" role="alert">
          <strong>No speech voices found.</strong>
          Add or enable a voice in your device or browser speech settings, then reload this page.
        </div>
      )}
      {speechSupported && onlineOnly && (
        <div className="notice">
          <strong>Only online voices.</strong>
          An online voice sends your script text to the voice provider over the network. You will
          be asked before one is used.
        </div>
      )}
      {startError !== null && (
        <div className="notice" role="alert">
          <strong>Cannot start.</strong> {startError}
        </div>
      )}

      <div className="script-columns">
        <section aria-label="Script">
          <label className="field-label" htmlFor="script">
            Script
          </label>
          <textarea
            id="script"
            value={scriptText}
            onChange={(e) => onScriptTextChange(e.target.value)}
            spellCheck={false}
            placeholder="Paste your script here."
          />
          <p className="stats">
            <strong>{totalWords}</strong> {totalWords === 1 ? 'word' : 'words'} · Estimated
            session length: <strong>about {formatDurationMs(estimatedMs)}</strong> — an estimate,
            including gaps, pauses and repeats.
          </p>
        </section>

        <section aria-label="Split preview">
          <h2>Split preview</h2>
          <p className="hint">Chapters, paragraphs and phrase breaks follow the settings below.</p>
          {chapters.length === 0 ? (
            <p className="preview-empty">The script is empty.</p>
          ) : (
            chapters.map((chapter) => (
              <ChapterRow key={chapter.id} chapter={chapter} settings={settings} />
            ))
          )}
        </section>
      </div>

      <section aria-label="Settings">
        <h2>Settings</h2>
        <div className="settings-grid">
          <div className="settings-field">
            <label className="field-label" htmlFor="mode">
              Mode
            </label>
            <select
              id="mode"
              value={settings.mode}
              onChange={(e) => onSettingsChange({ mode: e.target.value as PlaybackSettings['mode'] })}
            >
              <option value="echo">Echo — hear a piece, then repeat it in the gap</option>
              <option value="shadow">Shadow — speak along with the voice, no gaps</option>
            </select>
          </div>

          <div className="settings-field">
            <label className="field-label" htmlFor="unit">
              Pause after each
            </label>
            <select
              id="unit"
              value={settings.unit}
              disabled={settings.mode === 'shadow'}
              onChange={(e) => onSettingsChange({ unit: e.target.value as PlaybackSettings['unit'] })}
            >
              <option value="phrase">Phrase</option>
              <option value="sentence">Sentence</option>
              <option value="paragraph">Paragraph</option>
            </select>
            {settings.mode === 'shadow' && (
              <p className="hint">Shadow mode always pauses after each sentence.</p>
            )}
          </div>

          <div className="settings-field">
            <label className="field-label" htmlFor="gap-type">
              Gap
            </label>
            <select
              id="gap-type"
              value={settings.gapType}
              onChange={(e) =>
                onSettingsChange({ gapType: e.target.value as PlaybackSettings['gapType'] })
              }
            >
              <option value="match">Match my line — longer lines get longer gaps</option>
              <option value="fixed">Fixed length</option>
            </select>
            {settings.gapType === 'match'
              ? rangeField('gap-multiplier', 'Gap length', 'gapMultiplier', 0.5, 3, 0.1, (v) =>
                  `${v.toFixed(1)}× the line`,
                )
              : rangeField('fixed-gap', 'Gap length', 'fixedGap', 0.5, 30, 0.5, (v) =>
                  `${v.toFixed(1)} s`,
                )}
          </div>

          {numberField(
            'sentence-plays',
            'Play each sentence',
            'sentencePlays',
            unitIsParagraph ? 'Ignored while Pause after each is Paragraph.' : undefined,
            unitIsParagraph,
          )}
          {numberField('paragraph-plays', 'Play each paragraph', 'paragraphPlays')}
          {numberField('chapter-plays', 'Play each chapter', 'chapterPlays')}

          <div className="settings-field">
            <label className="field-label" htmlFor="voice">
              Voice
            </label>
            <select
              id="voice"
              value={settings.voiceId ?? ''}
              onChange={(e) =>
                onSettingsChange({ voiceId: e.target.value === '' ? undefined : e.target.value })
              }
            >
              <option value="">Default (best on-device voice)</option>
              {voices.map((voice) => (
                <option key={voice.voiceId} value={voice.voiceId}>
                  {voice.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-preview"
              onClick={() => onPreviewVoice(settings.voiceId)}
              disabled={!speechSupported}
            >
              Preview voice
            </button>
            {voicePreviewError !== null && (
              <p className="hint" role="alert">
                {voicePreviewError}
              </p>
            )}
          </div>

          {rangeField('speed', 'Speed', 'speed', 0.5, 2, 0.1, (v) => `${v.toFixed(1)}×`)}
        </div>

        <details className="more-settings">
          <summary>More settings</summary>
          <div className="settings-grid">
            {rangeField('longest-phrase', 'Longest phrase', 'longestPhrase', 5, 20, 1, (v) =>
              `${v} words`,
            )}
            {rangeField('shortest-gap', 'Shortest gap', 'shortestGap', 0, 5, 0.1, (v) =>
              `${v.toFixed(1)} s`,
            )}
            {rangeField(
              'paragraph-pause',
              'Pause between paragraphs',
              'paragraphPause',
              0,
              30,
              0.5,
              (v) => `${v.toFixed(1)} s`,
            )}
            {rangeField('chapter-pause', 'Pause between chapters', 'chapterPause', 0, 60, 0.5, (v) =>
              `${v.toFixed(1)} s`,
            )}
            {rangeField(
              'countdown',
              'Countdown before starting',
              'countdown',
              0,
              10,
              1,
              (v) => `${v} s`,
            )}
          </div>
        </details>

        <div className="keep-awake-row">
          <input
            type="checkbox"
            id="keep-awake"
            checked={keepAwake}
            onChange={(e) => onKeepAwakeChange(e.target.checked)}
          />
          <label htmlFor="keep-awake">
            <strong>Keep earbuds awake</strong>
            <span className="hint">
              {' '}
              — plays a constant, extremely quiet tone while a session is active, and stops if you
              pause for over a minute. This prevents the first word being cut off.
            </span>
          </label>
        </div>

        <div className="start-area">
          {hasPausedSession ? (
            <>
              <button type="button" className="btn btn-accent btn-start" onClick={onResume}>
                Resume
              </button>
              <p className="hint">
                Resume continues the session that is paused, with the script it started from.
              </p>
              <button type="button" className="link-btn" onClick={onStart}>
                Start over from the beginning
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-accent btn-start"
              onClick={onStart}
              disabled={!speechSupported || (voicesSettled && voices.length === 0)}
            >
              Start
            </button>
          )}
        </div>
      </section>
    </main>
  );
}