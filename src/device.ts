/** Where the app is running: beside VoiceStudio, or on the phone. */

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]', '']);

/** True when the page came from another machine, as it does on the phone. */
export function isAway(hostname: string): boolean {
  return !LOCAL.has(hostname) && !hostname.endsWith('.localhost');
}

/**
 * An iPhone page open in Safari instead of from the Home Screen. Safari keeps
 * its own copy of everything, and does not play on as reliably when locked.
 */
export function isPlainSafariTab(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    (navigator as unknown as { standalone?: boolean }).standalone === false
  );
}

/** Short fingerprint of a text: enough to notice an edit. */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}
