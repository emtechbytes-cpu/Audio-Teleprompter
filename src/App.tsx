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
import { isBluetoothMic } from './browserListener';
import { WhisperListener } from './whisperListener';
import type { Transcriber, WhisperDeps, WhisperDevice } from './whisperListener';
import { createBrowserSpeaker } from './browserSpeaker';
import type { BrowserSpeaker, BrowserVoiceInfo } from './browserSpeaker';
import { createTonePlayer } from './tone';
import type { TonePlayer } from './tone';
import { clampSettings } from './clamp';
import { isButtonLike, isTextField, shortcutAction } from './keyboard';
import ScriptScreen from './ScriptScreen';
import type { MicSetupState } from './ScriptScreen';
import PrompterScreen from './PrompterScreen';

// --- Prompt 4 Part C: on-device recogniser loading --------------------------
// Transformers.js is imported on demand: the app bundle stays small, and the
// library — then the model, once per size — is only downloaded when the user
// first turns on "Check my words". The model runs inside this tab; audio
// never leaves the device and nothing is recorded or stored.
type TransformersModule = typeof import('@huggingface/transformers');
let transformersPromise: Promise<TransformersModule> | null = null;

function loadTransformers(): Promise<TransformersModule> {
  if (transformersPromise === null) {
    transformersPromise = import('@huggingface/transformers');
  }
  return transformersPromise;
}

/** The slice of the ASR pipeline this app uses: audio in, text out. */
type AsrCall = (audio: Float32Array, options: Record<string, unknown>) => Promise<unknown>;

/**
 * Load a Whisper model, preferring the GPU and falling back to the CPU when
 * WebGPU is unavailable. The model downloads once from the Hugging Face CDN
 * and is cached by the browser; after that it runs fully offline.
 */
async function loadWhisper(modelId: string, device: WhisperDevice): Promise<Transcriber> {
  const { pipeline } = await loadTransformers();
  let asr: AsrCall;
  try {
    asr = (await pipeline('automatic-speech-recognition', modelId, { device })) as unknown as AsrCall;
  } catch (e) {
    if (device === 'wasm') throw e;
    // WebGPU is unavailable or the model failed there: fall back to the CPU.
    asr = (await pipeline('automatic-speech-recognition', modelId, {
      device: 'wasm',
    })) as unknown as AsrCall;
  }
  return async (audio: Float32Array): Promise<{ text: string }> => {
    const out = await asr(audio, { language: 'en', task: 'transcribe' });
    const parts = Array.isArray(out) ? out : [out];
    const text = parts
      .map((part) => {
        if (part !== null && typeof part === 'object' && 'text' in part) {
          const value = (part as { text?: unknown }).text;
          return typeof value === 'string' ? value : '';
        }
        return '';
      })
      .join(' ')
      .trim();
    return { text };
  };
}

/** Resample microphone-rate samples to the 16 kHz Whisper expects. */
async function resampleTo16k(samples: Float32Array, fromRate: number): Promise<Float32Array> {
  if (fromRate === 16000) return samples;
  const length = Math.max(1, Math.ceil((samples.length * 16000) / fromRate));
  const ctx = new OfflineAudioContext(1, length, 16000);
  const buffer = ctx.createBuffer(1, samples.length, fromRate);
  buffer.getChannelData(0).set(samples);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();
  const rendered = await ctx.startRendering();
  return rendered.getChannelData(0);
}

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
  const listenerRef = useRef<WhisperListener | null>(null);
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

  // --- Prompt 4: the microphone (Follow my voice) -------------------------
  // Built lazily: constructing it touches nothing; only open() asks the
  // browser for permission, and that happens only when the user turns the
  // mode on (brief: ask for permission only when asked to).
  // Part C: the last recognition delay (speech end -> words) is kept for the
  // readout on the prompter screen, and the microphone's sample rate lets
  // bursts be resampled to the 16 kHz the model expects.
  const [lastLatency, setLastLatency] = useState<number | null>(null);
  const micSampleRateRef = useRef(48000);

  const getListener = (): WhisperListener => {
    if (listenerRef.current === null) {
      const deps: WhisperDeps = {
        getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
        openAnalyser: (stream) => {
          const ctx = new AudioContext();
          micSampleRateRef.current = ctx.sampleRate;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 2048;
          source.connect(analyser);
          return {
            analyser,
            dispose: () => {
              source.disconnect();
              void ctx.close();
            },
          };
        },
        scheduleFrame: (fn) => window.setInterval(fn, 50),
        cancelFrame: (id) => window.clearInterval(id),
        enumerateDevices: () => navigator.mediaDevices.enumerateDevices(),
        // Part C: the recogniser side — loaded on demand, see loadWhisper.
        loadTranscriber: (modelId, device) => loadWhisper(modelId, device),
        resample16k: (samples, fromRate) => resampleTo16k(samples, fromRate),
        sampleRate: () => micSampleRateRef.current,
        reportLatency: (ms) => setLastLatency(ms),
      };
      const fresh = new WhisperListener(deps);
      // Keep the recogniser in step with the setting; updateSettings() keeps
      // an existing listener in step afterwards.
      fresh.setWordsMode(settings.howItChecks === 'words');
      listenerRef.current = fresh;
    }
    return listenerRef.current;
  };

  const [micStatus, setMicStatus] = useState<MicSetupState['status']>('off');
  const [micMessage, setMicMessage] = useState<string | null>(null);
  const [micDevices, setMicDevices] = useState<MicSetupState['devices']>([]);
  const [micDeviceId, setMicDeviceId] = useState<string | null>(null);
  const [micCheckRunning, setMicCheckRunning] = useState(false);
  const [micCheckResult, setMicCheckResult] = useState<string | null>(null);

  const micFail = (e: unknown): void => {
    setMicStatus('refused');
    setMicMessage(e instanceof Error ? e.message : 'The microphone could not start.');
  };

  const handleMicEnable = async (): Promise<void> => {
    setMicStatus('asking');
    setMicMessage(null);
    try {
      await getListener().open(micDeviceId ?? undefined);
      const raw = await getListener().listDevices();
      setMicDevices(
        raw
          .filter((d) => d.kind === 'audioinput')
          .map((d) => ({
            deviceId: d.deviceId,
            label: d.label || 'Microphone',
            bluetooth: isBluetoothMic(d.label || ''),
          })),
      );
      setMicStatus('open');
    } catch (e) {
      micFail(e);
    }
  };

  const handleMicDeviceChange = async (deviceId: string): Promise<void> => {
    setMicDeviceId(deviceId);
    try {
      await getListener().open(deviceId);
      setMicStatus('open');
      setMicMessage(null);
    } catch (e) {
      micFail(e);
    }
  };

  const handleMicCheck = async (check: 'noise' | 'level' | 'echo'): Promise<void> => {
    const listener = getListener();
    setMicCheckRunning(true);
    setMicCheckResult(null);
    try {
      if (check === 'noise') {
        const avg = await listener.measureRoomNoise();
        setMicCheckResult(
          avg < 0.02
            ? 'The room is very quiet — good.'
            : avg > 0.25
              ? 'There is a lot of background noise. Move closer to the microphone, or quieten the fan or traffic.'
              : 'Room noise is moderate. Speak up a little if the app misses you.',
        );
      } else if (check === 'level') {
        const peak = await listener.measurePeak(4000);
        setMicCheckResult(
          peak < 0.08
            ? 'That was too quiet — the app may not hear you. Speak up, or move closer to the microphone.'
            : peak > 0.95
              ? 'That was very loud — fine, but watch for clipping.'
              : 'Good level — the app should hear you from where you stand.',
        );
      } else {
        // Echo check: play a short beep and see whether the microphone hears
        // the app's own voice. If it does, the user needs an earpiece.
        const noise = await listener.measureRoomNoise();
        ensureTone().beep();
        const peak = await listener.measurePeak(1200);
        setMicCheckResult(
          peak > noise * 3 + 0.05
            ? 'The microphone hears the app voice — use an earpiece so it does not hear itself.'
            : 'No echo — the microphone does not hear the app voice.',
        );
      }
    } catch {
      setMicCheckResult(
        'The check could not run. Close other apps using the microphone and try again.',
      );
    } finally {
      setMicCheckRunning(false);
    }
  };

  const micState: MicSetupState = {
    status: micStatus,
    message: micMessage,
    devices: micDevices,
    selectedDeviceId: micDeviceId,
    checkRunning: micCheckRunning,
    checkResult: micCheckResult,
  };

  /**
   * Offered when the microphone is lost or refused (brief: never switch
   * silently). Switch the gap type to a timed gap, close the mic and resume.
   */
  const handleUseTimedGap = (): void => {
    listenerRef.current?.close();
    setMicStatus('off');
    const clamped = clampSettings({ gapType: 'match' });
    setSettings((prev) => ({ ...prev, ...clamped }));
    engineRef.current?.setSettings(clamped);
    engineRef.current?.resume();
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
    // Prompt 4: the listener is passed whether or not the microphone is
    // open; an unopened one reports an error and the engine pauses and
    // offers a timed gap (it never switches silently).
    const engine = new PlaybackEngine(parsed, speaker, CLOCK, settings, getListener());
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
    // Prompt 4: an explicit Stop closes the microphone too — nothing keeps
    // listening after the session ends (privacy, brief).
    listenerRef.current?.close();
    setMicStatus('off');
    setHelpOpen(false);
    setChaptersOpen(false);
    setAdjustOpen(false);
    setScreen('script');
  };

  const updateSettings = (patch: Partial<PlaybackSettings>): void => {
    const clamped = clampSettings(patch);
    setSettings((prev) => ({ ...prev, ...clamped }));
    engineRef.current?.setSettings(clamped);
    if (clamped.howItChecks !== undefined) {
      // Part C: the recogniser may not exist yet; getListener() picks the
      // setting up when it is created.
      listenerRef.current?.setWordsMode(clamped.howItChecks === 'words');
    }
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
      // Prompt 4: while the engine is listening, Page Down means Accept.
      const listeningNow = engineRef.current?.getSnapshot().state === 'listening';
      const action = shortcutAction(event.key, listeningNow === true);
      if (action === null) return;
      // A focused button activates with Space or Enter on its own; firing
      // the shortcut too would press it twice.
      if ((event.key === ' ' || event.key === 'Enter') && isButtonLike(event.target)) return;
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
        case 'accept':
          engineRef.current?.accept();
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
              state === 'listening' ||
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
        onAccept={() => engineRef.current?.accept()}
        latencyMs={lastLatency}
        onUseTimedGap={handleUseTimedGap}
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
      mic={micState}
      onMicEnable={() => void handleMicEnable()}
      onMicDeviceChange={(id) => void handleMicDeviceChange(id)}
      onMicCheck={(check) => void handleMicCheck(check)}
    />
  );
}