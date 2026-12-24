/**
 * The studio: write or paste a script, choose how to perform it, start.
 *
 * The script is the main surface. "Lines" shows the same script as the list
 * of pieces the app will read, using the engine's own splitter; any line can
 * be heard on its own or used as the starting point. Start never scrolls
 * away.
 */
import { useMemo, useRef, useState } from 'react';
import { parseScript } from './parser';
import { directionsOf, itemsOf } from './lines';
import { estimateChaptersMs, formatDurationMs } from './estimate';
import type { PlaybackSettings } from './engine';
import type { BrowserVoiceInfo } from './browserSpeaker';
import type { StoredPosition } from './library';
import { MODES, modeOf, modePatch } from './modes';
import type { ModeId } from './modes';
import { Segmented, Slider } from './controls';
import MicPanel from './MicPanel';
import type { MicSetupState } from './MicPanel';
import { shortVoiceName } from './VoicePicker';
import Icon from './icons';
import type { IconName } from './icons';
import { PrepareBar } from './StudioPanel';
import type { StudioState } from './useStudioVoice';

export interface ScriptScreenProps {
  scriptName: string;
  onRename(name: string): void;
  scriptText: string;
  onScriptTextChange(text: string): void;
  settings: PlaybackSettings;
  onSettingsChange(patch: Partial<PlaybackSettings>): void;
  voices: BrowserVoiceInfo[];
  voicesSettled: boolean;
  speechSupported: boolean;
  startError: string | null;
  storageProblemMessage: string | null;
  hasPausedSession: boolean;
  /** Where this script was last left, or null. */
  lastPosition: StoredPosition | null;
  onStart(from?: StoredPosition): void;
  onResume(): void;
  /** Speak one line now, piece by piece, without starting a session. */
  onHearLine(pieces: string[]): void;
  studio: StudioState;
  /** This page's address, for the instructions when VoiceStudio blocks it. */
  origin: string;
  onPrepare(): void;
  onCancelPrepare(): void;
  /** On the phone: nothing can be recorded here. */
  away?: boolean;
  /** Present when this computer can reach a phone. */
  onSendToPhone?(): void;
  /** Present on a phone. */
  onPocketMode?(): void;
  /** A script that has just come from the computer, or a problem with one. */
  phoneNote?: { text: string; problem: boolean } | null;
  /** Opened in Safari on an iPhone, not from the Home Screen. */
  safariTab?: boolean;
  /** Ask VoiceStudio for a different reading of one line. */
  onRecordLineAgain(pieces: string[]): void;
  /** What a line being heard or recorded is doing, or null. */
  hearNote: string | null;
  onOpenFile(file: File): void;
  onNewScript(): void;
  onOpenLibrary(): void;
  onOpenSettings(): void;
  onOpenHelp(): void;
  mic?: MicSetupState;
  onMicEnable?(): void;
  onMicDeviceChange?(deviceId: string): void;
  onMicCheck?(): void;
}

const MODE_ICONS: Record<ModeId, IconName> = {
  repeat: 'repeat',
  follow: 'mic',
  cue: 'spark',
  along: 'waves',
};

interface Row {
  position: StoredPosition;
  number: number;
  text: string;
  pieces: string[];
  directions: string[];
}

export default function ScriptScreen(props: ScriptScreenProps) {
  const { scriptText, settings, onSettingsChange, voices, speechSupported, lastPosition } = props;
  const [view, setView] = useState<'write' | 'lines'>('write');
  const [dropping, setDropping] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const chapters = useMemo(() => parseScript(scriptText), [scriptText]);
  const words = chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0);
  const estimatedMs = useMemo(() => estimateChaptersMs(chapters, settings), [chapters, settings]);
  const mode = modeOf(settings);

  const rows = useMemo(() => {
    let number = 0;
    return chapters.map((chapter, ci) => ({
      chapter,
      paragraphs: chapter.paragraphs.map((paragraph, pi) =>
        paragraph.sentences.map(
          (sentence, si): Row => ({
            position: { chapter: ci, paragraph: pi, sentence: si },
            number: sentence.hasSpeech ? ++number : 0,
            text: sentence.spokenText,
            pieces: sentence.hasSpeech ? itemsOf(sentence, settings) : [],
            directions: directionsOf(sentence.displayText),
          }),
        ),
      ),
    }));
  }, [chapters, settings]);

  const continueRow =
    lastPosition === null
      ? undefined
      : rows[lastPosition.chapter]?.paragraphs[lastPosition.paragraph]?.[lastPosition.sentence];
  // Line 1 is simply the start.
  const canContinue = continueRow !== undefined && continueRow.number > 1;

  const noVoices = props.voicesSettled && voices.length === 0;
  const { studio } = props;
  const studioReady = studio.voiceName !== null && studio.missing === 0;
  const canStart = words > 0 && (studioReady || (speechSupported && !noVoices));
  const voice = voices.find((v) => v.voiceId === settings.voiceId);

  return (
    <div
      className="studio"
      onDragOver={(event) => {
        if (![...event.dataTransfer.types].includes('Files')) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDropping(false);
      }}
      onDrop={(event) => {
        const file = event.dataTransfer.files[0];
        setDropping(false);
        if (file === undefined) return;
        event.preventDefault();
        props.onOpenFile(file);
      }}
    >
      <header className="studio-top">
        <h1>
          <Icon name="ear" size={26} />
          <span>Audio Teleprompter</span>
        </h1>
        <div className="studio-top-actions">
          <button type="button" className="btn btn-quiet" onClick={props.onOpenLibrary}>
            <Icon name="folder" />
            <span>My scripts</span>
          </button>
          <button type="button" className="btn btn-quiet" onClick={props.onNewScript}>
            <Icon name="plus" />
            <span>New</span>
          </button>
          <button type="button" className="btn btn-quiet" onClick={props.onOpenHelp}>
            <Icon name="help" />
            <span>Help</span>
          </button>
        </div>
      </header>

      <Notices {...props} noVoices={noVoices} />

      <main className="studio-main">
        <section className={`paper${dropping ? ' paper-drop' : ''}`} aria-label="Script">
          <div className="paper-head">
            <input
              className="paper-title"
              type="text"
              aria-label="Script name"
              // Remounts when another script opens, so it always shows its name.
              key={props.scriptName}
              defaultValue={props.scriptName}
              onBlur={(event) => {
                const name = event.target.value.trim();
                if (name === '') event.target.value = props.scriptName;
                else if (name !== props.scriptName) props.onRename(name);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
            <div className="segmented segmented-small" role="group" aria-label="Script view">
              <button type="button" aria-pressed={view === 'write'} onClick={() => setView('write')}>
                Write
              </button>
              <button type="button" aria-pressed={view === 'lines'} onClick={() => setView('lines')}>
                Lines
              </button>
            </div>
          </div>

          {view === 'write' ? (
            <>
              <textarea
                id="script"
                aria-label="Script text"
                value={scriptText}
                onChange={(event) => props.onScriptTextChange(event.target.value)}
                placeholder={'Paste or type your script here.\n\nOr drop a .txt or .md file.'}
              />
              <p className="paper-foot hint">
                <span>
                  <code># Title</code> starts a chapter. A blank line starts a paragraph. Text in{' '}
                  <code>[brackets]</code> is shown but not read.
                </span>
                <button type="button" className="link-btn" onClick={() => fileRef.current?.click()}>
                  Open a text file
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".txt,.md,text/plain,text/markdown"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file !== undefined) props.onOpenFile(file);
                  }}
                />
              </p>
            </>
          ) : (
            <div className="line-list">
              {words === 0 && <p className="hint">Nothing to read yet. Add some words first.</p>}
              {props.hearNote !== null && (
                <p className="line-note" role="status">
                  {props.hearNote}
                </p>
              )}
              {rows.map(({ chapter, paragraphs }) => (
                <section key={chapter.id}>
                  {chapters.length > 1 && <h2>{chapter.title || '(untitled chapter)'}</h2>}
                  {paragraphs.map((sentences, pi) => (
                    <ol key={chapter.paragraphs[pi].id}>
                      {sentences.map((row) => (
                        <li key={row.position.sentence} className={row.number === 0 ? 'line-row line-row-direction' : 'line-row'}>
                          {row.number === 0 ? (
                            <p className="line-directions">{row.directions.join(' · ')}</p>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="line-hear"
                                onClick={() => props.onHearLine(row.pieces)}
                                disabled={!speechSupported && studio.voiceName === null}
                                aria-label={`Hear line ${row.number}: ${row.text}`}
                              >
                                <span className="line-number">{row.number}</span>
                                <span className="line-text">
                                  {row.pieces.map((piece, i) => (
                                    <span key={i}>
                                      {i > 0 && <span className="line-break" aria-hidden="true" />}
                                      {piece}{' '}
                                    </span>
                                  ))}
                                  {row.directions.length > 0 && (
                                    <span className="line-directions">{row.directions.join(' · ')}</span>
                                  )}
                                </span>
                              </button>
                              {studio.voiceName !== null && props.away !== true && (
                                <button
                                  type="button"
                                  className="btn btn-small btn-quiet line-start"
                                  disabled={studio.job !== null || props.hearNote !== null}
                                  aria-label={`Record line ${row.number} again`}
                                  onClick={() => props.onRecordLineAgain(row.pieces)}
                                >
                                  Record again
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-small line-start"
                                disabled={!canStart}
                                aria-label={`Start from line ${row.number}`}
                                onClick={() => props.onStart(row.position)}
                              >
                                Start here
                              </button>
                            </>
                          )}
                        </li>
                      ))}
                    </ol>
                  ))}
                </section>
              ))}
            </div>
          )}
        </section>

        <aside className="rail" aria-label="How to perform it">
          <div className="modes" role="radiogroup" aria-label="Mode">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={m.id === mode}
                className="mode"
                onClick={() => onSettingsChange(modePatch(m.id, settings))}
              >
                <Icon name={MODE_ICONS[m.id]} size={24} />
                <span className="mode-name">{m.name}</span>
                <span className="mode-summary">{m.summary}</span>
              </button>
            ))}
          </div>

          <div className="rail-settings">
            {settings.mode === 'echo' && settings.gapType === 'follow' && (
              <MicPanel
                mic={props.mic}
                settings={settings}
                onSettingsChange={onSettingsChange}
                onEnable={props.onMicEnable}
                onDeviceChange={props.onMicDeviceChange}
                onCheck={props.onMicCheck}
              />
            )}
            {mode === 'cue' && (
              <Slider
                id="cue-words"
                label="Cue length"
                value={settings.cueWords}
                min={1}
                max={8}
                step={1}
                format={(v) => `${v} ${v === 1 ? 'word' : 'words'}`}
                onChange={(cueWords) => onSettingsChange({ cueWords })}
              />
            )}
            {settings.mode === 'echo' && (
              <Segmented
                label="One piece at a time is a"
                value={settings.unit}
                options={[
                  { value: 'phrase', label: 'Phrase' },
                  { value: 'sentence', label: 'Sentence' },
                  { value: 'paragraph', label: 'Paragraph' },
                ]}
                onChange={(unit) => onSettingsChange({ unit })}
              />
            )}
            <Slider
              id="speed"
              label="Reading speed"
              value={settings.speed}
              min={0.5}
              max={2}
              step={0.1}
              format={(v) => `${v.toFixed(1)}×`}
              onChange={(speed) => onSettingsChange({ speed })}
            />
            <button type="button" className="rail-more" onClick={props.onOpenSettings}>
              <Icon name="sliders" />
              <span>
                <span className="rail-more-title">Voice and all settings</span>
                <span className="hint">
                  {studio.voiceName !== null
                    ? `${studio.voiceName}${studioReady && words > 0 ? ' · ready' : ''}`
                    : voice === undefined
                      ? 'Automatic voice'
                      : shortVoiceName(voice.name)}
                </span>
              </span>
            </button>
          </div>
        </aside>
      </main>

      <footer className="dock">
        <PrepareBar
          studio={studio}
          origin={props.origin}
          away={props.away}
          onPrepare={props.onPrepare}
          onCancel={props.onCancelPrepare}
          onSendToPhone={props.onSendToPhone}
          onPocketMode={props.onPocketMode}
        />
        <p className="dock-stats">
          <span>
            <strong>{words}</strong> {words === 1 ? 'word' : 'words'}
          </span>
          <span>
            about <strong>{formatDurationMs(estimatedMs)}</strong>
          </span>
        </p>
        <div className="dock-actions">
          {props.hasPausedSession ? (
            <>
              <button type="button" className="btn" onClick={() => props.onStart()}>
                Start over
              </button>
              <button type="button" className="btn btn-accent btn-start" onClick={props.onResume}>
                <Icon name="play" />
                Resume
              </button>
            </>
          ) : (
            <>
              {canContinue && lastPosition !== null && (
                <button type="button" className="btn" disabled={!canStart} onClick={() => props.onStart(lastPosition)}>
                  <span>
                    <span className="wide-only">Continue from </span>
                    <span className="narrow-only">From </span>
                    line {continueRow.number}
                  </span>
                </button>
              )}
              <button type="button" className="btn btn-accent btn-start" disabled={!canStart} onClick={() => props.onStart()}>
                <Icon name="play" />
                Start
              </button>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}

function Notices(props: ScriptScreenProps & { noVoices: boolean }) {
  const onlineOnly = props.voices.length > 0 && props.voices.every((v) => !v.localService);
  return (
    <div className="notices">
      {props.phoneNote !== undefined && props.phoneNote !== null && (
        <p
          className={props.phoneNote.problem ? 'notice' : 'notice notice-news'}
          role={props.phoneNote.problem ? 'alert' : 'status'}
        >
          {props.phoneNote.text}
        </p>
      )}
      {props.away === true && props.safariTab === true && (
        <p className="notice notice-news">
          <strong>Add this app to your Home Screen.</strong> Tap Share, then “Add to Home Screen”, and
          open it from there. Scripts from your computer only arrive in that app, not in Safari.
        </p>
      )}
      {props.storageProblemMessage !== null && (
        <p className="notice" role="alert">
          <strong>Saving is not working.</strong> {props.storageProblemMessage} Your text stays on
          screen. Export your scripts from “My scripts” to keep them safe.
        </p>
      )}
      {!props.speechSupported && (
        <p className="notice" role="alert">
          <strong>This browser cannot speak.</strong> Try Chrome, Edge or Safari, or check your
          browser's speech settings.
        </p>
      )}
      {props.speechSupported && props.noVoices && props.studio.voiceName === null && (
        <p className="notice" role="alert">
          <strong>No speech voices found.</strong> Add or enable a voice in your device or browser
          speech settings, then reload this page.
        </p>
      )}
      {props.speechSupported && onlineOnly && (
        <p className="notice">
          <strong>Only online voices.</strong> An online voice sends your script text to the voice
          provider. You will be asked before one is used.
        </p>
      )}
      {props.startError !== null && (
        <p className="notice" role="alert">
          <strong>Cannot start.</strong> {props.startError}
        </p>
      )}
    </div>
  );
}
