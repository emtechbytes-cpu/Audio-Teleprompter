/**
 * A running strip of bars, like a recorder's level history. While the app
 * talks it follows the rhythm of the words; while it listens it shows the
 * real microphone level, so you can see that it hears you.
 */
import { useEffect, useRef } from 'react';

const STEP_PX = 7;
const BAR_PX = 4;
const SAMPLE_MS = 50;

export default function SignalStrip({
  live,
  getSignal,
}: {
  /** True while the bars are the user's own voice. */
  live: boolean;
  getSignal(): number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latest = useRef({ live, getSignal });
  latest.current = { live, getSignal };

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas === null || !ctx) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const bars: Array<{ level: number; live: boolean }> = [];
    const styles = getComputedStyle(canvas);
    const accent = styles.getPropertyValue('--accent').trim();
    const neutral = styles.getPropertyValue('--text').trim();
    const idle = styles.getPropertyValue('--line').trim();

    const draw = (): void => {
      const { live: isLive, getSignal: read } = latest.current;
      const ratio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0 || height === 0) return;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const count = Math.ceil(width / STEP_PX);
      const level = Math.min(1, Math.max(0, read()));
      if (still) {
        // Reduced motion: a plain meter that fills from the left.
        ctx.clearRect(0, 0, width, height);
        for (let i = 0; i < count; i++) {
          ctx.fillStyle = i / count < level ? (isLive ? accent : neutral) : idle;
          ctx.fillRect(i * STEP_PX, height * 0.25, BAR_PX, height * 0.5);
        }
        return;
      }
      bars.push({ level, live: isLive });
      while (bars.length > count) bars.shift();
      ctx.clearRect(0, 0, width, height);
      const pad = count - bars.length;
      for (let i = 0; i < count; i++) {
        const bar = i < pad ? undefined : bars[i - pad];
        const tall = Math.max(3, (bar?.level ?? 0) * height);
        ctx.fillStyle = bar === undefined || bar.level < 0.02 ? idle : bar.live ? accent : neutral;
        ctx.fillRect(width - (count - i) * STEP_PX, (height - tall) / 2, BAR_PX, tall);
      }
    };
    draw();
    const id = window.setInterval(draw, SAMPLE_MS);
    return () => window.clearInterval(id);
  }, []);

  return <canvas className="signal-strip" ref={canvasRef} aria-hidden="true" />;
}
