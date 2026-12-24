/** VoiceStudio in the interface: its voices in Settings, and Prepare voice. */
import { useEffect, useState } from 'react';
import { formatDurationMs } from './estimate';
import Icon from './icons';
import type { StudioState, StudioTrouble } from './useStudioVoice';

const lineCount = (n: number): string => `${n} ${n === 1 ? 'line' : 'lines'}`;

export function StudioProblemText({ trouble, origin }: { trouble: StudioTrouble; origin: string }) {
  return (
    <div className="problem" role="alert">
      {trouble.problem === 'closed' && (
        <p>VoiceStudio is not open. Open it on this computer, wait until it is ready, then try again.</p>
      )}
      {trouble.problem === 'blocked' && (
        <p>
          VoiceStudio is open but does not allow this page yet. Add <code>{origin}</code> to{' '}
          <code>OMNIVOICE_ALLOWED_ORIGINS</code> in its settings file, then restart VoiceStudio. The
          README has the exact line.
        </p>
      )}
      {(trouble.problem === 'busy' || trouble.problem === 'failed') && (
        <p>VoiceStudio could not do this: {trouble.message}</p>
      )}
    </div>
  );
}

export interface StudioVoicesProps {
  studio: StudioState;
  selected: string | undefined;
  origin: string;
  /** What the sample is doing, e.g. "Making a sample…". */
  note: string | null;
  /** On the phone: voices arrive with scripts, and nothing can be recorded. */
  away?: boolean;
  onConnect(): void;
  onChoose(voiceId: string): void;
  onRecordAgain(): void;
  onDeleteAll(): void;
}

/** The part of Settings under the browser's own voices. */
export function StudioVoices(props: StudioVoicesProps) {
  const { studio, selected } = props;
  const [confirming, setConfirming] = useState(false);
  const connecting = studio.connection === 'connecting';
  const away = props.away === true;
  if (away && studio.voices.length === 0 && studio.saved === 0) return null;
  return (
    <div className="field studio-voices">
      <h4>VoiceStudio voices</h4>
      {away && (
        <p className="hint">These come with the scripts you send from your computer.</p>
      )}
      {away && studio.voices.length === 0 ? null : studio.voices.length === 0 ? (
        <p className="hint">
          {studio.connection === 'connected'
            ? 'VoiceStudio has no saved voices yet. Add one there, then refresh.'
            : 'More natural voices, or your own cloned voice, from VoiceStudio on this computer.'}
        </p>
      ) : (
        <ul className="voice-list">
          {studio.voices.map((v) => (
            <li key={v.voiceId}>
              <button
                type="button"
                className="voice-row"
                aria-pressed={selected === v.voiceId}
                onClick={() => props.onChoose(v.voiceId)}
              >
                <Icon name={selected === v.voiceId ? 'check' : 'play'} size={18} />
                <span className="voice-name">{v.name}</span>
                <span className="voice-detail">VoiceStudio</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {props.note !== null && (
        <p className="hint" role="status">
          {props.note}
        </p>
      )}
      {studio.trouble !== null && <StudioProblemText trouble={studio.trouble} origin={props.origin} />}
      {!away && (
        <div className="button-row">
          <button type="button" className="btn" disabled={connecting} onClick={props.onConnect}>
            {connecting ? 'Connecting…' : studio.voices.length > 0 ? 'Refresh voices' : 'Connect VoiceStudio'}
          </button>
          {studio.voiceName !== null && studio.total > 0 && studio.missing === 0 && (
            <button type="button" className="btn" disabled={studio.job !== null} onClick={props.onRecordAgain}>
              Record this script again
            </button>
          )}
        </div>
      )}
      {studio.saved > 0 &&
        (confirming ? (
          <div className="button-row">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setConfirming(false);
                props.onDeleteAll();
              }}
            >
              Delete {studio.saved === 1 ? 'the recording' : `all ${studio.saved} recordings`}
            </button>
            <button type="button" className="link-btn" onClick={() => setConfirming(false)}>
              Keep them
            </button>
          </div>
        ) : (
          <button type="button" className="link-btn" onClick={() => setConfirming(true)}>
            Delete saved recordings…
          </button>
        ))}
    </div>
  );
}

/** On a graphics card a line takes seconds. Past this, something is wrong. */
const SLOW_LINE_MS = 45_000;

/** How the recording is going, in words. Exported for tests. */
export function jobNote(job: NonNullable<StudioState['job']>, now: number): string {
  const onLine = now - job.lineStartedAt;
  const perLine = job.done > 0 ? (job.lineStartedAt - job.startedAt) / job.done : onLine;
  if (onLine > SLOW_LINE_MS || (job.done > 0 && perLine > SLOW_LINE_MS)) {
    return `${formatDurationMs(onLine)} on this line. This is very slow: VoiceStudio is probably working without the graphics card. Close other programs that use the card, restart VoiceStudio, then try again.`;
  }
  if (job.done === 0) return `${formatDurationMs(onLine)} so far. The first line is slower while the voice loads.`;
  const left = Math.max(0, perLine * (job.total - job.done) - onLine);
  return `About ${formatDurationMs(left)} left.`;
}

function JobNote({ job }: { job: NonNullable<StudioState['job']> }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  // Not part of the announced status: it changes every second.
  return <p className="hint">{jobNote(job, Math.max(now, job.lineStartedAt))}</p>;
}

/**
 * Above Start, for a VoiceStudio voice: record what is missing; once every
 * line is there, take it to the phone, or on the phone into a pocket.
 */
export function PrepareBar(props: {
  studio: StudioState;
  origin: string;
  /** On the phone, away from VoiceStudio. */
  away?: boolean;
  onPrepare(): void;
  onCancel(): void;
  /** Present when a phone can be reached. */
  onSendToPhone?(): void;
  /** Present on a phone. */
  onPocketMode?(): void;
}) {
  const { job, missing, total, voiceName, trouble } = props.studio;
  if (voiceName === null || total === 0 || props.studio.checking === true) return null;
  if (missing === 0 && job === null) {
    const { onPocketMode, onSendToPhone } = props;
    if (onPocketMode === undefined && onSendToPhone === undefined) return null;
    return (
      <div className="prepare-bar">
        <p className="prepare-text">
          <strong>Every line is recorded.</strong>{' '}
          <span className="hint">
            {onPocketMode !== undefined ? 'Play it with the phone locked.' : 'Take it with you on your phone.'}
          </span>
        </p>
        {onPocketMode !== undefined ? (
          <button type="button" className="btn btn-solid" onClick={onPocketMode}>
            <Icon name="ear" />
            Pocket mode
          </button>
        ) : (
          <button type="button" className="btn" onClick={onSendToPhone}>
            <Icon name="phone" />
            Send to phone
          </button>
        )}
      </div>
    );
  }
  if (props.away === true) {
    return (
      <div className="prepare-bar">
        <p className="prepare-text">
          <strong>
            {missing === total ? 'No line has' : missing === 1 ? 'One line has no' : `${missing} lines have no`}{' '}
            {missing === total ? 'a recording for these settings.' : 'recording for these settings.'}
          </strong>{' '}
          <span className="hint">
            The phone’s own voice reads {missing === 1 ? 'it' : 'them'}. For Pocket mode, make the change
            on your computer and send the script again.
          </span>
        </p>
      </div>
    );
  }
  return (
    <div className="prepare-bar">
      <div className="prepare-text">
        {job !== null ? (
          <>
            <p role="status">
              <strong>
                Recording line {Math.min(job.done + 1, job.total)} of {job.total}
              </strong>
            </p>
            <JobNote job={job} />
            <progress value={job.done} max={job.total} aria-label="Lines recorded" />
          </>
        ) : trouble !== null ? (
          <StudioProblemText trouble={trouble} origin={props.origin} />
        ) : (
          <p>
            <strong>
              {missing === total
                ? `${voiceName} has not read this script yet.`
                : `${lineCount(missing)} still to record in ${voiceName}.`}
            </strong>{' '}
            <span className="hint">Until then, the computer voice reads {missing === total || missing === 1 ? 'it' : 'them'}.</span>
          </p>
        )}
      </div>
      {job !== null ? (
        <button type="button" className="btn" onClick={props.onCancel}>
          Cancel
        </button>
      ) : (
        <button type="button" className="btn btn-solid" onClick={props.onPrepare}>
          Prepare voice
        </button>
      )}
    </div>
  );
}
