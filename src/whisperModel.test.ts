/**
 * The real Transformers.js call in App.loadWhisper. The pipeline is mocked
 * here so the test can see exactly which options are passed; the real model
 * against real recorded speech is checked separately (see the bug report).
 */
import { describe, expect, it, vi } from 'vitest';

interface AsrArgs {
  task: string;
  modelId: string;
  options: Record<string, unknown>;
}

const calls: AsrArgs[] = [];
const transcribeOptions: Array<Record<string, unknown>> = [];

vi.mock('@huggingface/transformers', () => ({
  pipeline: async (task: string, modelId: string, options: Record<string, unknown>) => {
    calls.push({ task, modelId, options });
    return async (_audio: Float32Array, transcribeOpts: Record<string, unknown>) => {
      transcribeOptions.push(transcribeOpts);
      return { text: 'hello world' };
    };
  },
}));

describe('loadWhisper (Transformers.js)', () => {
  it('does not pass language or task options to an English-only model', async () => {
    const { loadWhisper } = await import('./App');
    const transcriber = await loadWhisper('onnx-community/whisper-base.en', 'wasm');
    const result = await transcriber(new Float32Array(16000));

    expect(result.text).toBe('hello world');
    expect(calls).toEqual([
      {
        task: 'automatic-speech-recognition',
        modelId: 'onnx-community/whisper-base.en',
        options: { device: 'wasm' },
      },
    ]);
    expect(transcribeOptions).toEqual([{}]);
  });
});
