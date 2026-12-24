/** Which Kokoro file to use where. Shared by the page and its worker. */
import { MODEL_CACHE } from './modelCache';

export const KOKORO_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';

export type KokoroDevice = 'webgpu' | 'wasm';

/**
 * Measured in Chrome: the half-size fp16 file gives broken sound (NaN) on
 * WebGPU, and q8 is as slow there as on the processor. So the graphics card
 * gets the full file and the processor the small one.
 */
export const KOKORO_FILES = {
  webgpu: { dtype: 'fp32', path: 'onnx/model.onnx', megabytes: 330 },
  wasm: { dtype: 'q8', path: 'onnx/model_quantized.onnx', megabytes: 100 },
} as const;

/** Is this model already on the device? */
export async function isDownloaded(device: KokoroDevice): Promise<boolean> {
  try {
    const cache = await caches.open(MODEL_CACHE);
    const url = `https://huggingface.co/${KOKORO_MODEL}/resolve/main/${KOKORO_FILES[device].path}`;
    return (await cache.match(url)) !== undefined;
  } catch {
    return false;
  }
}
