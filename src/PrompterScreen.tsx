/**
 * The stage: what is on screen while recording. The page never scrolls and
 * the current line is fitted as large as possible, to be read from two
 * metres.
 *
 * Whose turn it is shows three ways at once: the words (LISTEN / YOUR TURN),
 * a frame around the whole screen like a camera's tally light, and a filled
 * or hollow label. The accent colour is only ever used for "you".
 *
 * Everything shown comes from the engine snapshot; nothing here changes
 * engine behaviour.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Chapter } from './parser';
import type { EngineSnapshot, PlaybackSettings } from './engine';
import { SHORTCUTS } from './keyboard';
import type { TakeMark } from './takeLog';
import { buildLines, lineIndexAt, wordsBeforeItem } from './lines';
import { heardTokens, tokenise } from './wordTracker';
import { estimateChaptersMs, formatDurationMs } from './estimate';
import type { SessionSummary } from './sessionStats';
import { VOICE_COMMAND_HELP } from './voiceCommands';
import { modeOf } from './modes';
import { Slider } from './controls';
import FitLine from './FitLine';
import SignalStrip from './SignalStrip';
import Sheet from './Sheet';
import Icon from './icons';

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
  /** Accept the current line while listening (button, Enter, Page Down). */
  onAccept?(): void;
  /** Offered when the microphone is lost: switch to a timed gap. */
  onUseTimedGap?(): void;
  /** Reopen the microphone and resume the paused session. */
  onTurnOnMicAndResume?(): void;
  /** A microphone reopen failure to show alongside the engine's error. */
  micError?: string | null;
  /** Take-log controls; nothing extra is shown while the log is off. */
  takeLogEnabled?: boolean;
  currentMark?: TakeMark;
  onMarkGood?(): void;
  onMarkBad?(): void;
  /** Shown during the countdown when the sync beep could not reach the camera. */
  clapHint?: boolean;
  /** Word the voice is on within the current speech item; null when silent. */
  spokenWord?: number | null;
  /** Level for the signal strip, 0 to 1: the voice's rhythm or the microphone. */
  getSignal?(): number;
  /** What happened, for the wrap-up once the script has finished. */
  summary?: SessionSummary | null;
  /** Run the given lines again as a short practice session. */
  onPractise?(lines: string[]): void;
  /** Spoken commands are active in this session. */
  voiceCommandsOn?: boolean;
}

type Phase =
  | 'listen'
  | 'along'
  | 'yourTurn'
  | 'heard'
  | 'tryAgain'
  | 'waiting'
  | 'ready'
  | 'paused'
  | 'finished'
  | 'problem';

const PHASE_TEXT: Record<Phase, string> = {
  listen: 'LISTEN',
  along: 'SPEAK ALONG',
  yourTurn: 'YOUR TURN',
  heard: 'HEARD',
  tryAgain: 'TRY AGAIN',
  waiting: 'WAIT',
  ready: 'GET READY',
  paused: 'PAUSED',
  finished: 'FINISHED',
  problem: 'PROBLEM',
};

function phaseFor(snapshot: EngineSnapshot, settings: PlaybackSettings): Phase {
  switch (snapshot.state) {
    case 'speaking':
      return settings.mode === 'shadow' ? 'along' : 'listen';
    case 'gap':
      return 'yourTurn';
    case 'listening':
      if (snapshot.listening?.phase === 'heard') return 'heard';
      return snapshot.listening?.phase === 'try-again' ? 'tryAgain' : 'yourTurn';
    case 'boundaryPause':
      return 'waiting';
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

const YOUR_PHASES: readonly Phase[] = ['yourTurn', 'tryAgain', 'along'];

/** The play counter, shown only while repeats are on. */
function playLabel(snapshot: EngineSnapshot): string {
  const { chapter, paragraph, sentence } = snapshot.plays;
  if (sentence.total > 1) return `Sentence ${sentence.current} of ${sentence.total}`;
  if (paragraph.total > 1) return `Paragraph ${paragraph.current} of ${paragraph.total}`;
  if (chapter.total > 1) return `Chapter ${chapter.current} of ${chapter.total}`;
  return '';
}

function useFullscreen(): { on: boolean; available: boolean; toggle(): void } {
  const [on, setOn] = useState(false);
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    setAvailable(document.fullscreenEnabled === true);
    const update = (): void => setOn(document.fullscreenElement !== null);
    update();
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  return {
    on,
    available,
    toggle: () => {
      if (document.fullscreenElement !== null) void document.exitFullscreen().catch(() => undefined);
      else void document.documentElement.requestFullscreen().catch(() => undefined);
    },
  };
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
    onSettingsChange,
    takeLogEnabled,
    currentMark,
    clapHint,
    spokenWord = null,
    getSignal = () => 0,
    summary = null,
  } = props;
  const fullscreen = useFullscreen();

  const lines = useMemo(() => buildLines(chapters, settings), [chapters, settings]);
  const totalMs = useMemo(() => estimateChaptersMs(chapters, settings), [chapters, settings]);
  const totalWords = useMemo(() => lines.reduce((sum, line) => sum + line.words, 0), [lines]);

  const state = snapshot.state;
  const pos = snapshot.position;
  const index = lineIndexAt(lines, pos, settings);
  const line = index >= 0 ? lines[index] : undefined;
  const finished = state === 'finished';
  const inCountdown = state === 'countdown';
  const listening = state === 'listening' ? (snapshot.listening ?? null) : null;
  const phase = phaseFor(snapshot, settings);
  const yours = YOUR_PHASES.includes(phase);
  const text = line?.text ?? snapshot.currentText;

  // Repeats replay a line, so progress follows the place in the script.
  const wordsDone = lines.slice(0, Math.max(0, index)).reduce((sum, l) => sum + l.words, 0);
  const progress = finished ? 1 : totalWords === 0 ? 0 : wordsDone / totalWords;
  const label = playLabel(snapshot);
  const chapter = pos === null ? undefined : chapters[pos.chapter];

  const tokens = useMemo(() => tokenise(text), [text]);
  const nowWord =
    state === 'speaking' && spokenWord !== null && pos !== null
      ? wordsBeforeItem(chapters, settings, pos) + spokenWord
      : null;
  const heard =
    listening !== null && listening.heardWords.length > 0
      ? heardTokens(text, tokens, listening.heardWords)
      : null;
  const wordClass = (word: number, i: number): string => {
    if (heard !== null) return heard[i] ? 'word word-heard' : 'word';
    if (state !== 'speaking') return 'word';
    if (nowWord === null || word > nowWord) return 'word word-ahead';
    return word === nowWord ? 'word word-now' : 'word';
  };

  const timed = state === 'gap' || state === 'boundaryPause';
  const fraction =
    timed && snapshot.remainingMs !== null && snapshot.phaseTotalMs !== null && snapshot.phaseTotalMs > 0
      ? Math.min(1, Math.max(0, snapshot.remainingMs / snapshot.phaseTotalMs))
      : null;

  const sub =
    listening !== null
      ? listening.phase === 'heard'
        ? 'Good, moving on'
        : listening.phase === 'try-again'
          ? 'Say it again, or press Accept'
          : listening.checking === true
            ? 'Checking...'
            : 'Say the line out loud'
      : state === 'boundaryPause'
        ? 'Short pause'
        : state === 'paused' && snapshot.error === null
          ? 'Resume reads this line again'
          : '';

  const active = shouldShowPause(state);
  const jumpDisabled = inCountdown || pos === null;
  // The engine starts every voice failure with these words; anything else that
  // goes wrong while following your voice is about the microphone.
  const speechTrouble = snapshot.error?.startsWith('Speech failed') ?? false;
  const micTrouble = settings.gapType === 'follow' && settings.mode === 'echo' && !speechTrouble;
  const errorDetail = (snapshot.error ?? '').replace(/^Speech failed: /, '');

  return (
    <div className="stage" data-turn={yours ? 'you' : 'app'} data-phase={phase}>
      <header className="stage-top">
        <button type="button" className="btn btn-quiet stage-stop" onClick={props.onStop}>
          <Icon name="close" />
          <span>Stop</span>
        </button>
        <div className="stage-place">
          <span className="stage-chapter">
            {chapter !== undefined && chapters.length > 1
              ? `${(pos?.chapter ?? 0) + 1}. ${chapter.title || '(untitled)'}`
              : ''}
          </span>
          {label !== '' && <span className="play-indicator">{label}</span>}
        </div>
        {!finished && (
          <span className="stage-left">
            about {formatDurationMs(Math.max(1000, totalMs * (1 - progress)))} left
          </span>
        )}
        <div className="stage-tools">
          <button type="button" className="icon-btn" onClick={onToggleChapters} aria-expanded={chaptersOpen} aria-label="Jump to a line">
            <Icon name="list" />
          </button>
          <button type="button" className="icon-btn" onClick={onToggleAdjust} aria-expanded={adjustOpen} aria-label="Speed and gap">
            <Icon name="sliders" />
          </button>
          <button type="button" className="icon-btn" onClick={onToggleHelp} aria-expanded={helpOpen} aria-label="Keyboard shortcuts">
            <Icon name="help" />
          </button>
          {fullscreen.available && (
            <button
              type="button"
              className="icon-btn"
              onClick={fullscreen.toggle}
              aria-label={fullscreen.on ? 'Leave full screen' : 'Full screen'}
            >
              <Icon name={fullscreen.on ? 'shrink' : 'expand'} />
            </button>
          )}
        </div>
        <div
          className="stage-progress"
          role="progressbar"
          aria-label="Place in the script"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          {chapters.map((c, ci) => {
            const own = lines.filter((l) => l.chapter === ci);
            const words = own.reduce((sum, l) => sum + l.words, 0);
            if (words === 0) return null;
            const done = finished
              ? words
              : lines
                  .slice(0, Math.max(0, index))
                  .reduce((sum, l) => (l.chapter === ci ? sum + l.words : sum), 0);
            return (
              <span className="stage-progress-chapter" key={c.id} style={{ flexGrow: words }}>
                <span style={{ transform: `scaleX(${done / words})` }} />
              </span>
            );
          })}
        </div>
      </header>

      {finished ? (
        <Wrap
          summary={summary}
          onPractise={props.onPractise}
          onPlayAgain={props.onTogglePause}
          onStop={props.onStop}
        />
      ) : (
        <>
          <div className="stage-status">
            <span className={`phase-word phase-${phase}`} role="status" aria-live="polite">
              {PHASE_TEXT[phase]}
            </span>
            <div className="stage-slot">
              {fraction !== null ? (
                <>
                  <div
                    className="gapbar"
                    role="progressbar"
                    aria-label={state === 'gap' ? 'Time left to repeat' : 'Time left in the pause'}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(fraction * 100)}
                  >
                    <div className="gapbar-fill" style={{ transform: `scaleX(${fraction})` }} />
                  </div>
                  <span className="gap-seconds">{Math.ceil((snapshot.remainingMs ?? 0) / 1000)}</span>
                </>
              ) : state === 'speaking' || listening !== null ? (
                <SignalStrip live={listening !== null || phase === 'along'} getSignal={getSignal} />
              ) : null}
              {listening !== null && (
                <span
                  className="mic-meter visually-hidden"
                  role="meter"
                  aria-label="Microphone level"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.min(100, Math.round(listening.level * 100))}
                />
              )}
            </div>
            <span className="stage-sub">
              {sub}
              {listening !== null && listening.replays > 0 && listening.phase !== 'heard' && (
                <span className="listening-replays">
                  {' '}
                  Replay {Math.min(2, listening.replays)} of 2. It will not skip ahead.
                </span>
              )}
            </span>
            {clapHint === true && inCountdown && (
              <span className="take-sync-hint" role="status">
                Clap at the flash. The sync beep could not be sent to the device speaker.
              </span>
            )}
            {currentMark !== undefined && currentMark !== '' && (
              <span className={`take-mark-badge take-mark-${currentMark}`} role="status">
                {currentMark === 'good' ? 'GOOD TAKE' : 'BAD TAKE'}
              </span>
            )}
          </div>

          <main className="stage-lines">
            {line !== undefined && line.directions.length > 0 && !inCountdown && (
              <p className="stage-directions">
                {line.directions.map((direction) => (
                  <span key={direction}>{direction}</span>
                ))}
              </p>
            )}
            <p className="line-prev">{inCountdown ? '' : (lines[index - 1]?.text ?? '')}</p>
            {inCountdown && snapshot.remainingMs !== null ? (
              <div className="fit-box">
                <span className="phase-count">
                  {Math.max(1, Math.ceil(snapshot.remainingMs / 1000))}
                </span>
              </div>
            ) : (
              <FitLine fitKey={text}>
                {tokens.map((token, i) => (
                  <span key={i}>
                    <span className={wordClass(token.word, i)}>{token.text}</span>{' '}
                  </span>
                ))}
              </FitLine>
            )}
            <p className="line-next">{lines[inCountdown ? Math.max(0, index) : index + 1]?.text ?? ''}</p>
          </main>

          {(state === 'error' || state === 'paused') && snapshot.error !== null && (
            <div className="stage-error" role="alert">
              <p>
                <strong>{micTrouble ? 'Microphone problem.' : 'Speech problem.'}</strong> {errorDetail}
                {state === 'error' &&
                  !errorDetail.includes('Resume') &&
                  ' Press Resume to try this line again.'}
              </p>
              {props.micError !== undefined && props.micError !== null && (
                <p className="problem">{props.micError}</p>
              )}
              {micTrouble && (
                <div className="button-row">
                  {props.onTurnOnMicAndResume !== undefined && (
                    <button type="button" className="btn btn-solid" onClick={props.onTurnOnMicAndResume}>
                      Turn on microphone and resume
                    </button>
                  )}
                  <button type="button" className="btn" onClick={props.onUseTimedGap}>
                    Use timed gaps instead
                  </button>
                </div>
              )}
            </div>
          )}

          <footer className="stage-controls">
            <div className="stage-main-controls">
              <button type="button" className="btn btn-big" onClick={props.onBack} disabled={jumpDisabled}>
                <Icon name="back" size={28} />
                <span>Back</span>
              </button>
              <button type="button" className="btn btn-big" onClick={props.onRepeat} disabled={jumpDisabled}>
                <Icon name="repeat" size={28} />
                <span>Repeat</span>
              </button>
              <button type="button" className="btn btn-big btn-solid" onClick={props.onTogglePause}>
                <Icon name={active ? 'pause' : 'play'} size={28} />
                <span>{active ? 'Pause' : state === 'paused' ? 'Resume' : state === 'error' ? 'Resume' : 'Play'}</span>
              </button>
              {listening !== null && listening.phase !== 'heard' ? (
                <button type="button" className="btn btn-big btn-accent btn-accept" onClick={props.onAccept}>
                  <Icon name="check" size={28} />
                  <span>Accept</span>
                </button>
              ) : (
                <button type="button" className="btn btn-big" onClick={props.onNext} disabled={jumpDisabled}>
                  <Icon name="next" size={28} />
                  <span>Next</span>
                </button>
              )}
            </div>
            <div className="stage-more-controls">
              <button type="button" className="btn btn-quiet" onClick={props.onRedoParagraph} disabled={jumpDisabled}>
                Redo paragraph
              </button>
              <button
                type="button"
                className="btn btn-quiet"
                onClick={props.onRedoChapter}
                disabled={jumpDisabled || state === 'idle'}
              >
                Redo chapter
              </button>
              {takeLogEnabled === true && props.onMarkGood !== undefined && props.onMarkBad !== undefined && (
                <>
                  <button type="button" className="btn btn-quiet" onClick={props.onMarkGood}>
                    Mark good take
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={props.onMarkBad}>
                    Mark bad take
                  </button>
                </>
              )}
            </div>
          </footer>
        </>
      )}

      {chaptersOpen && (
        <Sheet title="Jump to" onClose={onToggleChapters} placement="side">
          {chapters.map((c, ci) => (
            <section className="jump-chapter" key={c.id}>
              {chapters.length > 1 && (
                <div className="jump-chapter-head">
                  <h3>
                    {ci + 1}. {c.title || '(untitled chapter)'}
                  </h3>
                  <button type="button" className="btn btn-small" onClick={() => props.onJumpChapter(ci)}>
                    Go here
                  </button>
                </div>
              )}
              {c.paragraphs.map((paragraph, pi) => (
                <div className="jump-paragraph" key={paragraph.id}>
                  {paragraph.sentences.map((sentence, si) => {
                    if (!sentence.hasSpeech) return null;
                    const here =
                      pos !== null && pos.chapter === ci && pos.paragraph === pi && pos.sentence === si;
                    return (
                      <button
                        type="button"
                        className="jump-sentence"
                        aria-current={here ? 'true' : undefined}
                        key={sentence.id}
                        onClick={() => props.onJumpSentence(ci, pi, si)}
                      >
                        {sentence.displayText}
                      </button>
                    );
                  })}
                </div>
              ))}
            </section>
          ))}
        </Sheet>
      )}

      {adjustOpen && (
        <Sheet title="Speed and gap" onClose={onToggleAdjust} placement="side">
          <p className="hint">Changes apply from the next line and are kept for next time.</p>
          <Slider
            id="prompter-speed"
            label="Speed"
            value={settings.speed}
            min={0.5}
            max={2}
            step={0.1}
            format={(v) => `${v.toFixed(1)}×`}
            onChange={(speed) => onSettingsChange({ speed })}
          />
          {modeOf(settings) === 'cue' && (
            <Slider
              id="prompter-cue-words"
              label="Cue length"
              value={settings.cueWords}
              min={1}
              max={8}
              step={1}
              format={(v) => `${v} ${v === 1 ? 'word' : 'words'}`}
              onChange={(cueWords) => onSettingsChange({ cueWords })}
            />
          )}
          {settings.mode === 'shadow' ? null : settings.gapType === 'match' ? (
            <>
              <Slider
                id="prompter-gap-multiplier"
                label="Time to say it"
                value={settings.gapMultiplier}
                min={0.5}
                max={3}
                step={0.1}
                format={(v) => `${v.toFixed(1)}× the line`}
                onChange={(gapMultiplier) => onSettingsChange({ gapMultiplier })}
              />
              <Slider
                id="prompter-shortest-gap"
                label="Never less than"
                value={settings.shortestGap}
                min={0}
                max={5}
                step={0.1}
                format={(v) => `${v.toFixed(1)} s`}
                onChange={(shortestGap) => onSettingsChange({ shortestGap })}
              />
            </>
          ) : settings.gapType === 'fixed' ? (
            <Slider
              id="prompter-fixed-gap"
              label="Time to say it"
              value={settings.fixedGap}
              min={0.5}
              max={30}
              step={0.5}
              format={(v) => `${v.toFixed(1)} s`}
              onChange={(fixedGap) => onSettingsChange({ fixedGap })}
            />
          ) : (
            // Follow my voice has no timed gap: what can be tuned is how
            // long a silence means "finished".
            <Slider
              id="prompter-quiet"
              label="Move on after I am quiet for"
              value={settings.howItChecks === 'words' ? settings.wordsQuiet : settings.finishQuiet}
              min={settings.howItChecks === 'words' ? 0.3 : 0.4}
              max={3}
              step={0.1}
              format={(v) => `${v.toFixed(1)} s`}
              onChange={(v) =>
                onSettingsChange(settings.howItChecks === 'words' ? { wordsQuiet: v } : { finishQuiet: v })
              }
            />
          )}
        </Sheet>
      )}

      {helpOpen && (
        <Sheet title="Keyboard shortcuts" onClose={onToggleHelp} placement="side">
          <dl className="key-list">
            {SHORTCUTS.filter((s) => takeLogEnabled === true || s.takeLogOnly !== true).map((s) => (
              <div key={s.keys}>
                <dt>
                  <kbd>{s.keys}</kbd>
                </dt>
                <dd>{s.action}</dd>
              </div>
            ))}
          </dl>
          {props.voiceCommandsOn === true && (
            <>
              <h3>Or just say it</h3>
              <dl className="key-list">
                {VOICE_COMMAND_HELP.map((c) => (
                  <div key={c.say}>
                    <dt>
                      <kbd>“{c.say}”</kbd>
                    </dt>
                    <dd>{c.does}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          <p className="hint">Presentation clickers work too: forward is Next, back is Repeat.</p>
        </Sheet>
      )}
    </div>
  );
}

function shouldShowPause(state: EngineSnapshot['state']): boolean {
  return (
    state === 'countdown' ||
    state === 'speaking' ||
    state === 'gap' ||
    state === 'boundaryPause' ||
    state === 'listening'
  );
}

/** The end of a session: how it went, and the lines worth another go. */
function Wrap({
  summary,
  onPractise,
  onPlayAgain,
  onStop,
}: {
  summary: SessionSummary | null;
  onPractise?(lines: string[]): void;
  onPlayAgain(): void;
  onStop(): void;
}) {
  const tricky = summary?.tricky.slice(0, 6) ?? [];
  return (
    <main className="wrap" role="status">
      <h2>Session finished.</h2>
      {summary !== null && (
        <dl className="wrap-stats">
          <div>
            <dt>Time running</dt>
            <dd>{formatDurationMs(summary.activeMs)}</dd>
          </div>
          <div>
            <dt>Words covered</dt>
            <dd>{summary.words}</dd>
          </div>
          <div>
            <dt>Extra goes</dt>
            <dd>{summary.retries}</dd>
          </div>
        </dl>
      )}
      {tricky.length > 0 && (
        <section className="wrap-tricky">
          <h3>Lines that needed another go</h3>
          <ul>
            {tricky.map((line) => (
              <li key={line.index}>
                <span>{line.text}</span>
                <span className="wrap-count">{line.retries}×</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="button-row">
        {tricky.length > 0 && onPractise !== undefined && (
          <button type="button" className="btn btn-accent" onClick={() => onPractise(tricky.map((l) => l.text))}>
            Practise these lines
          </button>
        )}
        <button type="button" className="btn btn-solid" onClick={onPlayAgain}>
          Play again
        </button>
        <button type="button" className="btn" onClick={onStop}>
          Back to script
        </button>
      </div>
    </main>
  );
}
