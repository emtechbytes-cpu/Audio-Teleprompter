/**
 * The phone's side of "Send to phone": look for scripts the computer has put
 * out, and keep them with their recordings on this phone.
 */
import type { ClipStore } from './clipStore';
import { clipKey } from './clipStore';
import { fingerprint } from './device';
import type { StoredScript } from './library';
import type { LibraryStore } from './libraryStore';
import { unpackOnPhone } from './phonePackage';
import type { StudioVoice } from './studioApi';
import type { TinyStore } from './takeLog';

export const INBOX_KEY = 'audio-teleprompter.phone-inbox';

export interface Arrival {
  script: StoredScript;
  /** The voice of its recordings, or null when it has none. */
  voice: StudioVoice | null;
}

export interface InboxDeps {
  /** GETs a path of this app; rejects when the computer cannot be reached. */
  get(path: string): Promise<Response>;
  clips: ClipStore;
  library: LibraryStore;
  memory: TinyStore;
  now(): number;
}

interface Waiting {
  key: string;
  id: string;
  sentAt: number;
}

/** What has already been taken in: when it was sent, and its text then. */
type Taken = Record<string, { sentAt: number; text: string }>;

function readTaken(memory: TinyStore): Taken {
  try {
    const raw: unknown = JSON.parse(memory.getItem(INBOX_KEY) ?? '{}');
    return typeof raw === 'object' && raw !== null ? (raw as Taken) : {};
  } catch {
    return {};
  }
}

export class PhoneInbox {
  private busy = false;
  /** Failed this time; tried again when the app is next opened, or re-sent. */
  private readonly failed = new Set<string>();

  constructor(private readonly deps: InboxDeps) {}

  /** The oldest new script, or null. Rejects only for a script that is broken. */
  async check(): Promise<Arrival | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      const next = await this.findNew();
      return next === null ? null : await this.take(next);
    } finally {
      this.busy = false;
    }
  }

  private async findNew(): Promise<Waiting | null> {
    let list: { scripts?: Waiting[] };
    try {
      const response = await this.deps.get('phone/scripts');
      // Other hosts answer every address with the page itself.
      const isJson = response.headers.get('content-type')?.includes('application/json') ?? false;
      if (!response.ok || !isJson) return null;
      list = (await response.json()) as { scripts?: Waiting[] };
    } catch {
      return null; // The computer is off or out of reach: nothing new.
    }
    const taken = readTaken(this.deps.memory);
    const fresh = (Array.isArray(list.scripts) ? list.scripts : [])
      .filter((s) => (taken[s.id]?.sentAt ?? 0) < s.sentAt && !this.failed.has(`${s.key}@${s.sentAt}`))
      .sort((a, b) => a.sentAt - b.sentAt);
    return fresh[0] ?? null;
  }

  private async take(waiting: Waiting): Promise<Arrival> {
    const { get, clips, library, memory, now } = this.deps;
    try {
      const response = await get(`phone/scripts/${waiting.key}`);
      if (!response.ok) throw new Error('The script could not be fetched from your computer.');
      const { script, voiceName, clips: recordings } = unpackOnPhone(await response.arrayBuffer());
      const { voiceId } = script.settings;
      if (voiceId !== undefined) {
        for (const { text, ms, blob } of recordings) {
          await clips.put(clipKey(voiceId, text), { blob, ms, savedAt: now() });
        }
      }
      const taken = readTaken(memory);
      const mine = library.getScript(script.id);
      const edited =
        mine !== null &&
        mine.text !== script.text &&
        fingerprint(mine.text) !== taken[script.id]?.text;
      const stored = library.receiveScript(script, edited);
      library.flush();
      memory.setItem(
        INBOX_KEY,
        JSON.stringify({
          ...taken,
          [script.id]: { sentAt: waiting.sentAt, text: fingerprint(script.text) },
        }),
      );
      return {
        script: stored,
        voice:
          voiceId === undefined || recordings.length === 0 ? null : { voiceId, name: voiceName },
      };
    } catch (error) {
      this.failed.add(`${waiting.key}@${waiting.sentAt}`);
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        throw new Error('This phone has no room left for the recordings.');
      }
      throw error;
    }
  }
}
