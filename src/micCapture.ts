/**
 * Real browser microphone capture for "Follow my voice".
 *
 * The level meter and speech detection still read an AnalyserNode, but the
 * audio that feeds recognition (and the half-second pre-roll) must be
 * continuous. An AudioWorklet posts every render block as it arrives, so no
 * audio is lost between the 50 ms frame ticks, and audio between listening
 * starting and speech being detected is kept too.
 */
import type { AudioCapture, OpenAnalyser } from './browserListener';

const WORKLET_PROCESSOR = 'audio-teleprompter-pcm';

// Runs on the audio rendering thread. Copies each render quantum's first
// channel and hands the copy to the main thread.
const WORKLET_SOURCE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(input[0].slice());
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR}', PcmCaptureProcessor);
`;

export interface MicCapture extends OpenAnalyser {
  /** The AudioContext's sample rate; recognition resamples from this. */
  sampleRate: number;
}

export async function openMicCapture(stream: MediaStream): Promise<MicCapture> {
  const ctx = new AudioContext();
  try {
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);

    const moduleUrl = URL.createObjectURL(
      new Blob([WORKLET_SOURCE], { type: 'application/javascript' }),
    );
    try {
      await ctx.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }

    let sampleCallback: ((samples: Float32Array) => void) | null = null;
    let node: AudioWorkletNode | null = null;
    let mute: GainNode | null = null;
    const capture: AudioCapture = {
      onSamples: (callback) => {
        sampleCallback = callback;
        if (node !== null) return;
        node = new AudioWorkletNode(ctx, WORKLET_PROCESSOR, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        });
        node.port.onmessage = (event) => {
          const data: unknown = event.data;
          if (data instanceof Float32Array) sampleCallback?.(data);
        };
        source.connect(node);
        // The capture node must be pulled by the destination to run, but the
        // microphone must not be monitored: route it through zero gain.
        mute = ctx.createGain();
        mute.gain.value = 0;
        node.connect(mute);
        mute.connect(ctx.destination);
      },
    };

    void ctx.resume().catch(() => undefined);
    return {
      analyser,
      capture,
      sampleRate: ctx.sampleRate,
      dispose: () => {
        sampleCallback = null;
        try {
          if (node !== null) node.port.onmessage = null;
          node?.disconnect();
          mute?.disconnect();
          source.disconnect();
          analyser.disconnect();
        } catch {
          // Already torn down.
        }
        node = null;
        mute = null;
        void ctx.close().catch(() => undefined);
      },
    };
  } catch (e) {
    void ctx.close().catch(() => undefined);
    throw e;
  }
}
