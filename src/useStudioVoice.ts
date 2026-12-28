/**
 * The voices as seen by the screens: which one is chosen, which lines are
 * recorded in it, and the recording job itself. Kokoro voices are made in this
 * browser; VoiceStudio voices come from that program, when it is open.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipStore } from './clipStore';
import { clipKey, createClipStore } from './clipStore';
import type { Kokoro } from './kokoroApi';
import { createKokoro } from './kokoroApi';
import { KOKORO_VOICES, isKokoroVoice } from './kokoroVoices';
import { prepareLine, prepareLines } from './prepare';
import type { PrepareDeps } from './prepare';
import type { StudioProblem, StudioVoice } from './studioApi';
import { StudioError, isStudioVoice, listStudioVoices, recordLine } from './studioApi';

const VOICES_KEY = 'audio-teleprompter.studio-voices';

export interface StudioTrouble {
  problem: StudioProblem;
  message: string;
}

export interface StudioState {
  /** Known voices; remembered, so a prepared voice still shows when closed. */
  voices: StudioVoice[];
  connection: 'unknown' | 'connecting' | 'connected';
  trouble: StudioTrouble | null;
  voiceName: string;
  /** The chosen voice comes from VoiceStudio, not from this browser. */
  fromStudio: boolean;
  /** Megabytes still to download before the chosen voice can speak, or null. */
  toDownload: number | null;
  /** Set while the voice itself is being downloaded. */
  download: { loaded: number; total: number } | null;
  /** Lines this script needs with the current settings. */
  total: number;
  missing: number;
  /** Still looking at which lines are recorded; `missing` means nothing yet. */
  checking?: boolean;
  /** Set while recording. */
  job: {
    done: number;
    total: number;
    /** When the first line was finished: before that, the voice is loading. */
    firstDoneAt: number | null;
    lineStartedAt: number;
  } | null;
  /** All recordings kept in this browser, for every script and voice. */
  saved: number;
}

function troubleOf(error: unknown): StudioTrouble {
  if (error instanceof StudioError) return { problem: error.problem, message: error.message };
  const full = error instanceof DOMException && error.name === 'QuotaExceededError';
  return {
    problem: 'failed',
    message: full
      ? 'This browser has no room left for recordings. Delete old recordings in Settings.'
      : error instanceof Error
        ? error.message
        : 'Something went wrong.',
  };
}

function rememberedVoices(): StudioVoice[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(VOICES_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return (raw as StudioVoice[]).filter(
      (v) => isStudioVoice(v?.voiceId) && typeof v.name === 'string',
    );
  } catch {
    return [];
  }
}

/** `beforeVoiceOpens` can free memory: a phone has room for one model. */
export function useStudioVoice(voiceId: string, texts: string[], beforeVoiceOpens: () => void) {
  const storeRef = useRef<ClipStore | null>(null);
  if (storeRef.current === null) storeRef.current = createClipStore();
  const store = storeRef.current;

  const [voices, setVoices] = useState<StudioVoice[]>(rememberedVoices);
  const [connection, setConnection] = useState<StudioState['connection']>('unknown');
  const [trouble, setTrouble] = useState<StudioTrouble | null>(null);
  const [known, setKnown] = useState<ReadonlySet<string>>(new Set());
  const [checking, setChecking] = useState(true);
  const [job, setJob] = useState<StudioState['job']>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [download, setDownload] = useState<StudioState['download']>(null);
  const [kokoroNeeds, setKokoroNeeds] = useState<number | null>(null);
  const kokoroRef = useRef<Kokoro | null>(null);
  const beforeRef = useRef(beforeVoiceOpens);
  beforeRef.current = beforeVoiceOpens;
  const kokoro = (kokoroRef.current ??= createKokoro(setDownload, () => beforeRef.current()));

  const checkDownload = useCallback(async (): Promise<number | null> => {
    const { megabytes } = await kokoro.needs();
    setKokoroNeeds(megabytes);
    return megabytes;
  }, [kokoro]);
  useEffect(() => {
    void checkDownload();
    return () => kokoro.release();
  }, [checkDownload, kokoro]);

  const refreshKnown = useCallback(async (): Promise<void> => {
    try {
      setKnown(new Set(await store.keys()));
    } catch {
      // Private windows can refuse storage; every line then counts as missing.
    }
    setChecking(false);
  }, [store]);

  useEffect(() => {
    void refreshKnown();
  }, [refreshKnown]);

  const fromStudio = isStudioVoice(voiceId);

  const cancel = useCallback((): void => {
    abortRef.current?.abort();
    abortRef.current = null;
    setJob(null);
  }, []);
  // Recording for a voice nobody has chosen any more is wasted work.
  useEffect(() => cancel, [voiceId, cancel]);

  const deps = useMemo<PrepareDeps>(
    () => ({
      record: (text, id, options) =>
        isKokoroVoice(id) ? kokoro.record(text, id, options) : recordLine(text, id, options),
      store,
      wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
      now: () => Date.now(),
    }),
    [kokoro, store],
  );

  const connect = useCallback(async (): Promise<void> => {
    setConnection('connecting');
    setTrouble(null);
    try {
      const found = await listStudioVoices();
      setVoices(found);
      setConnection('connected');
      try {
        localStorage.setItem(VOICES_KEY, JSON.stringify(found));
      } catch {
        // Only a convenience.
      }
    } catch (error) {
      setConnection('unknown');
      setTrouble(troubleOf(error));
    }
  }, []);

  const missingTexts = useMemo(
    () => texts.filter((text) => !known.has(clipKey(voiceId, text))),
    [voiceId, texts, known],
  );

  /** Record what is missing, or every line again. */
  const prepare = useCallback(
    async (again = false): Promise<void> => {
      if (abortRef.current !== null) return;
      const wanted = again ? texts : missingTexts;
      if (wanted.length === 0) return;
      const abort = new AbortController();
      abortRef.current = abort;
      setTrouble(null);
      let firstDoneAt: number | null = null;
      setJob({ done: 0, total: wanted.length, firstDoneAt, lineStartedAt: Date.now() });
      // Without this the browser may clear the voice when it is short of room.
      void navigator.storage?.persist?.().catch(() => false);
      try {
        await prepareLines(wanted, voiceId, deps, {
          signal: abort.signal,
          onDone: (text, done) => {
            setKnown((old) => new Set(old).add(clipKey(voiceId, text)));
            if (abortRef.current === abort) {
              const now = Date.now();
              firstDoneAt ??= now;
              setJob({ done, total: wanted.length, firstDoneAt, lineStartedAt: now });
            }
          },
        });
      } catch (error) {
        if (!abort.signal.aborted) setTrouble(troubleOf(error));
      } finally {
        if (abortRef.current === abort) {
          abortRef.current = null;
          setJob(null);
        }
        void checkDownload();
      }
    },
    [checkDownload, deps, missingTexts, texts, voiceId],
  );

  /** Make sure these texts are recorded, now. `redo` asks for a new reading. */
  const ensure = useCallback(
    async (wanted: string[], id: string, redo: boolean, signal: AbortSignal): Promise<void> => {
      for (const text of wanted) {
        const key = clipKey(id, text);
        if (!redo && (await store.get(key).catch(() => undefined)) !== undefined) continue;
        const seed = redo ? Math.floor(Math.random() * 2 ** 31) : undefined;
        await prepareLine(text, id, deps, { signal, seed });
        setKnown((old) => new Set(old).add(key));
      }
    },
    [deps, store],
  );

  const deleteAll = useCallback(async (): Promise<void> => {
    cancel();
    try {
      await store.remove(await store.keys());
    } catch (error) {
      setTrouble(troubleOf(error));
    }
    await refreshKnown();
  }, [cancel, refreshKnown, store]);

  /** A voice whose recordings arrived from the computer. */
  const adopt = useCallback(
    async (voice: StudioVoice): Promise<void> => {
      if (isStudioVoice(voice.voiceId)) setVoices((old) => {
        const next = [...old.filter((v) => v.voiceId !== voice.voiceId), voice];
        try {
          localStorage.setItem(VOICES_KEY, JSON.stringify(next));
        } catch {
          // Only its name is lost.
        }
        return next;
      });
      await refreshKnown();
    },
    [refreshKnown],
  );

  const state: StudioState = {
    voices,
    connection,
    trouble,
    voiceName:
      [...KOKORO_VOICES, ...voices].find((v) => v.voiceId === voiceId)?.name ?? 'VoiceStudio voice',
    fromStudio,
    toDownload: fromStudio ? null : kokoroNeeds,
    download,
    total: texts.length,
    missing: missingTexts.length,
    checking,
    job,
    saved: known.size,
  };
  /** Free the memory and graphics card the voice uses; it reopens by itself. */
  const release = useCallback((): void => kokoro.release(), [kokoro]);

  return { state, store, connect, prepare, cancel, ensure, deleteAll, adopt, release, checkDownload };
}
