/**
 * Keeps this device's scripts and the online copy the same.
 *
 * Every online script has a version that goes up by one with each change, and
 * this device remembers, per script, the version it last agreed on and
 * fingerprints of what it held then. From these it can tell which side changed.
 *
 * Two rules keep scripts safe:
 *  - A script that is simply absent here is fetched again. Only one the user
 *    deleted here is deleted online.
 *  - When the words were changed on both sides, both versions are kept.
 */
import { fingerprint } from './device';
import type { StoredPosition, StoredScript } from './library';
import { sanitizeSettings, scriptTitle } from './library';
import type { LibraryStore } from './libraryStore';
import type { TinyStore } from './takeLog';

export type OnlineScript =
  | { version: number; deleted: true; updatedAt: number }
  | ({ version: number; deleted: false } & Omit<StoredScript, 'id'>);

export type WriteResult = { ok: true } | { ok: false; current: OnlineScript | null };

export interface OnlineScripts {
  /** Calls with every script, now and after each change. Returns "stop". */
  watch(onScripts: (scripts: Map<string, OnlineScript>) => void, onError: (error: unknown) => void): () => void;
  /** Writes only when the online version is still the one before `script`'s. */
  write(id: string, script: OnlineScript): Promise<WriteResult>;
}

/** Thrown by `write` when there is no connection. */
export class OfflineError extends Error {}

export type SyncStatus = 'syncing' | 'saved' | 'offline' | 'problem';

/** What this device and the online copy last agreed on. */
interface Agreed {
  version: number;
  words: string;
  rest: string;
}

export interface ScriptSyncDeps {
  uid: string;
  library: LibraryStore;
  online: OnlineScripts;
  memory: TinyStore;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** The example every new device starts with: only synced once changed. */
  isExample(script: StoredScript): boolean;
  onStatus(status: SyncStatus): void;
  /** These scripts were changed or removed here by another device. */
  onReplaced(ids: string[]): void;
}

const AGREED_KEY = 'audio-teleprompter.sync.';
const DELETED_KEY = 'audio-teleprompter.sync-deleted';
/** A pause in typing before the change is sent. */
export const SEND_DELAY_MS = 2500;
const RETRY_MS = 30_000;

const wordsOf = ({ name, text }: { name: string; text: string }): string => fingerprint(`${name}\n${text}`);

function restOf({ settings, lastPosition }: { settings: object; lastPosition: StoredPosition | null }): string {
  const sorted = Object.entries(settings)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const place = lastPosition && [lastPosition.chapter, lastPosition.paragraph, lastPosition.sentence];
  return fingerprint(JSON.stringify([sorted, place]));
}

function read<T>(memory: TinyStore, key: string, empty: T): T {
  try {
    const raw: unknown = JSON.parse(memory.getItem(key) ?? 'null');
    return typeof raw === 'object' && raw !== null ? (raw as T) : empty;
  } catch {
    return empty;
  }
}

function write(memory: TinyStore, key: string, value: unknown): void {
  try {
    memory.setItem(key, JSON.stringify(value));
  } catch {
    // Forgetting is safe: scripts are compared again, and both kept if unsure.
  }
}

/** Remember that the user deleted this script, even while sync is not running. */
export function noteDeleted(memory: TinyStore, id: string): void {
  write(memory, DELETED_KEY, [...read<string[]>(memory, DELETED_KEY, []).filter((old) => old !== id), id].slice(-500));
}

/**
 * Logging out: take the scripts that are safely online off this device. One
 * with changes that never got sent stays.
 */
export function leaveDevice(uid: string, library: LibraryStore, memory: TinyStore): string[] {
  const agreed = read<Record<string, Agreed>>(memory, AGREED_KEY + uid, {});
  write(memory, AGREED_KEY + uid, {});
  const gone = library
    .listScripts()
    .filter((s) => agreed[s.id]?.words === wordsOf(s) && agreed[s.id].rest === restOf(s))
    .map((s) => s.id);
  for (const id of gone) library.removeSynced(id);
  library.flush();
  return gone;
}

export class ScriptSync {
  private agreed: Record<string, Agreed>;
  private online: Map<string, OnlineScript> | null = null;
  private unwatch: (() => void) | null = null;
  private timer: unknown = null;
  private held = false;
  private again = false;
  private running: Promise<void> | null = null;
  private stopped = false;
  /** Just logged in here: a blank script is a leftover, not a new one. */
  private firstTime: boolean;

  constructor(
    private readonly deps: ScriptSyncDeps,
    /** What is remembered may not fit this tab's scripts: compare everything afresh. */
    afresh = false,
  ) {
    this.agreed = afresh ? {} : read(deps.memory, AGREED_KEY + deps.uid, {});
    this.firstTime = Object.keys(this.agreed).length === 0;
  }

  start(): void {
    this.deps.onStatus('syncing');
    this.unwatch = this.deps.online.watch(
      (scripts) => {
        const known = this.online ?? new Map<string, OnlineScript>();
        for (const [id, script] of scripts) {
          // News can arrive late: never go back to an older version.
          if (script.version > (known.get(id)?.version ?? 0)) known.set(id, script);
        }
        this.online = known;
        void this.run();
      },
      (error) => this.deps.onStatus(error instanceof OfflineError ? 'offline' : 'problem'),
    );
  }

  stop(): void {
    this.stopped = true;
    this.unwatch?.();
    this.clearTimer();
  }

  /** Something changed on this device. */
  localChanged(): void {
    if (this.stopped) return;
    if (this.running === null) this.deps.onStatus('syncing');
    this.later(SEND_DELAY_MS);
  }

  /** While a script is being performed, nothing may change under it. */
  hold(held: boolean): void {
    if (this.held === held) return;
    this.held = held;
    if (!held) void this.run();
  }

  /** Bring both sides together now. */
  run(): Promise<void> {
    this.again = true;
    this.running ??= this.loop().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async loop(): Promise<void> {
    while (this.again && !this.stopped && !this.held && this.online !== null) {
      this.again = false;
      this.clearTimer();
      let status: SyncStatus = 'saved';
      const removed = new Set(read<string[]>(this.deps.memory, DELETED_KEY, []));
      // Online ones first: they are here before a leftover blank is taken away.
      const ids = new Set([...this.online.keys(), ...this.deps.library.listScripts().map((s) => s.id)]);
      for (const id of ids) {
        if (this.stopped || this.held) break;
        try {
          await this.settle(id, removed.has(id));
        } catch (error) {
          status = error instanceof OfflineError ? 'offline' : 'problem';
          if (status === 'offline') break;
        }
      }
      this.firstTime = false;
      this.save();
      if (this.stopped) return;
      if (!this.again) this.deps.onStatus(status);
      if (status !== 'saved') this.later(RETRY_MS);
    }
  }

  private async settle(id: string, removedHere: boolean): Promise<void> {
    const { library } = this.deps;
    const here = library.getScript(id);
    const there = this.online?.get(id);
    const agreed = this.agreed[id];

    if (here === null) {
      if (there === undefined || there.deleted) return;
      if (removedHere && agreed !== undefined && there.version === agreed.version) {
        await this.send(id, { version: there.version + 1, deleted: true, updatedAt: this.deps.now() });
        return;
      }
      this.take(id, there);
      return;
    }

    if (agreed === undefined && there === undefined) {
      const blank = here.text.trim() === '';
      if (blank && !this.firstTime) return;
      if (blank || this.deps.isExample(here)) {
        // Of no use beside scripts of one's own.
        if ([...(this.online?.values() ?? [])].some((s) => !s.deleted)) {
          library.removeSynced(id);
          this.replaced(id);
        }
        return;
      }
    }

    const wordsHere = wordsOf(here);
    const changedHere = agreed === undefined || agreed.words !== wordsHere || agreed.rest !== restOf(here);
    const changedThere = there !== undefined && there.version > (agreed?.version ?? 0);

    if (!changedThere) {
      if (changedHere || there === undefined) await this.sendScript(here, there);
      return;
    }
    if (there.deleted) {
      if (changedHere) {
        // Changed here since: the work done wins over the deletion.
        await this.sendScript(here, there);
      } else {
        library.removeSynced(id);
        delete this.agreed[id];
        this.replaced(id);
      }
      return;
    }
    if (!changedHere) {
      this.take(id, there);
      return;
    }

    const wordsThere = wordsOf(there);
    if (wordsThere === wordsHere) {
      if (here.updatedAt > there.updatedAt) await this.sendScript(here, there);
      else this.take(id, there);
      return;
    }
    if (agreed?.words === wordsHere) {
      this.take(id, there);
      return;
    }
    if (agreed?.words !== wordsThere) {
      // The words differ on both sides. The one on this screen stays; the
      // other becomes a script of its own, on every device.
      const copy = library.createScript(`${scriptTitle(there)} (from another device)`, there.text);
      library.updateScript(copy.id, { settings: sanitizeSettings(there.settings) });
      library.flush();
      this.agreed[id] = { version: there.version, words: wordsThere, rest: restOf(there) };
      this.save();
      this.again = true;
    }
    await this.sendScript(here, there);
  }

  private take(id: string, there: OnlineScript & { deleted: false }): void {
    const { version, deleted: _, ...script } = there;
    const stored = this.deps.library.putSynced({ ...script, id, settings: sanitizeSettings(script.settings) });
    this.agreed[id] = { version, words: wordsOf(stored), rest: restOf(stored) };
    this.replaced(id);
  }

  /** At once: the next key pressed must land in the new words, not the old. */
  private replaced(id: string): void {
    this.deps.library.flush();
    this.deps.onReplaced([id]);
  }

  private async sendScript(here: StoredScript, there: OnlineScript | undefined): Promise<void> {
    const { id, ...script } = here;
    await this.send(id, {
      ...script,
      // The database refuses `undefined`, which JSON leaves out.
      settings: JSON.parse(JSON.stringify(script.settings)) as StoredScript['settings'],
      version: (there?.version ?? 0) + 1,
      deleted: false,
    });
  }

  private async send(id: string, script: OnlineScript): Promise<void> {
    this.deps.onStatus('syncing');
    const result = await this.deps.online.write(id, script);
    if (!result.ok) {
      // Another device was first: look again with its version.
      if (result.current === null) this.online?.delete(id);
      else this.online?.set(id, result.current);
      if (result.current === null) delete this.agreed[id];
      this.again = true;
      return;
    }
    if ((this.online?.get(id)?.version ?? 0) < script.version) this.online?.set(id, script);
    if (script.deleted) delete this.agreed[id];
    else this.agreed[id] = { version: script.version, words: wordsOf(script), rest: restOf(script) };
    this.save();
  }

  private save(): void {
    if (!this.stopped) write(this.deps.memory, AGREED_KEY + this.deps.uid, this.agreed);
  }

  private later(ms: number): void {
    if (this.stopped) return;
    this.clearTimer();
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      void this.run();
    }, ms);
  }

  private clearTimer(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }
}
