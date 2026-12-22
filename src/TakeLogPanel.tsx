/**
 * Prompt 7: the post-session take log view.
 *
 * Shown after a session when the take log was on: one row per played unit
 * with the time since the session started, and a CSV download for the video
 * editor. CSV only — other formats wait until the user says which editor
 * they use and what it can import.
 */

import { ORIGIN_LABELS, takeLogCsvFileName, takeLogToCsv } from './takeLog';
import type { TakeEntry } from './takeLog';

function formatTime(tMs: number): string {
  return `${(tMs / 1000).toFixed(1)}s`;
}

function outcomeLabel(outcome: TakeEntry['outcome']): string {
  switch (outcome) {
    case 'heard':
      return 'heard';
    case 'replayed':
      return 'replayed';
    case 'accepted':
      return 'accepted by hand';
    default:
      return '—';
  }
}

function markLabel(mark: TakeEntry['mark']): string {
  switch (mark) {
    case 'good':
      return 'good';
    case 'bad':
      return 'bad';
    default:
      return '—';
  }
}

export function TakeLogPanel({
  entries,
  onClose,
}: {
  entries: TakeEntry[];
  onClose(): void;
}) {
  const handleDownload = (): void => {
    const csv = takeLogToCsv(entries);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = takeLogCsvFileName();
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    // Give the browser a moment to start the download before dropping the URL.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="dialog-overlay" role="dialog" aria-modal="true" aria-label="Take log">
      <div className="dialog take-log-dialog">
        <h2>Take log</h2>
        {entries.length === 0 ? (
          <p>No takes were logged in this session.</p>
        ) : (
          <>
            <p className="hint">
              {entries.length} {entries.length === 1 ? 'take' : 'takes'} logged. Times are
              seconds since the session started.
            </p>
            <div className="take-log-scroll">
              <table className="take-log-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Text</th>
                    <th>Where</th>
                    <th>Play</th>
                    <th>Origin</th>
                    <th>Outcome</th>
                    <th>Mark</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry, index) => (
                    <tr key={index}>
                      <td className="take-log-time">{formatTime(entry.tMs)}</td>
                      <td>{entry.text}</td>
                      <td>
                        ch {entry.chapter} · p {entry.paragraph} · s {entry.sentence}
                      </td>
                      <td>{entry.play}</td>
                      <td>{ORIGIN_LABELS[entry.origin]}</td>
                      <td>{outcomeLabel(entry.outcome)}</td>
                      <td>{markLabel(entry.mark)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <div className="dialog-buttons">
          <button type="button" className="btn btn-accent" onClick={handleDownload}>
            Download CSV
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}