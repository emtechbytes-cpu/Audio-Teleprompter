import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_SETTINGS } from './engine';
import { parseScript } from './parser';
import { PhoneSheetBody } from './PhoneSheet';
import type { PhoneSheetBodyProps } from './PhoneSheet';
import { PocketStage } from './PocketScreen';
import type { PocketTrack } from './pocketTrack';
import { buildPocketTrack } from './pocketTrack';
import type { PocketView } from './pocketPlayer';
import { PrepareBar } from './StudioPanel';
import type { StudioState } from './useStudioVoice';
import { writeWav } from './wav';

const noop = (): void => undefined;
const controls = { start: noop, toggle: noop, back: noop, repeat: noop, next: noop, leave: noop };

async function trackOf(text: string, patch = {}): Promise<PocketTrack> {
  const settings = { ...DEFAULT_SETTINGS, ...patch };
  const { track } = await buildPocketTrack(
    parseScript(text),
    settings,
    { speed: settings.speed, countdown: 3, cues: true, hum: true },
    { clipMs: () => 100, clipAudio: async () => writeWav(new Float32Array(2400), 24000) },
  );
  return track;
}

const SCRIPT = 'One line here, and then a second half of it to make it split.\n\nThe last line.';

function viewOf(track: PocketTrack, kind: string, patch: Partial<PocketView> = {}): PocketView {
  const part = track.parts.find((p) => p.kind === kind) ?? track.parts[0];
  const turn = Math.max(0, part.turn);
  return { mode: 'running', part, turn, line: track.turns[turn].line, remainingMs: 1500, totalMs: 3000, ...patch };
}

function render(track: PocketTrack | null, view: PocketView | null, continueTurn = 0, problem: string | null = null) {
  return renderToStaticMarkup(
    <PocketStage
      scriptName="My talk"
      track={track}
      view={view}
      continueTurn={continueTurn}
      problem={problem}
      controls={controls}
    />,
  );
}

describe('Pocket mode on screen', () => {
  it('waits for the sound before it offers Start, and explains the earbuds', async () => {
    const waiting = render(null, null);
    expect(waiting).toContain('Getting ready…');
    expect(waiting).toMatch(/btn-start"[^>]*disabled/);
    const track = await trackOf(SCRIPT);
    const ready = render(track, viewOf(track, 'countdown', { mode: 'ready' }));
    expect(ready).toMatch(/Start<\/button>/);
    expect(ready).toContain('2 lines, about');
    expect(ready).toContain('Three presses');
    expect(ready).not.toContain('From line');
  });

  it('numbers lines as the script does, not by phrase', async () => {
    const track = await trackOf(SCRIPT);
    const last = track.turns.length - 1;
    expect(track.lines.length).toBeGreaterThan(2);
    expect(render(track, viewOf(track, 'countdown', { mode: 'ready' }), last)).toContain('From line 2');
    expect(render(track, viewOf(track, 'speak'))).toContain('Line 1 of 2');
  });

  it('says whose turn it is in words, and frames only yours', async () => {
    const track = await trackOf(SCRIPT);
    const listen = render(track, viewOf(track, 'speak'));
    expect(listen).toContain('LISTEN');
    expect(listen).toContain('data-turn="app"');
    const yours = render(track, viewOf(track, 'gap'));
    expect(yours).toContain('YOUR TURN');
    expect(yours).toContain('data-turn="you"');
    expect(render(track, viewOf(track, 'gap', { mode: 'held' }))).toContain('PAUSED');
    const done = render(track, viewOf(track, 'end', { mode: 'finished' }));
    expect(done).toContain('FINISHED');
    expect(done).toContain('another take');
    const along = await trackOf(SCRIPT, { mode: 'shadow' });
    expect(render(along, viewOf(along, 'speak'))).toContain('SPEAK ALONG');
  });

  it('shows what went wrong', () => {
    const html = render(null, null, 0, 'A recording is missing. Send the script again.');
    expect(html).toContain('A recording is missing');
    expect(html).not.toContain('Getting ready');
  });
});

describe('the bar above Start', () => {
  const studio: StudioState = {
    voices: [],
    connection: 'unknown',
    trouble: null,
    voiceName: 'Ada',
    fromStudio: true,
    toDownload: null,
    download: null,
    total: 5,
    missing: 0,
    job: null,
    saved: 5,
  };
  const bar = (patch: Partial<StudioState>, extra: object = {}): string =>
    renderToStaticMarkup(
      <PrepareBar studio={{ ...studio, ...patch }} origin="" onPrepare={noop} onCancel={noop} {...extra} />,
    );

  it('offers the phone on the computer, and Pocket mode on the phone', () => {
    expect(bar({})).toBe('');
    expect(bar({}, { onSendToPhone: noop })).toContain('Send to phone');
    expect(bar({}, { onPocketMode: noop, away: true })).toContain('Pocket mode');
    expect(bar({ total: 0 }, { onSendToPhone: noop })).toBe('');
  });

  it('never offers to record a VoiceStudio voice on the phone', () => {
    const html = bar({ missing: 2 }, { away: true, onPocketMode: noop });
    expect(html).toContain('2 lines have no');
    expect(html).toContain('on your computer');
    expect(html).not.toContain('<button');
    expect(bar({ missing: 2 })).toContain('Prepare voice');
  });

  it('records the built-in voices anywhere, and says what the first use downloads', () => {
    const html = bar({ missing: 2, fromStudio: false, toDownload: 100 }, { away: true });
    expect(html).toContain('Prepare voice</button>');
    expect(html).toContain('about 100 MB');
    const job = { done: 0, total: 2, firstDoneAt: null, lineStartedAt: 0 };
    const busy = bar({ missing: 2, fromStudio: false, job, download: { loaded: 40e6, total: 100e6 } });
    expect(busy).toContain('Downloading the voice');
    expect(busy).toContain('40 of 100 MB');
  });

  it('says nothing until it knows which lines are recorded', () => {
    expect(bar({ missing: 5, checking: true })).toBe('');
  });
});

describe('Send to phone', () => {
  const link = { url: 'https://pc.tail0.ts.net:10443/', problem: null, port: 5210, sent: {} };
  const body = (patch: Partial<PhoneSheetBodyProps>): string =>
    renderToStaticMarkup(
      <PhoneSheetBody
        scriptName="My talk"
        link={link}
        sentAt={null}
        received={false}
        problem={null}
        onSendAgain={noop}
        {...patch}
      />,
    );

  it('follows the script to the phone', () => {
    expect(body({})).toContain('Sending “My talk”');
    expect(body({ sentAt: 5 })).toContain('is ready for your phone');
    expect(body({ sentAt: 5, received: true })).toContain('is on your phone');
    expect(body({})).toContain('aria-label="Code that opens the app on your phone"');
  });

  it('says exactly what to do when the phone cannot be reached', () => {
    const off = (problem: 'port' | 'not-built' | 'no-tailscale' | 'not-shared'): string =>
      body({ link: { ...link, url: null, problem } });
    expect(off('not-shared')).toContain('tailscale serve --bg --https=10443 http://127.0.0.1:5210');
    expect(off('not-built')).toContain('npm run build');
    expect(off('no-tailscale')).toContain('Open it and sign in');
    expect(off('port')).toContain('Another copy');
    expect(off('port')).not.toContain('<svg');
    expect(body({ problem: 'It did not work.' })).toContain('Try again');
  });
});
