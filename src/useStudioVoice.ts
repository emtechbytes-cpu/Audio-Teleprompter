/**
 * VoiceStudio as seen by the screens: is it reachable, which voices it has,
 * which lines are recorded, and the recording job itself.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipStore } from './clipStore';
import { clipKey, createClipStore } from './clipStore';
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
  /** Name of the chosen VoiceStudio voice, or null when another is chosen. */
  voiceName: string | null;
  /** Lines this script needs with the current settings. */
  total: number;
  missing: number;
  /** Still looking at which lines are recorded; `missing` means nothing yet. */
  checking?: boolean;
  /** Set while recording. */
  job: { done: number; total: number; startedAt: number; lineStartedAt: number } | null;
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

export function useStudioVoice(voiceId: string | undefined, texts: string[]) {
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

  const chosen = isStudioVoice(voiceId) ? voiceId : null;

  const cancel = useCallback((): void => {
    abortRef.current?.abort();
    abortRef.current = null;
    setJob(null);
  }, []);
  // Recording for a voice nobody has chosen any more is wasted work.
  useEffect(() => cancel, [chosen, cancel]);

  const deps = useMemo<PrepareDeps>(
    () => ({
      record: (text, id, options) => recordLine(text, id, options),
      store,
      wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
      now: () => Date.now(),
    }),
    [store],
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
    () => (chosen === null ? [] : texts.filter((text) => !known.has(clipKey(chosen, text)))),
    [chosen, texts, known],
  );

  /** Record what is missing, or every line again. */
  const prepare = useCallback(
    async (again = false): Promise<void> => {
      if (chosen === null || abortRef.current !== null) return;
      const wanted = again ? texts : missingTexts;
      if (wanted.length === 0) return;
      const abort = new AbortController();
      abortRef.current = abort;
      setTrouble(null);
      const startedAt = Date.now();
      setJob({ done: 0, total: wanted.length, startedAt, lineStartedAt: startedAt });
      try {
        await prepareLines(wanted, chosen, deps, {
          signal: abort.signal,
          onDone: (text, done) => {
            setKnown((old) => new Set(old).add(clipKey(chosen, text)));
            if (abortRef.current === abort) {
              setJob({ done, total: wanted.length, startedAt, lineStartedAt: Date.now() });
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
      }
    },
    [chosen, deps, missingTexts, texts],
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
      setVoices((old) => {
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
      chosen === null
        ? null
        : (voices.find((v) => v.voiceId === chosen)?.name ?? 'VoiceStudio voice'),
    total: chosen === null ? 0 : texts.length,
    missing: missingTexts.length,
    checking,
    job,
    saved: known.size,
  };
  return { state, store, connect, prepare, cancel, ensure, deleteAll, adopt };
}
