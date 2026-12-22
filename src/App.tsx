/**
 * App: the container. Owns the two screens, the playback engine, the browser
 * speaker, the countdown beeps and the keep-earbuds-awake tone.
 *
 * The engine itself is untouched (Prompt 2 rule: do not change engine
 * behaviour). Everything here is interface wiring around its public API.
 */
import { useEffect, useRef, useState } from 'react';
import { parseScript } from './parser';
import type { Chapter } from './parser';
import { DEFAULT_SETTINGS, PlaybackEngine } from './engine';
import type { Clock, EngineSnapshot, PlaybackSettings } from './engine';
import { createBrowserSpeaker } from './browserSpeaker';
import type { BrowserSpeaker, BrowserVoiceInfo } from './browserSpeaker';
import { createTonePlayer } from './tone';
import type { TonePlayer } from './tone';
import { clampSettings } from './clamp';
import { isButtonLike, isTextField, shortcutAction } from './keyboard';
import ScriptScreen from './ScriptScreen';
import PrompterScreen from './PrompterScreen';

/** The example script, also used by the /debug test page. */
export const EXAMPLE_SCRIPT = `# Intro
Hi there. Today I tested three tools, and one of them surprised me.

Let's start.

# Outro
Thanks for watching.`;

const CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id),
};

const ONLINE_VOICE_QUESTION =
  'Only online voices are available on this device.\n\n' +
  'An online voice sends your script text to the voice provider over the network.\n\n' +
  'Use an online voice?';

const PREVIEW_TEXT = 'This is how your script will sound.';
const NO_VOICES_TEXT =
  'No speech voices are available in this browser. Add or enable a voice in your device or browser speech settings, then reload this page.';
const NO_SPEECH_TEXT =
  'This browser cannot speak. Try Chrome, Edge or Safari, or check your browser speech settings.';
const EMPTY_SCRIPT_TEXT =
  'There is nothing to play. The script is empty or holds only [bracket] directions. Add some words, then press Start.';
const SPEECH_NOT_READY_TEXT =
  'Speech is not ready in this browser yet. Wait a moment, then press Start again.';

function errorText(e: unknown): string {
  if (e instanceof Error && e.message !== '') return e.message;
  if (typeof e === 'string' && e !== '') return e;
  return 'Speech could not be started.';
}

export default function App() {
  const [screen, setScreen] = useState<'script' | 'prompter'>('script');
  const [scriptText, setScriptText] = useState(EXAMPLE_SCRIPT);
  const [chapters, setChapters] = useState<Chapter[]>(() => parseScript(EXAMPLE_SCRIPT));
  const [settings, setSettings] = useState<PlaybackSettings>({ ...DEFAULT_SETTINGS });
  const [keepAwake, setKeepAwake] = useState(true);
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [hasSession, setHasSession] = useState(false);
  const [voices, setVoices] = useState<BrowserVoiceInfo[]>([]);
  const [voicesSettled, setVoicesSettled] = useState(false);
  const [voicePreviewError, setVoicePreviewError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);

  const speakerRef = useRef<BrowserSpeaker | null>(null);
  const engineRef = useRef<PlaybackEngine | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const toneRef = useRef<TonePlayer | null>(null);
  const previewRef = useRef<{ cancel(): void } | null>(null);
  const pausedSinceRef = useRef<number | null>(null);
  const lastBeepSecondRef = useRef<number | null>(null);
  const lastStateRef = useRef<EngineSnapshot['state'] | null>(null);

  const speechSupported =
    typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined';

  // --- browser speaker + voice list ---------------------------------------

  useEffect(() => {
    if (!speechSupported) return;
    const speaker = createBrowserSpeaker({
      synth: window.speechSynthesis,
      makeUtterance: (text) => new SpeechSynthesisUtterance(text),
      deviceLanguage: navigator.language || 'en',
      askUseOnlineVoice: () => window.confirm(ONLINE_VOICE_QUESTION),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (id) => window.clearTimeout(id),
    });
    speakerRef.current = speaker;
    const offVoices = speaker.onVoicesChanged(() => {
      setVoices(speaker.getVoices());
      setVoicesSettled(true);
    });
    setVoices(speaker.getVoices());
    // Some browsers load voices late and never fire the event; settle anyway.
    const settle = window.setTimeout(() => setVoicesSettled(true), 2500);
    return () => {
      offVoices();
      window.clearTimeout(settle);
      speaker.dispose();
      speakerRef.current = null;
    };
  }, [speechSupported]);

  // --- session lifecycle ----------------------------------------------------

  const disposeSession = (): void => {
    unsubscribeRef.current?.();
    unsubscribeRef.current = null;
    engineRef.current?.dispose();
    engineRef.current = null;
    pausedSinceRef.current = null;
    lastBeepSecondRef.current = null;
    lastStateRef.current = null;
    toneRef.current?.stopHum();
    setSnapshot(null);
    setHasSession(false);
  };

  const ensureTone = (): TonePlayer => {
    if (toneRef.current === null) toneRef.current = createTonePlayer();
    return toneRef.current;
  };

  const handleStart = (): void => {
    setStartError(null);
    setVoicePreviewError(null);
    previewRef.current?.cancel();
    previewRef.current = null;
    if (!speechSupported) {
      setStartError(NO_SPEECH_TEXT);
      return;
    }
    const parsed = parseScript(scriptText);
    if (!parsed.some((c) => c.hasSpeech)) {
      setStartError(EMPTY_SCRIPT_TEXT);
      return;
    }
    if (voicesSettled && voices.length === 0) {
      setStartError(NO_VOICES_TEXT);
      return;
    }
    const speaker = speakerRef.current;
    if (speaker === null) {
      setStartError(SPEECH_NOT_READY_TEXT);
      return;
    }
    disposeSession();
    const engine = new PlaybackEngine(parsed, speaker, CLOCK, settings);
    engineRef.current = engine;
    unsubscribeRef.current = engine.subscribe(setSnapshot);
    setChapters(parsed);
    setSnapshot(engine.getSnapshot());
    setHasSession(true);
    // Audio is only allowed after a user gesture; Start is one.
    ensureTone().resume();
    engine.play();
    setHelpOpen(false);
    setChaptersOpen(false);
    setAdjustOpen(false);
    setScreen('prompter');
  };

  const handleResume = (): void => {
    const engine = engineRef.current;
    if (engine === null) return;
    ensureTone().resume();
    engine.resume();
    setScreen('prompter');
  };

  const handleStop = (): void => {
    previewRef.current?.cancel();
    previewRef.current = null;
    engineRef.current?.stop();
    disposeSession();
    setHelpOpen(false);
    setChaptersOpen(false);
    setAdjustOpen(false);
    setScreen('script');
  };

  const updateSettings = (patch: Partial<PlaybackSettings>): void => {
    const clamped = clampSettings(patch);
    setSettings((prev) => ({ ...prev, ...clamped }));
    engineRef.current?.setSettings(clamped);
  };

  const previewVoice = (voiceId: string | undefined): void => {
    const speaker = speakerRef.current;
    if (speaker === null) return;
    previewRef.current?.cancel();
    setVoicePreviewError(null);
    previewRef.current = speaker.speak(
      PREVIEW_TEXT,
      { voiceId, speed: settings.speed },
      {
        onStart: () => undefined,
        onEnd: () => undefined,
        onError: (e) => setVoicePreviewError(errorText(e)),
      },
    );
  };

  const togglePause = (): void => {
    const engine = engineRef.current;
    if (engine === null) return;
    const state = engine.getSnapshot().state;
    if (
      state === 'countdown' ||
      state === 'speaking' ||
      state === 'gap' ||
      state === 'boundaryPause'
    ) {
      engine.pause();
    } else if (state === 'paused') {
      engine.resume();
    } else if (state === 'finished') {
      engine.play();
    } else if (state === 'error') {
      engine.resume();
    }
  };

  // --- keyboard shortcuts (prompter screen only) ----------------------------

  useEffect(() => {
    if (screen !== 'prompter') return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isTextField(event.target)) return;
      const action = shortcutAction(event.key);
      if (action === null) return;
      // A focused button activates with Space on its own; firing the shortcut
      // too would press it twice.
      if (event.key === ' ' && isButtonLike(event.target)) return;
      event.preventDefault();
      switch (action) {
        case 'pauseResume':
          togglePause();
          break;
        case 'back':
          engineRef.current?.back();
          break;
        case 'next':
          engineRef.current?.next();
          break;
        case 'repeat':
          engineRef.current?.repeat();
          break;
        case 'redoParagraph':
          engineRef.current?.redoParagraph();
          break;
        case 'redoChapter':
          engineRef.current?.redoChapter();
          break;
        case 'help':
          setHelpOpen((v) => !v);
          break;
        case 'escape': {
          if (helpOpen) {
            setHelpOpen(false);
            break;
          }
          if (chaptersOpen) {
            setChaptersOpen(false);
            break;
          }
          if (adjustOpen) {
            setAdjustOpen(false);
            break;
          }
          const engine = engineRef.current;
          if (engine !== null) {
            const state = engine.getSnapshot().state;
            if (
              state === 'countdown' ||
              state === 'speaking' ||
              state === 'gap' ||
              state === 'boundaryPause'
            ) {
              engine.pause();
            }
          }
          setScreen('script');
          break;
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [screen, helpOpen, chaptersOpen, adjustOpen]);

  // --- countdown / gap bar / earbud tone ------------------------------------
  // getSnapshot() recomputes remaining time from the phase deadline, so a
  // short tick keeps the countdown, the gap bar and the tone honest without
  // touching the engine.

  useEffect(() => {
    if (!hasSession) return;
    const fast = screen === 'prompter';
    const id = window.setInterval(() => {
      const engine = engineRef.current;
      if (engine !== null) setSnapshot(engine.getSnapshot());
    }, fast ? 100 : 1000);
    return () => window.clearInterval(id);
  }, [hasSession, screen]);

  useEffect(() => {
    const tone = toneRef.current;
    if (snapshot === null) {
      tone?.stopHum();
      lastStateRef.current = null;
      pausedSinceRef.current = null;
      return;
    }
    const state = snapshot.state;

    // Pause tracking for the one-minute earbud rule.
    if (state === 'paused') {
      if (lastStateRef.current !== 'paused') pausedSinceRef.current = Date.now();
    } else {
      pausedSinceRef.current = null;
    }
    lastStateRef.current = state;

    if (tone !== null) {
      const sessionOver = state === 'idle' || state === 'finished' || state === 'error';
      if (!keepAwake || sessionOver) {
        tone.stopHum();
      } else if (state === 'paused') {
        const pausedFor =
          pausedSinceRef.current === null ? 0 : Date.now() - pausedSinceRef.current;
        if (pausedFor > 60_000) tone.stopHum();
        // Under a minute the tone keeps playing: the session is still active.
      } else if (!tone.isHumOn()) {
        // Active again. Restart about a second before speech resumes; with a
        // countdown running there is several seconds of lead time.
        tone.startHum();
      }
    }

    // One soft beep per countdown second, on the prompter screen only.
    if (screen === 'prompter' && state === 'countdown' && snapshot.remainingMs !== null) {
      const second = Math.ceil(snapshot.remainingMs / 1000);
      if (lastBeepSecondRef.current !== second) {
        lastBeepSecondRef.current = second;
        if (second > 0) tone?.beep();
      }
    } else {
      lastBeepSecondRef.current = null;
    }
  }, [snapshot, screen, keepAwake]);

  // --- render ---------------------------------------------------------------

  if (screen === 'prompter' && snapshot !== null) {
    return (
      <PrompterScreen
        snapshot={snapshot}
        chapters={chapters}
        settings={settings}
        helpOpen={helpOpen}
        chaptersOpen={chaptersOpen}
        adjustOpen={adjustOpen}
        onToggleHelp={() => setHelpOpen((v) => !v)}
        onToggleChapters={() => setChaptersOpen((v) => !v)}
        onToggleAdjust={() => setAdjustOpen((v) => !v)}
        onBack={() => engineRef.current?.back()}
        onTogglePause={togglePause}
        onRepeat={() => engineRef.current?.repeat()}
        onNext={() => engineRef.current?.next()}
        onRedoParagraph={() => engineRef.current?.redoParagraph()}
        onRedoChapter={() => engineRef.current?.redoChapter()}
        onJumpSentence={(chapter, paragraph, sentence) => {
          engineRef.current?.jumpToSentence(chapter, paragraph, sentence);
          setChaptersOpen(false);
        }}
        onJumpChapter={(chapter) => {
          engineRef.current?.jumpToChapter(chapter);
          setChaptersOpen(false);
        }}
        onStop={handleStop}
        onSettingsChange={updateSettings}
      />
    );
  }

  const hasPausedSession = hasSession && snapshot !== null && snapshot.state === 'paused';
  return (
    <ScriptScreen
      scriptText={scriptText}
      onScriptTextChange={setScriptText}
      settings={settings}
      onSettingsChange={updateSettings}
      keepAwake={keepAwake}
      onKeepAwakeChange={setKeepAwake}
      voices={voices}
      voicesSettled={voicesSettled}
      speechSupported={speechSupported}
      onPreviewVoice={previewVoice}
      voicePreviewError={voicePreviewError}
      startError={startError}
      hasPausedSession={hasPausedSession}
      onStart={handleStart}
      onResume={handleResume}
    />
  );
}