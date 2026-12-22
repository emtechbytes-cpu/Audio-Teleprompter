/**
 * Plain test page (Prompt 2): a script box, every setting from SPEC section
 * 4, a button for every control from SPEC section 7, a live readout of state,
 * position and time remaining, and a timestamped event log so problems can be
 * reported. Prompt 3 keeps this page at its own /debug address.
 *
 * Deliberately plain: no visual design, no saving (Prompt 2 scope).
 */
import { useEffect, useRef, useState } from 'react';
import { parseScript } from './parser';
import type { Chapter } from './parser';
import { DEFAULT_SETTINGS, PlaybackEngine } from './engine';
import type { Clock, EngineSnapshot, PlaybackSettings } from './engine';
import { createBrowserSpeaker } from './browserSpeaker';
import type { BrowserSpeaker, BrowserVoiceInfo } from './browserSpeaker';
import { EXAMPLE_SCRIPT } from './App';

const CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id),
};

const ONLINE_VOICE_QUESTION =
  'Only online voices are available on this device.\n\n' +
  'An online voice sends your script text to the voice provider over the network.\n\n' +
  'Use an online voice?';

type LogEntry = { t: string; msg: string };

function stamp(): string {
  const d = new Date();
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(
    d.getMilliseconds(),
    3,
  )}`;
}

/** SPEC section 4 ranges; numbers outside them are clamped on the way in. */
const RANGES: Partial<Record<keyof PlaybackSettings, [number, number]>> = {
  longestPhrase: [5, 20],
  gapMultiplier: [0.5, 3],
  shortestGap: [0, 5],
  fixedGap: [0.5, 30],
  paragraphPause: [0, 30],
  chapterPause: [0, 60],
  sentencePlays: [1, 10],
  paragraphPlays: [1, 10],
  chapterPlays: [1, 10],
  speed: [0.5, 2],
  countdown: [0, 10],
};

function clampSettings(patch: Partial<PlaybackSettings>): Partial<PlaybackSettings> {
  const out: Record<string, unknown> = { ...patch };
  for (const [key, value] of Object.entries(patch)) {
    const range = RANGES[key as keyof PlaybackSettings];
    if (range === undefined || typeof value !== 'number') continue;
    if (Number.isFinite(value)) {
      out[key] = Math.min(range[1], Math.max(range[0], value));
    } else {
      delete out[key]; // an emptied number field does not reach the engine
    }
  }
  return out as Partial<PlaybackSettings>;
}

/** Wraps a Speaker so every speech event lands in the event log. */
function withLogging(speaker: BrowserSpeaker, log: (msg: string) => void): BrowserSpeaker {
  return {
    ...speaker,
    speak(text, options, events) {
      log(`speak: "${text}"`);
      const handle = speaker.speak(text, options, {
        onStart: () => {
          log('  speech started');
          events.onStart();
        },
        onEnd: () => {
          log('  speech ended');
          events.onEnd();
        },
        onError: (e) => {
          log(`  speech error: ${e.message}`);
          events.onError(e);
        },
      });
      return {
        cancel() {
          log('  cancel');
          handle.cancel();
        },
      };
    },
  };
}

export default function TestPage() {
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [scriptText, setScriptText] = useState(EXAMPLE_SCRIPT);
  const [chapters, setChapters] = useState<Chapter[]>(() => parseScript(EXAMPLE_SCRIPT));
  const [settings, setSettings] = useState<PlaybackSettings>({ ...DEFAULT_SETTINGS });
  const [voices, setVoices] = useState<BrowserVoiceInfo[]>([]);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [jumpChapter, setJumpChapter] = useState(0);
  const [jumpParagraph, setJumpParagraph] = useState(0);
  const [jumpSentence, setJumpSentence] = useState(0);

  const engineRef = useRef<PlaybackEngine | null>(null);
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  const appendLog = (msg: string): void => {
    setLog((prev) => {
      const next = [...prev, { t: stamp(), msg }];
      return next.length > 300 ? next.slice(next.length - 300) : next;
    });
  };

  useEffect(() => {
    const speaker = createBrowserSpeaker({
      synth: window.speechSynthesis,
      makeUtterance: (text) => new SpeechSynthesisUtterance(text),
      deviceLanguage: navigator.language || 'en',
      askUseOnlineVoice: () => window.confirm(ONLINE_VOICE_QUESTION),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (id) => window.clearTimeout(id),
    });
    const engine = new PlaybackEngine(parseScript(EXAMPLE_SCRIPT), withLogging(speaker, appendLog), CLOCK);
    engineRef.current = engine;
    setSnapshot(engine.getSnapshot());
    const unsubscribe = engine.subscribe((s) => {
      setSnapshot(s);
      appendLog(
        `state: ${s.state}` +
          (s.remainingMs !== null ? ` — ${(s.remainingMs / 1000).toFixed(2)} s remaining` : '') +
          (s.currentText !== '' ? ` — "${s.currentText}"` : '') +
          (s.error !== null ? ` — ERROR: ${s.error}` : ''),
      );
    });
    const unsubscribeVoices = speaker.onVoicesChanged(() => setVoices(speaker.getVoices()));
    setVoices(speaker.getVoices());
    appendLog('test page ready');
    return () => {
      unsubscribe();
      unsubscribeVoices();
      engine.dispose();
      speaker.dispose();
      engineRef.current = null;
    };
    // Mount only: appendLog and CLOCK are stable across renders.
  }, []);

  // Live countdown: getSnapshot() recomputes remaining time from the phase
  // deadline, so refreshing it ten times a second is a real countdown.
  useEffect(() => {
    const id = window.setInterval(() => {
      const engine = engineRef.current;
      if (engine !== null) setSnapshot(engine.getSnapshot());
    }, 100);
    return () => window.clearInterval(id);
  }, []);

  // Keep the event log scrolled to the newest entry.
  useEffect(() => {
    const box = logBoxRef.current;
    if (box !== null) box.scrollTop = box.scrollHeight;
  }, [log]);

  const run =
    (name: string, fn: (engine: PlaybackEngine) => void) =>
    (): void => {
      const engine = engineRef.current;
      if (engine === null) return;
      appendLog(`button: ${name}`);
      fn(engine);
    };

  const updateSettings = (patch: Partial<PlaybackSettings>): void => {
    const clamped = clampSettings(patch);
    if (Object.keys(clamped).length === 0) return;
    setSettings((prev) => ({ ...prev, ...clamped }));
    engineRef.current?.setSettings(clamped);
    appendLog(
      `settings: ${Object.entries(clamped)
        .map(([key, value]) => `${key}=${String(value)}`)
        .join(', ')}`,
    );
  };

  const applyScript = (): void => {
    const parsed = parseScript(scriptText);
    setChapters(parsed);
    setJumpChapter(0);
    setJumpParagraph(0);
    setJumpSentence(0);
    appendLog(`script applied: ${parsed.length} chapter(s)`);
    engineRef.current?.loadScript(parsed);
  };

  const numberField = (
    id: keyof PlaybackSettings,
    label: string,
    min: number,
    max: number,
    step: number,
    unit?: string,
  ) => (
    <tr>
      <td>
        <label htmlFor={id}>{label}</label>
      </td>
      <td>
        <input
          id={id}
          type="number"
          min={min}
          max={max}
          step={step}
          value={settings[id] as number}
          onChange={(e) => updateSettings({ [id]: e.target.valueAsNumber })}
        />
        {unit !== undefined && <span style={{ color: '#555' }}> {unit}</span>}
      </td>
    </tr>
  );

  return (
    <main
      style={{
        fontFamily: 'system-ui, sans-serif',
        padding: 16,
        maxWidth: 1100,
        margin: '0 auto',
      }}
    >
      <h1 style={{ marginTop: 0 }}>Audio Teleprompter — playback test page</h1>
      <p style={{ color: '#555' }}>
        Plain test page for the playback engine (Prompt 2). Every control from SPEC section 7 has a
        button; the event log at the bottom is timestamped so problems can be reported.{' '}
        <a href="/">← back to the script preview</a>
      </p>

      <section style={{ marginBottom: 24 }}>
        <h2>Script</h2>
        <textarea
          value={scriptText}
          onChange={(e) => setScriptText(e.target.value)}
          rows={10}
          style={{ width: '100%', fontFamily: 'monospace', fontSize: 13 }}
        />
        <div style={{ marginTop: 8 }}>
          <button onClick={applyScript}>Apply script</button>{' '}
          <span style={{ color: '#555' }}>
            {chapters.length} chapter(s) loaded. Applying restarts playback from the beginning.
          </span>
        </div>
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2>State</h2>
        <p style={{ fontSize: 18 }}>
          <strong>{snapshot?.state ?? '—'}</strong>
          {snapshot?.remainingMs != null && (
            <>
              {' '}
              · <strong>{(snapshot.remainingMs / 1000).toFixed(2)} s</strong> remaining
              {snapshot.phaseTotalMs != null && <> of {(snapshot.phaseTotalMs / 1000).toFixed(2)} s</>}
            </>
          )}
        </p>
        {snapshot !== null && snapshot.position !== null ? (
          <p>
            Chapter {snapshot.position.chapter + 1}
            {chapters[snapshot.position.chapter]?.title
              ? ` "${chapters[snapshot.position.chapter]?.title}"`
              : ''}{' '}
            · paragraph {snapshot.position.paragraph + 1} · sentence {snapshot.position.sentence + 1}{' '}
            · item {snapshot.position.item + 1} · sentence play {snapshot.plays.sentence.current}/
            {snapshot.plays.sentence.total} · paragraph play {snapshot.plays.paragraph.current}/
            {snapshot.plays.paragraph.total} · chapter play {snapshot.plays.chapter.current}/
            {snapshot.plays.chapter.total}
          </p>
        ) : (
          <p>No position yet — press Play.</p>
        )}
        {snapshot?.currentText ? (
          <p>
            Current text: <q>{snapshot.currentText}</q>
          </p>
        ) : null}
        {snapshot !== null && snapshot.error !== null && (
          <p style={{ color: '#b00020', fontWeight: 600 }}>Error: {snapshot.error}</p>
        )}
        {snapshot?.nothingToPlay && (
          <p style={{ color: '#555' }}>
            There is nothing speakable in this script (only directions or blank text).
          </p>
        )}
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2>Settings (SPEC section 4)</h2>
        <table>
          <tbody>
            <tr>
              <td>
                <label htmlFor="mode">Mode</label>
              </td>
              <td>
                <select
                  id="mode"
                  value={settings.mode}
                  onChange={(e) =>
                    updateSettings({ mode: e.target.value as PlaybackSettings['mode'] })
                  }
                >
                  <option value="echo">Echo (hear a unit, then repeat it)</option>
                  <option value="shadow">Shadow (speak along, no gaps)</option>
                </select>
              </td>
            </tr>
            <tr>
              <td>
                <label htmlFor="unit">Pause after each</label>
              </td>
              <td>
                <select
                  id="unit"
                  value={settings.unit}
                  disabled={settings.mode === 'shadow'}
                  onChange={(e) =>
                    updateSettings({ unit: e.target.value as PlaybackSettings['unit'] })
                  }
                >
                  <option value="phrase">Phrase</option>
                  <option value="sentence">Sentence</option>
                  <option value="paragraph">Paragraph</option>
                </select>{' '}
                <span style={{ color: '#555' }}>Echo only — Shadow behaves as Sentence.</span>
              </td>
            </tr>
            {numberField('longestPhrase', 'Longest phrase', 5, 20, 1, 'words')}
            <tr>
              <td>
                <label htmlFor="gapType">Gap type</label>
              </td>
              <td>
                <select
                  id="gapType"
                  value={settings.gapType}
                  onChange={(e) =>
                    updateSettings({ gapType: e.target.value as PlaybackSettings['gapType'] })
                  }
                >
                  <option value="match">Match my line</option>
                  <option value="fixed">Fixed</option>
                </select>
              </td>
            </tr>
            {numberField('gapMultiplier', 'Gap multiplier', 0.5, 3, 0.1)}
            {numberField('shortestGap', 'Shortest gap', 0, 5, 0.1, 's')}
            {numberField('fixedGap', 'Fixed gap', 0.5, 30, 0.1, 's')}
            {numberField('paragraphPause', 'Paragraph pause', 0, 30, 0.1, 's')}
            {numberField('chapterPause', 'Chapter pause', 0, 60, 0.1, 's')}
            <tr>
              <td>
                <label htmlFor="sentencePlays">Play each sentence</label>
              </td>
              <td>
                <input
                  id="sentencePlays"
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  value={settings.sentencePlays}
                  disabled={settings.unit === 'paragraph'}
                  onChange={(e) => updateSettings({ sentencePlays: e.target.valueAsNumber })}
                />{' '}
                <span style={{ color: '#555' }}>
                  {settings.unit === 'paragraph'
                    ? 'Ignored while the pause unit is Paragraph.'
                    : 'times'}
                </span>
              </td>
            </tr>
            {numberField('paragraphPlays', 'Play each paragraph', 1, 10, 1, 'times')}
            {numberField('chapterPlays', 'Play each chapter', 1, 10, 1, 'times')}
            <tr>
              <td>
                <label htmlFor="voice">Voice</label>
              </td>
              <td>
                <select
                  id="voice"
                  value={settings.voiceId ?? ''}
                  onChange={(e) =>
                    updateSettings({ voiceId: e.target.value === '' ? undefined : e.target.value })
                  }
                >
                  <option value="">Default (best on-device voice)</option>
                  {voices.map((v) => (
                    <option key={v.voiceId} value={v.voiceId}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <div style={{ color: '#555' }}>
                  {voices.length === 0
                    ? 'No speech voices found yet — they may still be loading, or this browser has none.'
                    : voices.every((v) => !v.localService)
                      ? 'Only online voices are available. You will be asked before one is used.'
                      : 'On-device voices are preferred. Online voices are marked.'}
                </div>
              </td>
            </tr>
            {numberField('speed', 'Speed', 0.5, 2, 0.1)}
            {numberField('countdown', 'Countdown', 0, 10, 1, 's')}
          </tbody>
        </table>
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2>Controls (SPEC section 7)</h2>
        <p>
          <button onClick={run('Play', (e) => e.play())}>Play</button>{' '}
          <button onClick={run('Pause', (e) => e.pause())}>Pause</button>{' '}
          <button onClick={run('Resume', (e) => e.resume())}>Resume</button>{' '}
          <button onClick={run('Repeat', (e) => e.repeat())}>Repeat</button>{' '}
          <button onClick={run('Next', (e) => e.next())}>Next</button>{' '}
          <button onClick={run('Back', (e) => e.back())}>Back</button>{' '}
          <button onClick={run('Redo paragraph', (e) => e.redoParagraph())}>
            Redo paragraph
          </button>{' '}
          <button onClick={run('Redo chapter', (e) => e.redoChapter())}>Redo chapter</button>{' '}
          <button onClick={run('Stop', (e) => e.stop())}>Stop</button>
        </p>
        <p>
          Jump to sentence:{' '}
          <select
            value={jumpChapter}
            onChange={(e) => {
              setJumpChapter(Number(e.target.value));
              setJumpParagraph(0);
              setJumpSentence(0);
            }}
          >
            {chapters.map((ch, i) => (
              <option key={ch.id} value={i}>
                {i + 1}. {ch.title}
              </option>
            ))}
          </select>{' '}
          <select
            value={jumpParagraph}
            onChange={(e) => {
              setJumpParagraph(Number(e.target.value));
              setJumpSentence(0);
            }}
          >
            {(chapters[jumpChapter]?.paragraphs ?? []).map((p, i) => (
              <option key={p.id} value={i}>
                Paragraph {i + 1}
              </option>
            ))}
          </select>{' '}
          <select
            value={jumpSentence}
            onChange={(e) => setJumpSentence(Number(e.target.value))}
          >
            {(chapters[jumpChapter]?.paragraphs[jumpParagraph]?.sentences ?? []).map((s, i) => (
              <option key={s.id} value={i}>
                {i + 1}. {s.displayText.slice(0, 60)}
              </option>
            ))}
          </select>{' '}
          <button
            onClick={run('Jump to sentence', (e) =>
              e.jumpToSentence(jumpChapter, jumpParagraph, jumpSentence),
            )}
          >
            Jump
          </button>
        </p>
        <p>
          Jump to chapter:{' '}
          <select value={jumpChapter} onChange={(e) => setJumpChapter(Number(e.target.value))}>
            {chapters.map((ch, i) => (
              <option key={ch.id} value={i}>
                {i + 1}. {ch.title}
              </option>
            ))}
          </select>{' '}
          <button onClick={run('Jump to chapter', (e) => e.jumpToChapter(jumpChapter))}>
            Jump
          </button>
        </p>
      </section>

      <section>
        <h2>
          Event log{' '}
          <button onClick={() => setLog([])}>Clear</button>
        </h2>
        <div
          ref={logBoxRef}
          style={{
            fontFamily: 'monospace',
            fontSize: 12,
            lineHeight: 1.5,
            border: '1px solid #ccc',
            borderRadius: 4,
            padding: 8,
            maxHeight: 320,
            overflowY: 'auto',
            background: '#fafafa',
            whiteSpace: 'pre-wrap',
          }}
        >
          {log.length === 0 ? (
            '(no events yet)'
          ) : (
            log.map((entry, i) => (
              <div key={i}>
                [{entry.t}] {entry.msg}
              </div>
            ))
          )}
        </div>
      </section>
    </main>
  );
}