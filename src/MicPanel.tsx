/** Microphone setup for Follow my voice: permission, device and one test. */
import type { PlaybackSettings } from './engine';
import { Segmented } from './controls';
import Icon from './icons';

/** One microphone the browser offered. */
export interface MicDevice {
  deviceId: string;
  label: string;
  /** Bluetooth headset mics usually degrade the sound you hear. */
  bluetooth: boolean;
}

export interface MicCheckResult {
  ok: boolean;
  text: string;
}

export interface MicSetupState {
  status: 'off' | 'asking' | 'open' | 'refused';
  message: string | null;
  devices: MicDevice[];
  selectedDeviceId: string | null;
  /** What to do right now while the test runs, or null when it is not. */
  checkStep: string | null;
  checkResults: MicCheckResult[];
  /** The size of the download that word checking needs on this device. */
  recogniserMegabytes?: number;
}

export default function MicPanel({
  mic,
  settings,
  onSettingsChange,
  onEnable,
  onDeviceChange,
  onCheck,
}: {
  mic: MicSetupState | undefined;
  settings: PlaybackSettings;
  onSettingsChange(patch: Partial<PlaybackSettings>): void;
  onEnable?(): void;
  onDeviceChange?(deviceId: string): void;
  onCheck?(): void;
}) {
  const open = mic?.status === 'open';
  return (
    <div className="mic-panel">
      <Segmented
        label="Move on when"
        value={settings.howItChecks}
        options={[
          { value: 'finish', label: 'I finish talking' },
          { value: 'words', label: 'I say the right words' },
        ]}
        onChange={(howItChecks) => onSettingsChange({ howItChecks })}
        hint={
          settings.howItChecks === 'words'
            ? `English only. Downloads a speech recogniser once (about ${mic?.recogniserMegabytes ?? 290} MB), then runs on this device. Your voice is never uploaded.`
            : 'Listens for the sound of your voice. Nothing is recorded or uploaded.'
        }
      />
      {!open && (
        <>
          {mic?.status === 'refused' && (
            <p className="problem" role="alert">
              {mic.message ?? 'The microphone was refused.'}
            </p>
          )}
          {mic?.status === 'asking' ? (
            <p className="hint">Waiting for permission. Allow the microphone in the browser.</p>
          ) : (
            <button type="button" className="btn" onClick={onEnable}>
              <Icon name="mic" />
              Turn on the microphone
            </button>
          )}
        </>
      )}
      {open && (
        <>
          {mic.devices.length > 1 && (
            <div className="field">
              <label className="field-label" htmlFor="mic-device">
                Microphone
              </label>
              <select
                id="mic-device"
                value={mic.selectedDeviceId ?? ''}
                onChange={(e) => onDeviceChange?.(e.target.value)}
              >
                {mic.selectedDeviceId === null && <option value="">Default microphone</option>}
                {mic.devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
              {mic.devices.some((d) => d.bluetooth && d.deviceId === mic.selectedDeviceId) && (
                <p className="problem">
                  A Bluetooth headset microphone usually lowers the sound quality you hear. An
                  earpiece plus this device's own microphone works better.
                </p>
              )}
            </div>
          )}
          <button type="button" className="btn" disabled={mic.checkStep !== null} onClick={onCheck}>
            <Icon name="mic" />
            {mic.checkStep !== null ? 'Testing' : 'Test from where you will stand'}
          </button>
          <div role="status" className="mic-check">
            {mic.checkStep !== null && <p className="mic-check-step">{mic.checkStep}</p>}
            {mic.checkResults.map((result) => (
              <p className={result.ok ? 'check-ok' : 'problem'} key={result.text}>
                <Icon name={result.ok ? 'check' : 'close'} size={18} />
                {result.text}
              </p>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
