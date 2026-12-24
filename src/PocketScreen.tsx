/**
 * Pocket mode: start, lock the phone, put it away. The voice comes from one
 * continuous track (pocketTrack.ts), so it carries on with the screen off.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Line } from './lines';
import type { StoredPosition } from './library';
import type { PocketTrack } from './pocketTrack';
import { COUNTDOWN_TAIL_SECONDS } from './pocketTrack';
import type { MediaSessionLike, PocketView } from './pocketPlayer';
import { PocketPlayer } from './pocketPlayer';
import { formatDurationMs } from './estimate';
import FitLine from './FitLine';
import Icon from './icons';

const PRESSES: ReadonlyArray<readonly [string, string]> = [
  ['One press', 'pause, or carry on'],
  ['Two presses', 'next line'],
  ['Three presses', 'say the line again'],
];

const positionOf = ({ chapter, paragraph, sentence }: Line): StoredPosition => ({
  chapter,
  paragraph,
  sentence,
});

export interface PocketControls {
  start(turn: number): void;
  toggle(): void;
  back(): void;
  repeat(): void;
  next(): void;
  leave(): void;
}

export interface PocketStageProps {
  scriptName: string;
  /** Null while the track is being made. */
  track: PocketTrack | null;
  view: PocketView | null;
  /** The turn to offer as "Continue", or 0. */
  continueTurn: number;
  /** Something went wrong, in plain words. */
  problem: string | null;
  controls: PocketControls;
}

/** Everything on screen, from plain values. */
export function PocketStage(props: PocketStageProps) {
  const { track, view, controls, problem } = props;
  if (track === null || view === null || view.mode === 'ready') return <PocketStart {...props} />;

  const { mode, part, line: index } = view;
  const { lines } = track;
  const line = lines[index];
  const counting = part.kind === 'countdown';
  const finished = mode === 'finished' || part.kind === 'end';
  const held = mode === 'held';
  const along = part.kind === 'speak' && track.turns.length > 0 && !track.parts.some((p) => p.kind === 'gap');
  const phase = held
    ? 'paused'
    : finished
      ? 'finished'
      : counting
        ? 'ready'
        : along
          ? 'along'
          : part.kind === 'gap'
            ? 'yourTurn'
            : part.kind === 'pause'
              ? 'waiting'
              : 'listen';
  const words = {
    paused: 'PAUSED',
    finished: 'FINISHED',
    ready: 'GET READY',
    along: 'SPEAK ALONG',
    yourTurn: 'YOUR TURN',
    waiting: 'WAIT',
    listen: 'LISTEN',
  };
  const yours = phase === 'yourTurn' || phase === 'along';
  const timed = !held && (part.kind === 'gap' || part.kind === 'pause');
  const fraction = view.totalMs > 0 ? Math.min(1, view.remainingMs / view.totalMs) : 0;
  const progress = finished ? 1 : index / Math.max(1, lines.length);
  const busy = held || finished;

  return (
    <div className="stage" data-turn={yours ? 'you' : 'app'} data-phase={phase}>
      <header className="stage-top">
        <button type="button" className="btn btn-quiet stage-stop" onClick={controls.leave}>
          <Icon name="close" />
          <span>Stop</span>
        </button>
        <div className="stage-place" />
        <span className="stage-left">
          Line {track.numbers[index]} of {track.total}
        </span>
        <div
          className="stage-progress"
          role="progressbar"
          aria-label="Place in the script"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <span className="stage-progress-chapter" style={{ flexGrow: 1 }}>
            <span style={{ transform: `scaleX(${progress})` }} />
          </span>
        </div>
      </header>

      <div className="stage-status">
        <span className={`phase-word phase-${phase}`} role="status" aria-live="polite">
          {words[phase]}
        </span>
        <div className="stage-slot">
          {timed && (
            <>
              <div className="gapbar" aria-hidden="true">
                <div className="gapbar-fill" style={{ transform: `scaleX(${fraction})` }} />
              </div>
              <span className="gap-seconds">{Math.ceil(view.remainingMs / 1000)}</span>
            </>
          )}
        </div>
        <span className="stage-sub">
          {finished
            ? 'Press your earbuds once for another take'
            : held
              ? 'Resume reads this line again'
              : 'You can lock the phone now'}
        </span>
      </div>

      <main className="stage-lines">
        {line !== undefined && line.directions.length > 0 && !counting && !finished && (
          <p className="stage-directions">
            {line.directions.map((direction) => (
              <span key={direction}>{direction}</span>
            ))}
          </p>
        )}
        <p className="line-prev">{counting || finished ? '' : (lines[index - 1]?.text ?? '')}</p>
        {counting ? (
          <div className="fit-box">
            <span className="phase-count">
              {Math.max(1, Math.ceil(view.remainingMs / 1000 - COUNTDOWN_TAIL_SECONDS))}
            </span>
          </div>
        ) : (
          <FitLine fitKey={finished ? 'done' : (line?.text ?? '')}>
            {finished ? 'That was the last line.' : line?.text}
          </FitLine>
        )}
        <p className="line-next">{finished ? '' : lines[counting ? index : index + 1]?.text ?? ''}</p>
      </main>

      {problem !== null && (
        <div className="stage-error" role="alert">
          <p>
            <strong>Sound problem.</strong> {problem}
          </p>
        </div>
      )}

      <footer className="stage-controls">
        <div className="stage-main-controls">
          <button type="button" className="btn btn-big" onClick={controls.back} disabled={counting}>
            <Icon name="back" size={28} />
            <span>Back</span>
          </button>
          <button type="button" className="btn btn-big" onClick={controls.repeat} disabled={counting}>
            <Icon name="repeat" size={28} />
            <span>Repeat</span>
          </button>
          <button type="button" className="btn btn-big btn-solid" onClick={controls.toggle}>
            <Icon name={busy ? 'play' : 'pause'} size={28} />
            <span>{finished ? 'Again' : held ? 'Resume' : 'Pause'}</span>
          </button>
          <button
            type="button"
            className="btn btn-big"
            onClick={controls.next}
            disabled={counting || finished}
          >
            <Icon name="next" size={28} />
            <span>Next</span>
          </button>
        </div>
      </footer>
    </div>
  );
}

/** Before the first tap: what to do, and one large button. */
function PocketStart(props: PocketStageProps) {
  const { track, problem, controls, continueTurn } = props;
  const continueLine = track?.numbers[track.turns[continueTurn]?.line ?? 0];
  return (
    <div className="stage pocket-start" data-turn="app" data-phase="ready">
      <header className="stage-top">
        <button type="button" className="btn btn-quiet stage-stop" onClick={controls.leave}>
          <Icon name="close" />
          <span>Close</span>
        </button>
      </header>
      <main className="pocket-guide">
        <div>
          <h1>Pocket mode</h1>
          <p className="hint">{props.scriptName}</p>
        </div>
        <ol className="pocket-steps">
          <li>Put your earbuds in.</li>
          <li>Press Start.</li>
          <li>Lock the phone and put it away.</li>
        </ol>
        <dl className="pocket-presses">
          {PRESSES.map(([press, what]) => (
            <div key={press}>
              <dt>{press}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
        <p className="hint">These are the earbud controls. The lock screen buttons do the same.</p>
        {problem !== null && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
      </main>
      <footer className="pocket-go">
        {track !== null && (
          <p className="hint">
            {track.total} {track.total === 1 ? 'line' : 'lines'}, about{' '}
            {formatDurationMs((track.bodyEnd / track.speed) * 1000)}
          </p>
        )}
        <div className="dock-actions">
          {track !== null && continueTurn > 0 && (
            <button type="button" className="btn" onClick={() => controls.start(continueTurn)}>
              From line {continueLine}
            </button>
          )}
          <button
            type="button"
            className="btn btn-accent btn-start"
            disabled={track === null}
            onClick={() => controls.start(0)}
          >
            <Icon name="play" />
            {track === null && problem === null ? 'Getting ready…' : 'Start'}
          </button>
        </div>
      </footer>
    </div>
  );
}

export interface PocketScreenProps {
  scriptName: string;
  lastPosition: StoredPosition | null;
  /** Builds the track; rejects with a plain message. */
  makeTrack(): Promise<{ track: PocketTrack; blob: Blob }>;
  /** Where the user has got to; null once the script is finished. */
  onPlace(position: StoredPosition | null): void;
  onClose(): void;
}

function mediaSession(): MediaSessionLike | null {
  return 'mediaSession' in navigator ? navigator.mediaSession : null;
}

/** iPhones: play through the silent switch, like a music app. */
function setAudioSession(type: 'playback' | 'auto'): void {
  const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (session === undefined) return;
  try {
    session.type = type;
  } catch {
    // Only a refinement.
  }
}

export default function PocketScreen(props: PocketScreenProps) {
  const { scriptName, lastPosition } = props;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playerRef = useRef<PocketPlayer | null>(null);
  const [track, setTrack] = useState<PocketTrack | null>(null);
  const [view, setView] = useState<PocketView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // The track is made once, from what was on screen when Pocket mode opened.
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    let gone = false;
    let url: string | null = null;
    setAudioSession('playback');
    latest.current.makeTrack().then(
      (made) => {
        const audio = audioRef.current;
        if (gone || audio === null) return;
        url = URL.createObjectURL(made.blob);
        audio.src = url;
        audio.preservesPitch = true;
        audio.defaultPlaybackRate = made.track.speed;
        audio.playbackRate = made.track.speed;
        const player: PocketPlayer = new PocketPlayer({
          audio,
          track: made.track,
          now: () => Date.now(),
          onChange: () => setView(player.view()),
          onProblem: setProblem,
          mediaSession: mediaSession(),
          describe: (line) =>
            typeof MediaMetadata === 'undefined'
              ? null
              : new MediaMetadata({
                  title: made.track.lines[line]?.text ?? '',
                  artist: `Line ${made.track.numbers[line]} of ${made.track.total}`,
                  album: scriptName,
                  artwork: [
                    { src: new URL('icon-512.png', document.baseURI).href, sizes: '512x512', type: 'image/png' },
                  ],
                }),
        });
        playerRef.current = player;
        setTrack(made.track);
        setView(player.view());
      },
      (error: unknown) => {
        if (!gone) setProblem(error instanceof Error ? error.message : 'The sound could not be made.');
      },
    );
    return () => {
      gone = true;
      playerRef.current?.dispose();
      playerRef.current = null;
      if (url !== null) URL.revokeObjectURL(url);
      setAudioSession('auto');
    };
  }, [scriptName]);

  // The element reports its time four times a second. While somebody is
  // looking, ask more often so the bar moves evenly.
  const running = view?.mode === 'running';
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') playerRef.current?.tick();
    }, 100);
    return () => window.clearInterval(id);
  }, [running]);

  // Remember the place, so "Continue" works here and in the normal prompter.
  const mode = view?.mode ?? 'ready';
  const line = view?.line ?? 0;
  const counting = view?.part.kind === 'countdown';
  useEffect(() => {
    if (track === null || mode === 'ready' || counting) return;
    latest.current.onPlace(mode === 'finished' ? null : positionOf(track.lines[line]));
  }, [track, mode, line, counting]);

  const continueTurn = useMemo(() => {
    if (track === null || lastPosition === null) return 0;
    const found = track.turns.findIndex(({ line: at }) => {
      const { chapter, paragraph, sentence } = track.lines[at];
      return (
        chapter === lastPosition.chapter &&
        paragraph === lastPosition.paragraph &&
        sentence === lastPosition.sentence
      );
    });
    return Math.max(0, found);
    // Only what it was when Pocket mode opened; it changes while playing.
  }, [track]);

  const act = (what: (player: PocketPlayer) => void) => (): void => {
    setProblem(null);
    if (playerRef.current !== null) what(playerRef.current);
  };

  return (
    <>
      <audio ref={audioRef} preload="auto" />
      <PocketStage
        scriptName={scriptName}
        track={track}
        view={view}
        continueTurn={continueTurn}
        problem={problem}
        controls={{
          start: (turn) => act((p) => p.start(turn))(),
          toggle: act((p) => p.toggle()),
          back: act((p) => p.back()),
          repeat: act((p) => p.repeat()),
          next: act((p) => p.next()),
          leave: props.onClose,
        }}
      />
    </>
  );
}
