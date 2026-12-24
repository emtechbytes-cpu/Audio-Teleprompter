import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ScriptScreen from './ScriptScreen';
import type { ScriptScreenProps } from './ScriptScreen';
import SettingsSheet from './SettingsSheet';
import type { SettingsSheetProps } from './SettingsSheet';
import VoicePicker, { shortVoiceName } from './VoicePicker';
import { DEFAULT_SETTINGS } from './engine';
import { DEFAULT_PREFERENCES } from './preferences';
import type { StudioState } from './useStudioVoice';
import { jobNote } from './StudioPanel';

const noop = (): void => undefined;

const noStudio: StudioState = {
  voices: [],
  connection: 'unknown',
  trouble: null,
  voiceName: null,
  total: 0,
  missing: 0,
  job: null,
  saved: 0,
};

const baseProps: ScriptScreenProps = {
  scriptName: 'Demo',
  onRename: noop,
  scriptText: 'Hello there. Second line.\n\nThird line.',
  onScriptTextChange: noop,
  settings: { ...DEFAULT_SETTINGS },
  onSettingsChange: noop,
  voices: [],
  voicesSettled: false,
  speechSupported: true,
  startError: null,
  storageProblemMessage: null,
  hasPausedSession: false,
  lastPosition: null,
  onStart: noop,
  onResume: noop,
  onHearLine: noop,
  studio: noStudio,
  origin: 'http://localhost:5199',
  onPrepare: noop,
  onCancelPrepare: noop,
  onRecordLineAgain: noop,
  hearNote: null,
  onOpenFile: noop,
  onNewScript: noop,
  onOpenLibrary: noop,
  onOpenSettings: noop,
  onOpenHelp: noop,
};

const settingsProps: SettingsSheetProps = {
  settings: { ...DEFAULT_SETTINGS },
  onSettingsChange: noop,
  preferences: DEFAULT_PREFERENCES,
  onPreferencesChange: noop,
  voices: [],
  language: 'en-GB',
  speechSupported: true,
  onChooseVoice: noop,
  voicePreviewError: null,
  studioVoices: {
    studio: noStudio,
    origin: 'http://localhost:5199',
    note: null,
    onConnect: noop,
    onChoose: noop,
    onRecordAgain: noop,
    onDeleteAll: noop,
  },
  customPresets: [],
  onApplyPreset: noop,
  onSavePreset: () => null,
  onDeletePreset: noop,
  takeLogEnabled: false,
  onTakeLogChange: noop,
  beepOutputs: [],
  beepDeviceId: '',
  onBeepDeviceChange: noop,
  beepRoutingAvailable: true,
  wakeLockUnsupported: false,
  onClose: noop,
};

describe('ScriptScreen', () => {
  it('offers to continue from the saved line, but not from the first', () => {
    const at = (paragraph: number, sentence: number) =>
      renderToStaticMarkup(
        <ScriptScreen {...baseProps} lastPosition={{ chapter: 0, paragraph, sentence }} />,
      );
    expect(at(1, 0)).toContain('line 3');
    expect(at(0, 0)).not.toContain('Continue from');
    // The script was shortened since: a place that no longer exists is ignored.
    expect(at(7, 0)).not.toContain('Continue from');
  });

  it('offers Prepare voice until every line is recorded, and never blocks Start', () => {
    const show = (studio: Partial<StudioState>, voicesSettled = false): string =>
      renderToStaticMarkup(
        <ScriptScreen
          {...baseProps}
          voicesSettled={voicesSettled}
          studio={{ ...noStudio, voiceName: 'My voice', total: 3, ...studio }}
        />,
      );
    expect(renderToStaticMarkup(<ScriptScreen {...baseProps} />)).not.toContain('Prepare voice');
    expect(show({ missing: 3 })).toContain('My voice has not read this script yet');
    const some = show({ missing: 1 });
    expect(some).toContain('1 line still to record');
    expect(some).not.toMatch(/btn-start"[^>]*disabled/);
    expect(show({ missing: 2, job: { done: 1, total: 3, startedAt: 0, lineStartedAt: 0 } })).toContain('Recording line 2 of 3');
    const ready = show({ missing: 0 }, true);
    expect(ready).not.toContain('Prepare voice');
    expect(ready).toContain('My voice · ready');
    // Recorded lines need no computer voice at all.
    expect(ready).not.toMatch(/btn-start"[^>]*disabled/);
  });

  it('says how long the recording takes, and when it is far too slow', () => {
    const at = (done: number, lineStartedAt: number, now: number) =>
      jobNote({ done, total: 32, startedAt: 0, lineStartedAt }, now);
    expect(at(0, 0, 10_000)).toContain('first line is slower');
    expect(at(0, 0, 60_000)).toContain('without the graphics card');
    expect(at(2, 8_000, 9_000)).toContain('left');
    expect(at(2, 240_000, 241_000)).toContain('very slow');
  });

  it('says what to do when VoiceStudio is closed or refuses the page', () => {
    const show = (problem: 'closed' | 'blocked'): string =>
      renderToStaticMarkup(
        <ScriptScreen
          {...baseProps}
          studio={{ ...noStudio, voiceName: 'V', total: 1, missing: 1, trouble: { problem, message: '' } }}
        />,
      );
    expect(show('closed')).toContain('VoiceStudio is not open');
    expect(show('blocked')).toContain('http://localhost:5199');
  });

  it('cannot start an empty script', () => {
    const html = renderToStaticMarkup(<ScriptScreen {...baseProps} scriptText="[wave]" />);
    expect(html).toMatch(/btn-start"[^>]*disabled/);
  });

  it('offers Turn on the microphone again after a microphone refusal', () => {
    const html = renderToStaticMarkup(
      <ScriptScreen
        {...baseProps}
        settings={{ ...DEFAULT_SETTINGS, gapType: 'follow' }}
        mic={{
          status: 'refused',
          message: 'The microphone was refused. Allow microphone access for this page.',
          devices: [],
          selectedDeviceId: null,
          checkStep: null,
          checkResults: [],
        }}
      />,
    );
    expect(html).toContain('The microphone was refused.');
    expect(html).toContain('Turn on the microphone');
  });
});

describe('SettingsSheet', () => {
  it('has the take log off by default, with no beep options', () => {
    const html = renderToStaticMarkup(<SettingsSheet {...settingsProps} />);
    expect(html).toContain('Take log');
    expect(html).not.toContain('Sync beep speaker');
    expect(html).not.toContain('clap once');
    expect(html).toMatch(/<input[^>]*id="take-log"[^>]*>/);
    expect(html).not.toMatch(/<input[^>]*id="take-log"[^>]*checked/);
  });

  it('lists audio outputs and explains the device speaker when the take log is on', () => {
    const html = renderToStaticMarkup(
      <SettingsSheet
        {...settingsProps}
        takeLogEnabled
        beepOutputs={[
          { deviceId: 'default', label: 'Default' },
          { deviceId: 'spk', label: 'Speakers' },
          { deviceId: 'hp', label: 'Headset' },
        ]}
        beepDeviceId="spk"
      />,
    );
    for (const text of ['Sync beep speaker', 'Default output (usually your earbuds)', 'Speakers', 'Headset', 'own speaker', 'clap once']) {
      expect(html).toContain(text);
    }
  });

  it('tells the user to clap when the browser cannot switch outputs', () => {
    const html = renderToStaticMarkup(
      <SettingsSheet {...settingsProps} takeLogEnabled beepRoutingAvailable={false} />,
    );
    expect(html).toContain('cannot send the sync beep');
    expect(html).toContain('clap once');
    expect(html).not.toContain('Sync beep speaker');
  });

  it('shows word checking options only while words are being checked', () => {
    const follow = { ...DEFAULT_SETTINGS, gapType: 'follow' as const };
    expect(renderToStaticMarkup(<SettingsSheet {...settingsProps} settings={follow} />)).not.toContain('Spoken commands');
    expect(
      renderToStaticMarkup(<SettingsSheet {...settingsProps} settings={{ ...follow, howItChecks: 'words' }} />),
    ).toContain('Spoken commands');
  });

  it('keeps the earbud and repeat settings', () => {
    const html = renderToStaticMarkup(<SettingsSheet {...settingsProps} />);
    for (const text of ['Keep earbuds awake', 'Each sentence', 'Each paragraph', 'Each chapter', 'Countdown']) {
      expect(html).toContain(text);
    }
  });
});

describe('VoicePicker', () => {
  const voice = (name: string, lang: string, localService: boolean) => ({
    voiceId: name,
    name,
    lang,
    localService,
    label: name,
  });

  it('shortens system voice names', () => {
    expect(shortVoiceName('Microsoft Hazel - English (United Kingdom)')).toBe('Hazel');
    expect(shortVoiceName('Microsoft Ryan Online (Natural) - English (United Kingdom)')).toBe('Ryan (Natural)');
    expect(shortVoiceName('Google UK English Female')).toBe('UK English Female');
    expect(shortVoiceName('Samantha')).toBe('Samantha');
  });

  it('lists voices for the device language, on-device first, and labels online ones', () => {
    const html = renderToStaticMarkup(
      <VoicePicker
        voices={[
          voice('Google UK English Male', 'en-GB', false),
          voice('Microsoft Hazel - English', 'en-GB', true),
          voice('Google Deutsch', 'de-DE', false),
        ]}
        selected={undefined}
        language="en-GB"
        disabled={false}
        onChoose={noop}
      />,
    );
    expect(html.indexOf('Hazel')).toBeLessThan(html.indexOf('UK English Male'));
    expect(html).not.toContain('Deutsch');
    expect(html).toContain('Show all 3 voices');
    expect(html).toContain('Online voices send your script text');
  });
});
