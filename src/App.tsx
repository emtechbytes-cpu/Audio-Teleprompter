/**
 * App: the container. Owns the two screens, the playback engine, the browser
 * speaker, the countdown beeps and the keep-earbuds-awake tone.
 *
 * The engine itself is untouched (Prompt 2 rule: do not change engine
 * behaviour). Everything here is interface wiring around its public API.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseScript } from './parser';
import type { Chapter } from './parser';
import { DEFAULT_SETTINGS, PlaybackEngine } from './engine';
import type { Clock, EngineSnapshot, PlaybackSettings } from './engine';
import { isBluetoothMic } from './browserListener';
import { openMicCapture } from './micCapture';
import { WhisperListener } from './whisperListener';
import type { WhisperDeps } from './whisperListener';
import { createWhisper } from './whisperApi';
import { whisperChoice } from './whisperModel';
import { createTonePlayer } from './tone';
import type { TonePlayer } from './tone';
import { clampSettings } from './clamp';
import { isButtonLike, isTextField, shortcutAction } from './keyboard';
import ScriptScreen from './ScriptScreen';
import type { MicCheckResult, MicSetupState } from './MicPanel';
import SettingsSheet from './SettingsSheet';
import PrompterScreen from './PrompterScreen';
import { HelpScreen } from './HelpContent';
import AccountSheet, { AccountLine } from './AccountSheet';
import { useAccount } from './useAccount';
import { noteDeleted } from './scriptSync';
import LibraryPanel from './LibraryPanel';
import type { Preset } from './presets';
import type { StoredPosition, StoredScript } from './library';
import { LibraryStore, createBrowserKeyValueStore } from './libraryStore';
import { ScreenWakeLock } from './wakeLock';
import type { WakeLockApiLike } from './wakeLock';
import { shouldPauseOnHide } from './backgroundPause';
import { applyWaitingUpdate, registerPwa, shouldOfferUpdate } from './pwa';
import type { PwaRegistrationLike, PwaWorkerLike } from './pwa';
import { timerFramePump } from './framePump';
import { buildLines, lineIndexAt } from './lines';
import { WordTracker } from './wordTracker';
import { SessionStats } from './sessionStats';
import type { SessionSummary } from './sessionStats';
import { withVoiceCommands } from './voiceCommands';
import type { VoiceCommand } from './voiceCommands';
import { readPreferences, writePreferences } from './preferences';
import { textsToPrepare } from './prepare';
import { StudioError, isStudioVoice } from './studioApi';
import { createStudioSpeaker } from './studioSpeaker';
import type { SpeechProgress, StudioSpeaker } from './studioSpeaker';
import { resolveVoiceId } from './kokoroVoices';
import { useStudioVoice } from './useStudioVoice';
import PocketScreen from './PocketScreen';
import { buildPocketTrack } from './pocketTrack';
import PhoneSheet from './PhoneSheet';
import { PhoneInbox } from './phoneInbox';
import { readLink, sendToPhone } from './sendToPhone';
import { READY, isEmbedded, readHandoff, takeHandoff } from './handoff';
import { clipKey } from './clipStore';
import type { Clip } from './clipStore';
import { isAway, isPlainSafariTab } from './device';
import type { Preferences } from './preferences';
// Prompt 7: the optional take log. Off by default; nothing below runs while
// it is off, so existing behaviour is unchanged.
import { TakeLogPanel } from './TakeLogPanel';
import { createSyncBeep } from './syncBeep';
import type { AudioOutputDevice, SyncBeep } from './syncBeep';
import {
  TakeRecorder,
  effectiveUnitOf,
  readBeepDeviceId,
  readTakeLogEnabled,
  unitTextAt,
  writeBeepDeviceId,
  writeTakeLogEnabled,
} from './takeLog';
import type { TakeEntry, TakeMark, TakeOrigin, TinyStore } from './takeLog';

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

/** What a new user finds in the editor: something worth pressing Start on. */
export const EXAMPLE_SCRIPT = `# Intro
Hi there. This is your audio teleprompter.
I say a line in your ear, and you say it to the camera.

[look at the lens]
You never have to read a screen, so your eyes stay where they belong.

# Outro
Replace this with your own script, and press Start.`;

const CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id),
};

const PREVIEW_TEXT = 'This is how your script will sound.';
const NOT_PREPARED_TEXT = 'Some lines have no recording yet. Press Prepare voice first.';
const NOT_DOWNLOADED_TEXT = 'The voice is not on this device yet. Press Prepare voice to download it.';
const EMPTY_SCRIPT_TEXT =
  'There is nothing to play. The script is empty or holds only [bracket] directions. Add some words, then press Start.';
function errorText(e: unknown): string {
  if (e instanceof Error && e.message !== '') return e.message;
  if (typeof e === 'string' && e !== '') return e;
  return 'Speech could not be started.';
}

/** This page's address, for VoiceStudio's list of allowed pages. */
const PAGE_ORIGIN = typeof window === 'undefined' ? '' : window.location.origin;
/** On the phone: VoiceStudio is out of reach, but scripts can arrive. */
const AWAY = typeof window !== 'undefined' && isAway(window.location.hostname);
const SAFARI_TAB = isPlainSafariTab();
const HOME_SCREEN_APP =
  typeof navigator !== 'undefined' && (navigator as unknown as { standalone?: boolean }).standalone === true;
/** Shown inside another app's page, which hands over the script. */
const EMBEDDED = isEmbedded();
const TOUCH_DEVICE =
  typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;
const INBOX_EVERY_MS = 5000;
const NOTE_MS = 10_000;

/** Screens the container can show. 'help' is the in-app help page (Prompt 5). */
type ScreenName = 'script' | 'prompter' | 'help' | 'pocket';

/**
 * Adapters from the real service-worker objects to the small interfaces in
 * pwa.ts, so the update logic can be exercised by tests with fakes.
 */
function asWorkerLike(worker: ServiceWorker | null): PwaWorkerLike | null {
  if (worker === null) return null;
  return {
    get state(): string {
      return worker.state;
    },
    addEventListener(type, listener) {
      worker.addEventListener(type, () => listener());
    },
    postMessage(message) {
      worker.postMessage(message);
    },
  };
}

function asRegistrationLike(
  registration: ServiceWorkerRegistration,
): PwaRegistrationLike {
  return {
    get waiting(): PwaWorkerLike | null {
      return asWorkerLike(registration.waiting);
    },
    get installing(): PwaWorkerLike | null {
      return asWorkerLike(registration.installing);
    },
    addEventListener(type, listener) {
      registration.addEventListener(type, () => listener());
    },
  };
}

/**
 * Prompt 7: localStorage behind the take-log store shape. Every method is
 * guarded so a missing window (node tests) or blocked storage simply reads
 * as "off" and never throws at render time.
 */
function browserTinyStore(): TinyStore {
  return {
    getItem: (key: string): string | null => {
      try {
        if (typeof window === 'undefined') return null;
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key: string, value: string): void => {
      try {
        if (typeof window === 'undefined') return;
        window.localStorage.setItem(key, value);
      } catch {
        // Storage full or blocked: the preference just will not persist.
      }
    },
    removeItem: (key: string): void => {
      try {
        if (typeof window === 'undefined') return;
        window.localStorage.removeItem(key);
      } catch {
        // As above.
      }
    },
  };
}

export default function App() {
  const [screen, setScreen] = useState<ScreenName>('script');
  // Prompt 5: the script library. Created once per mount. createBrowserKeyValueStore
  // falls back to memory storage (and reports 'blocked') when localStorage is
  // unavailable, so this is safe even where window is missing (the tests).
  const [, setLibraryVersion] = useState(0);
  /** Set below, once there is an account to tell. */
  const libraryChangedRef = useRef((): void => undefined);
  const [library] = useState(() => {
    const { store: keyStore } = createBrowserKeyValueStore();
    const fresh = new LibraryStore({
      storage: keyStore,
      onChange: () => {
        setLibraryVersion((v) => v + 1);
        libraryChangedRef.current();
      },
      onDelete: (id) => noteDeleted(browserTinyStore(), id),
    });
    // load() is synchronous and never fires onChange, so it is safe here.
    fresh.load();
    const scripts = fresh.listScripts();
    const newest =
      scripts.length === 0
        ? null
        : scripts.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
    return { store: fresh, initial: newest };
  });
  const store = library.store;
  const [activeScriptId, setActiveScriptId] = useState<string | null>(
    library.initial?.id ?? null,
  );
  const [scriptText, setScriptText] = useState(library.initial?.text ?? EXAMPLE_SCRIPT);
  const [chapters, setChapters] = useState<Chapter[]>(() =>
    parseScript(library.initial?.text ?? EXAMPLE_SCRIPT),
  );
  const [settings, setSettings] = useState<PlaybackSettings>(() => ({
    ...(library.initial?.settings ?? DEFAULT_SETTINGS),
  }));
  const [preferences, setPreferences] = useState<Preferences>(() =>
    readPreferences(browserTinyStore()),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  // Bumped on every spoken word so the highlight does not wait for the tick.
  const [, setWordTick] = useState(0);
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [hasSession, setHasSession] = useState(false);
  const [voicePreviewError, setVoicePreviewError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  // Prompt 5 state: library panel, the continue offer, update banner, wake lock.
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [updateRegistration, setUpdateRegistration] =
    useState<PwaRegistrationLike | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [wakeLockUnsupported, setWakeLockUnsupported] = useState(false);

  // Prompt 7: take log. Off by default; a missing storage key means off, so
  // an existing install behaves exactly as before until it is turned on.
  const [takeLogEnabled, setTakeLogEnabled] = useState(() =>
    readTakeLogEnabled(browserTinyStore()),
  );
  const [beepDeviceId, setBeepDeviceId] = useState(() =>
    readBeepDeviceId(browserTinyStore()),
  );
  const [beepOutputs, setBeepOutputs] = useState<AudioOutputDevice[]>([]);
  const [beepRoutingAvailable, setBeepRoutingAvailable] = useState(true);
  const [flashing, setFlashing] = useState(false);
  const [flashClap, setFlashClap] = useState(false);
  const [clapHint, setClapHint] = useState(false);
  const [logEntries, setLogEntries] = useState<TakeEntry[] | null>(null);
  const [currentTakeMark, setCurrentTakeMark] = useState<TakeMark>('');

  const engineRef = useRef<PlaybackEngine | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const toneRef = useRef<TonePlayer | null>(null);
  const listenerRef = useRef<WhisperListener | null>(null);
  const previewRef = useRef<{ cancel(): void } | null>(null);
  const pausedSinceRef = useRef<number | null>(null);
  const lastBeepSecondRef = useRef<number | null>(null);
  const lastStateRef = useRef<EngineSnapshot['state'] | null>(null);
  const wakeLockRef = useRef<ScreenWakeLock | null>(null);
  const lastSavedPositionRef = useRef<StoredPosition | null>(null);
  // Prompt 7: take recorder and sync beep. Both stay null while the log is
  // off, so every consumer is a no-op and behaviour is unchanged.
  const recorderRef = useRef<TakeRecorder | null>(null);
  const beepRef = useRef<SyncBeep | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const trackerRef = useRef(new WordTracker());
  const statsRef = useRef<SessionStats | null>(null);
  /** True while practising a few lines: the script's saved place is left alone. */
  const practiceRef = useRef(false);
  const lastListenPhaseRef = useRef<string | null>(null);
  // Guards the async microphone reopen on Start from a double click.
  const micOpeningRef = useRef(false);

  const lines = useMemo(() => buildLines(chapters, settings), [chapters, settings]);

  // --- the voice: recorded lines ---------------------------------------------

  const voiceId = resolveVoiceId(settings.voiceId);
  const scriptTexts = useMemo(
    () => textsToPrepare(parseScript(scriptText), settings),
    [scriptText, settings],
  );
  const studio = useStudioVoice(voiceId, scriptTexts, () => listenerRef.current?.rest());
  const [hearNote, setHearNote] = useState<string | null>(null);
  const studioSpeakerRef = useRef<StudioSpeaker | null>(null);

  // --- the phone --------------------------------------------------------------

  const [canReachPhone, setCanReachPhone] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [phoneNote, setPhoneNote] = useState<{ text: string; problem: boolean } | null>(null);
  const inboxRef = useRef<PhoneInbox | null>(null);

  // Only the copy that runs on the user's own computer has a phone link.
  useEffect(() => {
    if (AWAY) return;
    let gone = false;
    void readLink().then((link) => {
      if (!gone) setCanReachPhone(link !== null);
    });
    return () => {
      gone = true;
    };
  }, []);

  // --- playing recordings --------------------------------------------------

  const trackProgress = useCallback((event: SpeechProgress): void => {
    const tracker = trackerRef.current;
    if (event.type === 'start') {
      tracker.start(event.text, Date.now(), event.durationMs);
    } else tracker.end();
    setWordTick((n) => n + 1);
  }, []);

  const getSpeaker = (): StudioSpeaker => {
    if (studioSpeakerRef.current === null) {
      studioSpeakerRef.current = createStudioSpeaker({
        load: (key) => studio.store.get(key),
        audio: new Audio(),
        makeUrl: (blob) => URL.createObjectURL(blob),
        freeUrl: (url) => URL.revokeObjectURL(url),
        onProgress: trackProgress,
      });
    }
    return studioSpeakerRef.current;
  };

  // --- session lifecycle ----------------------------------------------------

  const disposeSession = (): void => {
    unsubscribeRef.current?.();
    unsubscribeRef.current = null;
    engineRef.current?.dispose();
    engineRef.current = null;
    pausedSinceRef.current = null;
    lastBeepSecondRef.current = null;
    lastStateRef.current = null;
    practiceRef.current = false;
    toneRef.current?.stopHum();
    // Prompt 5: with the session gone the screen may sleep again.
    wakeLockRef.current?.release();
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
  // The microphone's sample rate lets bursts be resampled to the 16 kHz the
  // model expects.
  const micSampleRateRef = useRef(48000);

  const getListener = (): WhisperListener => {
    if (listenerRef.current === null) {
      const whisper = createWhisper(whisperChoice(TOUCH_DEVICE));
      const deps: WhisperDeps = {
        getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
        openAnalyser: async (stream) => {
          const opened = await openMicCapture(stream);
          micSampleRateRef.current = opened.sampleRate;
          return opened;
        },
        scheduleFrame: timerFramePump.scheduleFrame,
        cancelFrame: timerFramePump.cancelFrame,
        enumerateDevices: () => navigator.mediaDevices.enumerateDevices(),
        // Part C: the recogniser side — loaded on demand.
        loadTranscriber: () => whisper.load(),
        releaseTranscriber: () => whisper.release(),
        keepModel: !TOUCH_DEVICE,
        resample16k: (samples, fromRate) => resampleTo16k(samples, fromRate),
        sampleRate: () => micSampleRateRef.current,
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
  const [micCheckStep, setMicCheckStep] = useState<string | null>(null);
  const [micCheckResults, setMicCheckResults] = useState<MicCheckResult[]>([]);

  const micFail = (e: unknown): void => {
    setMicStatus('refused');
    setMicMessage(e instanceof Error ? e.message : 'The microphone could not start.');
  };

  const refreshMicDevices = async (listener: WhisperListener): Promise<void> => {
    const raw = await listener.listDevices();
    setMicDevices(
      raw
        .filter((d) => d.kind === 'audioinput')
        .map((d) => ({
          deviceId: d.deviceId,
          label: d.label || 'Microphone',
          bluetooth: isBluetoothMic(d.label || ''),
        })),
    );
  };

  /**
   * Make sure the Follow-my-voice microphone is open, reopening the same
   * device. This asks for permission when it was never granted (first use or
   * after a reload). Returns true only when the microphone is ready.
   */
  const ensureMicOpen = async (): Promise<boolean> => {
    const listener = getListener();
    if (listener.isOpen) {
      if (micStatus !== 'open') {
        setMicStatus('open');
        setMicMessage(null);
      }
      return true;
    }
    if (micOpeningRef.current) return false;
    micOpeningRef.current = true;
    setMicStatus('asking');
    setMicMessage(null);
    try {
      await listener.open(micDeviceId ?? undefined);
      await refreshMicDevices(listener);
      setMicStatus('open');
      setMicMessage(null);
      return true;
    } catch (e) {
      micFail(e);
      return false;
    } finally {
      micOpeningRef.current = false;
    }
  };

  /** Load the word checker, if this session needs it. */
  const warmUpListener = (): void => {
    if (settings.mode !== 'echo' || settings.gapType !== 'follow') return;
    // A script opened since the microphone was turned on has its own setting.
    getListener().setWordsMode(settings.howItChecks === 'words');
    getListener().warmUp();
  };

  const handleMicEnable = async (): Promise<void> => {
    await ensureMicOpen();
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

  /** One guided test: the room, then echo, then the user's own voice. */
  const handleMicCheck = async (): Promise<void> => {
    const listener = getListener();
    const results: MicCheckResult[] = [];
    const add = (ok: boolean, text: string): void => {
      results.push({ ok, text });
      setMicCheckResults([...results]);
    };
    setMicCheckResults([]);
    try {
      setMicCheckStep('Stay quiet for a second.');
      const noise = await listener.measureRoomNoise();
      if (noise > 0.25) add(false, 'The room is noisy. Move closer to the microphone, or turn off the fan.');
      else add(true, 'The room is quiet enough.');

      // If the microphone hears the app's own beep, it would hear the voice
      // too and mistake it for the user.
      setMicCheckStep('Listening for my own beep.');
      ensureTone().beep();
      const echo = await listener.measurePeak(1200);
      if (echo > noise * 3 + 0.05) add(false, 'The microphone hears the app. Use an earpiece.');
      else add(true, 'The microphone does not hear the app.');

      setMicCheckStep('Now say one line.');
      const peak = await listener.measurePeak(4000);
      if (peak < 0.08) add(false, 'You were too quiet. Speak up, or move closer to the microphone.');
      else add(true, 'It hears you well from there.');
    } catch {
      add(false, 'The test could not run. Close other apps using the microphone and try again.');
    } finally {
      setMicCheckStep(null);
    }
  };

  const micState: MicSetupState = {
    status: micStatus,
    message: micMessage,
    devices: micDevices,
    selectedDeviceId: micDeviceId,
    checkStep: micCheckStep,
    checkResults: micCheckResults,
    recogniserMegabytes: whisperChoice(TOUCH_DEVICE).megabytes,
  };

  /**
   * Offered when the microphone is lost or refused (brief: never switch
   * silently). Switch the gap type to a timed gap, close the mic and resume.
   */
  const handleUseTimedGap = (): void => {
    listenerRef.current?.close();
    setMicStatus('off');
    updateSettings({ gapType: 'match' });
    engineRef.current?.resume();
  };

  // --- Prompt 7: take log + sync beep ---------------------------------------

  /** The beep instance is created on demand; with the log off it never is. */
  const ensureBeep = (): SyncBeep => {
    let beep = beepRef.current;
    if (beep === null) {
      beep = createSyncBeep();
      beepRef.current = beep;
    }
    return beep;
  };

  const stopFlash = (): void => {
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
    setFlashing(false);
    setFlashClap(false);
  };

  /**
   * Starts the sync beep and full-screen flash. The beep prefers the chosen
   * output device so a camera can hear it; when the browser cannot switch
   * outputs (or no speaker has been picked, or routing fails) the beep plays
   * on the default output and the user is told to clap at the flash instead.
   */
  const startSyncBeep = (): void => {
    const beep = ensureBeep();
    // Must happen inside the user gesture that started the session.
    beep.resume();
    const canRoute = beep.canSwitchOutput();
    const want = beepDeviceId;
    const routed = canRoute && want !== '';
    setFlashClap(!routed);
    setFlashing(true);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null;
      setFlashing(false);
      setFlashClap(false);
    }, 420);

    if (routed) {
      void beep.playOn(want).then(
        (ok) => {
          if (ok) {
            setClapHint(false);
          } else {
            beep.play();
            setClapHint(true);
          }
        },
        () => {
          beep.play();
          setClapHint(true);
        },
      );
    } else {
      beep.play();
      setClapHint(!canRoute || want === '');
    }
  };

  /**
   * Starts a fresh take-log session and its sync beep/flash. Creating the
   * recorder here (rather than while the log is off) is what keeps the off
   * path free of any audio or state changes.
   */
  const startTakeLogSession = (): void => {
    if (!takeLogEnabled) return;
    let recorder = recorderRef.current;
    if (recorder === null) {
      recorder = new TakeRecorder(() => Date.now(), {
        onSessionStart: () => {
          setLogEntries(null);
          setCurrentTakeMark('');
        },
        onSessionEnd: (entries) => {
          setLogEntries(entries);
          setCurrentTakeMark('');
        },
      });
      recorderRef.current = recorder;
    }
    if (recorder.isActive()) return;
    recorder.startSession();
    startSyncBeep();
  };

  /** Throw away an unfinished log (script replaced or session started over). */
  const discardTakeLog = (): void => {
    if (!takeLogEnabled) return;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setCurrentTakeMark('');
    setLogEntries(null);
    setClapHint(false);
    stopFlash();
  };

  /**
   * Tags the recorder with the user action that is about to happen, so the
   * row the engine opens gets the right origin. The state checks mirror the
   * engine's own guards, so a note never goes stale beyond one no-op. With
   * the log off this is a no-op.
   */
  const noteAction = (origin: TakeOrigin): void => {
    if (!takeLogEnabled) return;
    const engine = engineRef.current;
    if (engine === null) return;
    const state = engine.getSnapshot().state;
    if (state === 'idle' || state === 'countdown') return;
    if (
      state === 'finished' &&
      (origin === 'repeat' ||
        origin === 'back' ||
        origin === 'redoParagraph' ||
        origin === 'redoChapter')
    ) {
      // Repeat, Back and Redo act from the last unit when finished: that is
      // a fresh run, so give it its own sync beep and log session.
      startTakeLogSession();
    }
    const recorder = recorderRef.current;
    if (recorder === null) return;
    // These controls only move the position while paused or in error, so
    // there is no new spoken unit to tag; Resume will note itself instead.
    if (origin === 'back' && (state === 'paused' || state === 'error')) return;
    if (
      origin === 'jump' &&
      (state === 'paused' || state === 'error' || state === 'finished')
    ) {
      return;
    }
    recorder.note(origin);
  };

  /**
   * Resume replays the current unit. If the log was turned on while the
   * session was paused there is no recorder yet, so start one here.
   */
  const prepareLogForResume = (): void => {
    if (!takeLogEnabled) return;
    const engine = engineRef.current;
    if (engine === null) return;
    const snap = engine.getSnapshot();
    if (snap.state !== 'paused' && snap.state !== 'error') return;
    const recorder = recorderRef.current;
    if (recorder === null || !recorder.isActive()) {
      startTakeLogSession();
      recorderRef.current?.note('resume');
      return;
    }
    // Paused during a countdown (the text is cleared then): resuming the
    // countdown does not re-speak the unit, so keep any pending Redo note.
    if (snap.currentText === '') return;
    if (recorder.hasCurrentEntry()) recorder.note('resume');
  };

  /** Accept only counts when the engine will actually act on it: listening,
   * and not already inside its heard-confirm window. */
  const noteAcceptedIfActing = (): void => {
    if (!takeLogEnabled) return;
    const engine = engineRef.current;
    if (engine === null) return;
    const snap = engine.getSnapshot();
    if (snap.state !== 'listening') return;
    const info = snap.listening ?? null;
    if (info !== null && info.phase === 'heard') return;
    recorderRef.current?.noteAccepted();
  };

  /** G/B: mark the unit being spoken (or just spoken) good or bad. */
  const markTake = (mark: Exclude<TakeMark, ''>): void => {
    if (!takeLogEnabled) return;
    const engine = engineRef.current;
    if (engine === null) return;
    const state = engine.getSnapshot().state;
    if (state === 'countdown' || state === 'idle') return;
    if (recorderRef.current?.mark(mark) === true) setCurrentTakeMark(mark);
  };

  /** Prompt 7: the take-log toggle. Turning it on also refreshes the list
   * of output devices the beep can be routed to (the effect below). */
  const handleTakeLogChange = (on: boolean): void => {
    setTakeLogEnabled(on);
    writeTakeLogEnabled(browserTinyStore(), on);
    if (on) return;
    discardTakeLog();
    setBeepOutputs([]);
    setBeepRoutingAvailable(true);
    beepRef.current?.dispose();
    beepRef.current = null;
  };

  const handleBeepDeviceChange = (deviceId: string): void => {
    setBeepDeviceId(deviceId);
    writeBeepDeviceId(browserTinyStore(), deviceId);
  };

  const updatePreferences = (patch: Partial<Preferences>): void => {
    const next = { ...preferences, ...patch };
    setPreferences(next);
    writePreferences(browserTinyStore(), next);
  };

  /** Start the script, from a place in it, or a short practice of some lines. */
  const handleStart = async (
    resumePosition?: StoredPosition | null,
    practiceLines?: string[],
  ): Promise<void> => {
    setStartError(null);
    setVoicePreviewError(null);
    previewRef.current?.cancel();
    previewRef.current = null;
    const parsed = parseScript(practiceLines?.join('\n\n') ?? scriptText);
    if (!parsed.some((c) => c.hasSpeech)) {
      setStartError(EMPTY_SCRIPT_TEXT);
      return;
    }
    if (studio.state.missing > 0) {
      setStartError(NOT_PREPARED_TEXT);
      return;
    }
    const speaker = getSpeaker();
    speaker.unlock();
    // Every line is recorded; leave the graphics card to the word checker.
    studio.release();
    // Prompt 4 fix: Stop closes the microphone so nothing keeps listening.
    // When starting in Follow my voice, reopen the same microphone (asking
    // for permission on first use or after a reload) and wait until it is
    // ready before the countdown begins. If it still cannot open, stay on
    // the script screen instead of starting a session that pauses at once.
    if (settings.mode === 'echo' && settings.gapType === 'follow') {
      // Unlock audio inside the Start gesture, before the awaited open.
      ensureTone().resume();
      if (takeLogEnabled) ensureBeep().resume();
      if (!(await ensureMicOpen())) return;
    }
    disposeSession();
    // Prompt 7: discard any unfinished log from a previous run silently, so
    // starting over does not pop the old log over the new session.
    discardTakeLog();
    // Prompt 4: the listener is passed whether or not the microphone is
    // open; an unopened one reports an error and the engine pauses and
    // offers a timed gap (it never switches silently).
    const listener = withVoiceCommands(getListener(), {
      enabled: () => latestRef.current.voiceCommands,
      onCommand: (command) => latestRef.current.onCommand(command),
    });
    warmUpListener();
    const engine = new PlaybackEngine(parsed, speaker, CLOCK, settings, listener);
    practiceRef.current = practiceLines !== undefined;
    statsRef.current = new SessionStats();
    setSummary(null);
    engineRef.current = engine;
    unsubscribeRef.current = engine.subscribe(setSnapshot);
    setChapters(parsed);
    setSnapshot(engine.getSnapshot());
    setHasSession(true);
    // Prompt 7: start recording when the take log is on. The recorder is a
    // passive snapshot observer — the engine itself is untouched — and the
    // sync beep + flash mark the start so the log lines up with video.
    if (takeLogEnabled) startTakeLogSession();
    // Audio is only allowed after a user gesture; Start is one.
    ensureTone().resume();
    // Prompt 5: "Continue" jumps to the saved position first. From idle a
    // jump arms pendingStart, and the play() below consumes it, so playback
    // starts exactly from there.
    if (resumePosition !== undefined && resumePosition !== null) {
      engine.jumpToSentence(
        resumePosition.chapter,
        resumePosition.paragraph,
        resumePosition.sentence,
      );
    }
    engine.play();
    setHelpOpen(false);
    setChaptersOpen(false);
    setAdjustOpen(false);
    setScreen('prompter');
    // Prompt 5: keep the screen awake for the session.
    void wakeLockRef.current?.acquire();
  };

  /**
   * Resume a paused/error session. In Follow my voice, first make sure the
   * microphone is open (again), so Resume never lands straight back in a
   * "microphone is not open" pause. Returns true when playback resumed.
   */
  const resumeFromPause = async (): Promise<boolean> => {
    const engine = engineRef.current;
    if (engine === null) return false;
    const state = engine.getSnapshot().state;
    if (state !== 'paused' && state !== 'error') return false;
    if (settings.mode === 'echo' && settings.gapType === 'follow') {
      ensureTone().resume();
      if (!(await ensureMicOpen())) return false;
    }
    // Stop/reload may have disposed the session while permission was opening.
    if (engineRef.current !== engine) return false;
    const after = engine.getSnapshot().state;
    if (after !== 'paused' && after !== 'error') return false;
    // A line may have been recorded during the pause.
    studio.release();
    warmUpListener();
    prepareLogForResume();
    engine.resume();
    return true;
  };

  const handleResume = async (): Promise<void> => {
    const engine = engineRef.current;
    if (engine === null) return;
    ensureTone().resume();
    if (await resumeFromPause()) setScreen('prompter');
  };

  /** Prompter microphone-error button: open the mic, then resume/retry. */
  const handleTurnOnMicAndResume = async (): Promise<void> => {
    await resumeFromPause();
  };

  const handleStop = (): void => {
    previewRef.current?.cancel();
    previewRef.current = null;
    // Prompt 5: write the final position and any edits before leaving.
    store.flush();
    // Prompt 7: a session ended by Stop still shows its log. With the log
    // off there is nothing to finish or flash to clear.
    if (takeLogEnabled) {
      recorderRef.current?.finish();
      recorderRef.current = null;
      setClapHint(false);
      stopFlash();
    }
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
    const engine = engineRef.current;
    // Prompt 7: a mode/unit/longest-phrase change restarts the current unit
    // while playback is active; record the reason before the engine does it.
    if (engine !== null && takeLogEnabled) {
      const current = engine.getSettings();
      const restarts =
        (clamped.mode !== undefined && clamped.mode !== current.mode) ||
        (clamped.unit !== undefined && clamped.unit !== current.unit) ||
        (clamped.longestPhrase !== undefined &&
          clamped.longestPhrase !== current.longestPhrase);
      const state = engine.getSnapshot().state;
      if (
        restarts &&
        (state === 'speaking' ||
          state === 'gap' ||
          state === 'listening' ||
          state === 'boundaryPause')
      ) {
        recorderRef.current?.note('settings');
      }
    }
    setSettings((prev) => ({ ...prev, ...clamped }));
    engine?.setSettings(clamped);
    // Prompt 5: each script remembers its own settings.
    if (activeScriptId !== null) {
      store.updateScript(activeScriptId, { settings: { ...settings, ...clamped } });
    }
    if (clamped.howItChecks !== undefined) {
      // Part C: the recogniser may not exist yet; getListener() picks the
      // setting up when it is created.
      listenerRef.current?.setWordsMode(clamped.howItChecks === 'words');
    }
  };

  // --- the account: the same scripts on every device ------------------------

  /** Another device or tab changed these scripts: show the open one as it is now. */
  const handleReplaced = (ids: string[]): void => {
    if (activeScriptId === null || !ids.includes(activeScriptId)) return;
    const script = store.getScript(activeScriptId);
    if (script === null) {
      handleActiveChanged();
      return;
    }
    setScriptText(script.text);
    setChapters(parseScript(script.text));
    setSettings({ ...script.settings });
  };

  const [accountMemory] = useState(browserTinyStore);
  const account = useAccount({
    library: store,
    memory: accountMemory,
    held: screen !== 'script' || hasSession,
    isExample: (script) => script.name === 'My first script' && script.text === EXAMPLE_SCRIPT,
    onReplaced: handleReplaced,
  });
  libraryChangedRef.current = account.changed;

  // --- Prompt 5: library handlers ---------------------------------------------

  /** Loads a script into the editor. */
  const loadScript = (script: StoredScript): void => {
    previewRef.current?.cancel();
    previewRef.current = null;
    disposeSession();
    discardTakeLog();
    setActiveScriptId(script.id);
    setScriptText(script.text);
    setChapters(parseScript(script.text));
    setSettings({ ...script.settings });
    lastSavedPositionRef.current = null;
    setLibraryOpen(false);
    setScreen('script');
  };

  const handleOpenScript = (id: string): void => {
    const script = store.getScript(id);
    if (script !== null) loadScript(script);
  };

  const handleNewScript = (): void => {
    loadScript(store.createScript('Untitled script'));
  };

  /** Pocket mode takes over the sound: nothing else may hold it. */
  const handlePocketMode = (): void => {
    previewRef.current?.cancel();
    previewRef.current = null;
    setStartError(null);
    disposeSession();
    discardTakeLog();
    studio.release();
    listenerRef.current?.close();
    setMicStatus('off');
    toneRef.current?.dispose();
    toneRef.current = null;
    beepRef.current?.dispose();
    beepRef.current = null;
    setScreen('pocket');
  };

  const makePocketTrack = async (): ReturnType<typeof buildPocketTrack> => {
    const parsed = parseScript(scriptText);
    const clips = new Map<string, Clip>();
    for (const text of textsToPrepare(parsed, settings)) {
      const clip = await studio.store.get(clipKey(voiceId, text));
      if (clip !== undefined) clips.set(text, clip);
    }
    return buildPocketTrack(
      parsed,
      settings,
      {
        speed: settings.speed,
        countdown: settings.countdown,
        cues: preferences.cues,
        hum: preferences.keepAwake,
      },
      {
        clipMs: (text) => clips.get(text)?.ms,
        clipAudio: async (text) => {
          const clip = clips.get(text);
          if (clip === undefined) throw new Error('A recording is missing. Send the script again.');
          return clip.blob.arrayBuffer();
        },
      },
    );
  };

  const handleSendToPhone = (): Promise<number> => {
    const script = activeScriptId === null ? null : store.getScript(activeScriptId);
    if (script === null) return Promise.reject(new Error('Save this script first.'));
    const { id, name, text } = script;
    return sendToPhone(
      { id, name, text, settings: { ...settings, voiceId } },
      scriptTexts,
      studio.state.voiceName,
      studio.store,
    );
  };

  /** Runs while the script screen is open on the phone. */
  const checkInbox = async (): Promise<void> => {
    inboxRef.current ??= new PhoneInbox({
      get: (path) => fetch(new URL(path, document.baseURI), { cache: 'no-store' }),
      clips: studio.store,
      library: store,
      memory: browserTinyStore(),
      now: () => Date.now(),
    });
    try {
      const arrival = await inboxRef.current.check();
      if (arrival === null) return;
      if (arrival.voice !== null) await studio.adopt(arrival.voice);
      setPhoneNote({ text: `“${arrival.script.name}” has arrived from your computer.`, problem: false });
      // Without this the phone may clear the recordings when it is short of room.
      void navigator.storage?.persist?.().catch(() => false);
      if (latestRef.current.onScriptScreen) loadScript(arrival.script);
    } catch (e) {
      setPhoneNote({ text: errorText(e), problem: true });
    }
  };

  /** The page around this app handed over a script. Never during a session. */
  const handleHandoff = (data: unknown): void => {
    const incoming = readHandoff(data);
    if (incoming === null || !latestRef.current.onScriptScreen) return;
    loadScript(takeHandoff(incoming, store, browserTinyStore()));
  };

  /** A dropped or picked text file becomes a new script; nothing is replaced. */
  const handleOpenFile = async (file: File): Promise<void> => {
    setStartError(null);
    if (file.size > 2_000_000) {
      setStartError('That file is too large to be a script. Use a plain text file under 2 MB.');
      return;
    }
    const text = await file.text().catch(() => null);
    if (text === null || text.includes('\u0000')) {
      setStartError('That file is not plain text. Save it as .txt, or copy and paste the script.');
      return;
    }
    const name = file.name.replace(/\.[^.]+$/, '') || 'Untitled script';
    loadScript(store.createScript(name, text));
  };

  /** The active script was deleted elsewhere; keep the editor pointing at something. */
  const handleActiveChanged = (): void => {
    if (activeScriptId === null) return;
    if (store.getScript(activeScriptId) !== null) return;
    const scripts = store.listScripts();
    const newest =
      scripts.length === 0 ? null : scripts.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
    if (newest === null) {
      const created = store.createScript('Untitled script');
      setActiveScriptId(created.id);
      setScriptText(created.text);
      setChapters(parseScript(created.text));
    } else {
      setActiveScriptId(newest.id);
      setScriptText(newest.text);
      setChapters(parseScript(newest.text));
      setSettings({ ...newest.settings });
    }
    lastSavedPositionRef.current = null;
  };

  const handleScriptTextChange = (text: string): void => {
    setScriptText(text);
    if (activeScriptId !== null) store.updateScript(activeScriptId, { text });
  };

  const handleApplyPreset = (preset: Preset): void => {
    // A setup saved with a browser voice, which no longer exists, keeps the
    // voice that is chosen now.
    const { voiceId: saved, ...rest } = preset.settings;
    updateSettings(saved !== undefined && resolveVoiceId(saved) === saved ? preset.settings : rest);
  };

  /** Returns an error message (e.g. a duplicate name), or null on success. */
  const handleSavePreset = (name: string): string | null => {
    const result = store.saveCustomPreset(name, settings);
    return result.error ?? null;
  };

  const handleDeletePreset = (id: string): void => {
    store.deleteCustomPreset(id);
  };

  const handleApplyUpdate = (): void => {
    const registration = updateRegistration;
    if (registration === null) return;
    setUpdateRegistration(null);
    applyWaitingUpdate(registration);
    // The waiting worker takes over; then reload onto the new version. The
    // banner never appears mid-session, so this reload cannot interrupt one.
    const reload = (): void => {
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', reload, { once: true });
    window.setTimeout(reload, 2000);
  };

  /** Speak something now, outside a session: a line, or a voice sample. */
  const hear = (pieces: string[], voiceId: string, redo = false): void => {
    previewRef.current?.cancel();
    setVoicePreviewError(null);
    setHearNote(null);
    const abort = new AbortController();
    let speaking: { cancel(): void } | null = null;
    previewRef.current = {
      cancel: () => {
        abort.abort();
        speaking?.cancel();
        setHearNote(null);
      },
    };
    const speakFrom = (index: number): void => {
      if (abort.signal.aborted || index >= pieces.length) return;
      speaking = getSpeaker().speak(
        pieces[index],
        { voiceId, speed: settings.speed },
        {
          onStart: () => undefined,
          onEnd: () => speakFrom(index + 1),
          onError: (e) => setVoicePreviewError(errorText(e)),
        },
      );
    };
    getSpeaker().unlock();
    // The phone cannot reach VoiceStudio: it plays what it was sent.
    if (AWAY && isStudioVoice(voiceId)) {
      speakFrom(0);
      return;
    }
    // A recorded line plays at once; the note only shows when one is made.
    const slow = window.setTimeout(() => {
      if (!abort.signal.aborted) {
        setHearNote('Recording this. The first one takes longer while the voice loads.');
      }
    }, 300);
    studio
      .ensure(pieces, voiceId, redo, abort.signal)
      .then(
        () => speakFrom(0),
        (error: unknown) => {
          if (abort.signal.aborted) return;
          setVoicePreviewError(
            error instanceof StudioError && error.problem === 'closed'
              ? 'VoiceStudio is not open. Open it, wait until it is ready, then try again.'
              : errorText(error),
          );
        },
      )
      .finally(() => {
        window.clearTimeout(slow);
        if (!abort.signal.aborted) setHearNote(null);
      });
  };

  const handleChooseVoice = (chosen: string): void => {
    updateSettings({ voiceId: chosen });
    // A sample must not start a large download, and the phone has no recording
    // of the sample sentence in a VoiceStudio voice.
    if (isStudioVoice(chosen) ? AWAY : studio.state.toDownload !== null) return;
    hear([PREVIEW_TEXT], chosen);
  };

  const handleHearLine = (pieces: string[]): void => {
    if (studio.state.toDownload !== null) {
      setStartError(NOT_DOWNLOADED_TEXT);
      return;
    }
    setStartError(null);
    hear(pieces, voiceId);
  };

  // --- Prompt 7: control handlers (used by both keys and buttons) ----------

  const handleBack = (): void => {
    noteAction('back');
    engineRef.current?.back();
  };

  const handleRepeat = (): void => {
    noteAction('repeat');
    statsRef.current?.noteRepeat();
    engineRef.current?.repeat();
  };

  const handleRedoParagraph = (): void => {
    noteAction('redoParagraph');
    engineRef.current?.redoParagraph();
  };

  const handleRedoChapter = (): void => {
    noteAction('redoChapter');
    engineRef.current?.redoChapter();
  };

  const handleJumpSentence = (chapter: number, paragraph: number, sentence: number): void => {
    noteAction('jump');
    engineRef.current?.jumpToSentence(chapter, paragraph, sentence);
    setChaptersOpen(false);
  };

  const handleJumpChapter = (chapter: number): void => {
    noteAction('jump');
    engineRef.current?.jumpToChapter(chapter);
    setChaptersOpen(false);
  };

  const handleAccept = (): void => {
    noteAcceptedIfActing();
    engineRef.current?.accept();
  };

  const togglePause = (): void => {
    const engine = engineRef.current;
    if (engine === null) return;
    const state = engine.getSnapshot().state;
    if (
      state === 'countdown' ||
      state === 'speaking' ||
      state === 'gap' ||
      state === 'listening' ||
      state === 'boundaryPause'
    ) {
      engine.pause();
    } else if (state === 'paused') {
      void resumeFromPause();
    } else if (state === 'finished') {
      // Play again is a fresh run: log it from its own sync beep.
      if (takeLogEnabled) startTakeLogSession();
      statsRef.current = new SessionStats();
      setSummary(null);
      void wakeLockRef.current?.acquire();
      engine.play();
    } else if (state === 'error') {
      void resumeFromPause();
    }
  };

  // --- keyboard shortcuts (prompter screen only) ----------------------------

  const handleSpokenCommand = (command: VoiceCommand): void => {
    if (command === 'repeat') handleRepeat();
    else if (command === 'back') handleBack();
    else if (command === 'next') engineRef.current?.next();
    else engineRef.current?.pause();
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (isTextField(event.target)) return;
    // Prompt 7: the take-log panel is modal; playback shortcuts wait until
    // it is closed (Escape closes it).
    if (logEntries !== null) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setLogEntries(null);
      }
      return;
    }
    // Prompt 4: while the engine is listening, Page Down means Accept.
    const listeningNow = engineRef.current?.getSnapshot().state === 'listening';
    const action = shortcutAction(event.key, listeningNow === true);
    if (action === null) return;
    // Prompt 7: G/B only exist while the take log is on; with it off they
    // behave exactly as before (no shortcut at all).
    if ((action === 'markGood' || action === 'markBad') && !takeLogEnabled) return;
    // A focused button activates with Space or Enter on its own; firing
    // the shortcut too would press it twice.
    if ((event.key === ' ' || event.key === 'Enter') && isButtonLike(event.target)) return;
    event.preventDefault();
    switch (action) {
      case 'pauseResume':
        togglePause();
        break;
      case 'back':
        handleBack();
        break;
      case 'next':
        engineRef.current?.next();
        break;
      case 'accept':
        handleAccept();
        break;
      case 'repeat':
        handleRepeat();
        break;
      case 'redoParagraph':
        handleRedoParagraph();
        break;
      case 'redoChapter':
        handleRedoChapter();
        break;
      case 'markGood':
        markTake('good');
        break;
      case 'markBad':
        markTake('bad');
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

  // Long-lived callbacks (key listener, spoken commands) go through this ref,
  // so they always act with the current settings and never a stale copy.
  const latestRef = useRef({
    onKeyDown: handleKeyDown,
    onCommand: handleSpokenCommand,
    voiceCommands: preferences.voiceCommands,
    onScriptScreen: screen === 'script' && !hasSession,
    checkInbox,
    onHandoff: handleHandoff,
  });
  latestRef.current = {
    onKeyDown: handleKeyDown,
    onCommand: handleSpokenCommand,
    voiceCommands: preferences.voiceCommands,
    onScriptScreen: screen === 'script' && !hasSession,
    checkInbox,
    onHandoff: handleHandoff,
  };

  // Listen first, then say so: the script is sent once, as the answer.
  useEffect(() => {
    if (!EMBEDDED) return;
    const onMessage = (event: MessageEvent): void => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      latestRef.current.onHandoff(event.data);
    };
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ type: READY }, window.location.origin);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // On the phone, look for scripts from the computer, but never during a
  // session and only while the app is being looked at.
  // Not in a Safari tab: the script would land in Safari's storage, where the
  // Home Screen app cannot see it, and the computer would call it delivered.
  const watchInbox =
    AWAY && !EMBEDDED && !SAFARI_TAB && !import.meta.env.DEV && screen === 'script' && !hasSession;
  useEffect(() => {
    if (!watchInbox) return;
    const look = (): void => {
      if (document.visibilityState === 'visible') void latestRef.current.checkInbox();
    };
    look();
    const id = window.setInterval(look, INBOX_EVERY_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', look);
    };
  }, [watchInbox]);

  useEffect(() => {
    if (phoneNote === null) return;
    const id = window.setTimeout(() => setPhoneNote(null), NOTE_MS);
    return () => window.clearTimeout(id);
  }, [phoneNote]);

  useEffect(() => {
    if (screen !== 'prompter') return;
    const onKeyDown = (event: KeyboardEvent): void => latestRef.current.onKeyDown(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [screen]);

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

  // Prompt 7: feed every published snapshot to the take recorder. The
  // recorder ignores snapshots that do not change the row; with the log off
  // recorderRef is null and this does nothing.
  useEffect(() => {
    const recorder = recorderRef.current;
    if (recorder === null || snapshot === null) return;
    const unit = effectiveUnitOf(settings);
    recorder.observe(snapshot, unit, (position) =>
      unitTextAt(chapters, settings, position, unit),
    );
    setCurrentTakeMark(recorder.getCurrentMark());
  }, [snapshot, settings, chapters]);

  // Prompt 7: when the take log is on, find the audio outputs the sync beep
  // can be routed to. With it off this effect does nothing.
  useEffect(() => {
    if (!takeLogEnabled) return;
    const beep = ensureBeep();
    setBeepRoutingAvailable(beep.canSwitchOutput());
    let cancelled = false;
    void beep.listOutputs().then(
      (outs) => {
        if (!cancelled) setBeepOutputs(outs);
      },
      () => {
        if (!cancelled) setBeepOutputs([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [takeLogEnabled]);

  // Prompt 7: release the beep's audio context and any open recorder when
  // the app unmounts. With the log off both refs are null.
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
      recorderRef.current?.cancel();
      recorderRef.current = null;
      beepRef.current?.dispose();
      beepRef.current = null;
    };
  }, []);

  useEffect(() => {
    const tone = toneRef.current;
    if (snapshot === null) {
      tone?.stopHum();
      lastStateRef.current = null;
      pausedSinceRef.current = null;
      return;
    }
    const state = snapshot.state;
    const previousState = lastStateRef.current;

    // Session statistics for the wrap-up.
    const stats = statsRef.current;
    if (stats !== null) {
      const index = lineIndexAt(lines, snapshot.position, settings);
      stats.observe(snapshot, index, lines[index], Date.now());
      if (state === 'finished' && previousState !== 'finished') setSummary(stats.summary());
    }

    // Sound cues, for someone looking at the lens. No cue is ever played
    // while the microphone is listening: on speakers it could be taken for
    // the user's voice and move the script on.
    const listenPhase = snapshot.listening?.phase ?? null;
    if (preferences.cues && screen === 'prompter' && previousState !== null) {
      if (state === 'gap' && previousState !== 'gap') tone?.cue('turn');
      if (listenPhase === 'heard' && lastListenPhaseRef.current !== 'heard') tone?.cue('heard');
      if (state === 'finished' && previousState !== 'finished') tone?.cue('done');
    }
    lastListenPhaseRef.current = listenPhase;

    // Pause tracking for the one-minute earbud rule.
    if (state === 'paused') {
      if (lastStateRef.current !== 'paused') pausedSinceRef.current = Date.now();
    } else {
      pausedSinceRef.current = null;
    }
    lastStateRef.current = state;

    // Prompt 5: the session is over once the script has finished; let the
    // screen sleep again.
    if (state === 'finished') {
      wakeLockRef.current?.release();
      listenerRef.current?.rest();
    }

    // Prompt 5: remember where playback stopped so opening this script
    // later can offer "Continue". The store debounces the actual write.
    if (activeScriptId !== null && !practiceRef.current) {
      if (state === 'finished') {
        if (lastSavedPositionRef.current !== null) {
          lastSavedPositionRef.current = null;
          store.updateScript(activeScriptId, { lastPosition: null });
        }
      } else if (snapshot.position !== null) {
        const { chapter, paragraph, sentence } = snapshot.position;
        const previous = lastSavedPositionRef.current;
        if (
          previous === null ||
          previous.chapter !== chapter ||
          previous.paragraph !== paragraph ||
          previous.sentence !== sentence
        ) {
          lastSavedPositionRef.current = { chapter, paragraph, sentence };
          store.updateScript(activeScriptId, {
            lastPosition: { chapter, paragraph, sentence },
          });
        }
      }
    }

    if (tone !== null) {
      const sessionOver = state === 'idle' || state === 'finished' || state === 'error';
      if (!preferences.keepAwake || sessionOver) {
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
  }, [snapshot, screen, preferences, activeScriptId, store, lines, settings]);

  // --- Prompt 5: phone behaviour ---------------------------------------------

  // Screen wake lock: created once, re-requested whenever the page becomes
  // visible again, released when the session ends (disposeSession and the
  // finished-state branch of the snapshot effect above).
  useEffect(() => {
    const api = (navigator as unknown as { wakeLock?: WakeLockApiLike }).wakeLock ?? null;
    const lock = new ScreenWakeLock({
      api,
      onStateChange: (state) => {
        if (state === 'unsupported') setWakeLockUnsupported(true);
      },
    });
    wakeLockRef.current = lock;
    setWakeLockUnsupported(lock.isUnsupported());
    return () => {
      wakeLockRef.current = null;
      void lock.release();
    };
  }, []);

  // Saving and clean pause when the page goes into the background.
  useEffect(() => {
    const handleVisibility = (): void => {
      const lock = wakeLockRef.current;
      if (document.visibilityState === 'hidden') {
        store.flush();
        const engine = engineRef.current;
        if (engine !== null && shouldPauseOnHide(engine.getSnapshot().state)) {
          engine.pause();
        }
        lock?.handleHidden();
      } else {
        // Back in the foreground: the browser may have dropped the wake lock
        // while hidden. Ask for it again; the session stays paused until the
        // user presses Resume.
        void lock?.handleVisible();
      }
    };
    const handlePageHide = (): void => {
      store.flush();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [store]);

  // Service worker: register for offline use and for update offers. The
  // banner only appears between sessions; updating never reloads mid-session.
  useEffect(() => {
    // The page around this app always serves the newest copy.
    if (EMBEDDED || !('serviceWorker' in navigator)) return;
    if (import.meta.env.DEV) {
      // The worker serves cached files first, which would show old code
      // during development. Remove one left behind by an earlier version.
      void navigator.serviceWorker.getRegistrations().then((registrations) => {
        for (const registration of registrations) {
          if (registration.active?.scriptURL.endsWith('/sw.js')) void registration.unregister();
        }
      });
      void caches.keys().then((keys) => {
        for (const key of keys) {
          if (key.startsWith('audio-teleprompter-shell')) void caches.delete(key);
        }
      });
      return;
    }
    void registerPwa(
      (url) => navigator.serviceWorker.register(url).then(asRegistrationLike),
      (registration) => {
        // A waiting worker only means "update available" when something
        // already controls the page. On a first visit the new worker
        // briefly reports an 'installed' state before activating itself —
        // that is not an update, and the banner must not appear.
        if (navigator.serviceWorker.controller) setUpdateRegistration(registration);
      },
    );
  }, []);

  // First run: seed the library with the example script so the app is never
  // empty and there is something to play immediately.
  useEffect(() => {
    if (EMBEDDED || store.listScripts().length > 0) return;
    const script = store.createScript('My first script', EXAMPLE_SCRIPT);
    setActiveScriptId(script.id);
    setScriptText(script.text);
    setChapters(parseScript(script.text));
  }, [store]);

  // --- render ---------------------------------------------------------------

  const activeScript = activeScriptId === null ? null : store.getScript(activeScriptId);
  const accountLine = (
    <AccountLine
      account={account.state}
      onOpen={() => {
        setLibraryOpen(false);
        setAccountOpen(true);
      }}
    />
  );
  const customPresets = store
    .snapshot()
    .presets.map((preset) => ({ ...preset, builtIn: false }));
  const saveProblem = store.getSaveProblem();
  const storageProblemMessage =
    saveProblem === null
      ? null
      : saveProblem === 'full'
        ? 'Device storage is full, so changes are not being saved.'
        : 'This browser is blocking storage, so scripts cannot be saved between visits.';

  const showUpdateBanner = shouldOfferUpdate(updateRegistration !== null, hasSession);

  // Prompt 7: the sync flash and the post-session log panel sit above either
  // screen. Both are absent (null) while the take log is off.
  const flashOverlay = flashing ? (
    <div
      className={`sync-flash${flashClap ? ' sync-flash-clap' : ''}`}
      role="status"
      aria-live="assertive"
    >
      {flashClap && <span>CLAP!</span>}
    </div>
  ) : null;
  const takeLogPanel =
    logEntries === null ? null : (
      <TakeLogPanel entries={logEntries} onClose={() => setLogEntries(null)} />
    );

  if (screen === 'help') {
    return <HelpScreen onBack={() => setScreen('script')} />;
  }

  if (screen === 'pocket') {
    return (
      <PocketScreen
        scriptName={activeScript?.name ?? 'My script'}
        lastPosition={activeScript?.lastPosition ?? null}
        makeTrack={makePocketTrack}
        onPlace={(lastPosition) => {
          if (activeScriptId !== null) store.updateScript(activeScriptId, { lastPosition });
        }}
        onClose={() => {
          store.flush();
          setScreen('script');
        }}
      />
    );
  }

  if (screen === 'prompter' && snapshot !== null) {
    return (
      <>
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
          onBack={handleBack}
          onTogglePause={togglePause}
          onRepeat={handleRepeat}
          onNext={() => engineRef.current?.next()}
          onRedoParagraph={handleRedoParagraph}
          onRedoChapter={handleRedoChapter}
          onJumpSentence={handleJumpSentence}
          onJumpChapter={handleJumpChapter}
          onStop={handleStop}
          onSettingsChange={updateSettings}
          onAccept={handleAccept}
          onUseTimedGap={handleUseTimedGap}
          onTurnOnMicAndResume={() => void handleTurnOnMicAndResume()}
          micError={micStatus === 'refused' ? micMessage : null}
          takeLogEnabled={takeLogEnabled}
          currentMark={currentTakeMark}
          onMarkGood={() => markTake('good')}
          onMarkBad={() => markTake('bad')}
          clapHint={takeLogEnabled && clapHint}
          spokenWord={trackerRef.current.current(Date.now())}
          getSignal={() => {
            const live = engineRef.current?.getSnapshot();
            return live?.state === 'listening'
              ? (live.listening?.level ?? 0)
              : trackerRef.current.energy(Date.now());
          }}
          summary={summary}
          onPractise={(practiceLines) => void handleStart(null, practiceLines)}
          voiceCommandsOn={
            preferences.voiceCommands &&
            settings.mode === 'echo' &&
            settings.gapType === 'follow' &&
            settings.howItChecks === 'words'
          }
        />
        {flashOverlay}
        {takeLogPanel}
      </>
    );
  }

  const hasPausedSession = hasSession && snapshot !== null && snapshot.state === 'paused';
  return (
    <>
      {showUpdateBanner && !updateDismissed && (
        <div className="update-banner" role="status">
          <span>A new version is ready.</span>
          <button type="button" className="btn btn-solid" onClick={handleApplyUpdate}>
            Update now
          </button>
          <button type="button" className="link-btn" onClick={() => setUpdateDismissed(true)}>
            Later
          </button>
        </div>
      )}
      <ScriptScreen
        scripts={store.listScripts()}
        activeScriptId={activeScriptId}
        onOpenScript={handleOpenScript}
        loggedIn={account.state.login === 'in'}
        onOpenAccount={() => setAccountOpen(true)}
        accountLine={accountLine}
        scriptName={activeScript?.name ?? 'My first script'}
        onRename={(name) => {
          if (activeScriptId !== null) store.renameScript(activeScriptId, name);
        }}
        scriptText={scriptText}
        onScriptTextChange={handleScriptTextChange}
        settings={settings}
        onSettingsChange={updateSettings}
        startError={startError ?? (settingsOpen ? null : voicePreviewError)}
        storageProblemMessage={storageProblemMessage}
        hasPausedSession={hasPausedSession}
        lastPosition={activeScript?.lastPosition ?? null}
        onStart={(from) => void handleStart(from)}
        onResume={() => void handleResume()}
        onHearLine={handleHearLine}
        studio={studio.state}
        origin={PAGE_ORIGIN}
        onPrepare={() => {
          setStartError(null);
          void studio.prepare();
        }}
        onCancelPrepare={studio.cancel}
        away={AWAY}
        onSendToPhone={canReachPhone ? () => setPhoneOpen(true) : undefined}
        onPocketMode={TOUCH_DEVICE && !canReachPhone ? handlePocketMode : undefined}
        phoneNote={phoneNote}
        safariTab={AWAY && SAFARI_TAB}
        onRecordLineAgain={(pieces) => hear(pieces, voiceId, true)}
        hearNote={hearNote}
        onOpenFile={(file) => void handleOpenFile(file)}
        onNewScript={handleNewScript}
        onOpenLibrary={() => setLibraryOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenHelp={() => setScreen('help')}
        mic={micState}
        onMicEnable={() => void handleMicEnable()}
        onMicDeviceChange={(id) => void handleMicDeviceChange(id)}
        onMicCheck={() => void handleMicCheck()}
      />
      {settingsOpen && (
        <SettingsSheet
          settings={settings}
          onSettingsChange={updateSettings}
          preferences={preferences}
          onPreferencesChange={updatePreferences}
          voiceId={voiceId}
          voiceNote={hearNote}
          onDeleteRecordings={() => void studio.deleteAll()}
          onChooseVoice={handleChooseVoice}
          voicePreviewError={voicePreviewError}
          studioVoices={{
            studio: studio.state,
            origin: PAGE_ORIGIN,
            away: AWAY,
            onConnect: () => void studio.connect(),
            onChoose: handleChooseVoice,
            onRecordAgain: () => void studio.prepare(true),
          }}
          customPresets={customPresets}
          onApplyPreset={handleApplyPreset}
          onSavePreset={handleSavePreset}
          onDeletePreset={handleDeletePreset}
          takeLogEnabled={takeLogEnabled}
          onTakeLogChange={handleTakeLogChange}
          beepOutputs={beepOutputs}
          beepDeviceId={beepDeviceId}
          onBeepDeviceChange={handleBeepDeviceChange}
          beepRoutingAvailable={beepRoutingAvailable}
          wakeLockUnsupported={wakeLockUnsupported}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {phoneOpen && activeScriptId !== null && (
        <PhoneSheet
          scriptId={activeScriptId}
          scriptName={activeScript?.name ?? 'My script'}
          send={handleSendToPhone}
          onClose={() => setPhoneOpen(false)}
        />
      )}
      {libraryOpen && (
        <LibraryPanel
          store={store}
          activeScriptId={activeScriptId}
          onOpen={handleOpenScript}
          onActiveChanged={handleActiveChanged}
          onClose={() => setLibraryOpen(false)}
          accountLine={accountLine}
        />
      )}
      {accountOpen && (
        <AccountSheet
          account={account.state}
          actions={account.actions}
          // An app on the iPhone's Home Screen cannot get an answer from a pop-up.
          google={!HOME_SCREEN_APP}
          onClose={() => setAccountOpen(false)}
        />
      )}
      {flashOverlay}
      {takeLogPanel}
    </>
  );
}