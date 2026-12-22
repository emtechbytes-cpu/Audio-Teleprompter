import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ScriptScreen from './ScriptScreen';
import type { ScriptScreenProps } from './ScriptScreen';
import { DEFAULT_SETTINGS } from './engine';

const noop = (): void => undefined;

const baseProps: ScriptScreenProps = {
  scriptText: 'Hello there.',
  onScriptTextChange: noop,
  settings: { ...DEFAULT_SETTINGS },
  onSettingsChange: noop,
  keepAwake: true,
  onKeepAwakeChange: noop,
  voices: [],
  voicesSettled: false,
  speechSupported: true,
  onPreviewVoice: noop,
  voicePreviewError: null,
  startError: null,
  hasPausedSession: false,
  onStart: noop,
  onResume: noop,
};

describe('ScriptScreen take-log settings', () => {
  it('shows the take-log checkbox off, with no beep options while it is off', () => {
    const html = renderToStaticMarkup(
      <ScriptScreen {...baseProps} takeLogEnabled={false} onTakeLogChange={noop} />,
    );
    expect(html).toContain('Take log');
    expect(html).not.toContain('Sync beep speaker');
    expect(html).not.toContain('clap once');
    expect(html).toMatch(/<input[^>]*id="take-log"[^>]*>/);
    expect(html).not.toMatch(/<input[^>]*id="take-log"[^>]*checked/);
  });

  it('lists audio outputs and explains the device speaker when the take log is on', () => {
    const html = renderToStaticMarkup(
      <ScriptScreen
        {...baseProps}
        takeLogEnabled
        onTakeLogChange={noop}
        beepOutputs={[
          { deviceId: 'default', label: 'Default' },
          { deviceId: 'spk', label: 'Speakers' },
          { deviceId: 'hp', label: 'Headset' },
        ]}
        beepDeviceId="spk"
        onBeepDeviceChange={noop}
        beepRoutingAvailable
      />,
    );
    expect(html).toContain('Sync beep speaker');
    expect(html).toContain('Default output (usually your earbuds)');
    expect(html).toContain('Speakers');
    expect(html).toContain('Headset');
    expect(html).toContain('own speaker');
    expect(html).toContain('clap once');
  });

  it('tells the user to clap when the browser cannot switch outputs', () => {
    const html = renderToStaticMarkup(
      <ScriptScreen
        {...baseProps}
        takeLogEnabled
        onTakeLogChange={noop}
        beepOutputs={[]}
        beepDeviceId=""
        onBeepDeviceChange={noop}
        beepRoutingAvailable={false}
      />,
    );
    expect(html).toContain('cannot send the sync beep');
    expect(html).toContain('clap once');
    expect(html).not.toContain('Sync beep speaker');
  });
});
