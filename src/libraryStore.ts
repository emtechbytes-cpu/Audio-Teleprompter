/**
 * LibraryStore (Prompt 5): the runtime half of saved scripts.
 *
 * Owns the in-memory library, writes it to a KeyValueStore (localStorage in
 * the app, a memory store in tests), debounces autosaves while typing, flushes
 * on demand when the page is hidden or closed, keeps a just-deleted script
 * around for undo, and reports storage problems ('full' or 'blocked') instead
 * of ever losing the text on screen.
 */

import { DEFAULT_SETTINGS } from './engine';
import type { PlaybackSettings } from './engine';
import {
  applyImport,
  buildExportFile,
  analyseImport,
  emptyLibrary,
  migrateLibraryData,
  parseExportFile,
} from './library';
import type { ImportAnalysis, ImportResolutions, ImportReport, LibraryData, StoredPosition, StoredPreset, StoredScript } from './library';

export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export function createMemoryStore(initial?: Record<string, string>): KeyValueStore & { readAll(): Record<string, string> } {
  const map = new Map(Object.entries(initial ?? {}));
  return {
    get: (key) => (map.has(key) ? (map.get(key) as string) : null),
    set: (key, value) => { map.set(key, value); },
    remove: (key) => { map.delete(key); },
    readAll: () => Object.fromEntries(map),
  };
}

/** 'full' = the device ran out of space; 'blocked' = storage refused access. */
export type StorageProblem = 'full' | 'blocked';

export function createBrowserKeyValueStore(): { store: KeyValueStore; problem: StorageProblem | null } {
  try {
    const probe = '__audio_teleprompter_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return {
      problem: null,
      store: {
        get: (key) => window.localStorage.getItem(key),
        set: (key, value) => { window.localStorage.setItem(key, value); },
        remove: (key) => { window.localStorage.removeItem(key); },
      },
    };
  } catch {
    // Private mode, blocked cookies or no storage at all: keep working in
    // memory so the text on screen is never lost while the app is open.
    return { problem: 'blocked', store: createMemoryStore() };
  }
}

export function classifyStorageError(err: unknown): StorageProblem {
  const name =
    typeof err === 'object' && err !== null && typeof (err as { name?: unknown }).name === 'string'
      ? (err as { name: string }).name
      : '';
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return 'full';
  return 'blocked';
}

export const AUTOSAVE_DELAY_MS = 800;
export const UNDO_WINDOW_MS = 8000;
export const DEFAULT_LIBRARY_KEY = 'audio-teleprompter.library';

export interface LibraryStoreDeps {
  storage: KeyValueStore;
  key?: string;
  now?: () => number;
  makeId?: () => string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Called after every successful save (null problem) and every failure. */
  onProblem?: (problem: StorageProblem | null) => void;
  /** Called whenever the data or the problem state changes, for the UI. */
  onChange?: () => void;
  /** The user deleted a script (not: another device did). */
  onDelete?: (id: string) => void;
}

type ResolvedDeps = {
  storage: KeyValueStore;
  key: string;
  now: () => number;
  makeId: () => string;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

function defaultMakeId(): string {
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class LibraryStore {
  private readonly deps: ResolvedDeps;
  private readonly callbacks: Pick<LibraryStoreDeps, 'onProblem' | 'onChange' | 'onDelete'>;

  private data: LibraryData = emptyLibrary();
  private loadProblem: string | null = null;
  private saveProblem: StorageProblem | null = null;
  private timer: unknown = null;
  private dirty = false;
  private undoTimer: unknown = null;
  private undoable: StoredScript | null = null;

  constructor(deps: LibraryStoreDeps) {
    this.deps = {
      storage: deps.storage,
      key: deps.key ?? DEFAULT_LIBRARY_KEY,
      now: deps.now ?? (() => Date.now()),
      makeId: deps.makeId ?? defaultMakeId,
      setTimer: deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)),
    };
    this.callbacks = { onProblem: deps.onProblem, onChange: deps.onChange, onDelete: deps.onDelete };
  }

  /**
   * Read stored data. Returns a problem message when the stored copy could
   * not be read; in that case an untouched backup is kept under a second key
   * so nothing is destroyed by starting empty.
   */
  load(): string | null {
    let raw: string | null = null;
    try {
      raw = this.deps.storage.get(this.deps.key);
    } catch {
      raw = null;
    }
    if (raw === null) {
      this.data = emptyLibrary();
      this.loadProblem = null;
      return null;
    }

    let parsed: unknown;
    let parseFailed = false;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parseFailed = true;
    }

    if (parseFailed) {
      // Corrupt rather than empty: keep the bytes so nothing is destroyed.
      try {
        this.deps.storage.set(`${this.deps.key}:unreadable`, raw);
      } catch {
        // Best effort: the backup matters more than the confirmation.
      }
      this.data = emptyLibrary();
      this.loadProblem = 'Saved scripts could not be read. A copy was kept under a backup key so nothing is lost.';
      return this.loadProblem;
    }

    const { data, problems } = migrateLibraryData(parsed, this.deps.makeId);
    if (problems.length > 0) {
      try {
        this.deps.storage.set(`${this.deps.key}:unreadable`, raw);
      } catch {
        // Best effort: the backup matters more than the confirmation.
      }
      this.loadProblem = problems.join(' ');
    } else {
      this.loadProblem = null;
    }
    this.data = data;
    return this.loadProblem;
  }

  snapshot(): LibraryData {
    return this.data;
  }

  getLoadProblem(): string | null {
    return this.loadProblem;
  }

  getSaveProblem(): StorageProblem | null {
    return this.saveProblem;
  }

  /** The script deleted within the undo window, or null once it expired. */
  getUndoable(): StoredScript | null {
    return this.undoable;
  }

  listScripts(): StoredScript[] {
    return [...this.data.scripts];
  }

  getScript(id: string): StoredScript | null {
    return this.data.scripts.find((script) => script.id === id) ?? null;
  }

  createScript(name: string, text = ''): StoredScript {
    const now = this.deps.now();
    const script: StoredScript = {
      id: this.deps.makeId(),
      name: name.trim() === '' ? 'Untitled script' : name.trim(),
      text,
      settings: { ...DEFAULT_SETTINGS },
      lastPosition: null,
      createdAt: now,
      updatedAt: now,
    };
    this.data.scripts.push(script);
    this.markDirty();
    return script;
  }

  updateScript(
    id: string,
    patch: { text?: string; settings?: PlaybackSettings; lastPosition?: StoredPosition | null },
  ): void {
    const script = this.getScript(id);
    if (script === null) return;
    if (patch.text !== undefined) script.text = patch.text;
    if (patch.settings !== undefined) script.settings = patch.settings;
    if (patch.lastPosition !== undefined) script.lastPosition = patch.lastPosition;
    script.updatedAt = this.deps.now();
    this.markDirty();
  }

  renameScript(id: string, name: string): void {
    const script = this.getScript(id);
    if (script === null) return;
    const trimmed = name.trim();
    script.name = trimmed === '' ? 'Untitled script' : trimmed;
    script.updatedAt = this.deps.now();
    this.markDirty();
  }

  duplicateScript(id: string): StoredScript | null {
    const source = this.getScript(id);
    if (source === null) return null;
    const now = this.deps.now();
    const copy: StoredScript = {
      ...source,
      id: this.deps.makeId(),
      name: `${source.name} (copy)`,
      settings: { ...source.settings },
      lastPosition: source.lastPosition === null ? null : { ...source.lastPosition },
      createdAt: now,
      updatedAt: now,
    };
    this.data.scripts.push(copy);
    this.markDirty();
    return copy;
  }

  /**
   * A script sent from the computer, or by the page around this app. It keeps its id, so sending it again
   * replaces it here; `keepCopy` first saves this device's own version.
   */
  receiveScript(
    incoming: Pick<StoredScript, 'id' | 'name' | 'text' | 'settings'>,
    keepCopy: boolean,
    copyNote = 'edited on this phone',
  ): StoredScript {
    const now = this.deps.now();
    const existing = this.getScript(incoming.id);
    if (existing !== null && keepCopy) {
      const copy = this.duplicateScript(existing.id);
      if (copy !== null) copy.name = `${existing.name} (${copyNote})`;
    }
    const script: StoredScript = {
      id: incoming.id,
      name: incoming.name.trim() === '' ? 'Untitled script' : incoming.name.trim(),
      text: incoming.text,
      settings: { ...incoming.settings },
      // The saved place only means something in the same text.
      lastPosition: existing?.text === incoming.text ? existing.lastPosition : null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (existing === null) this.data.scripts.push(script);
    else this.data.scripts[this.data.scripts.indexOf(existing)] = script;
    this.markDirty();
    return script;
  }

  /** Deletes and remembers the script so undoDelete can put it back. */
  deleteScript(id: string): StoredScript | null {
    const index = this.data.scripts.findIndex((script) => script.id === id);
    if (index === -1) return null;
    const [removed] = this.data.scripts.splice(index, 1);
    this.callbacks.onDelete?.(id);
    this.undoable = removed;
    if (this.undoTimer !== null) this.deps.clearTimer(this.undoTimer);
    this.undoTimer = this.deps.setTimer(() => {
      this.undoTimer = null;
      this.undoable = null;
      this.callbacks.onChange?.();
    }, UNDO_WINDOW_MS);
    this.markDirty();
    return removed;
  }

  /** A script as another device left it: kept exactly, dates included. */
  putSynced(script: StoredScript): StoredScript {
    const index = this.data.scripts.findIndex((old) => old.id === script.id);
    if (index === -1) this.data.scripts.push(script);
    else this.data.scripts[index] = script;
    this.markDirty();
    return script;
  }

  /** Another device deleted this script, or the account left this one. */
  removeSynced(id: string): void {
    this.data.scripts = this.data.scripts.filter((script) => script.id !== id);
    this.markDirty();
  }

  /** Another tab saved: take its version, unless this one has unsaved work. */
  reload(): boolean {
    if (this.dirty) return false;
    this.load();
    this.callbacks.onChange?.();
    return true;
  }

  undoDelete(): StoredScript | null {
    if (this.undoable === null) return null;
    const script = this.undoable;
    this.undoable = null;
    if (this.undoTimer !== null) {
      this.deps.clearTimer(this.undoTimer);
      this.undoTimer = null;
    }
    this.data.scripts.push(script);
    this.markDirty();
    return script;
  }

  saveCustomPreset(name: string, settings: PlaybackSettings): { preset?: StoredPreset; error?: string } {
    const trimmed = name.trim();
    if (trimmed === '') return { error: 'Give the preset a name.' };
    const lower = trimmed.toLowerCase();
    if (this.data.presets.some((preset) => preset.name.toLowerCase() === lower)) {
      return { error: 'A preset with that name already exists.' };
    }
    const preset: StoredPreset = { id: this.deps.makeId(), name: trimmed, settings: { ...settings } };
    this.data.presets.push(preset);
    this.markDirty();
    return { preset };
  }

  deleteCustomPreset(id: string): void {
    this.data.presets = this.data.presets.filter((preset) => preset.id !== id);
    this.markDirty();
  }

  exportText(): string {
    return buildExportFile(this.data, new Date(this.deps.now()).toISOString());
  }

  /** Work out what an import file would do. Nothing is written. */
  analyseImport(json: string): { ok: true; analysis: ImportAnalysis } | { ok: false; error: string } {
    const parsed = parseExportFile(json, this.deps.makeId);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return { ok: true, analysis: analyseImport(this.data, parsed.data) };
  }

  /** Apply an import with the user's decisions, then save immediately. */
  applyImport(analysis: ImportAnalysis, resolutions: ImportResolutions): ImportReport {
    const { data, report } = applyImport(this.data, analysis, resolutions, this.deps.now(), this.deps.makeId);
    this.data = data;
    this.markDirty();
    this.flush();
    return report;
  }

  /** Debounced save, used while typing so every keystroke is not a write. */
  scheduleSave(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      this.save();
    }, AUTOSAVE_DELAY_MS);
  }

  /** Save right now, cancelling any pending debounce (page hide/close). */
  flush(): void {
    if (this.timer !== null) {
      this.deps.clearTimer(this.timer);
      this.timer = null;
    }
    this.save();
  }

  save(): boolean {
    if (!this.dirty) return true;
    try {
      this.deps.storage.set(this.deps.key, JSON.stringify(this.data));
    } catch (err) {
      this.saveProblem = classifyStorageError(err);
      this.callbacks.onProblem?.(this.saveProblem);
      this.callbacks.onChange?.();
      return false;
    }
    this.dirty = false;
    const hadProblem = this.saveProblem !== null;
    this.saveProblem = null;
    if (hadProblem) this.callbacks.onProblem?.(null);
    this.callbacks.onChange?.();
    return true;
  }

  private markDirty(): void {
    this.dirty = true;
    this.scheduleSave();
    this.callbacks.onChange?.();
  }
}