/** The computer's side of "Send to phone". See phone-link.ts for the server. */
import type { LinkInfo } from '../phone-link';
import type { ClipStore } from './clipStore';
import { clipKey } from './clipStore';
import type { PhoneScript } from './phonePackage';
import { packForPhone } from './phonePackage';

export type { LinkInfo };

const address = (path: string): string => new URL(`phone/${path}`, document.baseURI).href;

/** Null when this copy of the app has no phone link, e.g. a plain website. */
export async function readLink(): Promise<LinkInfo | null> {
  try {
    const response = await fetch(address('link'), { cache: 'no-store' });
    if (!response.ok || !(response.headers.get('content-type') ?? '').includes('application/json')) {
      return null;
    }
    return (await response.json()) as LinkInfo;
  } catch {
    return null;
  }
}

/** Put a script and its recordings where the phone will find them. */
export async function sendToPhone(
  script: PhoneScript,
  texts: string[],
  voiceName: string,
  store: ClipStore,
): Promise<number> {
  const { voiceId } = script.settings;
  const clips = [];
  for (const text of voiceId === undefined ? [] : texts) {
    const clip = await store.get(clipKey(voiceId ?? '', text));
    if (clip === undefined) throw new Error('Some lines have no recording yet. Press Prepare voice first.');
    clips.push({ text, ms: clip.ms, blob: clip.blob });
  }
  const response = await fetch(address('send'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: packForPhone({ script, voiceName, clips }),
  });
  if (!response.ok) throw new Error('The script could not be sent. Try again.');
  return ((await response.json()) as { sentAt: number }).sentAt;
}
