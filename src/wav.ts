/**
 * Tidy a recorded line: cut the silence at both ends, bring every line to the
 * same loudness, and measure it. Generated speech often has a second of
 * silence around it, which would make every gap in the prompter feel wrong.
 * Pure: bytes in, bytes out.
 */

/** Anything quieter than this share of the loudest point counts as silence. */
const SILENCE_SHARE = 0.01;
const KEEP_BEFORE_MS = 60;
const KEEP_AFTER_MS = 140;
/** Below this peak there is no speech in the file at all. */
const SILENT_PEAK = 0.003;
const TARGET_RMS = 0.1;
const MAX_PEAK = 0.95;
const MAX_GAIN = 6;

export interface TidyClip {
  /** 16-bit mono WAV. */
  wav: ArrayBuffer;
  ms: number;
}

export interface Pcm {
  samples: Float32Array;
  rate: number;
}

export function readWav(buffer: ArrayBuffer): Pcm {
  const view = new DataView(buffer);
  const tag = (at: number): string =>
    String.fromCharCode(...new Uint8Array(buffer, at, 4));
  if (buffer.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    throw new Error('The recording is not a WAV file.');
  }
  let format = 0;
  let channels = 1;
  let rate = 0;
  let bits = 0;
  let at = 12;
  while (at + 8 <= buffer.byteLength) {
    const id = tag(at);
    // Streamed files can claim more data than they hold.
    const size = Math.min(view.getUint32(at + 4, true), buffer.byteLength - at - 8);
    const body = at + 8;
    if (id === 'fmt ') {
      format = view.getUint16(body, true);
      channels = Math.max(1, view.getUint16(body + 2, true));
      rate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
      // "Extensible" files name the real format a little further on.
      if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
    } else if (id === 'data') {
      const bytes = bits / 8;
      const read =
        format === 3 && bits === 32
          ? (p: number) => view.getFloat32(p, true)
          : format === 1 && bits === 16
            ? (p: number) => view.getInt16(p, true) / 0x8000
            : format === 1 && bits === 24
              ? (p: number) => ((view.getInt8(p + 2) << 16) | view.getUint16(p, true)) / 0x800000
              : format === 1 && bits === 32
                ? (p: number) => view.getInt32(p, true) / 0x80000000
                : null;
      if (read === null || rate === 0) break;
      const frames = Math.floor(size / (bytes * channels));
      const samples = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += read(body + (i * channels + c) * bytes);
        samples[i] = sum / channels;
      }
      return { samples, rate };
    }
    at = body + size + (size % 2);
  }
  throw new Error('The recording is in a sound format this app cannot read.');
}

/** The 44 bytes in front of 16-bit mono sound. */
export function wavHeader(sampleCount: number, rate: number): ArrayBuffer {
  const out = new ArrayBuffer(44);
  const view = new DataView(out);
  const text = (at: number, value: string): void => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + sampleCount * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, sampleCount * 2, true);
  return out;
}

export function writeWav(samples: Float32Array, rate: number): ArrayBuffer {
  const out = new ArrayBuffer(44 + samples.length * 2);
  new Uint8Array(out).set(new Uint8Array(wavHeader(samples.length, rate)));
  const view = new DataView(out);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(s * 0x7fff), true);
  }
  return out;
}

/** Returns null when the file holds no sound. Throws when it is not readable. */
export function tidyWav(buffer: ArrayBuffer): TidyClip | null {
  const { samples, rate } = readWav(buffer);
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  if (!(peak >= SILENT_PEAK)) return null;

  const floor = peak * SILENCE_SHARE;
  let first = 0;
  while (Math.abs(samples[first]) < floor) first += 1;
  let last = samples.length - 1;
  while (Math.abs(samples[last]) < floor) last -= 1;
  const from = Math.max(0, first - Math.round((KEEP_BEFORE_MS / 1000) * rate));
  const to = Math.min(samples.length, last + 1 + Math.round((KEEP_AFTER_MS / 1000) * rate));
  const cut = samples.slice(from, to);

  let energy = 0;
  for (const s of cut) energy += s * s;
  const rms = Math.sqrt(energy / cut.length);
  const gain = Math.min(TARGET_RMS / rms, MAX_PEAK / peak, MAX_GAIN);
  for (let i = 0; i < cut.length; i++) cut[i] *= gain;
  return { wav: writeWav(cut, rate), ms: Math.round((cut.length / rate) * 1000) };
}
