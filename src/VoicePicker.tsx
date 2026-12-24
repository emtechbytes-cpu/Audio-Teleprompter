/** Choose a voice by ear: tapping one selects it and plays a sample. */
import { KOKORO_VOICES } from './kokoroVoices';
import Icon from './icons';

export default function VoicePicker({
  selected,
  toDownload,
  note,
  onChoose,
}: {
  selected: string;
  /** Megabytes still to download, or null when the voices are here. */
  toDownload: number | null;
  /** What the sample is doing, e.g. "Recording…". */
  note: string | null;
  onChoose(voiceId: string): void;
}) {
  return (
    <div className="field">
      <ul className="voice-list">
        {KOKORO_VOICES.map((v) => (
          <li key={v.voiceId}>
            <button
              type="button"
              className="voice-row"
              aria-pressed={selected === v.voiceId}
              onClick={() => onChoose(v.voiceId)}
            >
              <Icon name={selected === v.voiceId ? 'check' : 'play'} size={18} />
              <span className="voice-name">{v.name}</span>
              <span className="voice-detail">{v.detail}</span>
            </button>
          </li>
        ))}
      </ul>
      {note !== null && (
        <p className="hint" role="status">
          {note}
        </p>
      )}
      <p className="hint">
        {toDownload === null
          ? 'These voices are made on this device. Your script is not sent anywhere.'
          : `These voices are made on this device. The first use downloads about ${toDownload} MB, once. Your script is not sent anywhere.`}
      </p>
    </div>
  );
}
