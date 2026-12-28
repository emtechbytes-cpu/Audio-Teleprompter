/** Which speech recogniser "I say the right words" runs, and where. */

export interface WhisperChoice {
  model: string;
  device: 'webgpu' | 'wasm';
  /** Left out: the library's default for the device. */
  dtype?: 'q8';
  /** The most there is to download. */
  megabytes: number;
}

/**
 * Computers: the middle size, on the graphics card when there is one. It
 * takes about 2.7 GB of memory there, which closes the page on a phone.
 */
const COMPUTER: WhisperChoice = { model: 'onnx-community/whisper-base.en', device: 'webgpu', megabytes: 290 };

/** Phones: the smallest size, about 0.6 GB, and never on the graphics chip. */
const PHONE: WhisperChoice = { model: 'onnx-community/whisper-tiny.en', device: 'wasm', dtype: 'q8', megabytes: 40 };

export const whisperChoice = (phone: boolean): WhisperChoice => (phone ? PHONE : COMPUTER);
