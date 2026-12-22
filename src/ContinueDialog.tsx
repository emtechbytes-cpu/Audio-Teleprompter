/**
 * The Continue dialog (Prompt 5): shown when a saved script is opened and it
 * remembers where playback was last left. Two offers, as the brief fixes
 * them — Continue, and Start over — plus a plain close that changes nothing.
 */
import type { StoredPosition } from './library';

export interface ContinueDialogProps {
  scriptName: string;
  position: StoredPosition;
  onContinue(): void;
  onStartOver(): void;
  onClose(): void;
}

export default function ContinueDialog({
  scriptName,
  position,
  onContinue,
  onStartOver,
  onClose,
}: ContinueDialogProps) {
  return (
    <div className="dialog-overlay" role="dialog" aria-modal="true" aria-label="Continue script">
      <div className="dialog">
        <h2>Continue “{scriptName}”?</h2>
        <p>
          This script was last played at chapter {position.chapter + 1}, paragraph{' '}
          {position.paragraph + 1}, sentence {position.sentence + 1}.
        </p>
        <div className="dialog-buttons">
          <button type="button" className="btn btn-accent" onClick={onContinue}>
            Continue
          </button>
          <button type="button" className="btn" onClick={onStartOver}>
            Start over
          </button>
          <button type="button" className="link-btn" onClick={onClose}>
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}