/**
 * The real frame pump shared by App.tsx and BrowserListener.
 *
 * BrowserListener schedules each frame as a one-shot call and schedules the
 * next one from inside it. The pump therefore has to be one-shot too: a
 * repeating interval would add another timer on every frame and multiply.
 */
export const FRAME_INTERVAL_MS = 50;

export interface FramePump {
  scheduleFrame(fn: () => void): number;
  cancelFrame(id: number): void;
}

export const timerFramePump: FramePump = {
  scheduleFrame: (fn) => globalThis.setTimeout(fn, FRAME_INTERVAL_MS) as unknown as number,
  cancelFrame: (id) => globalThis.clearTimeout(id),
};
