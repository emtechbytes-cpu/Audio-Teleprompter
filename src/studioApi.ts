/**
 * VoiceStudio (https://github.com/debpalash/VoiceStudio), a separate program
 * on the same computer that makes speech, including from a cloned voice. It
 * answers on this computer only, so the script text never leaves it.
 */

export const STUDIO_URL = 'http://127.0.0.1:3900';
/** VoiceStudio voices are stored in the normal voice setting as prefix + id. */
const PREFIX = 'voicestudio:';

export interface StudioVoice {
  /** The value for the voice setting (prefix included). */
  voiceId: string;
  name: string;
}

export function isStudioVoice(voiceId: string | undefined): voiceId is string {
  return voiceId !== undefined && voiceId.startsWith(PREFIX);
}

export type StudioProblem =
  /** Nothing answers: VoiceStudio is closed. */
  | 'closed'
  /** It answers, but does not allow this page. */
  | 'blocked'
  /** Starting up, or working on something else. Worth trying again. */
  | 'busy'
  | 'failed';

export class StudioError extends Error {
  constructor(
    readonly problem: StudioProblem,
    message: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

async function problemFrom(response: Response): Promise<StudioError> {
  let detail = '';
  try {
    const body = (await response.json()) as { detail?: unknown; error?: { message?: unknown } };
    const found = body.error?.message ?? body.detail;
    if (typeof found === 'string') detail = found;
  } catch {
    // No readable explanation; the status is all there is.
  }
  if (response.status === 403) return new StudioError('blocked', detail);
  if (response.status === 429 || response.status === 503) {
    return new StudioError('busy', detail || 'VoiceStudio is busy or still starting.');
  }
  if (/out of memory/i.test(detail)) {
    return new StudioError(
      'failed',
      'the graphics card is full. Close other programs that use it, such as a local AI model, then try again.',
    );
  }
  if (/reference transcription|speech-to-text model/i.test(detail)) {
    return new StudioError(
      'failed',
      'the sample behind this voice is too long for it to use as it is. In VoiceStudio, add the voice again with a clear 3 to 10 second sample and type the exact words said in it.',
    );
  }
  return new StudioError('failed', detail || `VoiceStudio answered with error ${response.status}.`);
}

async function ask(fetcher: Fetch, path: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetcher(STUDIO_URL + path, init);
  } catch (error) {
    if (init.signal?.aborted === true) throw error;
    // The browser gives the same error for "closed" and "not allowed". A
    // request whose answer may not be read still shows whether anyone is there.
    const there = await fetcher(`${STUDIO_URL}/health`, { mode: 'no-cors' }).then(
      () => true,
      () => false,
    );
    throw there
      ? new StudioError('blocked', 'VoiceStudio is open but does not allow this page.')
      : new StudioError('closed', 'VoiceStudio is not open.');
  }
  if (!response.ok) throw await problemFrom(response);
  return response;
}

/** The voices saved in VoiceStudio. */
export async function listStudioVoices(fetcher: Fetch = fetch): Promise<StudioVoice[]> {
  const response = await ask(fetcher, '/v1/audio/voices', {});
  const body = (await response.json()) as { voices?: unknown };
  const raw = Array.isArray(body.voices) ? (body.voices as Array<Record<string, unknown>>) : [];
  return raw
    .filter((v) => v.type === 'profile' && typeof v.voice_id === 'string')
    .map((v) => ({
      voiceId: PREFIX + String(v.voice_id),
      name: typeof v.name === 'string' && v.name !== '' ? v.name : 'Unnamed voice',
    }));
}

/** Record one piece of text. `seed` asks for a different reading of it. */
export async function recordLine(
  text: string,
  voiceId: string,
  options: { signal?: AbortSignal; seed?: number } = {},
  fetcher: Fetch = fetch,
): Promise<ArrayBuffer> {
  const response = await ask(fetcher, '/v1/audio/speech', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      // An OpenAI model name means "whichever engine VoiceStudio is set to".
      model: 'tts-1',
      input: text,
      voice: voiceId.slice(PREFIX.length),
      response_format: 'wav',
      ...(options.seed === undefined ? {} : { seed: options.seed }),
    }),
    signal: options.signal,
  });
  return response.arrayBuffer();
}
