/**
 * Kokoro: natural voices that are made on this device, inside the browser.
 * https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX
 */
import { isStudioVoice } from './studioApi';

const PREFIX = 'kokoro:';

export interface KokoroVoice {
  /** The value for the voice setting (prefix included). */
  voiceId: string;
  name: string;
  detail: string;
}

const voice = (id: string, name: string, detail: string): KokoroVoice => ({
  voiceId: PREFIX + id,
  name,
  detail,
});

/** The better-graded English voices; Kokoro has more, of lower quality. */
export const KOKORO_VOICES: readonly KokoroVoice[] = [
  voice('bf_emma', 'Emma', 'British woman'),
  voice('bf_isabella', 'Isabella', 'British woman'),
  voice('bm_george', 'George', 'British man'),
  voice('bm_fable', 'Fable', 'British man'),
  voice('af_heart', 'Heart', 'American woman'),
  voice('af_bella', 'Bella', 'American woman'),
  voice('am_michael', 'Michael', 'American man'),
  voice('am_fenrir', 'Fenrir', 'American man'),
];

export const DEFAULT_VOICE_ID = KOKORO_VOICES[0].voiceId;

export function isKokoroVoice(voiceId: string | undefined): voiceId is string {
  return KOKORO_VOICES.some((v) => v.voiceId === voiceId);
}

/** "kokoro:bf_emma" -> "bf_emma". */
export function kokoroName(voiceId: string): string {
  return voiceId.slice(PREFIX.length);
}

/**
 * The voice to use for a stored setting. Scripts saved before the browser
 * voices were removed name one of those, or none; they get the default.
 */
export function resolveVoiceId(voiceId: string | undefined): string {
  return isStudioVoice(voiceId) || isKokoroVoice(voiceId) ? voiceId : DEFAULT_VOICE_ID;
}
