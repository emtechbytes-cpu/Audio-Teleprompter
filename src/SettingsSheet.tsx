/**
 * Everything that is not needed for a normal session. The script screen
 * keeps the few settings people change every time; the rest lives here,
 * grouped by what it affects.
 */
import type { PlaybackSettings } from './engine';
import type { AudioOutputDevice } from './syncBeep';
import type { Preferences } from './preferences';
import type { Preset } from './presets';
import { Segmented, Slider, Stepper, Toggle } from './controls';
import Sheet from './Sheet';
import VoicePicker from './VoicePicker';
import SetupsList from './SetupsList';
import { SavedRecordings, StudioVoices } from './StudioPanel';
import type { StudioVoicesProps } from './StudioPanel';

export interface SettingsSheetProps {
  settings: PlaybackSettings;
  onSettingsChange(patch: Partial<PlaybackSettings>): void;
  preferences: Preferences;
  onPreferencesChange(patch: Partial<Preferences>): void;
  /** The voice in use; `settings` may still name one that no longer exists. */
  voiceId: string;
  onChooseVoice(voiceId: string): void;
  /** What the voice sample is doing, or null. */
  voiceNote: string | null;
  onDeleteRecordings(): void;
  voicePreviewError: string | null;
  studioVoices: Omit<StudioVoicesProps, 'selected'>;
  customPresets: Preset[];
  onApplyPreset(preset: Preset): void;
  onSavePreset(name: string): string | null;
  onDeletePreset(id: string): void;
  takeLogEnabled: boolean;
  onTakeLogChange(on: boolean): void;
  beepOutputs: AudioOutputDevice[];
  beepDeviceId: string;
  onBeepDeviceChange(deviceId: string): void;
  beepRoutingAvailable: boolean;
  wakeLockUnsupported: boolean;
  onClose(): void;
}

const seconds = (v: number): string => `${v.toFixed(1)} s`;

export default function SettingsSheet(props: SettingsSheetProps) {
  const { settings, onSettingsChange: set, preferences, onPreferencesChange } = props;
  const echo = settings.mode === 'echo';
  const follow = echo && settings.gapType === 'follow';
  const words = settings.howItChecks === 'words';

  return (
    <Sheet title="Settings" onClose={props.onClose} placement="side">
      <section>
        <h3>Voice</h3>
        <VoicePicker
          selected={props.voiceId}
          toDownload={props.studioVoices.studio.toDownload}
          note={props.voiceNote}
          onChoose={props.onChooseVoice}
        />
        {props.voicePreviewError !== null && (
          <p className="problem" role="alert">
            {props.voicePreviewError}
          </p>
        )}
        <StudioVoices {...props.studioVoices} selected={props.voiceId} />
        <SavedRecordings saved={props.studioVoices.studio.saved} onDeleteAll={props.onDeleteRecordings} />
      </section>

      <section>
        <h3>Pace</h3>
        {echo && (
          <>
            <Segmented
              label="After each line, wait"
              value={settings.gapType}
              options={[
                { value: 'match', label: 'To fit the line' },
                { value: 'fixed', label: 'A set time' },
                { value: 'follow', label: 'For my voice' },
              ]}
              onChange={(gapType) => set({ gapType })}
            />
            {settings.gapType === 'match' && (
              <>
                <Slider id="gap-multiplier" label="Time to say it" value={settings.gapMultiplier} min={0.5} max={3} step={0.1} format={(v) => `${v.toFixed(1)}× the line`} onChange={(gapMultiplier) => set({ gapMultiplier })} />
                <Slider id="shortest-gap" label="Never less than" value={settings.shortestGap} min={0} max={5} step={0.1} format={seconds} onChange={(shortestGap) => set({ shortestGap })} />
              </>
            )}
            {settings.gapType === 'fixed' && (
              <Slider id="fixed-gap" label="Time to say it" value={settings.fixedGap} min={0.5} max={30} step={0.5} format={seconds} onChange={(fixedGap) => set({ fixedGap })} />
            )}
            {settings.unit === 'phrase' && (
              <Slider id="longest-phrase" label="Longest phrase" value={settings.longestPhrase} min={5} max={20} step={1} format={(v) => `${v} words`} onChange={(longestPhrase) => set({ longestPhrase })} />
            )}
          </>
        )}
        <Slider id="paragraph-pause" label="Pause between paragraphs" value={settings.paragraphPause} min={0} max={30} step={0.5} format={seconds} onChange={(paragraphPause) => set({ paragraphPause })} />
        <Slider id="chapter-pause" label="Pause between chapters" value={settings.chapterPause} min={0} max={60} step={0.5} format={seconds} onChange={(chapterPause) => set({ chapterPause })} />
        <Slider id="countdown" label="Countdown" value={settings.countdown} min={0} max={10} step={1} format={(v) => (v === 0 ? 'Off' : `${v} s`)} onChange={(countdown) => set({ countdown })} />
      </section>

      {follow && (
        <section>
          <h3>Following your voice</h3>
          <Slider
            id={words ? 'words-quiet' : 'finish-quiet'}
            label="Move on after I am quiet for"
            value={words ? settings.wordsQuiet : settings.finishQuiet}
            min={words ? 0.3 : 0.4}
            max={3}
            step={0.1}
            format={seconds}
            onChange={(v) => set(words ? { wordsQuiet: v } : { finishQuiet: v })}
          />
          <Slider id="silence-timeout" label="Read it again if I say nothing for" value={settings.silenceTimeout} min={1} max={60} step={1} format={(v) => `${v} s`} onChange={(silenceTimeout) => set({ silenceTimeout })} />
          {words && (
            <>
              <Slider id="no-words-timeout" label="Read it again if words are missing after" value={settings.noWordsTimeout} min={0.5} max={30} step={0.5} format={seconds} onChange={(noWordsTimeout) => set({ noWordsTimeout })} />
              <Segmented
                label="How exact"
                value={settings.strictness}
                options={[
                  { value: 'relaxed', label: 'Relaxed' },
                  { value: 'normal', label: 'Normal' },
                  { value: 'strict', label: 'Strict' },
                ]}
                onChange={(strictness) => set({ strictness })}
                hint="How much of the line has to be heard: 50%, 70% or 90%."
              />
              <Toggle
                id="voice-commands"
                label="Spoken commands"
                hint="Say “repeat that”, “go back”, “skip this line” or “pause” on its own."
                checked={preferences.voiceCommands}
                onChange={(voiceCommands) => onPreferencesChange({ voiceCommands })}
              />
            </>
          )}
        </section>
      )}

      <section>
        <h3>Repeats</h3>
        <Stepper label="Each sentence" value={settings.sentencePlays} min={1} max={10} disabled={echo && settings.unit === 'paragraph'} onChange={(sentencePlays) => set({ sentencePlays })} />
        <Stepper label="Each paragraph" value={settings.paragraphPlays} min={1} max={10} onChange={(paragraphPlays) => set({ paragraphPlays })} />
        <Stepper label="Each chapter" value={settings.chapterPlays} min={1} max={10} onChange={(chapterPlays) => set({ chapterPlays })} />
      </section>

      <section>
        <h3>In your ear</h3>
        <Toggle
          id="sound-cues"
          label="Sound cues"
          hint="A soft tick when a timed gap starts, and a chime when your line is heard."
          checked={preferences.cues}
          onChange={(cues) => onPreferencesChange({ cues })}
        />
        <Toggle
          id="keep-awake"
          label="Keep earbuds awake"
          hint="A very quiet constant tone, so Bluetooth earbuds do not cut off the first word."
          checked={preferences.keepAwake}
          onChange={(keepAwake) => onPreferencesChange({ keepAwake })}
        />
        {props.wakeLockUnsupported && (
          <p className="hint" role="status">
            This browser cannot keep the screen awake. Set a longer screen timeout on your device.
          </p>
        )}
      </section>

      <section>
        <h3>Saved setups</h3>
        <SetupsList
          custom={props.customPresets}
          onApply={props.onApplyPreset}
          onSave={props.onSavePreset}
          onDelete={props.onDeletePreset}
        />
      </section>

      <section>
        <h3>For video editing</h3>
        <Toggle
          id="take-log"
          label="Take log"
          hint="Lists every take with its time, to line up with your video. Starts with a beep and a white flash. Download it as CSV at the end."
          checked={props.takeLogEnabled}
          onChange={props.onTakeLogChange}
        />
        {props.takeLogEnabled &&
          (props.beepRoutingAvailable ? (
            <div className="field">
              <label className="field-label" htmlFor="beep-output">
                Sync beep speaker
              </label>
              <select
                id="beep-output"
                value={props.beepDeviceId}
                onChange={(e) => props.onBeepDeviceChange(e.target.value)}
              >
                <option value="">Default output (usually your earbuds)</option>
                {props.beepDeviceId !== '' &&
                  !props.beepOutputs.some((d) => d.deviceId === props.beepDeviceId) && (
                    <option value={props.beepDeviceId}>Chosen speaker (not listed now)</option>
                  )}
                {props.beepOutputs
                  .filter((d) => d.deviceId !== 'default')
                  .map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Output device ${i + 1}`}
                    </option>
                  ))}
              </select>
              <p className="hint">
                Pick this device's own speaker so the camera hears the beep. On the default output,
                clap once at the white flash instead.
              </p>
            </div>
          ) : (
            <p className="hint" role="status">
              This browser cannot send the sync beep to this device's own speaker, so{' '}
              <strong>clap once</strong> at the white flash.
            </p>
          ))}
      </section>
    </Sheet>
  );
}
