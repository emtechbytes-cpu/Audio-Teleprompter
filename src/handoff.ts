/**
 * Scripts handed over by another app that shows this one inside its own page
 * (ViralScript Pro's "Hear it"). Only a page from the same address may do so.
 *
 * This app says it is ready, the page around it answers with one script:
 *   here  -> page  { type: 'audio-teleprompter.ready' }
 *   page  -> here  { type: 'audio-teleprompter.script', id, name, text }
 */
import { fingerprint } from './device';
import type { PlaybackSettings } from './engine';
import { DEFAULT_SETTINGS } from './engine';
import type { StoredScript } from './library';
import type { LibraryStore } from './libraryStore';
import type { TinyStore } from './takeLog';

export const HANDOFF_KEY = 'audio-teleprompter.handoff';
export const READY = 'audio-teleprompter.ready';
export const SCRIPT = 'audio-teleprompter.script';

export interface HandedScript {
  id: string;
  name: string;
  text: string;
}

/** True when another page shows this app inside itself. */
export function isEmbedded(): boolean {
  return typeof window !== 'undefined' && window.parent !== window;
}

/** The script in a message, or null when the message is something else. */
export function readHandoff(data: unknown): HandedScript | null {
  if (typeof data !== 'object' || data === null) return null;
  const { type, id, name, text } = data as Record<string, unknown>;
  if (type !== SCRIPT || typeof id !== 'string' || id === '') return null;
  if (typeof name !== 'string' || typeof text !== 'string' || text.trim() === '') return null;
  return { id, name, text };
}

/** Fingerprint of the text each script last arrived with, by script id. */
function readReceived(memory: TinyStore): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(memory.getItem(HANDOFF_KEY) ?? '{}');
    return typeof raw === 'object' && raw !== null ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** A new script starts with the voice, mode and speed used last. */
function lastUsedSettings(library: LibraryStore): PlaybackSettings {
  const scripts = library.listScripts();
  if (scripts.length === 0) return DEFAULT_SETTINGS;
  return scripts.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)).settings;
}

/**
 * Put a handed-over script in the library and return the version to open.
 * The same text again opens what is here, with any edits made here. A new
 * text replaces it, and an edited version is first kept as a copy.
 */
export function takeHandoff(
  incoming: HandedScript,
  library: LibraryStore,
  memory: TinyStore,
): StoredScript {
  const received = readReceived(memory);
  const arrived = fingerprint(incoming.text);
  const mine = library.getScript(incoming.id);
  if (mine !== null && received[incoming.id] === arrived) return mine;

  const edited =
    mine !== null &&
    mine.text !== incoming.text &&
    fingerprint(mine.text) !== received[incoming.id];
  const stored = library.receiveScript(
    { ...incoming, settings: mine?.settings ?? lastUsedSettings(library) },
    edited,
    'edited here',
  );
  library.flush();
  memory.setItem(HANDOFF_KEY, JSON.stringify({ ...received, [incoming.id]: arrived }));
  return stored;
}
