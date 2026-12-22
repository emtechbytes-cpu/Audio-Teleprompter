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
import PresetsRow from './PresetsRow';
import type { Preset } from './presets';
import type { AudioOutputDevice } from './syncBeep';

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
  /**
   * Prompt 4: Follow-my-voice microphone setup. Optional so existing
   * callers and tests keep compiling.
   */
  mic?: MicSetupState;
  onMicEnable?(): void;
  onMicDeviceChange?(deviceId: string): void;
  onMicCheck?(check: 'noise' | 'level' | 'echo'): void;
  /**
   * Prompt 5: saved scripts, presets and help. All optional so existing
   * callers and tests keep compiling.
   */
  onOpenLibrary?(): void;
  onOpenHelp?(): void;
  activeScriptName?: string | null;
  storageProblemMessage?: string | null;
  wakeLockUnsupported?: boolean;
  customPresets?: Preset[];
  onApplyPreset?(preset: Preset): void;
  onSavePreset?(name: string): string | null;
  onDeletePreset?(id: string): void;
  /**
   * Prompt 7: the optional take log. Optional so existing callers and tests
   * keep compiling; the controls appear only when the handlers are given.
   */
  takeLogEnabled?: boolean;
  onTakeLogChange?(on: boolean): void;
  beepOutputs?: AudioOutputDevice[];
  beepDeviceId?: string;
  onBeepDeviceChange?(deviceId: string): void;
  beepRoutingAvailable?: boolean;
}

/** One microphone the browser offered. */
export interface MicDevice {
  deviceId: string;
  label: string;
  /** True for Bluetooth headset mics, which usually degrade the sound you hear. */
  bluetooth: boolean;
}

/** Microphone state for the Follow-my-voice setup panel. */
export interface MicSetupState {
  status: 'off' | 'asking' | 'open' | 'refused';
  message: string | null;
  devices: MicDevice[];
  selectedDeviceId: string | null;
  checkRunning: boolean;
  checkResult: string | null;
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
    mic,
    onMicEnable,
    onMicDeviceChange,
    onMicCheck,
    onOpenLibrary,
    onOpenHelp,
    activeScriptName,
    storageProblemMessage,
    wakeLockUnsupported,
    customPresets,
    onApplyPreset,
    onSavePreset,
    onDeletePreset,
    takeLogEnabled,
    onTakeLogChange,
    beepOutputs,
    beepDeviceId,
    onBeepDeviceChange,
    beepRoutingAvailable,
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
      | 'speed'
      | 'silenceTimeout'
      | 'finishQuiet'
      | 'wordsQuiet'
      | 'noWordsTimeout',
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
      <div className="title-row">
        <h1>Audio Teleprompter</h1>
        {(onOpenLibrary !== undefined || onOpenHelp !== undefined) && (
          <div className="title-actions">
            {onOpenLibrary !== undefined && (
              <button type="button" className="btn" onClick={onOpenLibrary}>
                My scripts{activeScriptName === null || activeScriptName === undefined ? '' : ` · ${activeScriptName}`}
              </button>
            )}
            {onOpenHelp !== undefined && (
              <button type="button" className="btn" onClick={onOpenHelp}>
                Help
              </button>
            )}
          </div>
        )}
      </div>
      <p className="hint">
        Paste your script below. The app reads it piece by piece into your earbuds and you repeat
        each piece to the camera.
      </p>
      <p className="hint">
        Format: <code># Title</code> starts a chapter. A blank line starts a paragraph. Text in
        [brackets] is shown but not read.
      </p>

      {storageProblemMessage !== null && storageProblemMessage !== undefined && (
        <div className="notice notice-warning" role="alert">
          <strong>Saving is not working.</strong> {storageProblemMessage} Your text stays on
          screen — export your scripts from “My scripts” to keep them safe.
        </div>
      )}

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
        {onApplyPreset !== undefined && onSavePreset !== undefined && onDeletePreset !== undefined && (
          <PresetsRow
            custom={customPresets ?? []}
            onApply={onApplyPreset}
            onSave={onSavePreset}
            onDelete={onDeletePreset}
          />
        )}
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
              <option value="follow" disabled={settings.mode !== 'echo'}>
                Follow my voice — wait until I say the line (Echo mode only)
              </option>
            </select>
          </div>
          {settings.gapType === 'follow' ? (
            <div className="settings-follow">
              <p className="hint">
                Follow my voice listens through your microphone and waits for you to say the
                line before moving on. Nothing is recorded and nothing leaves this device.
              </p>
              <div className="settings-field">
                <label className="field-label" htmlFor="how-it-checks">
                  How it checks
                </label>
                <select
                  id="how-it-checks"
                  value={settings.howItChecks}
                  onChange={(e) =>
                    onSettingsChange({
                      howItChecks: e.target.value as PlaybackSettings['howItChecks'],
                    })
                  }
                >
                  <option value="finish">Listen until I finish — the sound of my voice is enough</option>
                  <option value="words">Check my words — on-device speech recognition</option>
                </select>
                {settings.howItChecks === 'words' && (
                  <p className="hint">
                    The recogniser (Whisper) runs inside this tab. The first use downloads the
                    model once (about 80 MB for the default size); after that it works offline.
                    Nothing is recorded and your voice never leaves this device.
                  </p>
                )}
              </div>
              {mic === undefined || mic.status !== 'open' ? (
                <div className="settings-field">
                  <span className="field-label">Microphone</span>
                  {mic === undefined || mic.status === 'off' ? (
                    <button type="button" className="btn" onClick={onMicEnable}>
                      Turn on the microphone
                    </button>
                  ) : mic.status === 'asking' ? (
                    <p className="hint">
                      Waiting for permission — allow microphone access in the browser.
                    </p>
                  ) : (
                    <>
                      <p className="hint problem">
                        {mic.message ?? 'The microphone was refused.'}
                      </p>
                      <button type="button" className="btn" onClick={onMicEnable}>
                        Turn on the microphone
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <div className="settings-field">
                  <label className="field-label" htmlFor="mic-device">
                    Microphone
                  </label>
                  <select
                    id="mic-device"
                    value={mic.selectedDeviceId ?? ''}
                    onChange={(e) => onMicDeviceChange?.(e.target.value)}
                  >
                    {mic.devices.length === 0 && <option value="">Default microphone</option>}
                    {mic.devices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                        {d.bluetooth ? ' — Bluetooth (sound quality may drop)' : ''}
                      </option>
                    ))}
                  </select>
                  {mic.devices.some((d) => d.bluetooth && d.deviceId === mic.selectedDeviceId) && (
                    <p className="hint problem">
                      This is a Bluetooth headset microphone. Using it usually lowers the
                      sound quality you hear — an earpiece plus the built-in microphone works
                      better.
                    </p>
                  )}
                  <div className="mic-checks">
                    <button
                      type="button"
                      className="btn"
                      disabled={mic.checkRunning}
                      onClick={() => onMicCheck?.('noise')}
                    >
                      Measure room noise
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={mic.checkRunning}
                      onClick={() => onMicCheck?.('level')}
                    >
                      Say one line from where you will stand
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={mic.checkRunning}
                      onClick={() => onMicCheck?.('echo')}
                    >
                      Check for echo
                    </button>
                  </div>
                  {mic.checkRunning ? (
                    <p className="hint">Measuring…</p>
                  ) : mic.checkResult !== null ? (
                    <p className="hint" role="status">
                      {mic.checkResult}
                    </p>
                  ) : null}
                </div>
              )}
              <div className="settings-grid">
                {rangeField('silence-timeout', 'Say nothing for', 'silenceTimeout', 1, 60, 1, (v) =>
                  `${v} s → replay the line`,
                )}
                {settings.howItChecks === 'words' ? (
                  <>
                    {rangeField('words-quiet', 'After the last word, quiet for', 'wordsQuiet', 0.3, 3, 0.1, (v) =>
                      `${v.toFixed(1)} s → next line`,
                    )}
                    {rangeField('no-words-timeout', 'No words heard for', 'noWordsTimeout', 0.5, 30, 0.5, (v) =>
                      `${v} s → try the line again`,
                    )}
                  </>
                ) : (
                  rangeField('finish-quiet', 'After finishing, quiet for', 'finishQuiet', 0.4, 3, 0.1, (v) =>
                    `${v.toFixed(1)} s → next line`,
                  )
                )}
              </div>
              {settings.howItChecks === 'words' && (
                <div className="settings-field">
                  <label className="field-label" htmlFor="strictness">
                    Word matching
                  </label>
                  <select
                    id="strictness"
                    value={settings.strictness}
                    onChange={(e) =>
                      onSettingsChange({
                        strictness: e.target.value as PlaybackSettings['strictness'],
                      })
                    }
                  >
                    <option value="relaxed">Relaxed — a few wrong words still pass</option>
                    <option value="normal">Normal — one or two wrong words still pass</option>
                    <option value="strict">Strict — almost every word must be right</option>
                  </select>
                </div>
              )}
            </div>
          ) : settings.gapType === 'match' ? (
            rangeField('gap-multiplier', 'Gap length', 'gapMultiplier', 0.5, 3, 0.1, (v) =>
              `${v.toFixed(1)}× the line`,
            )
          ) : (
            rangeField('fixed-gap', 'Gap length', 'fixedGap', 0.5, 30, 0.5, (v) => `${v.toFixed(1)} s`)
          )}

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

        {takeLogEnabled !== undefined && onTakeLogChange !== undefined && (
          <div className="take-log-settings">
            <div className="keep-awake-row">
              <input
                type="checkbox"
                id="take-log"
                checked={takeLogEnabled}
                onChange={(e) => onTakeLogChange(e.target.checked)}
              />
              <label htmlFor="take-log">
                <strong>Take log</strong>
                <span className="hint">
                  {' '}
                  — records every take with its time, text, play number and why it repeated, so you
                  can line the log up with your video in an editor. Off by default. When on, the
                  session starts with a sync beep and a white flash, and the log can be downloaded
                  as CSV at the end.
                </span>
              </label>
            </div>
            {takeLogEnabled && (
              <div className="take-log-options">
                {beepRoutingAvailable === false ? (
                  <p className="hint problem" role="status">
                    This browser cannot send the sync beep to this device's own speaker. The beep
                    will play on the default output; at the white flash, <strong>clap once</strong>{' '}
                    so your camera records the sync point.
                  </p>
                ) : (
                  <div className="settings-field">
                    <label className="field-label" htmlFor="beep-output">
                      Sync beep speaker
                    </label>
                    <select
                      id="beep-output"
                      value={beepDeviceId ?? ''}
                      onChange={(e) => onBeepDeviceChange?.(e.target.value)}
                    >
                      <option value="">Default output (usually your earbuds)</option>
                      {beepDeviceId !== undefined &&
                        beepDeviceId !== '' &&
                        !(beepOutputs ?? []).some((d) => d.deviceId === beepDeviceId) && (
                          <option value={beepDeviceId}>Chosen speaker (not listed now)</option>
                        )}
                      {(beepOutputs ?? [])
                        .filter((d) => d.deviceId !== 'default')
                        .map((d, i) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label || `Output device ${i + 1}`}
                          </option>
                        ))}
                    </select>
                    <p className="hint">
                      Choose this device's own speaker so the camera can hear the sync beep. Your
                      script still plays through your earbuds. On the default output (or if routing
                      fails), clap once at the white flash instead.
                    </p>
                  </div>
                )}
                <p className="hint">
                  The log stays in this tab. After the session, the app shows it and offers a CSV
                  download. Nothing is uploaded.
                </p>
              </div>
            )}
          </div>
        )}

        {wakeLockUnsupported === true && (
          <p className="hint" role="status">
            This browser cannot keep the screen awake on its own. Raise your device's screen
            timeout (for example to 5 or 10 minutes) so the screen does not sleep mid-session.
          </p>
        )}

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