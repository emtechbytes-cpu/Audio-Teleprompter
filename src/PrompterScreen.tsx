/**
 * Prompter screen: what you look at while recording. Dark, high contrast,
 * and the page never scrolls. The current piece is very large and readable
 * from two metres; the previous and next lines are smaller and dimmed.
 *
 * The LISTEN / SPEAK area uses words, layout and colour together, so it is
 * obvious at a glance whose turn it is, and it shows a bar for the time left
 * in the gap. A reserved "listening" phase exists for the follow-my-voice
 * mode coming in a later prompt; nothing produces it yet.
 *
 * Everything the screen shows comes from the engine snapshot; nothing here
 * changes engine behaviour.
 */
import { useMemo } from 'react';
import type { Chapter } from './parser';
import { sentenceSpeechItems } from './speechItems';
import type { EngineSnapshot, PlaybackSettings, Position } from './engine';
import { SHORTCUTS } from './keyboard';
import type { TakeMark } from './takeLog';

export interface PrompterScreenProps {
  snapshot: EngineSnapshot;
  chapters: Chapter[];
  settings: PlaybackSettings;
  helpOpen: boolean;
  chaptersOpen: boolean;
  adjustOpen: boolean;
  onToggleHelp(): void;
  onToggleChapters(): void;
  onToggleAdjust(): void;
  onBack(): void;
  onTogglePause(): void;
  onRepeat(): void;
  onNext(): void;
  onRedoParagraph(): void;
  onRedoChapter(): void;
  onJumpSentence(chapter: number, paragraph: number, sentence: number): void;
  onJumpChapter(chapter: number): void;
  onStop(): void;
  onSettingsChange(patch: Partial<PlaybackSettings>): void;
  /**
   * Prompt 4: accept the current line while listening — the large button,
   * Enter and Page Down all route here. Optional so existing callers and
   * tests keep compiling.
   */
  onAccept?(): void;
  /** Prompt 4: offered when the microphone is lost — switch to a timed gap. */
  onUseTimedGap?(): void;
  /**
   * Prompt 4 Part C: milliseconds from the end of speech to recognised
   * words, for the delay readout while listening. Optional for tests.
   */
  latencyMs?: number | null;
  /**
   * Follow-my-voice microphone recovery: reopen the microphone (same device)
   * and resume the paused/error session.
   */
  onTurnOnMicAndResume?(): void;
  /** A microphone reopen failure to show alongside the engine's error. */
  micError?: string | null;
  /**
   * Prompt 7: take-log controls. Optional so existing callers and tests keep
   * compiling and, with the log off, nothing extra is shown.
   */
  takeLogEnabled?: boolean;
  currentMark?: TakeMark;
  onMarkGood?(): void;
  onMarkBad?(): void;
  /** Shown during the countdown when the sync beep could not reach the camera. */
  clapHint?: boolean;
}

type Phase =
  | 'speak'
  | 'listen'
  | 'listening'
  | 'yourTurn'
  | 'heard'
  | 'tryAgain'
  | 'waiting'
  | 'ready'
  | 'paused'
  | 'finished'
  | 'problem';

const PHASE_TEXT: Record<Phase, string> = {
  speak: 'SPEAK',
  listen: 'LISTEN',
  listening: 'LISTENING',
  yourTurn: 'YOUR TURN',
  heard: 'HEARD',
  tryAgain: 'TRY AGAIN',
  waiting: 'WAIT',
  ready: 'GET READY',
  paused: 'PAUSED',
  finished: 'FINISHED',
  problem: 'PROBLEM',
};

function phaseFor(state: EngineSnapshot['state']): Phase {
  switch (state) {
    case 'speaking':
      // The app's voice is reading; the user listens, then repeats in the gap.
      return 'listen';
    case 'gap':
      return 'speak';
    case 'boundaryPause':
      return 'waiting';
    case 'countdown':
      return 'ready';
    case 'listening':
      // Only reached if the snapshot has no listening info; the component
      // narrows to yourTurn/heard/tryAgain when it does.
      return 'listening';
    case 'paused':
      return 'paused';
    case 'finished':
      return 'finished';
    case 'error':
      return 'problem';
    default:
      return 'ready';
  }
}

interface UnitRef {
  chapter: number;
  paragraph: number;
  sentence: number;
  item: number | null;
  text: string;
}

/**
 * The pieces in playback order, as the engine will speak them with the
 * current settings. Used only for the dimmed previous/next lines and the
 * jump lists; the big line itself comes from the engine snapshot.
 */
function buildUnits(chapters: Chapter[], settings: PlaybackSettings): UnitRef[] {
  const units: UnitRef[] = [];
  const unit = settings.mode === 'shadow' ? 'sentence' : settings.unit;
  chapters.forEach((chapter, ci) => {
    chapter.paragraphs.forEach((paragraph, pi) => {
      if (!paragraph.hasSpeech) return;
      if (unit === 'paragraph') {
        units.push({
          chapter: ci,
          paragraph: pi,
          sentence: -1,
          item: null,
          text: paragraph.displayText,
        });
        return;
      }
      paragraph.sentences.forEach((sentence, si) => {
        if (!sentence.hasSpeech) return;
        if (unit === 'sentence') {
          units.push({ chapter: ci, paragraph: pi, sentence: si, item: null, text: sentence.displayText });
          return;
        }
        const items = sentenceSpeechItems(sentence, {
          mode: settings.mode,
          unit: 'phrase',
          longestPhrase: settings.longestPhrase,
        });
        items.forEach((item, ii) => {
          units.push({ chapter: ci, paragraph: pi, sentence: si, item: ii, text: item });
        });
      });
    });
  });
  return units;
}

function currentUnitIndex(
  units: UnitRef[],
  pos: Position,
  unit: 'phrase' | 'sentence' | 'paragraph',
): number {
  if (unit === 'paragraph') {
    return units.findIndex((u) => u.chapter === pos.chapter && u.paragraph === pos.paragraph);
  }
  if (unit === 'sentence') {
    return units.findIndex(
      (u) =>
        u.chapter === pos.chapter && u.paragraph === pos.paragraph && u.sentence === pos.sentence,
    );
  }
  return units.findIndex(
    (u) =>
      u.chapter === pos.chapter &&
      u.paragraph === pos.paragraph &&
      u.sentence === pos.sentence &&
      u.item === pos.item,
  );
}

/** The play counter, shown only while repeats are on. */
function playLabel(snapshot: EngineSnapshot): string {
  const { chapter, paragraph, sentence } = snapshot.plays;
  if (sentence.total > 1) return `Sentence ${sentence.current} of ${sentence.total}`;
  if (paragraph.total > 1) return `Paragraph ${paragraph.current} of ${paragraph.total}`;
  if (chapter.total > 1) return `Chapter ${chapter.current} of ${chapter.total}`;
  return '';
}

/** Length classes keep the current line readable from two metres. */
function lengthClass(text: string): string {
  const n = text.length;
  if (n <= 40) return 'len-lg';
  if (n <= 90) return 'len-md';
  return 'len-sm';
}

export default function PrompterScreen(props: PrompterScreenProps) {
  const {
    snapshot,
    chapters,
    settings,
    helpOpen,
    chaptersOpen,
    adjustOpen,
    onToggleHelp,
    onToggleChapters,
    onToggleAdjust,
    onBack,
    onTogglePause,
    onRepeat,
    onNext,
    onRedoParagraph,
    onRedoChapter,
    onJumpSentence,
    onJumpChapter,
    onStop,
    onSettingsChange,
    onAccept,
    onUseTimedGap,
    latencyMs,
    onTurnOnMicAndResume,
    micError,
    takeLogEnabled,
    currentMark,
    onMarkGood,
    onMarkBad,
    clapHint,
  } = props;

  const unit = settings.mode === 'shadow' ? 'sentence' : settings.unit;
  const units = useMemo(() => buildUnits(chapters, settings), [chapters, settings]);
  const pos = snapshot.position;
  const currentIdx = pos === null ? -1 : currentUnitIndex(units, pos, unit);
  const prevUnit = currentIdx > 0 ? units[currentIdx - 1] : null;
  const nextUnit = currentIdx >= 0 && currentIdx < units.length - 1 ? units[currentIdx + 1] : null;
  const currentText =
    snapshot.currentText !== '' ? snapshot.currentText : currentIdx >= 0 ? units[currentIdx].text : '';

  // Prompt 4: while listening the phase word narrows to the listening
  // sub-phase (YOUR TURN / HEARD / TRY AGAIN) — readable from 2 metres and
  // not colour-only (brief).
  const listening = snapshot.state === 'listening' ? snapshot.listening : null;
  const phase: Phase =
    listening === null || listening === undefined
      ? phaseFor(snapshot.state)
      : listening.phase === 'heard'
        ? 'heard'
        : listening.phase === 'try-again'
          ? 'tryAgain'
          : 'yourTurn';
  const isActive =
    snapshot.state === 'countdown' ||
    snapshot.state === 'speaking' ||
    snapshot.state === 'gap' ||
    snapshot.state === 'boundaryPause' ||
    snapshot.state === 'listening';
  const inCountdown = snapshot.state === 'countdown';
  const pauseLabel = isActive
    ? 'Pause'
    : snapshot.state === 'paused'
      ? 'Resume'
      : snapshot.state === 'finished'
        ? 'Play again'
        : snapshot.state === 'error'
          ? 'Try again'
          : 'Play';
  const label = playLabel(snapshot);
  const currentChapter =
    pos !== null && pos.chapter < chapters.length ? chapters[pos.chapter] : undefined;

  const gapActive = snapshot.state === 'gap' || snapshot.state === 'boundaryPause';
  const gapFraction =
    gapActive &&
    snapshot.remainingMs !== null &&
    snapshot.phaseTotalMs !== null &&
    snapshot.phaseTotalMs > 0
      ? Math.min(1, Math.max(0, snapshot.remainingMs / snapshot.phaseTotalMs))
      : null;
  const gapSeconds =
    snapshot.remainingMs !== null ? Math.max(0, Math.ceil(snapshot.remainingMs / 1000)) : 0;

  const jumpDisabled = inCountdown || pos === null;
  const redoChapterDisabled = inCountdown || snapshot.state === 'idle' || pos === null;

  return (
    <div className={`prompter ${lengthClass(currentText)}`}>
      <header className="prompter-header">
        <span className="prompter-header-title">
          {currentChapter !== undefined
            ? `Chapter ${(pos?.chapter ?? 0) + 1} of ${chapters.length}: ${currentChapter.title || '(untitled)'}`
            : 'Audio Teleprompter'}
          {label !== '' && <span className="play-indicator">{label}</span>}
        </span>
        <button
          type="button"
          className="btn"
          onClick={onToggleChapters}
          aria-expanded={chaptersOpen}
        >
          Chapters
        </button>
        <button
          type="button"
          className="btn"
          onClick={onToggleAdjust}
          aria-expanded={adjustOpen}
        >
          Speed and gap
        </button>
        <button
          type="button"
          className="btn"
          onClick={onToggleHelp}
          aria-label="Keyboard shortcuts"
          aria-expanded={helpOpen}
        >
          ?
        </button>
        <button type="button" className="btn btn-stop" onClick={onStop}>
          Stop
        </button>
      </header>

      <div className="prompter-phase">
        <span className={`phase-word phase-${phase}`} role="status" aria-live="polite">
          {PHASE_TEXT[phase]}
        </span>
        {inCountdown && snapshot.remainingMs !== null && (
          <span className="phase-count">{Math.max(1, Math.ceil(snapshot.remainingMs / 1000))}</span>
        )}
        {clapHint === true && snapshot.state === 'countdown' && (
          <span className="take-sync-hint" role="status">
            Clap at the flash — the sync beep could not be sent to the device speaker.
          </span>
        )}
        {currentMark !== undefined && currentMark !== '' && (
          <span className={`take-mark-badge take-mark-${currentMark}`} role="status">
            {currentMark === 'good' ? 'GOOD TAKE' : 'BAD TAKE'}
          </span>
        )}
        {gapActive && gapFraction !== null && (
          <>
            <div
              className="gapbar"
              role="progressbar"
              aria-label={
                snapshot.state === 'gap' ? 'Time left to repeat' : 'Time left in the pause'
              }
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(gapFraction * 100)}
            >
              <div className="gapbar-fill" style={{ width: `${gapFraction * 100}%` }} />
            </div>
            <span className="gapbar-label">
              {snapshot.state === 'gap' ? 'Repeat it now — ' : ''}
              {gapSeconds} s left
            </span>
          </>
        )}
        {snapshot.state === 'listening' && listening !== null && listening !== undefined && (
          <div className="listening-panel">
            <span className="listening-sub">
              {listening.phase === 'heard'
                ? 'Good — moving on'
                : listening.phase === 'try-again'
                  ? 'Say it again, or press Accept'
                  : listening.checking === true
                    ? 'Checking...'
                    : 'Say the line out loud'}
            </span>
            <div
              className="mic-meter"
              role="meter"
              aria-label="Microphone level"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.min(100, Math.round(listening.level * 100))}
            >
              <div
                className="mic-meter-fill"
                style={{ width: `${Math.min(100, Math.round(listening.level * 100))}%` }}
              />
            </div>
            {latencyMs !== null && latencyMs !== undefined && (
              <p className="hint">Recognised in {latencyMs} ms</p>
            )}
            {listening.replays > 0 && listening.phase !== 'heard' && (
              <span className="listening-replays">
                Replay {Math.min(2, listening.replays)} of 2 — the app will not skip ahead
              </span>
            )}
            <button type="button" className="btn btn-big btn-accent btn-accept" onClick={onAccept}>
              Accept
            </button>
          </div>
        )}
      </div>

      <div className="prompter-lines">
        <p className="line-prev">{prevUnit?.text ?? '\u00A0'}</p>
        <p className="line-current">{currentText === '' ? '\u00A0' : currentText}</p>
        <p className="line-next">{nextUnit?.text ?? '\u00A0'}</p>
      </div>

      {snapshot.state === 'error' && snapshot.error !== null && (
        <div className="prompter-error" role="alert">
          <strong>{settings.gapType === 'follow' ? 'Microphone problem.' : 'Speech problem.'}</strong>{' '}
          {snapshot.error} Press Repeat to try this piece again, or Stop to go back to your script.
          {micError !== undefined && micError !== null && (
            <p className="hint problem" role="alert">
              {micError}
            </p>
          )}
          {settings.gapType === 'follow' && (
            <>
              {' '}
              {onTurnOnMicAndResume !== undefined && (
                <button
                  type="button"
                  className="btn btn-accent"
                  onClick={onTurnOnMicAndResume}
                >
                  Turn on microphone and resume
                </button>
              )}{' '}
              <button type="button" className="btn btn-secondary" onClick={onUseTimedGap}>
                Use timed gaps instead
              </button>
            </>
          )}
        </div>
      )}
      {snapshot.state === 'paused' && snapshot.error !== null && (
        <div className="prompter-error" role="alert">
          <strong>Microphone problem.</strong> {snapshot.error}
          {micError !== undefined && micError !== null && (
            <p className="hint problem" role="alert">
              {micError}
            </p>
          )}
          {settings.gapType === 'follow' && (
            <>
              {' '}
              {onTurnOnMicAndResume !== undefined && (
                <button
                  type="button"
                  className="btn btn-accent"
                  onClick={onTurnOnMicAndResume}
                >
                  Turn on microphone and resume
                </button>
              )}{' '}
              <button type="button" className="btn btn-secondary" onClick={onUseTimedGap}>
                Use timed gaps instead
              </button>
            </>
          )}
        </div>
      )}
      {snapshot.state === 'finished' && (
        <div className="prompter-error" role="status">
          <strong>Session finished.</strong> Press Stop to go back to your script, or Play again
          to start over.
        </div>
      )}

      <div className="prompter-controls">
        <button type="button" className="btn btn-big" onClick={onBack} disabled={jumpDisabled}>
          Back
        </button>
        <button type="button" className="btn btn-big btn-accent" onClick={onTogglePause}>
          {pauseLabel}
        </button>
        <button type="button" className="btn btn-big" onClick={onRepeat} disabled={jumpDisabled}>
          Repeat
        </button>
        <button type="button" className="btn btn-big" onClick={onNext} disabled={jumpDisabled}>
          Next
        </button>
      </div>
      <div
        className={`prompter-secondary${
          takeLogEnabled === true ? ' prompter-secondary-takes' : ''
        }`}
      >
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onRedoParagraph}
          disabled={jumpDisabled}
        >
          Redo paragraph
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onRedoChapter}
          disabled={redoChapterDisabled}
        >
          Redo chapter
        </button>
        {takeLogEnabled === true && onMarkGood !== undefined && onMarkBad !== undefined && (
          <>
            <button type="button" className="btn btn-secondary" onClick={onMarkGood}>
              Mark good take
            </button>
            <button type="button" className="btn btn-secondary" onClick={onMarkBad}>
              Mark bad take
            </button>
          </>
        )}
      </div>

      {chaptersOpen && (
        <div className="overlay" role="dialog" aria-label="Chapters and sentences">
          <div className="overlay-panel">
            <div className="overlay-header">
              <h2>Jump to</h2>
              <button type="button" className="btn" onClick={onToggleChapters}>
                Close
              </button>
            </div>
            <div className="overlay-body">
              {chapters.map((chapter, ci) => (
                <div className="chapter-item" key={chapter.id}>
                  <div className="chapter-item-head">
                    <span
                      className={`chapter-item-title${pos !== null && pos.chapter === ci ? ' chapter-current' : ''}`}
                    >
                      {ci + 1}. {chapter.title || '(untitled chapter)'}
                    </span>
                    <button type="button" className="btn" onClick={() => onJumpChapter(ci)}>
                      Go here
                    </button>
                  </div>
                  {chapter.paragraphs.map((paragraph, pi) => (
                    <div key={paragraph.id}>
                      {paragraph.sentences.map((sentence, si) =>
                        sentence.hasSpeech ? (
                          <button
                            type="button"
                            className={`jump-sentence${
                              pos !== null &&
                              pos.chapter === ci &&
                              pos.paragraph === pi &&
                              pos.sentence === si
                                ? ' jump-current'
                                : ''
                            }`}
                            key={sentence.id}
                            onClick={() => onJumpSentence(ci, pi, si)}
                          >
                            {sentence.displayText}
                          </button>
                        ) : null,
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {adjustOpen && (
        <div className="overlay" role="dialog" aria-label="Speed and gap">
          <div className="overlay-panel">
            <div className="overlay-header">
              <h2>Speed and gap</h2>
              <button type="button" className="btn" onClick={onToggleAdjust}>
                Close
              </button>
            </div>
            <div className="overlay-body">
              <p className="hint">Changes apply immediately and are kept for the next session.</p>
              <div className="settings-field">
                <label className="field-label" htmlFor="prompter-speed">
                  Speed: <span className="field-value">{settings.speed.toFixed(1)}×</span>
                </label>
                <input
                  id="prompter-speed"
                  type="range"
                  min={0.5}
                  max={2}
                  step={0.1}
                  value={settings.speed}
                  onChange={(e) => onSettingsChange({ speed: e.target.valueAsNumber })}
                />
              </div>
              {settings.gapType === 'match' ? (
                <div className="settings-field">
                  <label className="field-label" htmlFor="prompter-gap-multiplier">
                    Gap length: <span className="field-value">{settings.gapMultiplier.toFixed(1)}× the line</span>
                  </label>
                  <input
                    id="prompter-gap-multiplier"
                    type="range"
                    min={0.5}
                    max={3}
                    step={0.1}
                    value={settings.gapMultiplier}
                    onChange={(e) => onSettingsChange({ gapMultiplier: e.target.valueAsNumber })}
                  />
                </div>
              ) : (
                <div className="settings-field">
                  <label className="field-label" htmlFor="prompter-fixed-gap">
                    Gap length: <span className="field-value">{settings.fixedGap.toFixed(1)} s</span>
                  </label>
                  <input
                    id="prompter-fixed-gap"
                    type="range"
                    min={0.5}
                    max={30}
                    step={0.5}
                    value={settings.fixedGap}
                    onChange={(e) => onSettingsChange({ fixedGap: e.target.valueAsNumber })}
                  />
                </div>
              )}
              {settings.mode === 'echo' && (
                <div className="settings-field">
                  <label className="field-label" htmlFor="prompter-shortest-gap">
                    Shortest gap: <span className="field-value">{settings.shortestGap.toFixed(1)} s</span>
                  </label>
                  <input
                    id="prompter-shortest-gap"
                    type="range"
                    min={0}
                    max={5}
                    step={0.1}
                    value={settings.shortestGap}
                    onChange={(e) => onSettingsChange({ shortestGap: e.target.valueAsNumber })}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {helpOpen && (
        <div className="overlay" role="dialog" aria-label="Keyboard shortcuts">
          <div className="overlay-panel">
            <div className="overlay-header">
              <h2>Keyboard shortcuts</h2>
              <button type="button" className="btn" onClick={onToggleHelp}>
                Close
              </button>
            </div>
            <div className="overlay-body">
              <ul className="shortcut-list">
                {SHORTCUTS.filter(
                  (shortcut) => takeLogEnabled === true || shortcut.takeLogOnly !== true,
                ).map((shortcut) => (
                  <li key={shortcut.keys}>
                    <span>{shortcut.action}</span>
                    <span className="shortcut-key">{shortcut.keys}</span>
                  </li>
                ))}
              </ul>
              <p className="hint">
                Presentation clickers work: Page down is Next, Page up is Repeat. Shortcuts do
                nothing while you are typing in a field.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}