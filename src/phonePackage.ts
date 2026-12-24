/**
 * One script with its recordings, as one file: how it travels from the
 * computer to the phone.
 *
 *   4 bytes   "ATP1"
 *   4 bytes   length of the header (little endian)
 *   header    JSON: the script and a list of recordings
 *   the rest  the recordings, one after another
 */
import type { PlaybackSettings } from './engine';
import { sanitizeSettings } from './library';

const MAGIC = 'ATP1';
const START = 8;
/** A script is text; anything bigger is not a header this app wrote. */
const MAX_HEADER_BYTES = 4_000_000;

export interface PhoneScript {
  id: string;
  name: string;
  text: string;
  settings: PlaybackSettings;
}

export interface PhoneClip {
  text: string;
  ms: number;
  blob: Blob;
}

export interface PhonePackage {
  script: PhoneScript;
  /** Shown on the phone, which cannot ask VoiceStudio. */
  voiceName: string;
  clips: PhoneClip[];
}

export function packForPhone(pack: PhonePackage): Blob {
  const header = new TextEncoder().encode(
    JSON.stringify({
      script: pack.script,
      voiceName: pack.voiceName,
      clips: pack.clips.map(({ text, ms, blob }) => ({ text, ms, size: blob.size })),
    }),
  );
  const start = new Uint8Array(START);
  start.set(new TextEncoder().encode(MAGIC));
  new DataView(start.buffer).setUint32(4, header.length, true);
  return new Blob([start, header, ...pack.clips.map((clip) => clip.blob)], {
    type: 'application/octet-stream',
  });
}

const BROKEN = 'The script did not arrive in one piece. Send it again.';

const isText = (value: unknown): value is string => typeof value === 'string';

/** Throws with a plain message when the file is not whole. */
export function unpackOnPhone(buffer: ArrayBuffer): PhonePackage {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < START || new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) {
    throw new Error(
      'This script was sent by a different version of the app. Close and reopen the app here, then send it again.',
    );
  }
  const headerSize = new DataView(buffer).getUint32(4, true);
  if (headerSize > MAX_HEADER_BYTES || START + headerSize > bytes.length) throw new Error(BROKEN);
  let raw: {
    script?: Partial<Record<keyof PhoneScript, unknown>>;
    voiceName?: unknown;
    clips?: unknown;
  };
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes.subarray(START, START + headerSize)));
  } catch {
    throw new Error(BROKEN);
  }
  const { id, name, text, settings } = raw.script ?? {};
  if (!isText(id) || id === '' || !isText(name) || !isText(text) || !Array.isArray(raw.clips)) {
    throw new Error(BROKEN);
  }
  let at = START + headerSize;
  const clips = (raw.clips as Array<{ text?: unknown; ms?: unknown; size?: unknown }>).map((clip) => {
    const size = typeof clip?.size === 'number' ? clip.size : -1;
    if (!isText(clip?.text) || typeof clip.ms !== 'number' || !(size > 44) || at + size > bytes.length) {
      throw new Error(BROKEN);
    }
    const blob = new Blob([bytes.subarray(at, at + size)], { type: 'audio/wav' });
    at += size;
    return { text: clip.text, ms: clip.ms, blob };
  });
  if (at !== bytes.length) throw new Error(BROKEN);
  return {
    script: { id, name, text, settings: sanitizeSettings(settings) },
    voiceName: isText(raw.voiceName) ? raw.voiceName : 'VoiceStudio voice',
    clips,
  };
}
